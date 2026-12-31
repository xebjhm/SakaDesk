# SakaDesk Feature Roadmap

> **Last Updated:** 2026-12-30

This document tracks planned features and improvements for SakaDesk.
Completed items have been archived — see git history for details.

---

## Priority Levels

| Priority | Description |
|----------|-------------|
| P1 | High-value features or important fixes |
| P2 | Medium priority improvements |
| P3 | Nice-to-have features |
| P4 | Future vision / research required |

---

## Recently Completed (since 2026-03-22)

> The larger items only. Every user-visible change is in [CHANGELOG.md](../CHANGELOG.md).

| Feature | Notes |
|---------|-------|
| **Audio/Video Transcription** (was P3.6) | Implemented via the **Gemini API** (structured output → timestamps/segments) or Whisper on **Groq** (on trial), not the originally-researched local whisper. Backend `transcription_service.py` + `/api/transcription`; frontend `TranscribeButton`/`TranscriptPanel`/`SubtitleOverlay`; transcripts are searchable. Background job-queue intentionally deferred (see item 8). |
| **Translation** (new, was untracked) | Uses Gemini or Groq (on trial) with the user's own key (an OpenAI provider exists in the backend but is not offered in Settings). Backend `translation_service.py` + `/api/translation`; unified translate button + immersive blog translation. |
| **Two-way Unread Sync** (was item 7) | Opt-in, off by default: opening a chat in SakaDesk clears that room's unread count on the phone, as opening it in the official app does. Background sync never clears it. |
| **Clipboard Copy** (new, was untracked) | Ctrl+C to copy media (photo/video/voice) from the media viewer. |
| **Memories and the year recap** (0.5.0) | A Memories page: On This Day, an album by month, favourites, a memoir with milestone cards and a timeline for each member, a voice radio, a photo calendar and Windows reminders. A year recap per member with a savable poster in four styles, and a personal year poster per group. Photos are chosen by fixed rules and faces are found on the PC with two bundled models (OpenCV, numpy); nothing is sent anywhere for it. Thumbnails and video stills are pre-generated in the background (`media_pregen.py`). |
| **Year recap prepared in the background** (0.5.2) | In December and January each group's recap is made ready ahead of time (`recap_prep.py`), and its notification waits until it is. |
| **Report a problem or an idea in the app** (0.6.0) | The gear menu's report shows its whole text before it leaves the PC; it can be copied, saved, or posted on GitHub after a notice. Sending it straight from the app is not switched on: there is no Send button, and the website does not serve an endpoint for it (`website/src/lib/report/README.md`). |
| **Notifications, tray and incoming calls** (0.4.0) | Windows notifications, keep running in the tray, start with Windows, and a voice message that rings in the chat or in a small window while the app is in the background. |
| **Signed updates** (0.5.0) | Every release carries a signed manifest and the in-app updater installs only what it can verify. |
| **Mobile Auth Mode** | pysaka mobile request profile + `refresh_token` refresh — verified working end-to-end 2026-07-01. **Removed from SakaDesk** (per-service toggle, manual-token entry, `/api/auth/manual-token` all deleted): mobile is single-session and collides with the user's daily phone app, and the token needs root-level extraction. SakaDesk is web-only. Capability kept in **pysaka** for the CLI's one-shot use. |

---

## P1: High Priority

### 1. Community Statistics (de-identified, opt-in)
**Status:** Set aside on 2026-12-30: too few people use the app for the figures to mean anything, and most of the facts stay on each PC and can still be asked for later. Nothing is built, and the app sends no statistics today. App usage notes are a separate item: built, but switched off, with no receiver deployed (`docs/superpowers/specs/2026-12-30-app-usage-design.md`).
**Category:** Major Feature
**Complexity:** Very High

**Goal:** A public page that describes the fans who use SakaDesk and chose to take part: which members many of them follow, whom they have stayed with longest, how many members a fan follows, how the groups overlap. Member-level figures are part of the goal. It describes SakaDesk users who took part, never the fan base as a whole.

**Design documents:** the 2026-01 design (`docs/plans/2026-01-13-anonymous-analytics-design.md`) was removed in the 2026-02-05 plan cleanup and is in git history. A new proposal from 2026-12 replaces its collection design; it is not in the repository until the owner has decided its open points.

**Direction of the 2026-12 proposal (not decided):**
- Taking part is a choice, off until the fan turns it on, and the app shows exactly what would be sent before anything is sent.
- No account and no lasting identifier. The earlier idea of linking a user on the server across reinstalls and devices is dropped: what the server stores should not let anyone rebuild one fan's list of members.
- Nothing is published until enough installs take part, and member-level figures need a higher number than the overall picture.
- A legal look at the services' terms and the members' rights comes before any member-level figure is published.
- Hosting is not chosen. **No server code for statistics exists.** The project website (Vercel) records page views and download clicks with Vercel Web Analytics; that is separate from this item.

**Already there, on the PC only:**
- `GET /api/archive/stats` (archive totals: messages, photos, and the earliest message time that gives days).
- The year recap and the personal year poster (Memories, 0.5.0), computed on the PC. A community version built on shared statistics does not exist.

**Proposed phases:**
- [ ] Phase 0: owner decisions, the legal brief, and a local "what I would send" view. Nothing leaves the PC.
- [ ] Phase 1: everything that must exist before any upload: the policy (P1.2), the invitation, the preview and the way to leave, the sender, the receiver (switched off).
- [ ] Phase 2: collection opens in a release, together with the reworded public statements.
- [ ] Phase 3: the public page, without members, once enough installs take part.
- [ ] Phase 4: member-level figures, per group, once the higher number is reached and the legal points are answered.

**Prerequisites / conflicts:**
- P1.2 (Privacy Policy) ships before or with Phase 2.
- ⚠️ The website says the app collects no usage data (the FAQ answer on account safety and the privacy text, in every locale), and the README says the same of the app. All must be reworded, in every locale, in the same release that lets a statistic leave a PC, never later.
- pysaka and saka-cli send nothing and stay that way.

---

### 2. Privacy Policy & Data Upload Agreement
**Status:** Not Started
**Category:** Legal/Compliance
**Complexity:** Medium

**Goal:** Tell users what the community statistics (P1.1) would send, before they choose to take part.

**Dependencies:** Ships with or before P1.1 Phase 2.

**Tasks:**
- [ ] Create Privacy Policy page/dialog
- [ ] Explain what is sent (de-identified, 去識別化, only) and what never is
- [ ] Show the invitation with a preview of exactly what would be sent
- [ ] Link to full privacy policy from settings
- [ ] Let users leave, and say plainly what leaving can and cannot remove
- [ ] Reword the website's "the app collects no usage data" statements (FAQ and privacy text, every locale)

---

## P2: Medium Priority

### 3. Refresh Token Login (Bypass Browser) — pysaka/CLI only
**Status:** pysaka refresh_token infra done + verified 2026-07-01. **De-scoped from SakaDesk**: mobile auth mode removed (single-session collides with the daily phone app; token needs root extraction). Remains a pysaka/CLI capability for one-shot use.
**Category:** Feature
**Complexity:** Low

**Goal:** Allow the pysaka CLI to authenticate with a `refresh_token` without a browser (one-time usage — okay to kick the mobile app once).

**Use case:** CLI users who already have a `refresh_token` can bypass the interactive browser-based OAuth flow. Not offered in SakaDesk (web-only) because a headless mobile session would log the user's phone out.

**Already implemented:**
- [x] `Client.__init__` accepts `refresh_token` + `platform` params (pysaka)
- [x] `refresh_access_token()` Plan A handles `refresh_token`-based refresh (pysaka)
- [x] `refresh_token` captured from signin response (pysaka `auth.py`)
- [x] `TokenManager` stores/loads `refresh_token` (backend)
- [x] ~~Mobile auth mode wiring + `auth_mode` toggle in Settings (SakaDesk)~~ — **removed 2026-07-01** (single-session conflict with the daily phone app)

**Remaining Tasks (pysaka/CLI only):**
- [ ] Add `--refresh-token` CLI flag to saka-cli for direct token input
- [ ] Validate the token (attempt a refresh) before saving
- [ ] (Optional) Add a `TokenAuth` alternative class in pysaka
- ~~SakaDesk login UI paste-to-login~~ — dropped; SakaDesk stays web-only

---

### 4. Fuzzy Search Improvements
**Status:** Functionally Done (pragmatic FTS5 + reading-normalization; heavy fuzzy libs deferred by design)
**Category:** Feature
**Complexity:** Medium-High

**Goal:** Improve search with linguistic fuzzy matching for Japanese/English/Chinese.

**Implemented:**
- [x] `SearchService` with SQLite FTS5 trigram tokenizer (`backend/services/search_service.py`)
- [x] `/search` API with multi-service, member, date, content-type, exact-only filters (`backend/api/search.py`)
- [x] `SearchModal` frontend (SearchModal/FilterBar/Input/ResultList) (`frontend/src/features/search/`)
- [x] `jaconv` + `pykakasi` (kanji→reading) normalization
- [x] Incremental index updates
- [x] Comprehensive backend search tests

**Deferred (intentionally — only pursue if real user demand):**
- [ ] rapidfuzz / Levenshtein / phonetic matching beyond trigram + reading overlap
- [ ] MeCab/Sudachi morphological segmentation
- [ ] Language-aware ranking for mixed-language content

---

### 5. Staged Rollout System
**Status:** Not Started (version/update check exists; no channel or staged-release logic)
**Category:** Infrastructure
**Complexity:** Very High

**Goal:** Release to 10-20% of users first (RC), then full release.

**Already exists:** GitHub-latest-release version check (`backend/api/version.py`), update UI (`UpgradeIcon.tsx`), a tag-driven release workflow that signs every update. None of it supports channels or percentage rollout.

**Recommendation:** Start with Option B (release channels), evolve to percentage-based if needed.

```
Option B: Multiple release channels
- Release tags: v1.0.0-rc.1, v1.0.0
- User opts into RC channel in settings
- Pros: Simple, no server needed

Option C: GitHub Release + percentage tag (future)
- Release body contains: `rollout: 20%`
- Client uses stable hash to determine eligibility
```

**Tasks:**
- [ ] Design update check protocol (add `channel` to VersionInfo)
- [ ] Implement stable user ID generation
- [ ] Add channel preference to settings
- [ ] Create release automation workflow

---

### 10. macOS Support
**Status:** Not Started (feasibility assessed 2026-12-17; no macOS code, build or CI job yet)
**Category:** Platform
**Complexity:** High

**Goal:** Ship SakaDesk as a macOS app with the features of the Windows build, wherever macOS has an equivalent.

**Why it is feasible:** SakaDesk is a web UI served by a local FastAPI backend inside a pywebview window. pywebview has a macOS backend and Playwright (the login browser) runs on macOS, so the product code carries over. The work is the desktop shell, packaging and updates.

**Already portable:**
- Frontend (`frontend/`): a web app that only calls relative `/api/...` URLs.
- `platform.py` returns `~/.SakaDesk` and `~/Documents/SakaDesk` off Windows; `data_lock.py` has a POSIX (`fcntl`) branch.
- Video posters: the client-capture fallback (`PUT /api/media/poster`) needs no OS thumbnail provider.
- Off Windows these already do nothing instead of failing: `low_priority.py`, `quiet_state.py` (reports "unknown"), `tray.py` (reports itself unavailable).

**Windows-only today (each needs a macOS counterpart or a deliberate omission):**
- Window shell: `desktop.py`, `window_placement.py`, `window_zoom.py`, `window_chrome.py`, `nav_guard.py` and `call_popup_window.py` call WinForms/.NET, WebView2 and Win32 directly (close guard, saved window bounds, interface zoom, title bar colours, navigation guard, incoming-call popup).
- Tray: `tray.py` uses `pystray`, installed only on Windows.
- Notifications: `notification_service.py` (`windows-toasts`) and `app_identity.py` (AUMID, Start Menu shortcut).
- Autostart: `autostart.py` writes the `HKCU` Run key.
- Single instance: a Windows named mutex in `desktop.py`, which the installer also waits on.
- Media helpers: `win_shell_thumb.py` (Shell thumbnails) and `platform.copy_file_to_clipboard` (`CF_HDROP`).
- Login: pysaka's silent refresh falls back to the `msedge` channel, which it assumes is installed; `is_dev_mode()` is true on every non-Windows OS, packaged or not.
- Packaging and updates: `build.ps1`, `tooling/build_windows.spec`, `tooling/windows/setup.iss` (Inno Setup), `upgrade_service.py` (downloads and runs the Windows installer) and the `windows-latest` build job.

**Tasks:**
- [ ] Test setup: a Mac for hands-on acceptance (a macOS CI job can build and run tests, not replace it)
- [ ] Put the window shell behind a per-OS interface, so the Windows code stays as it is and macOS gets its own implementation
- [ ] macOS menu bar item, notifications that open the chat on click, start at login, single-instance guard
- [ ] Login: confirm the `chrome` channel login on macOS; give the silent refresh a macOS fallback; make `is_dev_mode()` mean "not packaged"
- [ ] Credentials: confirm `keyring` stores to the macOS Keychain from a packaged app
- [ ] Packaging: PyInstaller `.app` bundle and `.dmg`; code signing and notarization
- [ ] Updates: a macOS path for the signed self-update
- [ ] CI: macOS build job; run the backend tests on macOS
- [ ] Docs: README install section, `DEVELOPMENT.md`

**Open decisions:**
- Minimum macOS version; Apple silicon only or a universal build
- Signed and notarized (needs an Apple Developer Program membership) or unsigned with a Gatekeeper warning for the first release
- Whether the incoming-call popup ships in the first macOS release

**Not part of this item:** iOS/iPadOS and Android.

---

## P3: Nice-to-Have

### 6. Fan Club Contents Support
**Status:** Partial / Unblocked (pysaka core method exists; backend API + UI + enablement missing)
**Category:** Feature
**Complexity:** Medium

**Goal:** Surface fan-club-exclusive content alongside messages/blogs.

**Already implemented:**
- [x] `Client.get_fc_contents()` in pysaka (`client.py`) — the core dependency that previously blocked this
- [x] Frontend feature stub in `config/features.ts` (fanclub icon/label, `accessLevel: 'paid'`); `FeatureId` includes `'fanclub'`

**Remaining Tasks:**
- [ ] Add backend API endpoint wrapping `get_fc_contents()`
- [ ] Design & implement the `FanClubFeature` UI component (parallel to blogs) + `ContentArea` case
- [ ] Add sync integration for fan club content
- [ ] Enable `'fanclub'` in `SERVICE_FEATURES` for supporting services
- [ ] Index fan club content in search

---

## P4: Future Vision

### 8. Sync Phase 4: Post-Processing
**Status:** Partial (post-sync tasks exist but scattered; no formal phase or job queue)
**Category:** Architecture
**Complexity:** Medium

**Goal:** Add a dedicated post-sync processing phase with a job queue for background tasks.

**Current reality (`sync_service.py`):** Phase 1 (scan) → Phase 2 (metadata) → Phase 3 (media download + inline dimension extraction). Post-processing is ad-hoc: the search-index update runs as a tracked background task (`track_background_task`), profile cache refresh + blog backup run inline/after. No unified queue, no progress tracking.

**Architecture (target):**
```
Phase 1: Fetch message metadata
Phase 2: Download media files
Phase 3: Update database + extract media dimensions (current)
Phase 4: Post-processing (NEW)
         ├── Queue transcription jobs (transcription service already exists)
         ├── Update search index (formalize the existing background task)
         └── Generate thumbnails (exists outside a formal phase: media_pregen.py
             runs in the background after the memory index build)
```

**Tasks:**
- [ ] Design post-processing pipeline + job queue
- [ ] Move existing post-sync tasks into it (search index, transcription, blog backup)
- [ ] Add progress tracking for post-processing
- [ ] Make post-processing interruptible/resumable

---

### 9. Vector Database per Chat Room
**Status:** Research Required (no implementation; referenced design doc does not exist)
**Category:** Future Feature
**Complexity:** Very High

**Goal:** Semantic search and AI-powered features per member/room.

**Use cases:**
- "Find messages where she talked about her cat"
- Similar message suggestions
- Conversation summarization
- Mood/topic analysis over time

**Technology options:**
- ChromaDB (embedded, good for desktop app)
- LanceDB (embedded, Rust-based)
- SQLite with vector extension (sqlite-vec)

**Dependencies:**
- Transcription (now done) provides voice/video text
- Significant storage and compute requirements

**Note:** Roadmap previously referenced `.claude/skills/vector-db-integration.md` — that file is **missing**; treat design as not-yet-written.

**Tasks:**
- [ ] Evaluate embedded vector DB options
- [ ] Design embedding pipeline (which model?)
- [ ] Plan storage strategy
- [ ] Design query API
- [ ] Create semantic search UI

---

## Implementation Order

### Quick Wins (build on momentum)
1. **P2.3: Refresh Token Login (CLI)** — add the `--refresh-token` CLI flag + validate. pysaka-only; SakaDesk mobile mode was removed (phone single-session conflict).
2. **P3.6 Fan Club** — now unblocked (core method exists); backend API + UI + enable.

### Big Bets
3. **P1.1 Community Statistics**, with **P1.2 Privacy Policy** before any upload (owner decisions first; reword the public "collects no usage data" statements in the same release).

### When Needed
4. **P2.5 Staged Rollout** (when the user base grows).

### Long-Term
5. **P4.8 Post-Processing Pipeline** (formalize what already runs ad-hoc).
6. **P4.9 Vector DB** (depends on embeddings; research first).

---

## Notes

- Items marked "Research Required" need investigation before planning.
- Complexity ratings are rough estimates.
- Priorities may shift based on user feedback.

---

## Changelog

| Date | Changes |
|------|---------|
| 2026-12-30 | Set P1.1 Community Statistics aside; app usage notes are designed on their own |
| 2026-12-30 | Added the in-app report (0.6.0) to completed |
| 2026-12-29 | Added the finished 0.4.0, 0.5.0 and 0.5.2 items to completed |
| 2026-12-25 | Alignment audit: moved Two-way Unread Sync to completed; corrected the translation provider and route, the website analytics statements, the search-index task and the item references |
| 2026-12-25 | Rewrote P1.1 as Community Statistics: public, opt-in figures about the fans who take part, no server-side user linking; P1.2 follows it |
| 2026-12-17 | Added P2.10 macOS Support (feasibility assessed; not started) |
| 2026-06-28 | Codebase audit re-sync: marked Transcription done (Gemini, not whisper); added Translation + Clipboard Copy as completed; Mobile Auth Mode done; P2.3 → Mostly Done; P2.4 → Functionally Done; Fan Club unblocked → Partial; Post-Processing → Partial; corrected Analytics (design-only) and Staged Rollout/Vector DB statuses; fixed broken design-doc references |
| 2026-03-22 | Roadmap cleanup: removed 16 completed items, updated statuses from codebase audit, 9 remaining |
| 2026-02-05 | Completed blog support, multi-service backend, message sync fixes |
| 2026-01-14 | Completed multi-service UI architecture, official app feature parity |
| 2026-01-13 | Completed in-place upgrade, randomized sync, version check, notifications, phase 1-2 items |
| 2026-01-11 | Initial roadmap created |
