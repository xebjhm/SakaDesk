# Pre-launch UX readiness — design

Date: 2027-01-01. Status: approved by the owner on 2027-01-01; the decisions
below were taken as recommended, except decision 5, which was declined.

## Intent

SakaDesk is about to be announced in public. A person who tries a new program
decides within the first minutes whether to keep it; someone who meets a
confusing or broken first run leaves and does not report it. A friend's fresh
install already showed this: during the first sync he landed in an empty lobby
and saw nothing.

The goal is that a new user gets from the installer to their own messages
without one step that confuses or strands them, that an established user is
never left guessing what the app is doing in the background, and that when
something does go wrong the user can hand us what we need to fix it remotely.

## What the audits found (evidence)

Five read-only audits of the code were made on 2027-01-01. The key facts:

1. **There is no "first sync finished" state.** The full-screen sync view is a
   transient React flag (`showSyncModal`, `frontend/src/shell/hooks/useSync.ts`),
   opened only by the setup wizard, by a start-up whose output folder is
   literally empty (`GET /api/settings/fresh`, `backend/api/settings.py:486`),
   or by a reload that finds a live blocking sequence. Every other way into a
   first sync is non-blocking: login done later (`App.tsx:705`), a restart
   mid-sync, a partial login, an expired session, Cancel, Done after a failure.
   Even the happy path ends on an empty Blogs tab that starts loading only then.
2. **No screen sets expectations.** Nothing says how long the first sync takes,
   what it depends on, that it keeps running in the background, how much disk
   it needs, or that it resumes. The media phase says "請勿關閉應用程式" although
   closing the window hides to the tray and the sync continues.
3. **Failures are hidden or mislabelled.** Login needs Google Chrome and says so
   only after failing. A full disk during media download ends as "synced, some
   left for next time" after downloading every file three times. A network
   drop in the media phase does the same. There is no stall detection.
4. **Resume is half there.** Downloaded media and finished blog posts are never
   fetched again. Message history has no checkpoint during a first sync: a
   room is marked as read only after the media of *all* rooms is done, so any
   interruption re-reads every room (about 3 s per 200 messages). Progress
   restarts at 0. Large files on slow lines can fail for ever (300 s total
   timeout that includes queueing, body held in RAM, nothing kept on timeout).
5. **In-app Send for reports is already built and switched off.**
   `REPORT_RECEIVER_URL = None` (`backend/api/report.py:864`). The UI, the
   backend, the tests and a server handler (`website/src/lib/report/`) exist.
   The route was removed because the website's adapter has CVE-2026-33768.
   Since 0.6.0 a report carries no logs, so a report alone cannot be debugged.
6. **Diagnostics exist but are incomplete and unreachable when most needed.**
   Gear > About > Diagnostics copies a JSON. It lacks free disk, RAM, CPU,
   WebView2 version, scaling and live sync state, drops tracebacks, and the
   gear menu is hidden during setup, login and first sync. Frontend
   `window.onerror` / `unhandledrejection`, thread exceptions and WebView2
   process failures leave no trace. No log line names the app version.
7. **In daily use the background is silent.** A failed background sync or
   "Sync now" shows nothing but an old "last synced" time; repeated failures
   never escalate; an expired login is one toast and a 16 px icon; a failed
   blog backup looks finished; a missing output folder looks like an empty
   archive; changing the output folder does not say the old data stays behind.

## Goals

- A connected service whose first sync is not complete never shows the main
  app. This holds across restarts, cancels, failures, late logins and expired
  sessions.
- Before and during the first sync the user knows: it takes a while, what
  makes it longer, it can run in the background, it needs disk space, and it
  continues where it stopped.
- Every failure a new user can hit says what happened and what to do next, and
  offers "Report a problem" on the spot.
- An interrupted first sync loses at most one room's work.
- One press sends a report with diagnostics to the owner; the user sees the
  exact content first.
- In daily use, sync state (running, failed and why, sign-in needed, last
  synced) is visible from every feature, and repeated failure escalates.
- The flows above are covered by automated tests, and checked once under a
  constrained machine and a slow network.

## Non-goals

- Byte-range resume of a single large file (server support unverified).
- A low-performance display mode or hardware detection in the UI.
- Moving an existing archive when the output folder changes (we explain, we
  do not move).
- Collecting usage data. The opt-in usage notes stay inert.
- The media save/copy gesture hidden in About: deliberate, unchanged.
- The dependabot PR that bumps eight GitHub Actions by several majors: after
  the launch, with a test build, not before.

## Anti-goals

- A gate that can lock someone out for good (a dead link, a video that always
  times out, a user who never signs in).
- Copy that states a duration or a size nobody measured.
- A report that sends anything the user did not see first, or sign-in details,
  message text, nicknames, the Windows user name or profile paths.
- Two implementations of the same behaviour (gate decision, sync status,
  login-success handling). One shared module each.

## Approaches

**First-sync gate**

- *A. Persisted per-service marker, gate derived from it (chosen).* The backend
  stores `first_sync_completed_at` per service and reports it; the frontend
  blocks while a connected service lacks it. Survives every path in finding 1
  because it does not depend on who started the sync.
- *B. Patch each leak.* Route `App.tsx:705`, the start-up effect and the
  session-expiry path to the blocking dialog. Smaller, but the restart case
  still needs persisted state, and the next new entry point leaks again.
- *C. Keep the lobby open, show a large in-app banner.* Rejected: the owner
  wants the user held on the sync screen until it is done.

**Report receiver**

- *A. Separate small project (chosen by the owner).* Serve the existing
  handler from the `receiver/` project; each report becomes an issue in a
  private GitHub repository. The website stays static.
- *B. Upgrade the website adapter and restore the route.* Couples the launch
  to a framework upgrade of the public site.
- *C. Google Forms.* Cannot confirm delivery or return a reference, and needs
  a second sender.

**Diagnostics entry points** (owner's steer: not on every screen)

- *Chosen:* Diagnostics stays hidden under About for the owner to point users
  to. "Report a problem" is the main channel and can attach diagnostics. The
  only new entry points are the *failure states* of setup, login and first
  sync, where the gear menu does not exist.

**Resume**

- *Chosen:* checkpoint per room (shape R1 or R2, see Part 3), release the held
  cursor once media is confirmed, and fix timeouts and disk-full handling.
  Range resume is left out.

## Design

The work is six parts. Parts 1–3 gate the public announcement; 4–6 follow in
that order and may ship in a later version if time runs out.

### Part 1 — First-sync gate and expectations (app)

**Marker.** `first_sync_completed_at` in `<service>/sync_metadata.json`, written
when a run has gone through all phases with no *room* left out (files may be
left out), and in the no-groups branch. *(Owner decisions 1 and 2.)*

*Existing installs (builder-check call).* Recognition is a **one-time
migration**, never a live rule: the signals below are also written by a first
sync in progress, so reading them live would open the gate after one room. On
the first start of a build that knows the marker, if the settings file has no
`first_sync_gate` key and `is_configured` is already true, every service with
`last_sync` or `last_partial_sync` truthy, or any `room_*.history_scanned_at`,
is stamped complete; then the key is written. A fresh install writes the key
when the folder is first saved and stamps nothing. Someone who interrupted a
first sync on an old version is therefore let in on upgrade; accepted.

*Where the marker lives and what "missing" means (builder-check call).* The
marker is a fact about the archive, so it stays in the output folder. An
unreadable metadata file reads as `unknown`, which does **not** lock. An output
root that was used before and is now absent (drive unplugged, folder moved) is
its own state, `folder_missing`: no lock, no sync, a screen with Retry and
Change folder. This moves the missing-root half of Part 5 item 2 into Part 1.
A deliberate change to an empty folder, after the confirmation in Part 5, is
a first sync and locks like one.

**Status.** One backend answer per service: `complete`, `pending`, `unknown`,
`folder_missing`.
One frontend module decides the gate from it; the wizard, the start-up effect,
the late-login path, the add-group path and session re-login all go through
it. `/api/settings/fresh` stops deciding anything.

**Behaviour.**

- Connected service, `pending`: the full-screen sync view is shown and the
  main layout is not rendered. On launch it starts or adopts the sync.
- No skip and no Cancel-into-lobby. The actions are: keep waiting, close the
  window (hides to the tray, sync continues; the screen says so), and on
  failure Retry, Sign in again, Report a problem, Quit.
- No service signed in: no lock. Blogs remain browsable as today, and
  Messages shows a sign-in empty state instead of "找不到對話".
- A group added later by an established user: locked the same way for that
  group's first sync. *(Owner decision 3: or inline card only, as today.)*
- Session expiry during the first sync keeps the sync view; the sign-in dialog
  sits on top of it and the sync resumes blocking afterwards.
- The blog-backup choice and the pending logins are persisted when made, not
  after the sync returns.
- After the gate opens the user lands on Messages, not on an empty Blogs tab.
- The onboarding tour keeps its trigger (after the first sync, nothing in the
  way) and now starts on Messages. A later gate for an added group does not
  start it again. *(Builder-check call.)*

**Expectation copy** (all five locales; Japanese sensibility; no invented
numbers — figures come from Part 6 measurements or are left out):

- Group picker: what comes next (sign in, pick a folder, first sync), that
  messages need a paid subscription and Google Chrome.
- Login: a Chrome window will open, it closes itself, position "1/3".
- Folder step: a "before you start" panel — the first sync takes a while;
  longer with more members, longer subscriptions, full blog backup and a slow
  line; it runs in the background; free space on the chosen drive shown next
  to what the archive needs; it continues where it stopped.
- Sync view: the same points in short; one overall progress line above the
  per-phase bar; "already saved" on a resumed run; the "請勿關閉" line replaced
  by "you can close the window; do not quit the app or shut down".
- Jargon pass on this flow (中繼資料, 工作階段).

**State-aware empty states.** Messages distinguishes not signed in / syncing /
no subscription / folder missing, each with its action.

### Part 2 — Honest failures (app + SDK)

- **Chrome preflight** before the login dialog: if Chrome is missing, say so
  with a download link before the user clicks. Edge as a login fallback is
  tried only if the owner can test a real login with it. *(Owner decision 4.)*
- **Disk.** Free space on the chosen drive is shown at folder pick and checked
  before a sync starts. It **warns, never blocks**: the threshold comes from
  the Part 6 measurement, which therefore runs before this copy is written;
  until then only the free figure is shown. *(Builder-check call.)* The SDK
  raises a typed error at the first ENOSPC instead of retrying; the run stops
  and shows the existing storage message.
- **Network.** After N consecutive media failures the media phase pauses and
  says the connection was lost, instead of burning the queue; a timeline page
  is retried 2–3 times.
- **Stall hint.** No progress for 60 s on the sync view: a quiet line — the
  line may be slow, it will continue by itself, Report if it stays. Log the
  stall.
- **Login failure** gets distinct texts: timed out, window closed, offline.
- **Media timeouts.** No total limit; a read timeout (about 60 s); the timer
  starts when a connection is held; bodies stream to `.part`, not RAM.
- Every failure state of setup, login and first sync carries "Report a
  problem".

### Part 3 — Resume (SDK 0.5.3 + app)

- **Checkpoint shape — two options, owner decision 7.** Today the ETA exists
  only in the media phase, because reading all text first is what yields the
  total number of media files. The checkpoint must not cost that.
  - *R1. Keep the phase order, checkpoint the text per room (recommended).*
    All history first, then all media, as today. What changes is that a room
    is recorded as "history read" as soon as its `messages.json` is saved, and
    the media still owed is recorded apart from the message cursor. After an
    interruption the next run skips the history of finished rooms, rebuilds
    the media list from what is on disk, and goes on. The media total is known
    before the media phase exactly as now, so the ETA formula is untouched and
    a resumed run can show the true overall position. Open point to verify
    before planning: media URLs are collected in the text phase; if they
    expire, a resumed run must ask the service again for the rooms with media
    owed (one pass per such room, not a full history read).
  - *R2. Room by room: history, then that room's media, then mark it.* An
    interruption costs one room and URLs are always fresh, but no global media
    total exists at the start. Progress becomes "room n of N" and the ETA an
    estimate from the speed of finished rooms, which is poor when rooms differ
    a lot in size (one member with years of video against a new one).
  - Either way the text phase itself has no known total today (the service
    does not say how many messages a room holds); its progress stays "room n
    of N" and the screen says an estimate follows once the text is read.
- Whichever shape is chosen applies to **every** sync, first or daily: one
  code path. *(Builder-check call.)*
- Once a room's media is confirmed, move its cursor to the newest message.
  Must keep the media-completeness guarantee: the cursor never passes a
  message whose media is neither on disk nor given up.
- **Measure first:** whether the sync after a successful first sync re-reads
  most history today (the held cursor is never released). If so this is a
  daily-use fix as well and ranks with Part 1.
- Progress shows the total including work done in earlier runs.
- Blog list index saved every few members; the 30-minute hold is cleared when
  the last run did not finish.
- fsync JSON and media before the rename.

### Part 4 — Diagnostics and reports

- **Logging gaps:** a start-up line with app, SDK, OS, locale, RAM, CPU count,
  scaling and WebView2 version; `sys`/`threading` excepthooks and
  `faulthandler`; `window.onerror` and `unhandledrejection` through
  `clientLog`; WebView2 `ProcessFailed`; the import of the backend moved
  inside the crash handler; request path and method on unhandled errors.
- **Diagnostics content:** add free disk, RAM, CPU, WebView2, scaling, live
  sync state and queue, first-sync marker per service, `crash.log` tail, and
  keep tracebacks. Member names stay (owner: they are fine). Sign-in details,
  the Windows user name, profile paths and nicknames are still removed. Copy
  awaits the clipboard and reports failure. The screen is localised.
- **Report with diagnostics:** an "attach diagnostics" choice, on by default
  for a problem, shown in full in the preview. The owner asked on 2027-01-01
  for reports that can be debugged remotely, which lifts the 0.6.0 "no logs in
  a report" rule for this attachment. It holds the diagnostics facts, the
  `report_trail.log` excerpt, the scrubbed recent error and warning lines with
  their tracebacks, and the `crash.log` tail. The whole report stays within
  the current 49,152-byte body limit: log lines are dropped oldest first with
  a visible "n lines omitted" line, never refused. Schema 2 on both sides.
  As today, the attachment is refused when earlier archive folders cannot be
  read for scrubbing. *(Builder-check call.)* `reportFlow.nothingAdded` and README privacy text are
  rewritten to stay true.
- **Receiver:** its own deployment that serves only the report route, with the
  handler code moved out of `website/` into it. The usage-notes routes are not
  part of that deployment and stay unserved. Host: owner decision 8. GitHub
  App + private repository; daily cap and de-duplication as built. The owner
  creates the hosting project, the GitHub App and the secrets from a written
  runbook; then `REPORT_RECEIVER_URL` is set and Send appears. Until then Copy
  / Save / GitHub keep working.
- The settings-error toast's "Debug" button becomes "Report a problem".

### Part 5 — Daily-use UX

Ordered by benefit:

1. **One shared sync status** (running, failed with reason and Retry, sign-in
   needed with a button, last synced) visible from every feature, in the tray
   tooltip, and escalating after repeated failure or 24 h (disk full at once).
2. **Output folder safety:** a missing folder or drive is its own state with
   Retry / Change folder, and no automatic sync into a missing root that was
   used before; changing the folder confirms that old data stays behind.
3. **Any successful login starts a sync** through one shared handler.
4. **Blog backup transparency:** status endpoint returns result, error and
   done/total; size and time stated where it is switched on; size and delete
   stay visible after switching off.
5. **Missing media:** "(無內容)" for a media message becomes "not downloaded
   yet" with an action; broken photos get Retry; "files the service no longer
   has: N" gets an explanation.
6. **Wording:** 線上/離線 stay as they are: they are the official apps' own
   terms *(owner decision 5)*; one glossary
   for Blog, group, backup, favourite, photo, 你, expired login, retry.
7. Smaller items, as time allows: start-up hint after 5 s, deep re-sync and
   verify runnable in the background, cancel shows "stopping…", translation
   errors as text, disabled "Test connection" with a reason, confirm before
   clearing the translation cache, what Reset changes, "what's new" on update,
   empty states that link to the setting they name, longer error toasts.

### Part 6 — Testing and measurement

- **Automated first-run matrix** (Playwright e2e + backend): restart mid first
  sync; login skipped then done later; partial login; session expiry then
  re-login; Cancel; failure then each action; no Chrome; disk full; network
  loss in each phase; resumed progress. Each asserts the main layout is
  absent while a service is pending.
- **Interrupted-sync request counting** in pysaka: a second run after a kill
  re-reads at most one room.
- **Constrained run on the owner's Windows PC:** a throttled line (about
  2 Mbit/s and a lossy one), WebView2 with GPU disabled, CPU and memory
  limited for the process, 1366×768 at 125 % and 150 %. Recorded: time to
  usable, peak memory, any stall or failure.
- **Measurement** of first-sync duration and disk use on the owner's real
  archive, per number of members, to supply the figures for Part 1 copy.
- **Real low-end hardware** cannot be reproduced here. It is covered by
  friends' installs plus the new diagnostics; a short tester checklist is
  written for them.
- Website and README gain requirements (Windows version, Chrome, disk) and a
  first-sync FAQ.

## Constraints

- pysaka stays UI-agnostic; SakaDesk pins the released SDK exactly, and CI
  needs it published before the app PR can pass.
- Single-session token: no logins from WSL; Windows checks reuse the owner's
  signed-in install.
- UI uses the design-system tokens; all strings in five locales; structured
  log lines on every new decision, skip and failure path, without text or
  personal data.
- Tests that pin reviewed behaviour change only with the owner's yes. Known
  ones: `App.entry.rD.test.tsx:59` (cancel leaves the dialog),
  `frontend/e2e/entry-flow.spec.ts`, `website/tests/static.test.ts`.
- Tags v0.5.0–v0.6.2 are taken; the next app release is 0.6.3 or later.

## Owner decisions (settled 2027-01-01: as recommended, except 5)

1. The gate opens when every room's history is read, even if some media files
   failed. (Recommended; the strict reading can lock a user out for days.)
2. The way out when a first sync cannot finish. A room can fail every time
   (its member list, its letters, a save), and a session can be lost for good.
   Recommended: (a) after two complete runs in which the same rooms still
   fail, the gate opens and a standing notice names how many rooms are not
   saved yet and that they are retried on every sync; (b) the failure screen
   offers "sign out of this group", and a signed-out group does not lock.
   Without a rule here the gate can lock someone out for ever.
3. A group added later locks the app for its first sync, or shows the inline
   card as today. (Recommended: lock, for consistency with what was asked.)
4. Edge as a login fallback needs one real login by the owner to verify.
   Without it: Chrome preflight and a download link only.
5. Rename 線上/離線 to 訂閱中/已結束訂閱. **Declined by the owner: these are
   the official terms and are not changed.**
6. Which parts must ship before the announcement. (Recommended: 1–3 plus the
   logging gaps and "Report a problem" on failure states from Part 4.)
7. Resume checkpoint: R1 (keep text-then-media, ETA unchanged) or R2 (room by
   room, ETA becomes an estimate). (Recommended: R1.)
8. The host of the report receiver: a new, separate project on the hosting
   account the website already uses (recommended), or another host. Setting it
   up needs the owner's accounts either way.

## Left to the builder

File and module layout, the exact status endpoint shape, thresholds (N
failures, stall seconds) within the ranges given, the overall-progress
formula, and the split into pull requests.
