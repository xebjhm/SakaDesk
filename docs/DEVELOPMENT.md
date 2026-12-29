# SakaDesk Development Guide

## Setup

You need:

- Python 3.12+ (3.12 exactly to build the Windows installer)
- Node.js 20.19+ or 22.12+
- [uv](https://docs.astral.sh/uv/)

`pyproject.toml` points pysaka at `../pysaka`, so clone the two side by side:

```bash
git clone https://github.com/xebjhm/pysaka.git
git clone https://github.com/xebjhm/SakaDesk.git
cd SakaDesk
uv sync
(cd frontend && npm ci)
uv run python scripts/fetch_models.py   # face models for the recap (once; ~39 MB, verified)
```

Without the pysaka checkout, add `--no-sources` to every `uv` command
(`uv sync --no-sources`, `uv run --no-sources ...`), as CI does: the pysaka
release pinned in `pyproject.toml` is then installed from PyPI.

The face models are optional for development: without them the app runs and the
recap's faces are `unavailable` (quality-only picks), and the face integration
test is skipped.

## Running the App

### Backend and Vite dev server

`./dev.sh` (Linux/macOS) or `.\dev.ps1` (Windows) starts the backend and the
Vite dev server. Once the frontend answers, `dev.sh` prints the app URL and
`dev.ps1` opens it in your browser: `http://127.0.0.1:5173/#t=<token>`.

The local API requires a per-launch token (`X-SakaDesk-Token`), and the dev
server's `/api` proxy does not add it: the page authenticates itself with the
`#t=` token in its URL, like SakaDesk's own windows. The scripts draw a new
token on every `start` / `restart` and overwrite the git-ignored
`.dev-api-token` (readable by you only; `dev.ps1` locks it with `icacls`), so
after a restart reopen the app tab with the new URL: an older tab keeps the
old token and its changes get 401. An exported `SAKADESK_API_TOKEN` is used as
given instead. By hand, generate a new token into `.dev-api-token` each time
you start the backend and read it in each terminal that needs it:

```bash
cd /path/to/SakaDesk
(umask 077 && uv run python -c "import secrets; print(secrets.token_urlsafe(32))" > .dev-api-token)

# Backend
export SAKADESK_API_TOKEN=$(cat .dev-api-token)
uv run uvicorn backend.main:app --port 8000 --reload

# Frontend (separate terminal; Vite does not read the token)
cd frontend
npm run dev

# The app URL (open it in your browser)
echo "http://127.0.0.1:5173/#t=$(cat .dev-api-token)"
```

The dev server listens on 127.0.0.1 only and proxies `/api` to the backend.
The page moves the token out of the address bar on load and keeps it for that
tab only. A tab opened without `#t=` has no token, so the API answers its
changes with 401 (and its reads too, unless an earlier tab left the media
cookie): reopen it with the app URL.

### Desktop window

```bash
# The desktop window shows the built frontend, so build it first
(cd frontend && npm run build)

# pywebview, which creates the window, is in the `build` dependency group
uv run --group build python desktop.py
```

---

## Architecture

```
desktop.py (pywebview)
  ├── starts the FastAPI backend on a free local port
  └── opens a native window on it

Backend (FastAPI, Python)            Frontend (React, TypeScript, Vite)
  ├── api/       route handlers        ├── shell/     window layout, settings
  └── services/  sync, blogs,          ├── features/  messages, blogs, search,
                 search, memories,     │              memories, incoming calls
                 updates, ...          └── store/     Zustand state
```

The backend reads and writes the user's archive through
[pysaka](https://github.com/xebjhm/pysaka), the SDK that talks to the services.

## Project Structure

```
SakaDesk/
├── desktop.py               # Desktop app entry point
├── tray.py                  # Notification-area icon (Windows)
├── call_popup_window.py     # Bottom-right incoming-call window (Windows)
├── nav_guard.py             # Keeps the window on the app's own pages
├── window_*.py              # Placement, zoom, title bar colours, diagnostics
├── backend/
│   ├── main.py              # FastAPI app
│   ├── api/                 # Route handlers, one module per area
│   ├── services/            # Business logic
│   │   └── memories/        # Memories, the year recap and its rules
│   │       └── faces/       # On-device face detection (OpenCV)
│   ├── i18n/                # Backend strings
│   └── tests/               # Backend tests
├── frontend/
│   ├── src/
│   │   ├── shell/           # App shell, layout, settings
│   │   ├── core/            # Shared layout and media components
│   │   ├── design/          # Design tokens and primitives
│   │   ├── features/        # messages, blogs, search, memories, incomingCall, callPopup
│   │   ├── store/           # Zustand state
│   │   ├── config/          # Service themes, feature flags
│   │   └── i18n/            # Translations (en, ja, zh-TW, zh-CN, yue)
│   ├── e2e/                 # Playwright tests
│   └── dist/                # Built frontend (generated)
├── models/                  # Face models (fetched, not committed)
├── tests/                   # Desktop shell, packaging and workflow tests
├── tooling/                 # PyInstaller spec, Inno Setup script, release and CI checks
├── scripts/                 # Build verification, model fetching, benchmarks
├── website/                 # www.sakadesk.app (Astro)
└── docs/                    # This guide, design system, roadmap, specs and plans
```

`docs/superpowers/` and `docs/plans/` hold the specs and plans features were
built from. They describe the decision at that date and are not kept up to date.

---

## Local API

When the backend runs from source (not in the packaged app, which turns these
pages off), interactive API documentation is at
`http://127.0.0.1:8000/docs` (Swagger UI) and `http://127.0.0.1:8000/redoc`.

Every `/api` call needs the `X-SakaDesk-Token` header set to the backend's
`SAKADESK_API_TOKEN`. The docs pages cannot add it, so their "Try it out"
requests answer 401. Use a client that sends the header:

```bash
curl -H "X-SakaDesk-Token: $(cat .dev-api-token)" http://127.0.0.1:8000/api/settings
```

## App Data

The app keeps its settings, databases and logs in `%LOCALAPPDATA%\SakaDesk\` on
Windows and `~/.SakaDesk/` elsewhere. Set `SAKADESK_DATA_DIR` to use another
folder, for example to try something without touching your own data. The backup
itself is in the output folder chosen in the app.

---

## Testing

### Backend Tests (pytest)

```bash
# Run all tests
uv run pytest -v

# Run with coverage
uv run pytest --cov=backend --cov-report=term-missing

# Run specific test file
uv run pytest tests/test_api_smoke.py -v
```

### Frontend Unit Tests (Vitest)

```bash
cd frontend

# Run tests in watch mode
npm test

# Run tests once
npm run test:run

# Run with coverage
npm run test:coverage
```

### Frontend Integration Tests

Integration tests use MSW (Mock Service Worker) to mock API responses. They test component interactions with mocked backends.

```bash
cd frontend
npm run test:run
```

Integration tests are in `src/*.integration.test.tsx` files.

### Frontend E2E Tests (Playwright)

E2E tests run against the full stack (backend + frontend).

#### Option 1: Test Mode (Mocked Auth) - For CI/Quick Testing

```bash
cd frontend

# Run all E2E tests (starts backend in test mode automatically)
npm run test:e2e

# Run with browser UI
npm run test:e2e:ui

# Run headed (see the browser)
npm run test:e2e:headed
```

Test mode (`SAKADESK_TEST_MODE=true`) bypasses real OAuth and returns fixture data.

Stop the dev servers (`./dev.sh stop` / `.\dev.ps1 stop`) before running e2e.
Playwright reuses whatever already answers on port 8000 (`reuseExistingServer`
when `CI` is unset); a dev backend runs with the dev token, so Playwright's
own token (`e2e-local-api-token-0001`) makes every test answer 401. To keep a
backend running on port 8000, export its token for Playwright instead:
`export SAKADESK_API_TOKEN=$(cat .dev-api-token)` (PowerShell:
`$env:SAKADESK_API_TOKEN = (Get-Content .dev-api-token -Raw).Trim()`) in the
terminal that runs `npm run test:e2e`; `e2e/apiToken.ts` reads that variable.
A reused dev backend is not in test mode, so stop it for Option 1 anyway.

The Playwright config pins the test server's `SAKADESK_API_TOKEN`
(`e2e/apiToken.ts`) and sends it as the `X-SakaDesk-Token` header from every
page. `e2e/launch-auth.spec.ts` turns that header off and checks the real
`#t=` launch path instead; the backend serves `frontend/dist`, so run
`npm run build` first.

CI runs `e2e/csp.spec.ts`, `e2e/launch-auth.spec.ts` and `e2e/entry-flow.spec.ts` on
pushes to `main` and `dev`, pull requests into `main` and `dev`, `v*.*.*` tags and
manual dispatch (job `e2e` in `.github/workflows/build.yml`), against the
built frontend, with `SAKADESK_DATA_DIR` pointing at a temporary folder whose
`settings.json` is `{"is_configured": true, "output_dir": "<that folder>/out"}`. Do the
same locally: an empty data dir makes the CSP and screen specs stop at the setup wizard.
The screenshot specs (`*-screens`, `visual-zero-pixel`) are local only: their pixels
depend on the platform.

#### Option 2: Real Auth - For Manual Testing

For testing the complete flow with real authentication:

**Step 1: Start backend in normal mode**

The local API requires a per-launch token. Use the one in `.dev-api-token`
(see Running the App for how to create it; `dev.sh` / `dev.ps1` write a new one on
every start, so stop them first, see Option 1); the backend serves
`frontend/dist`, so build the frontend first:

```bash
cd /path/to/SakaDesk
(cd frontend && npm run build)
export SAKADESK_API_TOKEN=$(cat .dev-api-token)
uv run uvicorn backend.main:app --port 8000 --reload
```

**Step 2: Login manually**

Open `http://localhost:8000/#t=<token>` in a browser, with the value of
`SAKADESK_API_TOKEN` / `.dev-api-token` as `<token>`
(`echo "http://localhost:8000/#t=$(cat .dev-api-token)"` prints it), and
complete the login flow. This saves your session. A tab opened without `#t=`
has no token: its changes answer 401, and its reads only work while an earlier
tab's cookie is still valid.

**Step 3: Save auth state for Playwright**

Playwright sends `SAKADESK_API_TOKEN` as the header, so export the same value
in this terminal:

```bash
export SAKADESK_API_TOKEN=$(cat .dev-api-token)
cd frontend
npx playwright test --headed --project=chromium e2e/save-auth.spec.ts
```

This saves your authenticated session to `frontend/.auth/user.json`.

**Step 4: Run E2E tests with real auth**

The Step 1 backend on port 8000 is the one Playwright reuses, so a fresh
terminal needs its token again (otherwise every test answers 401):

```bash
export SAKADESK_API_TOKEN=$(cat .dev-api-token)
# Set env var to use saved auth state
PLAYWRIGHT_AUTH_FILE=.auth/user.json npm run test:e2e
```

---

## Test Mode vs Development Mode

| Mode | Purpose | Auth | Data |
|------|---------|------|------|
| **Normal** | Production/Dev | Real OAuth | Real API |
| **Dev Mode** (`SAKADESK_DEV_MODE=true`) | Linux development | Real OAuth | Real API, plaintext creds |
| **Test Mode** (`SAKADESK_TEST_MODE=true`) | E2E/Integration testing | Mocked | Fixture data |

### Environment Variables

```bash
# Development on Linux (already automatic)
SAKADESK_DEV_MODE=true

# Enable test mode for E2E testing
SAKADESK_TEST_MODE=true

# Pin the local API token for a source run (dev servers, e2e). At least 16
# characters; the dev page's #t= URL accepts 16-128 of A-Z a-z 0-9 _ -.
# Unset, the backend draws a random token. The packaged app ignores it.
SAKADESK_API_TOKEN=<token>

# Keep the app's own data somewhere else
SAKADESK_DATA_DIR=/path/to/folder
```

---

## Snapshot Testing

Snapshot tests capture component output and compare against saved baselines.

```bash
cd frontend

# Run tests (will fail if snapshots changed)
npm run test:run

# Update snapshots after intentional changes
npm run test:run -- -u
```

Snapshots are stored in `__snapshots__/` directories next to test files.

**When to update snapshots:**
- After intentional UI changes
- Review diff carefully before updating

---

## Code Coverage

### Backend

```bash
uv run pytest --cov=backend --cov-report=html
# On macOS/Linux: open htmlcov/index.html
# On Windows: start htmlcov/index.html
```

Coverage threshold: 80% minimum (enforced in CI)

### Frontend

```bash
cd frontend
npm run test:coverage
# On macOS/Linux: open coverage/index.html
# On Windows: start coverage/index.html
```

---

## Building

### Verify a build (all platforms)

```bash
uv run python scripts/verify_build.py          # --quick skips the slow tests
```

This builds the frontend, imports the backend, runs the tests and checks that
the app answers, with a temporary profile instead of your own data.

### Windows installer

Needs Windows, Python 3.12 and [Inno Setup 6](https://jrsoftware.org/isdl.php).

```bash
# With the checks above
uv run --python 3.12 python scripts/verify_build.py --build
```

`.\build.ps1` builds the working copy directly, without the checks, and
`scripts\build_windows.bat` can be started from Explorer. PyInstaller and
pywebview come from the locked `build` dependency group.

How a release is built, signed and published is in
[CONTRIBUTING.md](../CONTRIBUTING.md#release-process). The manual test plan for
in-place upgrades is
[UPGRADE_TEST_PLAN.md](../tooling/windows/UPGRADE_TEST_PLAN.md).

---

## CI/CD

`.github/workflows/build.yml` runs these jobs:

| Job | What it does | When |
|-----|--------------|------|
| `lint` | `ruff check`, `ruff format --check`, `mypy backend/`, ESLint | Every run |
| `test-backend` | Lockfile check, face models, `pytest` with coverage | Every run |
| `test-frontend` | Vitest with coverage | Every run |
| `e2e` | Frontend build and the security and entry-flow Playwright specs | Every run |
| `build` | Windows installer | `main`, `v*` tags, manual runs |
| `sign`, `verify-manifest`, `release` | Sign the update manifest, check it, publish the GitHub release | `v*.*.*` tags only |

"Every run" means pushes to `main` and `dev`, pull requests into them, version
tags and manual runs. Details are in
[CONTRIBUTING.md](../CONTRIBUTING.md#cicd-behavior).

---

## Debugging

### Backend Logs

```bash
# Enable debug logging
SAKADESK_DEV_MODE=true uv run uvicorn backend.main:app --port 8000 --reload --log-level debug
```

### Frontend DevTools

- React DevTools browser extension
- Network tab for API calls
- Console for errors

### Playwright Debug

```bash
cd frontend
PWDEBUG=1 npm run test:e2e
```

This opens Playwright Inspector for step-by-step debugging.

---

## Common Issues

### "Login failed" in tests
- Ensure `SAKADESK_TEST_MODE=true` is set
- Check backend is running on port 8000

### Every `/api` request answers 401 in the dev page
- The tab was opened without `#t=<token>`: reopen it with the URL `dev.sh`
  prints / `dev.ps1` opens (`http://127.0.0.1:5173/#t=` plus the contents of
  `.dev-api-token`)
- The backend runs with a different `SAKADESK_API_TOKEN` than the URL's
  token (for example the backend was restarted, so this tab holds the old
  one): reopen the tab with the new URL, or restart both with
  `dev.sh` / `dev.ps1`, or export the value from `.dev-api-token` before
  starting the backend

### Snapshot test failures
- Review the diff: is the change intentional?
- Update with `npm run test:run -- -u`

### MSW "unhandled request" errors
- Add missing handler to `frontend/src/__tests__/mocks/handlers.ts`
