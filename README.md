<p align="center">
  <img src="SakaDesk_logo.png" alt="SakaDesk" width="128" />
</p>

<h1 align="center">SakaDesk</h1>

<p align="center">
  Read your Sakamichi messages on your PC.
</p>

<p align="center">
  <a href="https://github.com/xebjhm/SakaDesk/releases/latest"><img src="https://img.shields.io/github/v/release/xebjhm/SakaDesk" alt="Latest release" /></a>
  <a href="https://github.com/xebjhm/SakaDesk/actions/workflows/build.yml"><img src="https://github.com/xebjhm/SakaDesk/actions/workflows/build.yml/badge.svg" alt="CI status" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0--only-blue.svg" alt="License: GPL-3.0-only" /></a>
</p>

<p align="center">
  <a href="https://github.com/xebjhm/SakaDesk/releases/latest"><b>Download for Windows</b></a> ·
  Website: <a href="https://www.sakadesk.app/">English</a> ·
  <a href="https://www.sakadesk.app/ja/">日本語</a> ·
  <a href="https://www.sakadesk.app/zh-tw/">繁體中文</a> ·
  <a href="https://www.sakadesk.app/zh-cn/">简体中文</a>
</p>

SakaDesk is an unofficial, fan-made app for Windows. Sign in with your own
account and your Nogizaka46, Sakurazaka46, Hinatazaka46 and Yodel messages
open on your PC. It does most of what you use the phone apps for, and adds
search, a blog photo album and Memories.

![The Messages screen in SakaDesk: a chat with one member](website/public/screenshots/en/messages@1x.webp)

You still need the official apps to subscribe to a member or to send a letter.
Reading messages needs your own paid subscription to that member. Blogs are
public, so you can read them without signing in.

## Install

1. Download `SakaDesk-<version>-Setup.exe` from the
   [latest release](https://github.com/xebjhm/SakaDesk/releases/latest) and
   run it.
2. The installer is not code-signed, so Windows SmartScreen may stop it first.
   Choose **More info**, then **Run anyway**. To check the file, compare its
   SHA-256 with `checksums-sha256.txt` on the release page.
3. Choose a folder for your backup and sign in to the services you use.

SakaDesk runs on Windows only. Later versions can be installed from inside the
app; it checks the release signature before it installs an update.

## What it does

**The basics, as on the phone**

- Messages, photos, videos and voice messages from all four services in one
  window. Unread messages stay covered until you open them.
- Windows notifications for new messages. A new voice message can ring like an
  incoming call, also while the app is in the background.
- The three groups' official blogs.
- Favorites, the letters you have sent, and a calendar to jump to a date.
- It can start with Windows and keep running in the tray.

**What the phone apps don't have**

- **Search** across messages and blogs, in kanji, kana or romaji.
- **Blog photo album**: every photo from one member's blog posts on one page.
  This and full-text blog search need **Blog Full Backup** switched on in
  Settings.
- **Backup**: the messages and media you receive are kept in a folder you
  choose. If you stop subscribing later, you can still open what is there.
- **Memories**: what arrived on this day in earlier years, an album by month, a
  photo calendar, a voice radio, and a memoir for each member.
- **Year recap**: from December 1, your year with each member as a short story,
  with posters you can save.
- **Transcription and translation** (optional): turn a voice message or video
  into text, or translate a message or a blog post, with your own Google Gemini
  or Groq (trial) API key. Translations come in the language SakaDesk is shown in, unless you
  choose another in Settings; with SakaDesk in Japanese, choose one there
  first.

The app is available in English, Japanese, Traditional Chinese, Simplified
Chinese and Cantonese.

| Search | Blog photo album |
|---|---|
| ![Search results from messages and blogs](website/public/screenshots/en/search@1x.webp) | ![The photos from one member's blog posts](website/public/screenshots/en/blog-album@1x.webp) |

What changed in each version is in the [changelog](CHANGELOG.md). Known
problems are in [Known Bugs](docs/KNOWN_BUGS.md), and plans are in the
[roadmap](docs/ROADMAP.md).

## What leaves your PC

Your messages and files stay on your computer, and the app collects no usage data. This is what it does send:

- **Your sign-in** is kept by Windows Credential Manager and is sent only to the service it belongs to. Syncing talks to that service, and so do the changes you make there: marking a favorite and, if you turn it on, clearing the unread count on your phone when you open a chat. Blogs are read from the groups' official sites.
- **Updates**: the app asks GitHub whether a newer release exists, and fetches the installer from GitHub when you choose to update, or by itself if you turn on **Auto-Download Updates**.
- **Transcription and translation** are optional and run only after you add your own Google Gemini or Groq API key. Each time you use one, that one item goes to the provider you chose, Google or Groq, together with the member's and group's names: the voice message or the whole video file for a transcript; the text for a translation. With a key saved, the app also asks that provider now and then which models it offers; only your key is sent for that.
- **Signing in to Yodel**: Yodel works in Japan only, so before the sign-in window opens the app asks `ipwho.is` which country your connection comes from, to warn you first. That lookup shows your IP address to ipwho.is and sends nothing else.
- **Report a problem or idea** shows you the whole report inside the app first; from there you can copy it, save it as a file, or post it on GitHub. A problem report comes with diagnostics unless you untick them; an idea only if you tick them. They hold details about this PC (versions of the app, its SDK, Windows and WebView2, the language, memory, processor count, display scaling and free space), the state of the sync for each group, recent warnings and errors, a trail of recent actions in the app, and the end of the crash log. Sign-in details, message text, your nickname and your folder paths are taken out first. So is your Windows user name, in folder paths and where it stands alone, but not where it is part of a longer word such as a computer name. An error's own wording is left out of tracebacks. Names of members and groups can remain. You see all of it before you do anything with the report. Posting on GitHub carries your text, never the diagnostics: continuing there opens a page in your browser, and with it GitHub receives the report's text, the kind and area you chose, and the versions of the app, its SDK and Windows. GitHub issues are public; nothing is posted until you submit that page yourself.

Memories and the year recap are worked out on your PC by fixed rules, and faces in photos are found by two small models that come with the app. No AI service is used for them and they send nothing.

## Where your files are

- **Your backup** is in the output folder you chose. You can see and change it
  under **Settings → General**.
- **The app's own data** (settings, search index, logs) is in
  `%LOCALAPPDATA%\SakaDesk\`.

## For developers

SakaDesk is a FastAPI backend and a React frontend in a native window
(pywebview). It is built on [pysaka](https://github.com/xebjhm/pysaka), the SDK
that talks to the services. [saka-cli](https://github.com/xebjhm/saka-cli) is a
command-line backup tool on the same SDK.

You need Python 3.12+, Node.js 20.19+ or 22.12+, and
[uv](https://docs.astral.sh/uv/). Clone pysaka next to SakaDesk, then:

```bash
git clone https://github.com/xebjhm/pysaka.git
git clone https://github.com/xebjhm/SakaDesk.git
cd SakaDesk
uv sync
(cd frontend && npm ci)
./dev.sh          # Windows: .\dev.ps1
```

| Document | What is in it |
|---|---|
| [Development guide](docs/DEVELOPMENT.md) | Setup, project structure, tests, local API, building the installer |
| [Contributing](CONTRIBUTING.md) | Branches, pull requests, releases and release signing |
| [Design system](docs/design/DESIGN_SYSTEM.md) | Read this before changing any UI |
| [Documentation formats](docs/DOC_FORMATS.md) | Commit messages, pull requests, changelog, release notes |

## Disclaimer

SakaDesk is an unofficial, fan-made tool. It is not affiliated with
Nogizaka46, Sakurazaka46, Hinatazaka46, Yodel or their operators. Please read
each service's terms before you sign in, and decide for yourself whether to
use it.

## License

GPL-3.0-only, see [LICENSE](LICENSE). Licences of bundled third-party software
are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
