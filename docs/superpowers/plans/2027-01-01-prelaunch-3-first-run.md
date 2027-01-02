# Pre-launch 3 of 3 — First-Run Experience Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A signed-in group whose first sync is not complete never shows the main app; every screen on the way there says what will happen and how long it depends on; and every failure on the way offers a next step and "Report a problem".

**Architecture:** One module, `frontend/src/shell/firstSyncGate.ts`, turns the backend's `GET /api/sync/first-status` and the list of signed-in groups into a single decision (`locked`, which groups, folder missing). `App.tsx` renders the main layout only when that decision is open, and one effect starts or adopts the blocking sync for the locked groups; the setup wizard, start-up, a later login, an added group and a re-login after an expired session all go through it, so none of them decides on its own any more. The existing sync dialog gains a "gate" mode with no Cancel and no Done. Copy is added in all five locales.

**Tech Stack:** React + TypeScript, zustand, i18next, Vitest + MSW (unit), Playwright (e2e against the real backend with route interception), the design-system primitives in `frontend/src/design/`.

**Spec:** `docs/superpowers/specs/2027-01-01-prelaunch-ux-readiness-design.md` (Parts 1 and 2, and the failure-state entry points of Part 4). Consumes the endpoints of plan 2 (`2027-01-01-prelaunch-2-sync-engine.md`): `GET /api/sync/first-status`, `GET /api/settings/free-space`, `GET /api/auth/browser`, login failure codes, `POST /api/app/quit`, the `resuming` phase and the `resumed` progress key, and the new client-log events.

## Global Constraints

- Repo: `SakaDesk`, branch `feat/prelaunch-ux-readiness`. Frontend commands run in `frontend/`: `npm run test:run -- <file>`, `npm run lint`, `npx tsc --noEmit`, `npm run build`, `npx playwright test <spec>`.
- Implementer agents edit files only. **The controller runs the tests and makes the commits**, through `uv run git commit`.
- Read `docs/design/DESIGN_SYSTEM.md` before touching UI. Entry screens and app-level dialogs are brand scope (`Modal scope="brand"`, `BrandScope`, `brandScopeStyle()`). Use the primitives (`Modal`, `Button`, `ProgressBar`, `StatusBlock`, `EmptyState`) and the `*-accent-*` / `*-expressive-*` / `semantic-*` utilities. No hex / `rgb()` / `hsl()` literals, no arbitrary radius / shadow / text / spacing values, no new `*-group-*` utilities. `src/design/guard.test.ts` must pass without raising a baseline.
- No hard-coded user-facing strings. Every new key exists in `en`, `ja`, `zh-TW`, `zh-CN`, `yue` (`src/i18n/keyParity.test.ts`). Copy is soft and indirect in every locale, states no duration and no size that nobody measured, and does not read machine-written. **線上 / 離線 and other terms taken from the official apps are not renamed.**
- A new client-log event or field needs both sides: `ClientLogEvent` / `ClientLogFieldKey` in `src/utils/clientLog.ts` and the backend list (plan 2, Task 13). A new dialog needs its id in `DialogLogId` (`src/design/dialog/dialogLog.ts`).
- One implementation per behaviour: the gate decision lives only in `firstSyncGate.ts`; what happens after a successful login lives in one handler.
- Commit subjects: Conventional Commits, ≤ 72 characters, no trailing period. User-visible changes add a `CHANGELOG.md` entry under `[Unreleased]`, written for end users.
- Pinned tests that this plan changes, all covered by the spec the owner approved on 2027-01-01 ("no skip and no Cancel-into-lobby"; `/api/settings/fresh` stops deciding): `src/shell/App.entry.rD.test.tsx:59-137`, `src/shell/hooks/useSync.test.ts:668`, `:970` and `:1129`, `src/shell/components/entryFlow.test.tsx:206`, `e2e/entry-flow.spec.ts`, `e2e/fixtures/entry.ts:143`. Any other test that pins old behaviour: stop and report.
- Only the handle `xebjhm` may appear in anything public. No logins from WSL: Windows checks reuse the owner's signed-in install.
- Filesystem safety on this machine: never run a recursive search from `/` or under `/mnt/<drive>`.

## Amendments after plan 2 (binding; they replace the task text where they differ)

The backend of plan 2 is on this branch. What it really provides:

- **`GET /api/sync/first-status`** → `{configured, folder_missing, services: {id: {status, left_out_rooms}}}`. `services` lists every known service (never-connected ones read `pending`; everything reads `pending` when not configured), so the gate intersects with the signed-in ones. `left_out_rooms` is meaningful only for `complete`. A run can end `state: complete` (with `left_out`) while the status stays `pending`: rooms that failed on the network or a rate limit do not count, and a run in which no room was read counts only when 10 minutes lie between such runs, three of them being needed. So: **after every run end the gate asks the status again; if a gated group is still `pending` the sync screen shows its failure state with Retry (and the other gate actions); it never restarts by itself in a loop.** The one automatic start is the first one after the gate locks (start-up, a sign-in, a refresh that newly lists the group).
- **`unknown` during a session.** The status can answer `unknown` for one poll. At boot `unknown` does not lock (Review Focus 2). Once the gate is `locked` in this session, a later `unknown` or a failed request keeps the previous decision; it opens only on a `complete` answer or when the group is no longer signed in.
- **Progress.** New phase `resuming` (`phase_number` 1, like scanning and discovering; label key `sync.phaseResuming`; unit: files) and the key `resumed` (files already on disk when the phase started; part of `completed`, never added to it; 0 in every other phase). `failed` stays 0 in that phase by design, so a full bar is never worded as "all earlier files finished". `SyncProgressPanel`'s phase order list and unit-label helper need the new phase; the media notice must not depend on `phase_number === 3` alone.
- **Error codes** on a failed run: `storage` (drive full), `network`, `rate_limited`, `server_error`, `sync_failed`, `session_expired`, `refresh_failed`, and the new `folder_missing` (also answered as 409 `{code: "folder_missing"}` by `POST /api/sync/start` and `/start-all`; Verify reports it only through progress). Each needs words.
- **Login.** `GET /api/auth/browser` → `{chrome: true | false | null}`. A failed login answers 401 with `code`: `login_closed | login_timeout | login_offline | login_failed`. Chrome missing at login time and a cancelled login keep their existing answers (503 / 409 with the reason in `detail`): read both shapes.
- **`POST /api/app/quit`** → 202, or 503 `{code: "quit_unavailable"}` outside the desktop shell (browser dev session, e2e): the e2e fixture mocks it; on 503 the button shows `sync.gate.quitUnavailable` (draft: "Please close SakaDesk from the tray icon." / 「請從系統匣圖示結束 SakaDesk。」).
- **`GET /api/settings/free-space?path=`** → `{path, free_bytes, total_bytes, low}`; figures are null when the drive cannot be read; a path that was not picked answers 400. `low` comes from a threshold nobody measured: Task 4 shows the free figure only and does **not** use `low` (drop `setup.before.lowSpace` and its test).
- **Client-log events** accepted by the backend: `first_sync_gate`, `sync_stall`, `gate_action`, `js_error`, `js_rejection`, `chrome_preflight`, `login_failure`. Field names and allowed values are in `backend/api/client_log.py` (read it; do not guess). Task 8 sends **`script`**, not `source`; `name` is one of the backend's fixed list of error class slugs, anything else `unknown`.
- **Task 2** — `/api/settings/fresh` no longer exists: every use and every mock of it goes.
- **Task 3** — a group whose room keeps failing on the network stays `pending`; the gate's failure state is the way on (Retry, Report, Sign out of this group, Quit), so these four must always be reachable.
- **Task 10, step 3** — the pull request is opened only after the owner says so.

## Review Focus

1. **The app is closed and opened again in the middle of the first sync:** the sync screen comes back, not the lobby, whether or not a sync is running at that moment. Pinned in Tasks 2 and 9.
2. **The status request fails or answers `unknown`** (backend still starting, unreadable file): the gate does not lock on a guess and does not open on a guess either while a request is still out; it shows the boot spinner until the first answer, then treats a failed answer as open and logs it. Pinned in Task 1.
3. **The user skipped every login at setup and signs in a week later from the rail:** that sign-in leads to the full-screen sync, and the tour does not start a second time. Pinned in Task 2.
4. **The session expires during the first sync:** the sign-in dialog appears over the entry backdrop, the lobby never shows through, and after signing in the blocking sync goes on. Pinned in Task 3.
5. **A narrow, scaled window (1366×768 at 150 %):** the sync screen with its "before you start" points, a failure text and four actions still fits or scrolls inside the dialog; no action is cut off. Pinned in Task 9.

---

### Task 1: The gate decision

**Files:**
- Create: `frontend/src/shell/firstSyncGate.ts`, `frontend/src/shell/hooks/useFirstSyncGate.ts`
- Test: `frontend/src/shell/firstSyncGate.test.ts`, `frontend/src/shell/hooks/useFirstSyncGate.test.tsx`

**Interfaces:**
- Produces:

```ts
export type FirstSyncStatus = 'complete' | 'pending' | 'unknown' | 'folder_missing';
export interface FirstStatusResponse {
    configured: boolean;
    folder_missing: boolean;
    services: Record<string, { status: FirstSyncStatus; left_out_rooms: number }>;
}
export interface GateDecision {
    state: 'checking' | 'open' | 'locked' | 'folder_missing';
    services: string[];                       // locked groups, in connectedServices order
    leftOutRooms: Record<string, number>;     // groups opened with rooms still owed (> 0 only)
}
export function decideGate(input: {
    status: FirstStatusResponse | null;       // null = no answer yet
    failed: boolean;                          // the last request failed
    connectedServices: string[];
    isConfigured: boolean;
}): GateDecision;

export function useFirstSyncGate(opts: {
    authCheckComplete: boolean;
    isConfigured: boolean | null;
    connectedServices: string[];
}): GateDecision & { refresh: () => Promise<void> };
```

- `decideGate`: not configured → `open` (the setup wizard is showing). `status === null && !failed` → `checking`. `failed` → `open`. `status.folder_missing` → `folder_missing`. Otherwise `locked` with every connected service whose status is `pending`; none → `open`. `unknown` never locks.
- The hook fetches `/api/sync/first-status` through `pollJson` when `authCheckComplete` turns true, and again whenever `connectedServices` or `isConfigured` changes. It is called before `useSync` in `App.tsx` (which needs its `services`), so it does not take `syncVersion`; `App.tsx` calls `refresh()` in an effect on `syncVersion` (Task 2) so the gate is asked again when a sync ends. It logs every change of `state` once: `clientLog('first_sync_gate', { state, services: n })`, and a failed request with `reason: 'status_failed'`.

- [ ] **Step 1: Write the failing tests:**

```ts
it('locks on a connected group that is pending', () => {
    expect(decideGate({ status: s({ a: 'pending', b: 'complete' }), failed: false,
        connectedServices: ['a', 'b'], isConfigured: true }))
        .toMatchObject({ state: 'locked', services: ['a'] });
});
it('does not lock for a pending group that is not signed in', ...);      // connected [] -> open
it('does not lock on unknown', ...);
it('is checking until the first answer and open when the request failed', ...);
it('reports a missing folder before anything else', ...);
it('is open while the app is not configured', ...);
it('lists rooms still owed for groups that were let in', ...);           // left_out_rooms: 2 -> {a: 2}
// hook
it('asks again on refresh() and when a group signs in', ...);            // MSW counts requests
it('logs each state change once', ...);
```

- [ ] **Step 2: Run** `npm run test:run -- src/shell/firstSyncGate.test.ts src/shell/hooks/useFirstSyncGate.test.tsx` — expected: FAIL (modules missing).
- [ ] **Step 3: Implement.** Add `first_sync_gate` and its field keys to `src/utils/clientLog.ts`.
- [ ] **Step 4: Run** the same command — expected: PASS.
- [ ] **Step 5: Commit** — `feat(shell): decide the first-sync gate in one place`

### Task 2: The app goes through the gate

**Files:**
- Modify: `frontend/src/shell/App.tsx` (453, 492-506, 543-548, 563-594, 599-622, 693-726, 737-759), `frontend/src/shell/hooks/useSync.ts` (start-up effect 1212-1244)
- Modify tests: `src/shell/hooks/useSync.test.ts` (:1129 and the start-up group 120-159, 842), `src/shell/App.setupSync.test.tsx`, `src/shell/App.loginPrompt.test.tsx`, `src/shell/App.addedService.test.tsx`, `src/shell/App.tour.test.tsx`
- Test: `frontend/src/shell/App.gate.test.tsx` (new; MSW handlers and the `Layout` stub as in `App.entry.rD.test.tsx`)

**Interfaces:**
- Consumes: `useFirstSyncGate` (Task 1); from `useSync`: `startSequentialSync`, `startSync`, `syncVersion`, `showSyncModal`.
- **Render rule.** `gate.state === 'checking'` shows the boot spinner (the block at 515-524). The main layout, `SkipLink`, `UsageInvite` and `TourInvite` render only when `!isOnboarding && gate.state === 'open' && !showSyncModal`. `EntryBackdrop` shows when `isOnboarding || showSyncModal || gate.state === 'locked' || gate.state === 'folder_missing'`.
- **One starter.** A single effect: when `gate.state === 'locked'` and not onboarding, call `startSequentialSync(gate.services)`. That function already joins a running sequence and skips groups that are starting, so calling it again is safe; the effect runs when `gate.services` changes and after a re-login.
- **`useSync` start-up effect** no longer calls `/api/settings/fresh`. It receives `gatedServices: string[]` in `UseSyncOptions` and leaves those groups to the gate; every other new group starts through `startAllInBackground` as today. While the gate is `checking` it waits.
- **One login handler** in `App.tsx`: `const handleLoginSuccess = async (service: string) => { await checkAuth(); await gate.refresh(); … }`. After the refresh, a group that is `pending` is left to the gate effect; any other group gets `startSync(false, service)`. It replaces the bodies at 701-706 (re-login) and 718-722 (added group; `addInitialSyncService` is called only when the group is not gated) and is what the carousel's `onSuccess` calls before `advanceLoginCarousel()`.
- **Setup.** `handleSetupComplete` saves `{ output_dir, blogs_full_backup }` in one `saveSettings` call (the choice is stored when it is made), closes the wizard and calls `gate.refresh()`. It no longer calls `startSequentialSync` itself.
- **After the gate opens** (transition `locked` → `open` within this session): for each group that was locked, `setActiveFeature(service, 'messages')`; and `if (setupCompleted) setShowFirstSyncToast(true)` replaces the `celebrateFirstSync(outcome)` call. The tour's `idle` and `interrupted` inputs use `gate.state !== 'open'` next to `showSyncModal`. A gate for a group added later does not set `setupCompleted`, so the tour is not marked pending again.
- `App.tsx` calls `gate.refresh()` whenever `syncVersion` changes.
- No group signed in: no lock, as today. The logins still waiting in the setup carousel are not stored across a restart: after one, the signed-out empty state of Task 7 offers the sign-in instead. *(Plan call: replaces the spec's "pending logins are persisted".)*

- [ ] **Step 1: Write the failing tests** in `App.gate.test.tsx`:

```tsx
it('shows the sync screen and no layout when a connected group is pending at start-up', async () => {
    // auth: hinatazaka46 connected; settings configured; first-status: pending; queue: nothing running
    expect(await screen.findByRole('dialog', { name: /sync|Phase|Starting/i })).toBeInTheDocument();
    expect(screen.queryByTestId('layout')).not.toBeInTheDocument();
    expect(startAll).toEqual([{ services: ['hinatazaka46'], blocking: true }]);
});
it('asks /api/settings/fresh for nothing', ...);                       // handler that fails the test if hit
it('a group that is complete syncs in the background and the layout shows', ...);
it('a later sign-in from the login prompt leads to the blocking sync, not a background start', async () => {
    // start: no group connected (layout visible). Sign in -> first-status pending
    expect(starts).toEqual([]);                                        // no POST /api/sync/start
    expect(startAll).toEqual([{ services: ['hinatazaka46'], blocking: true }]);
    expect(screen.queryByTestId('layout')).not.toBeInTheDocument();
});
it('an added group locks for its first sync and starts no tour', ...);
it('opens on Messages and shows the toast after a first setup', ...);  // activeFeature === 'messages'
it('setup stores the folder and the blog choice in one save before the sync ends', ...);
it('a failed status request shows the layout and logs it', ...);
```

- [ ] **Step 2: Run** `npm run test:run -- src/shell/App.gate.test.tsx` — expected: FAIL.
- [ ] **Step 3: Implement.** Update the listed existing tests to the new rule: in `useSync.test.ts` the test at :1129 becomes "groups handed to the gate are not started by the start-up effect"; tests that mocked `/api/settings/fresh` drop that mock; `App.setupSync.test.tsx` still asserts exactly one blocking start-all after an accepted setup.
- [ ] **Step 4: Run** `npm run test:run -- src/shell` — expected: PASS.
- [ ] **Step 5: Commit** — `feat(shell): hold every first sync on the sync screen`

### Task 3: The sync screen in gate mode

**Files:**
- Modify: `frontend/src/shell/components/SyncModal.tsx` (props 15-24, footer 117-130), `frontend/src/shell/hooks/useSync.ts` (`cancelSync` 851-889 untouched; session-error close at 665 and 1001-1003), `frontend/src/shell/App.tsx` (608, 693-709)
- Modify tests: `src/shell/App.entry.rD.test.tsx` (59-137), `src/shell/hooks/useSync.test.ts` (:668, :970), `src/shell/components/entryFlow.test.tsx` (196-217), `src/shell/components/SyncModal.test.tsx`
- Locale files: all five.

**Interfaces:**
- `SyncModalProps` gains:

```ts
gate?: {
    onReport: () => void;          // opens ReportIssueModal
    onSignIn?: () => void;         // present when the failure is session_expired / refresh_failed
    onSignOut: () => void;         // POST /api/auth/logout?service=<current>, then checkAuth()
    onQuit: () => void;            // POST /api/app/quit
};
```

- In gate mode the footer is: while running — no button (the body says the window can be closed; see Task 4). On failure — `Retry` (primary, when `canRetry`), `Sign in again` (primary, instead of Retry, for the two session codes), `Report a problem`, and a quiet row with `Sign out of this group` and `Quit`. No `Done`, no `Cancel`. Outside gate mode (Sync now, Verify & Fix, deep re-sync) the dialog is unchanged.
- `App.tsx` passes `gate` when `gate.state === 'locked'`. `onClose` is not passed in gate mode. `onSignOut` confirms first with the existing confirm dialog primitive (`sync.gate.signOutConfirm`): the group's saved messages stay; its sync is not complete.
- **Session expiry in gate mode:** `useSync` keeps closing the sync dialog and setting `sessionExpiredService`; `App.tsx` renders that login dialog also when `gate.state === 'locked'` (today it needs `!isOnboarding` and shows over the layout; now the backdrop is behind it). Its `onClose` in gate mode returns to the sync screen's failure state with `Sign in again`, not to the lobby. Its `onSuccess` is `handleLoginSuccess` (Task 2), after which the gate effect starts the blocking sync again.
- New keys (draft copy; `ja`, `zh-CN`, `yue` are written to match in tone):

| Key | en | zh-TW |
|---|---|---|
| `sync.gate.report` | Report a problem | 回報問題 |
| `sync.gate.signIn` | Sign in again | 重新登入 |
| `sync.gate.signOut` | Sign out of this group | 登出這個團體 |
| `sync.gate.signOutConfirm` | What has been saved so far stays on this PC. You can sign in again any time and the sync picks up from there. | 目前已經存下來的內容會留在這台電腦。之後隨時可以再登入，同步會從這裡接著進行。 |
| `sync.gate.quit` | Quit SakaDesk | 結束 SakaDesk |
| `sync.gate.quitHint` | The sync picks up where it stopped the next time you open the app. | 下次開啟時，同步會從停下來的地方接著進行。 |

- Every action logs `clientLog('gate_action', { action })`.

- [ ] **Step 1: Write the failing tests:**

```tsx
it('gate mode offers neither Cancel nor Done while running', ...);
it('a failure in gate mode offers Retry, Report, Sign out and Quit', ...);
it('an expired session offers Sign in again and no Retry', ...);
it('Report opens the report dialog over the sync screen', ...);          // App-level test
it('Sign out asks first, then logs out and the gate opens', ...);        // first-status: no connected group
it('Quit posts /api/app/quit', ...);
it('an expired session during the first sync shows the login dialog and never the layout', ...);
it('outside gate mode the dialog still has Cancel and Done', ...);       // Sync now path
```

`App.entry.rD.test.tsx:59-137` is rewritten as `describe('the first-launch sync cannot be left (gate)')`: after Start there is no Cancel button, the saves hold `{ output_dir, blogs_full_backup: true }` in one request, `startAll` equals one blocking call, `cancels` equals `[]`.

- [ ] **Step 2: Run** `npm run test:run -- src/shell` — expected: new tests FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm run test:run -- src/shell src/i18n` — expected: PASS.
- [ ] **Step 5: Commit** — `feat(shell): replace Cancel on the first sync with ways forward`

### Task 4: Say what to expect

**Files:**
- Modify: `frontend/src/pages/LandingPage.tsx`, `frontend/src/shell/components/LoginModal.tsx`, `frontend/src/shell/components/SetupWizard.tsx`, `frontend/src/core/common/SyncProgressPanel.tsx` (media warning 108-118), `frontend/src/features/messages/MessagesFeature.tsx` (`SyncProgress` type 84-115: add `resumed?: number`), `frontend/src/shell/hooks/useSync.ts` (`SyncProgressResponse` 162-188)
- Create: `frontend/src/shell/components/BeforeYouStart.tsx`, `frontend/src/utils/formatBytes.ts` (if no byte formatter exists; search `src/utils` first and reuse)
- Locale files: all five. Modify tests: `src/shell/components/entryFlow.test.tsx`, `src/i18n/rD.test.ts` / `loadingUx.test.ts` where they pin changed wording.
- Test: `frontend/src/shell/components/BeforeYouStart.test.tsx`, `src/shell/components/syncScreens.test.tsx` (extend)

**Interfaces:**
- `BeforeYouStart({ folder, variant }: { folder: string | null; variant: 'setup' | 'sync' })` — a quiet list of points built from tokens (no new notice primitive). `variant="setup"` shows all points and the free-space line for `folder` (fetches `GET /api/settings/free-space?path=`; shows nothing for that line while loading or when `free_bytes` is null; shows `setup.before.lowSpace` when `low`). `variant="sync"` shows the short form without the fetch. It never states a duration or a required size.
- `SetupWizard` renders it under the folder field; `SyncProgressPanel` renders the `sync` variant in gate mode (prop `showExpectations?: boolean`).
- The media-phase warning text changes meaning: closing the window is fine; quitting or shutting down interrupts (and now continues later).
- `SyncProgressPanel` shows one overall line above the phase bar: `sync.overallStep` with the phase number of 3 (`resuming` counts as step 1), and on a run with `resumed > 0` the line `sync.resumedSaved`. The `resuming` phase gets the label `sync.phaseResuming`.
- Draft copy (`ja`, `zh-CN`, `yue` to match; the two jargon words in this flow, 中繼資料 and 工作階段, are replaced in zh-TW/zh-CN/yue by 訊息內容 and 登入狀態 where they appear in `sync.*`, `login.*`, `setup.*`):

| Key | en | zh-TW |
|---|---|---|
| `landing.nextSteps` | Next: sign in, choose a folder, then the first sync. | 接下來會請你登入、選擇資料夾，然後進行第一次同步。 |
| `landing.needs` | Messages need your own subscription and Google Chrome on this PC. | 訊息需要你自己的訂閱，以及這台電腦上的 Google Chrome。 |
| `login.step` | Step {{current}} of {{total}} | 第 {{current}} / {{total}} 步 |
| `login.chromeOpens` | A Google Chrome window opens for signing in and closes by itself when it is done. | 登入時會開啟一個 Google Chrome 視窗，完成後會自己關閉。 |
| `setup.before.title` | Before you start | 開始之前 |
| `setup.before.takesTime` | The first sync takes a while. | 第一次同步需要一些時間。 |
| `setup.before.depends` | It takes longer with more subscribed members, longer subscriptions, the full blog backup, or a slow connection. | 訂閱的成員越多、訂閱得越久、開啟完整 Blog 備份，或是網路較慢時，都會需要更久。 |
| `setup.before.background` | You can close the window meanwhile; SakaDesk keeps going from the tray. | 同步期間可以先關閉視窗，SakaDesk 會在系統匣繼續進行。 |
| `setup.before.resumes` | If it stops half-way, it picks up from there next time. | 如果中途停下來，下次會從那裡接著進行。 |
| `setup.before.space` | Photos, videos and voice take up space. Free on this drive: {{free}} | 照片、影片和語音會占用空間。這個磁碟目前可用：{{free}} |
| `setup.before.lowSpace` | This drive has little room left. You may want to choose another folder. | 這個磁碟的剩餘空間不多，或許可以考慮換一個資料夾。 |
| `setup.downloadBlogsHint` | Saves every blog post to this PC so they can be searched in full. It needs more time and more space. | 把所有 Blog 文章存到這台電腦，就能全文搜尋。會需要比較多的時間和空間。 |
| `sync.downloadingMedia` | Saving photos, videos and voice. You can close the window; please don't quit SakaDesk or shut down the PC until it is done. | 正在儲存照片、影片和語音。可以關閉視窗，但在完成之前請先不要結束 SakaDesk 或關機。 |
| `sync.overallStep` | Step {{number}} of 3 | 第 {{number}} / 3 步 |
| `sync.textPhaseNote` | Reading messages. The time left can be shown once this step is done. | 正在讀取訊息。這一步完成後，就能顯示大約還需要多久。 |
| `sync.resumedSaved` | Continuing from last time: {{count}} files were already saved. | 從上次接著進行：已經存好 {{count}} 個檔案。 |
| `sync.phaseResuming` | Finishing earlier downloads | 接續上次的下載 |

`setup.downloadBlogsHint` loses its "5–15 GB" figure: nobody has measured it for this release (spec, anti-goals).

- [ ] **Step 1: Write the failing tests:** `BeforeYouStart` shows the five points; shows the free figure formatted (`free_bytes: 53687091200` → contains `50`); hides the space line on `null`; shows the low-space line when `low`; the `sync` variant makes no request. `syncScreens.test.tsx`: the media phase text no longer says not to close; a progress with `resumed: 60` shows the resumed line with 60; phase 2 shows `sync.textPhaseNote`; `phase: 'resuming'` shows its label and "Step 1 of 3". A wording test asserts that no `setup.*` or `sync.*` value in any locale matches `/\d+\s*(GB|分鐘|minutes|時間|hours)/`.
- [ ] **Step 2: Run** — expected: FAIL. **Step 3: Implement.**
- [ ] **Step 4: Run** `npm run test:run -- src/shell src/core/common src/i18n src/design` — expected: PASS (including `keyParity` and `guard`).
- [ ] **Step 5: Commit** — `feat(entry): say what the first sync needs before it starts`

### Task 5: A quiet hint when nothing moves

**Files:**
- Create: `frontend/src/shell/hooks/useSyncStall.ts`; Modify: `frontend/src/core/common/SyncProgressPanel.tsx`; locale files
- Test: `frontend/src/shell/hooks/useSyncStall.test.ts`

**Interfaces:**
- `useSyncStall(progress: SyncProgress, seconds = 60): boolean` — true when `state === 'running'` and none of `phase`, `completed`, `detail`, `detail_code` changed for `seconds`. It resets on any change and is false in every other state. On turning true it logs once per stall: `clientLog('sync_stall', { phase, seconds })`.
- `SyncProgressPanel` shows `sync.stallHint` below the bar while it is true (`aria-live="polite"`).

| Key | en | zh-TW |
|---|---|---|
| `sync.stallHint` | It has been quiet for a moment. The connection may be slow; it will carry on by itself. If it stays like this, you can report it. | 有一陣子沒有進展了，可能是網路比較慢，會自己繼續進行。如果一直沒有變化，可以回報給我們。 |

- [ ] **Step 1: Write the failing tests** with fake timers: true after 60 s without change; false again when `completed` moves; never true while `queued`, `complete` or `error`; one log line per stall.
- [ ] **Step 2: Run** — expected: FAIL. **Step 3: Implement. Step 4: Run** — expected: PASS.
- [ ] **Step 5: Commit** — `feat(sync): hint when the sync has been quiet for a minute`

### Task 6: Login says what it needs and why it failed

**Files:**
- Modify: `frontend/src/shell/components/LoginModal.tsx` (`LoginFailure` :62, login call :229, failure handling 242-248, error lines 422-427), `frontend/src/shell/components/SetupWizard.tsx` (folder error :95), `frontend/src/shell/App.tsx` (pass `onReport`)
- Locale files. Modify tests: `src/shell/components/entryFlow.test.tsx` (119-187)
- Test: `frontend/src/shell/components/LoginModal.failures.test.tsx` (new)

**Interfaces:**
- `LoginFailure = 'failed' | 'chrome_not_found' | 'closed' | 'timeout' | 'offline'`, read from the `code` of the 401 answer (`login_closed`, `login_timeout`, `login_offline`; anything else → `failed`).
- On open, the dialog asks `GET /api/auth/browser`. `chrome === false`: the Chrome notice with a link to `https://www.google.com/chrome/` (through the existing external-link helper that logs `external_link`) is shown **before** the user presses Connect, and Connect stays enabled (the check can be wrong). `true` or `null`: nothing extra. Logs `clientLog('chrome_preflight', { result })`.
- `LoginModalProps` and `SetupWizardProps` gain `onReport?: () => void`. A failure line in the login dialog, and a folder error in the setup wizard, is followed by a `Report a problem` button (`variant="ghost"`) when the prop is given. `App.tsx` passes `() => setShowReportModal(true)` at every use.
- Every shown failure logs `clientLog('login_failure', { reason })`.

| Key | en | zh-TW |
|---|---|---|
| `login.failedClosed` | The sign-in window was closed before it finished. You can try again whenever you like. | 登入視窗在完成之前就關閉了。想再試的時候隨時可以重來。 |
| `login.failedTimeout` | The sign-in took a little too long and was closed. Please try once more. | 登入花的時間有點久，視窗已經關閉。請再試一次。 |
| `login.failedOffline` | The sign-in page could not be reached. Please check the connection and try again. | 連不上登入頁面，請確認網路後再試一次。 |
| `login.getChrome` | Get Google Chrome | 取得 Google Chrome |

- [ ] **Step 1: Write the failing tests:** one per failure code → its text; unknown code → `login.loginFailed`; Chrome missing shows the notice and the link before any click, with Connect enabled; `chrome: null` shows nothing; Report button calls `onReport`; the setup wizard's folder error shows Report.
- [ ] **Step 2: Run** — expected: FAIL. **Step 3: Implement. Step 4: Run** `npm run test:run -- src/shell/components src/i18n` — expected: PASS.
- [ ] **Step 5: Commit** — `feat(login): check for Chrome first and name each failure`

### Task 7: Messages says why it is empty, and the missing-folder screen

**Files:**
- Modify: `frontend/src/features/messages/components/MemberList.tsx` (497-500), `frontend/src/shell/App.tsx`
- Create: `frontend/src/shell/components/FolderMissingScreen.tsx`
- Locale files.
- Test: `frontend/src/features/messages/components/MemberList.empty.test.tsx`, `frontend/src/shell/components/FolderMissingScreen.test.tsx`

**Interfaces:**
- `MemberList` replaces the bare "找不到對話" `<div>` with `EmptyState`, choosing by state (props or store values it already has access to; add `emptyReason?: 'signed_out' | 'syncing' | 'no_subscription'` to its props if needed, computed in its parent from `isServiceConnected`, `selectIsSyncing`):
  - not signed in → `memberList.emptySignedOut` + action `login.connectAccount` (opens the login prompt for the group);
  - a sync is running → `memberList.emptySyncing`;
  - signed in, nothing running → `memberList.emptyNoSubscription` + action `sync.syncNow`.
- When `gate.leftOutRooms[service] > 0`, a one-line notice at the top of the list: `memberList.roomsOwed` (plural forms per locale).
- `FolderMissingScreen({ folder, onRetry, onChangeFolder, onReport })` — brand-scope dialog over `EntryBackdrop`, shown by `App.tsx` when `gate.state === 'folder_missing'`. `Retry` calls `gate.refresh()`; `Change folder` runs the existing folder picker and `saveSettings({ output_dir })`, then `gate.refresh()`. `DialogLogId` gains `'folder_missing'`.

| Key | en | zh-TW |
|---|---|---|
| `memberList.emptySignedOut` | Sign in to see the messages of the members you subscribe to. | 登入後，就能看到你訂閱的成員的訊息。 |
| `memberList.emptySyncing` | Your messages are being saved. They will appear here shortly. | 訊息正在儲存中，稍後就會出現在這裡。 |
| `memberList.emptyNoSubscription` | No messages were found for this account. If you have just subscribed, try syncing again in a moment. | 這個帳號目前沒有找到訊息。如果剛訂閱不久，請稍後再同步一次。 |
| `memberList.roomsOwed_one` / `_other` | {{count}} conversation is not saved yet. It is tried again at every sync. | 還有 {{count}} 個對話沒有存到，每次同步都會再試一次。 |
| `folderMissing.title` | The save folder can't be found | 找不到儲存資料夾 |
| `folderMissing.body` | {{folder}} is not available right now. If it is on an external drive, connect it and try again. Nothing has been deleted. | 目前無法使用 {{folder}}。如果它在外接硬碟上，請接上後再試一次。資料沒有被刪除。 |
| `folderMissing.change` | Choose another folder | 改用其他資料夾 |
| `folderMissing.changeHint` | What is already saved stays in the old folder; a new folder starts from the beginning. | 已經存下來的內容會留在原本的資料夾；換到新資料夾會從頭開始。 |

- [ ] **Step 1: Write the failing tests:** each empty reason → its text and action; `memberList.noConversations` no longer rendered for these states; the owed notice shows with the count; the folder screen shows the folder name and the three actions; Retry asks the status again; the layout is absent while it shows (`App.gate.test.tsx`).
- [ ] **Step 2: Run** — expected: FAIL. **Step 3: Implement. Step 4: Run** `npm run test:run -- src/features/messages src/shell src/i18n src/design` — expected: PASS.
- [ ] **Step 5: Commit** — `feat(messages): say why the list is empty and what to do`

### Task 8: Uncaught errors in the page leave a trace

**Files:**
- Create: `frontend/src/core/diagnostics/globalErrors.ts`; Modify: `frontend/src/shell/main.tsx`, `frontend/src/utils/clientLog.ts`
- Test: `frontend/src/core/diagnostics/globalErrors.test.ts`

**Interfaces:**
- `installGlobalErrorLog(): void`, called once in `main.tsx` next to the CSP listener. `window` `error` → `clientLog('js_error', { name, script, line, col })`; `unhandledrejection` → `clientLog('js_rejection', { name, script, line, col })`. `name` is the error's constructor name, lower-cased and cut to `[a-z0-9_]{1,40}` (`unknown` when absent). `script` is the script file's base name without its extension, slugged the same way (taken from `event.filename`, or from the first stack line of a rejection). **No message text and no stack is sent.** At most 10 events per minute; further ones are dropped.

- [ ] **Step 1: Write the failing tests:** an `ErrorEvent` with `TypeError` from `/assets/index-abc123.js:10:5` logs `{ name: 'typeerror', script: 'index_abc123', line: 10, col: 5 }`; a rejection with a non-Error reason logs `name: 'unknown'`; the payload never holds the message; the eleventh event within a minute is dropped.
- [ ] **Step 2: Run** — expected: FAIL. **Step 3: Implement. Step 4: Run** — expected: PASS.
- [ ] **Step 5: Commit** — `feat(logging): record uncaught page errors without their text`

### Task 9: First-run matrix end to end

**Files:**
- Modify: `frontend/e2e/fixtures/entry.ts` (drop the `/api/settings/fresh` mock at :143; add mocks and mutable state for `/api/sync/first-status`, `/api/settings/free-space`, `/api/auth/browser`, `/api/app/quit`, `/api/auth/logout`), `frontend/e2e/entry-flow.spec.ts`
- Create: `frontend/e2e/first-run-gate.spec.ts`; Modify: `.github/workflows/build.yml:238` (add the new spec to the e2e job)

**Interfaces:**
- `EntryOptions` gains `firstStatus?: Record<string, FirstSyncStatus>`, `folderMissing?: boolean`, `chrome?: boolean | null`, `freeBytes?: number | null`; `EntryState` gains `firstStatus` (mutable) and the recorded `startAll`, `starts`, `quits`, `logouts`.

Each scenario asserts `page.getByRole('navigation', { name: 'Groups' })` is **not** visible while a signed-in group is pending:

- [ ] **Step 1: Write the scenarios** in `first-run-gate.spec.ts`:
  1. Reload in the middle of the first sync, with a sync running → sync dialog again.
  2. Reload in the middle, with nothing running (the app was quit) → a blocking start-all is sent and the dialog shows.
  3. Every login skipped at setup → layout with the signed-out empty state; then sign in from the rail → sync dialog, no `POST /api/sync/start`.
  4. Two groups, one signed in → locks for that one; after it completes the layout opens on Messages.
  5. Session expires during the first sync (`error_code: session_expired`) → login dialog over the backdrop; sign in → sync dialog again.
  6. Failure `network` → Retry sends a new blocking start; Report opens the report dialog; Sign out (confirmed) opens the layout; Quit posts `/api/app/quit`.
  7. Failure `storage` → the storage text, and no Done button.
  8. Chrome missing → the notice and link are visible before Connect is pressed.
  9. Resumed run (`phase: 'resuming'`, `total: 100`, `completed: 60`, `resumed: 60`) → "60" in the resumed line and "Step 1 of 3".
  10. Folder missing → the folder screen; Retry with the folder back → layout.
  11. Viewport 1366×768 with `deviceScaleFactor: 1.5`, failure state with all actions → each of the four actions is inside the viewport or reachable by scrolling the dialog (`scrollIntoViewIfNeeded`, then `toBeInViewport`).
  12. An established install (`firstStatus: complete`) → layout at once and one non-blocking start-all.
- [ ] **Step 2: Update** `entry-flow.spec.ts`: scenario at :31 ends on `navigation "Groups"` with the Messages feature active; scenario at :88 (added group) now expects the sync dialog instead of the inline view.
- [ ] **Step 3: Run** `npm run build`, then `npx playwright test e2e/first-run-gate.spec.ts e2e/entry-flow.spec.ts e2e/csp.spec.ts e2e/launch-auth.spec.ts` — expected: PASS.
- [ ] **Step 4: Commit** — `test(e2e): cover every way into and out of the first sync`

### Task 10: Whole gate, then the Windows check

- [ ] **Step 1:** In `frontend/`: `npm run lint && npx tsc --noEmit && npm run test:coverage && npm run build` — expected: PASS.
- [ ] **Step 2:** Add `CHANGELOG.md` entries under `[Unreleased]` (Changed: the first sync stays on its own screen until it is done; Added: what to expect before the first sync, a hint when it is slow, clearer sign-in failures, "Report a problem" where things can go wrong; Fixed: an empty Messages list says why). Commit — `docs(changelog): note the first-run changes`.
- [ ] **Step 3: Open the pull request** into `dev` (`## Why`, `## What`, `## Testing`, `## Changelog`); it needs pysaka 0.5.3 on PyPI for CI.
- [ ] **Step 4: Windows verify build** (controller, on the owner's PC, with a copy of the archive at `C:\D\saka-verify` and the owner's existing sign-in; never a new login from WSL). Record each result in the pull request:
  1. Upgrade path: start the build on the existing archive → no lock, log line `first_sync_gate_migration outcome=stamped`.
  2. Fresh path: empty data folder and empty output folder → setup → sync screen; quit from the tray in the text phase; start again → sync screen, finished rooms are not read again (count `get_messages` full reads in `debug.log`).
  3. Quit in the media phase; start again → "Finishing earlier downloads", progress starts above zero. Read `media_url_lifetime` and `owed_media_resumed` in `debug.log` and note the link lifetime: it says whether the saved list or the fallback carried the resume.
  4. Note the duration of each phase and the size of the result per number of members: these are the figures the spec wants before any number is written into the copy.
  5. Slow and lossy line (Windows-side throttle to about 2 Mbit/s), GPU disabled for WebView2, 1366×768 at 125 % and 150 %: time until usable, peak memory, any stall hint, any cut-off text.
- [ ] **Step 5: Edge as a second sign-in browser (owner decision 4) — only with the owner at the keyboard.** Ask the owner to sign in once with a build that passes `channel="msedge"` when Chrome is missing. It works → keep it, add `login.edgeUsed` copy and a test that Chrome-missing plus Edge-present tries Edge. It does not → remove the attempt; the Chrome notice and link from Task 6 stay as the answer. Either way record the result in the spec.
