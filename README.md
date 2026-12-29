<p align="center">
  <img src="SakaDesk_logo.png" alt="SakaDesk" width="128" />
</p>

# SakaDesk

A desktop GUI application for browsing, synchronizing, and backing up content from Nogizaka46, Sakurazaka46, Hinatazaka46, and Yodel services.

## Features

- **Multi-service support** — browse Nogizaka46, Sakurazaka46, Hinatazaka46, and Yodel from a single app
- **Multi-group chat display** with member lists and thumbnails
- **Blog browsing and backup** with full content preservation
- **Global search** across messages and blogs (with Japanese transliteration)
- **Message synchronization** from cloud with adaptive progress tracking
- **Unread message management** with read state persistence
- **Virtual scrolling** for efficient display of 10k+ messages
- **Voice message playback** for audio content
- **Transcription and translation (optional)** — turn a voice message or a video into text, or translate a message or a blog post. Both stay off until you add your own Google Gemini API key; see [What leaves your PC](#what-leaves-your-pc)
- **Incoming calls** — an unheard voice message rings like a phone call in the chat, or in a small bottom-right window while the app is in the background
- **Favorites and sent letters** management
- **Calendar navigation** for browsing messages by date
- **Memories** — your archive as keepsakes: a moment from this day in past years (On This Day), a photo album by month, your favorites on a cork board, a photo calendar, a late-night voice radio, notes that come back a year later, and a memoir for each member with cards for her milestones, a month-by-month timeline and how long you have been together
- **Year recap** — from December 1, a short story of a member's year told from her messages, photos and voice, with a poster to save in up to four styles; plus a poster of your own year with the members you followed in a group
- **Memories reminders** — optional Windows notifications for On This Day, members' birthdays, your anniversaries and the year recap, and, if you turn it on, a new foil card in a binder
- **Made on your computer** — Memories and the year recap are worked out by fixed rules on your PC, and faces in members' photos are found by two small models that come with the app (OpenCV); no AI service is used for them and nothing from your messages leaves your computer for them
- **Notifications** panel for service alerts
- **Internationalization** — English, Japanese, Traditional Chinese, Simplified Chinese, Cantonese
- **Service-themed UI** with per-service color schemes
- **Background customization** for the content area
- **First-launch onboarding flow** with login carousel and sequential sync
- **Update checker** with in-app upgrade notifications
- **Secure credential storage** using platform-native keyring
- **Settings management** (output folder, auto-sync interval, blog backup status)
- **Diagnostics panel** for debugging and log access

## What leaves your PC

Your messages and files stay on your computer, and the app collects no usage data. This is what it does send:

- **Your sign-in** is kept by Windows Credential Manager and is sent only to the service it belongs to. Syncing talks to that service, and so do the changes you make there: marking a favourite and, if you turn it on, clearing the unread count on your phone when you open a chat. Blogs are read from the groups' official sites.
- **Updates**: the app asks GitHub whether a newer release exists, and fetches the installer from GitHub when you choose to update.
- **Transcription and translation** are optional and run only after you add your own Google Gemini API key. Each time you use one, that one item goes to Google, together with the member's and group's names: the voice message or the whole video file for a transcript; the text for a translation.
- **Signing in to Yodel**: Yodel works in Japan only, so before the sign-in window opens the app asks `ipwho.is` which country your connection comes from, to warn you first. That lookup shows your IP address to ipwho.is and sends nothing else.
- **Report Issue** opens a GitHub page in your browser, filled in with what you wrote and a few technical details. GitHub issues are public; nothing is posted until you submit that page yourself.

Memories and the year recap are worked out on your PC and send nothing.

## Architecture

```
┌─────────────────────────────────────────────────────────┐
│                     SakaDesk                            │
├─────────────────────────────────────────────────────────┤
│  desktop.py (pywebview)                                 │
│     ├── Starts FastAPI backend on dynamic port          │
│     └── Creates native window pointing to localhost     │
├─────────────────────────────────────────────────────────┤
│  Backend (FastAPI + Python)                             │
│     ├── API Routes: auth, sync, content, settings,      │
│     │   blogs, search, notifications, favorites,        │
│     │   memories, ...                                   │
│     └── Services: auth, sync, blog, search, adaptive    │
│         sync, notifications, settings, upgrade,         │
│         memories (recap, faces), ...                    │
├─────────────────────────────────────────────────────────┤
│  Frontend (React + TypeScript + Vite)                   │
│     ├── 3-zone layout: ServiceRail │ FeatureRail │      │
│     │   ContentArea                                     │
│     ├── Features: messages, blogs, search, memories     │
│     └── State: Zustand store, i18n (5 languages)        │
└─────────────────────────────────────────────────────────┘
```

## Requirements

- Python 3.12+
- Node.js 20.19+ or 22.12+ (for frontend development/building)
- [uv](https://docs.astral.sh/uv/) package manager

## Development Setup

### 1. Clone and setup dependencies

```bash
# SakaDesk uses a local checkout of the pysaka SDK (pyproject.toml points at
# ../pysaka), so clone the two side by side
git clone https://github.com/xebjhm/pysaka.git
git clone https://github.com/xebjhm/SakaDesk.git
cd SakaDesk

# Install Python dependencies with uv
uv sync

# Install frontend dependencies
cd frontend
npm ci
cd ..
```

Without the pysaka checkout, add `--no-sources` to every `uv` command
(`uv sync --no-sources`, `uv run --no-sources ...`), as CI does: the pysaka
release pinned in `pyproject.toml` is then installed from PyPI.

### 2. Run in development mode

**Option A: Full desktop app (recommended)**
```bash
# The desktop window shows the built frontend, so build it first
cd frontend && npm run build && cd ..

# pywebview, which creates the window, is in the `build` dependency group
uv run --group build python desktop.py
```

**Option B: Separate backend and frontend (for development)**

`./dev.sh` (Linux/macOS) or `.\dev.ps1` (Windows) starts both servers. When
the frontend is up, `dev.sh` prints the app URL and `dev.ps1` opens it in your
browser: `http://127.0.0.1:5173/#t=<token>`.

The scripts draw a new token on every `start` / `restart` and overwrite the
git-ignored `.dev-api-token` (readable by you only), so an old URL in your
browser history stops working. After a restart, reopen the app tab with the
new URL: an older tab keeps the old token and its changes get 401. An
exported `SAKADESK_API_TOKEN` is used as given instead of a new one.

By hand: the local API requires a per-launch token, and the dev server does
not add it. The page must be opened with the token in the URL fragment, like
SakaDesk's own windows. Generate a new one into `.dev-api-token` each time you
start the backend (the file `dev.sh` / `dev.ps1` use too):

```bash
(umask 077 && uv run python -c "import secrets; print(secrets.token_urlsafe(32))" > .dev-api-token)
```

Terminal 1 - Backend:
```bash
export SAKADESK_API_TOKEN=$(cat .dev-api-token)
uv run uvicorn backend.main:app --port 8000 --reload --reload-exclude "output/*" --reload-exclude "auth_data/*" --timeout-keep-alive 600
```

Terminal 2 - Frontend:
```bash
cd frontend
npm run dev
```

Then open the app URL with the token from the same file:

```bash
echo "http://127.0.0.1:5173/#t=$(cat .dev-api-token)"
```

The dev server listens on this machine only (127.0.0.1) and adds no token of
its own. The page moves the token out of the address bar on load and keeps it
for that tab only. A tab opened without `#t=` has no token, so the API answers
its changes with 401 (and its reads too, unless an earlier tab left the media
cookie): reopen it with the URL above.

### 3. Run tests

```bash
uv run pytest
```

## Building

### Verify Build (All Platforms)

```bash
uv run python scripts/verify_build.py
```

This script will:
1. Build the frontend (if needed)
2. Run tests
3. Verify the application starts correctly

### Windows Installer

Requires [Inno Setup 6](https://jrsoftware.org/isdl.php) installed.

```bash
# Full build with installer (Windows only, Python 3.12)
uv run --python 3.12 python scripts/verify_build.py --build
```

Or build the working copy directly, without the checks: `.\build.ps1`.

Or use the Windows batch script:
```cmd
scripts\build_windows.bat
```

## Project Structure

```
SakaDesk/
├── backend/                 # FastAPI backend
│   ├── api/                 # API route handlers
│   │   ├── auth.py          # Authentication endpoints
│   │   ├── blogs.py         # Blog browsing/backup
│   │   ├── call_popup.py    # Background call popup API
│   │   ├── chat_features.py # Letters, calendar, etc.
│   │   ├── content.py       # Message/group content
│   │   ├── diagnostics.py   # Debug utilities
│   │   ├── favorites.py     # Favorites management
│   │   ├── memories.py      # Memories and the year recap
│   │   ├── profile.py       # User profile
│   │   ├── progress.py      # Sync progress
│   │   ├── read_states.py   # Unread tracking
│   │   ├── report.py        # Reporting
│   │   ├── search.py        # Global search
│   │   ├── settings.py      # Settings management
│   │   ├── sync.py          # Sync orchestration
│   │   └── version.py       # Version/update check
│   └── services/            # Business logic
│       ├── adaptive_sync.py # Adaptive sync scheduling
│       ├── auth_service.py  # Authentication logic
│       ├── blog_service.py  # Blog backup engine
│       ├── call_popup.py    # Call popup decisions and controller
│       ├── memories/        # Memories, the year recap and its rules
│       │   └── faces/       # On-device face detection (OpenCV)
│       ├── notification_service.py # Native Windows toast delivery
│       ├── path_resolver.py # Data path resolution
│       ├── platform.py      # Cross-platform utilities
│       ├── quiet_state.py   # Fullscreen / Focus Assist detection
│       ├── search_service.py # Search index & query
│       ├── service_utils.py # Shared service helpers
│       ├── settings_store.py # Persistent settings
│       ├── sync_service.py  # Sync engine
│       └── upgrade_service.py # Update checker
├── frontend/                # React + TypeScript + Vite
│   ├── src/
│   │   ├── shell/           # App shell, layout, routing
│   │   ├── core/            # Shared layout & media components
│   │   ├── features/        # Feature modules (messages, blogs, search, memories)
│   │   ├── store/           # Zustand state management
│   │   ├── config/          # Service themes, feature flags
│   │   ├── i18n/            # Translations (en, ja, zh-TW, zh-CN, yue)
│   │   ├── pages/           # Page components
│   │   ├── types/           # TypeScript interfaces
│   │   └── utils/           # Shared utilities
│   └── dist/                # Built frontend (generated)
├── tests/                   # Test suite
├── tooling/                 # Build scripts
│   ├── build_windows.spec   # PyInstaller configuration
│   └── windows/
│       ├── build_windows.py # Build orchestration
│       └── setup.iss        # Inno Setup installer script
├── scripts/                 # Development/CI scripts
│   ├── verify_build.py      # Build verification
│   └── build_windows.bat    # Windows build script
├── call_popup_window.py     # Bottom-right call popup window (Windows)
├── window_chrome.py         # Windows 11 title bar colours (DWM)
├── desktop.py               # Desktop app entry point
└── pyproject.toml           # Python project configuration
```

## Configuration

Application data is stored in:
- **Windows:** `%LOCALAPPDATA%\SakaDesk\`
- **Linux/macOS:** `~/.SakaDesk/`

Settings include:
- Output folder for synchronized messages
- Auto-sync enable/disable
- Sync interval (1, 5, 10, 15, 30, 60 minutes)

## API Documentation

When the backend runs from source (not in the packaged app, which turns these
pages off), interactive API documentation is available at:
- Swagger UI: http://127.0.0.1:8000/docs
- ReDoc: http://127.0.0.1:8000/redoc

Every `/api` call needs the `X-SakaDesk-Token` header set to the backend's
`SAKADESK_API_TOKEN`; the docs pages cannot add it, so their "Try it out"
requests answer 401. Use a client that sends the header, for example:

```bash
curl -H "X-SakaDesk-Token: $SAKADESK_API_TOKEN" http://127.0.0.1:8000/api/settings
```

## Dependencies

### Backend (Python)
- **pysaka** - Core sync SDK (local dependency)
- **FastAPI** + **uvicorn** - Web framework and ASGI server
- **python-multipart** + **aiofiles** - File upload and async file I/O
- **keyring** + **keyrings-alt** - Secure credential storage
- **structlog** - Structured logging
- **windows-toasts** - Native Windows toast notifications (Windows only)
- **pywin32** - Start Menu shortcut / app identity so toasts show as banners (Windows only)
- **pykakasi** + **jaconv** - Japanese transliteration for search
- **opencv-python-headless** + **numpy** - On-device face detection for the year recap's photo picks, with two bundled models from the OpenCV model zoo (YuNet, SFace), fetched and checked at build time (`scripts/fetch_models.py`); licences in `THIRD_PARTY_NOTICES.md`
- **Pillow** - Image decoding for thumbnails and the face detection
- **tkinter** (Python standard library) - Native file dialogs

> `pywebview` is used at runtime to create the desktop window but is a build-time dependency: it is pinned, with PyInstaller, in the `build` dependency group of `pyproject.toml` (locked in `uv.lock`; `uv sync --group build` installs it).

### Frontend (TypeScript)
- **React 18** + **react-router-dom** - UI framework and routing
- **Vite** - Build tool
- **Tailwind CSS** - Styling
- **zustand** - State management
- **i18next** + **react-i18next** - Internationalization
- **framer-motion** - Animations
- **react-virtuoso** - Virtual scrolling
- **lucide-react** - Icon set
- **dompurify** - HTML sanitization
- **@fontsource-variable/noto-*** - Self-hosted Noto fonts (SIL Open Font License 1.1)
- **clsx** + **tailwind-merge** - Class name utilities

## License

GPL-3.0-only - see LICENSE file for details.
