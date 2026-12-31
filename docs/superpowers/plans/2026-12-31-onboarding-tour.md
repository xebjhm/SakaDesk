# Feature Tour and Key Cards Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A spotlight tour of the main controls that starts once for a new install, can be replayed from Settings and the gear menu, plus a one-time key card in each media viewer.

**Architecture:** A design-system spotlight (`design/tour/`) that dims the window, lights one rectangle and shows a card; it owns pointer and key input while shown and stays off the dialog stack. A shell-level runner (`shell/tour/`) resolves which steps have a visible target, performs and undoes what a step needs (open search, switch to Messages) and records marks as prefs. Key cards are a small component rendered inside `MediaViewerModal`.

**Tech Stack:** React 18, TypeScript, zustand, i18next, Tailwind with the project's design tokens, vitest + Testing Library. Backend: one allow-list edit in `backend/api/client_log.py` (pytest).

**Spec:** `docs/superpowers/specs/2026-12-31-onboarding-tour-design.md`. Read it first; this plan argues from it.

## Global Constraints

- All paths below are relative to `frontend/src/` unless they start with `backend/` or `docs/`.
- No hardcoded user-facing strings. Every new key exists in all five files `i18n/locales/{en,ja,zh-CN,zh-TW,yue}.json` (`i18n/keyParity.test.ts`).
- Copy tone: soft and indirect in every locale, not machine-sounding; zh-TW uses 你, never 您. The plan fixes en and zh-TW text; write ja, zh-CN and yue to match.
- Design system (`docs/design/DESIGN_SYSTEM.md`, `design/guard.test.ts`): tokens and primitives only; no colour literals, no arbitrary radius / shadow / text / spacing, no `z-40` / `z-50`, no named palette classes. Do not raise the guard's ratchet numbers; if a count would rise, stop and report.
- Accent only on the card's primary button. Scrim is the `bg-scrim` token; the ring round the lit area is neutral.
- z-index comes from `constants/zIndex.ts` only.
- Targets are found by `data-tour="<step id>"`, never by label text.
- Breadcrumbs carry ids and codes, never text: events `tour` and `key_card`, using only existing `ClientLogFieldKey`s (`phase`, `target`, `reason`, `kind`, `index`, `outcome`).
- No `print()` in Python; files opened with `encoding="utf-8"`.
- Commits: Conventional Commits per `docs/DOC_FORMATS.md`, run as `uv run git commit` (bare `git commit` fails: pre-commit is not on PATH). The controller, not a task agent, runs the test suites and makes the commits.
- First use of this worktree: `cd frontend && npm ci`; `uv sync` at the repo root.
- Frontend tests: `cd frontend && npx vitest run <path>`. Backend tests: `uv run pytest <path>`.

## Review Focus

1. **Small window or target near an edge**: the card must stay fully inside the viewport and never cover the lit area. Test in Task 3.
2. **Target disappears while its step is showing** (group switched by a sync event, conversation unloaded): the tour moves to the next step that has a target, or finishes; it never shows a card pointing at nothing. Test in Task 4.
3. **Prefs not loaded yet, or the pref write is lost**: nothing starts before prefs are loaded, and the tour starts by itself at most once per launch even when `tour_seen_at` failed to save. Test in Task 5.
4. **Replay asked for while something is open** (Settings itself, a viewer, a menu): everything on the dialog stack is closed first, then the tour starts. Test in Task 5.
5. **A call, login prompt or blocking sync arrives mid-tour**: the tour ends at once, search is closed, the earlier feature is restored and `tour_seen_at` is not written. Test in Task 4.

---

### Task 1: Marks, start decision and log events

**Files:**
- Create: `shell/tour/tourMarks.ts`, `shell/tour/tourMarks.test.ts`
- Modify: `utils/clientLog.ts` (`ClientLogEvent`), `backend/api/client_log.py` (event allow-list), `backend/tests/test_client_log_api.py`

**Interfaces — Produces:**

```ts
export const TOUR_PENDING_PREF = 'tour_pending_at';
export const TOUR_SEEN_PREF = 'tour_seen_at';
export const TOUR_INVITED_PREF = 'tour_invited_at';
export type KeyCardKind = 'photo' | 'video' | 'voice';
export const KEY_CARD_PREFS: Record<KeyCardKind, string>; // 'key_card_photo_at' | 'key_card_video_at' | 'key_card_voice_at'

export type TourStartDecision = 'start' | 'invite' | 'none';
export interface TourStartInput {
    prefsLoaded: boolean; pendingAt: string | null; seenAt: string | null; invitedAt: string | null;
    idle: boolean;               // main layout showing, nothing in the way (Task 5 computes it)
    startedThisLaunch: boolean;  // an automatic start already happened in this launch
}
export function decideTourStart(i: TourStartInput): TourStartDecision;

export function markTourPending(): void;   // sets TOUR_PENDING_PREF if unset
export function markTourSeen(): void;
export function markTourInvited(): void;
export function rearmKeyCards(): void;     // clears the three key-card prefs
export function keyCardSeen(kind: KeyCardKind): boolean;
export function markKeyCardSeen(kind: KeyCardKind): void;
```

- [ ] **Step 1: Write the failing tests** in `shell/tour/tourMarks.test.ts` for `decideTourStart`:

```ts
const base = { prefsLoaded: true, pendingAt: null, seenAt: null, invitedAt: null, idle: true, startedThisLaunch: false };
expect(decideTourStart({ ...base, prefsLoaded: false, pendingAt: 'x' })).toBe('none');
expect(decideTourStart({ ...base, pendingAt: 'x' })).toBe('start');
expect(decideTourStart({ ...base, pendingAt: 'x', idle: false })).toBe('none');
expect(decideTourStart({ ...base, pendingAt: 'x', startedThisLaunch: true })).toBe('none');
expect(decideTourStart({ ...base, pendingAt: 'x', seenAt: 'y' })).toBe('none');
expect(decideTourStart(base)).toBe('invite');
expect(decideTourStart({ ...base, invitedAt: 'z' })).toBe('none');
expect(decideTourStart({ ...base, idle: false })).toBe('none');
```

Plus: `markTourPending()` twice keeps the first value; `rearmKeyCards()` makes `keyCardSeen('photo')` false after `markKeyCardSeen('photo')`. Mock `persisted` the way `shell/firstSyncCelebration` tests do.

- [ ] **Step 2: Run** `npx vitest run src/shell/tour/tourMarks.test.ts` — FAIL (module missing).
- [ ] **Step 3: Implement `tourMarks.ts`** with `persisted.getPref/setPref`, ISO timestamps, following `shell/firstSyncCelebration.ts`. The marks do not join `DERIVED_PREF_KEYS` (they are written only after the prefs were read; `shell/heldChoices.test.ts` pins that set). Add `'tour' | 'key_card'` to `ClientLogEvent`.
- [ ] **Step 4: Backend allow-list.** Add a test in `backend/tests/test_client_log_api.py` that posting event `tour` and event `key_card` is accepted (copy the shape of the `startup_notice` case), run `uv run pytest backend/tests/test_client_log_api.py` — FAIL, add both names where `startup_notice` is listed in `backend/api/client_log.py`, run again — PASS.
- [ ] **Step 5: Run** the vitest file — PASS.
- [ ] **Step 6: Commit** `feat(tour): add tour marks and start decision`.

### Task 2: Anchors and search handle

**Files:**
- Modify: `design/primitives/RailItem.tsx`, `core/layout/FeatureRail.tsx`, `core/layout/ServiceRail.tsx`, `core/common/SettingsMenu.tsx`, `features/messages/components/ConversationMenu.tsx`, `features/messages/components/MemberList.tsx`, `features/messages/components/MessageBubble.tsx` (or its row wrapper), `features/search/SearchModal.tsx`, `features/search/components/SearchFilterBar.tsx`
- Test: extend the existing test file beside each (`RailItem`, `ServiceRail.test.tsx`, `SearchModal` tests)

**Interfaces — Produces:** these attributes in the DOM, and one handle change.

| `data-tour` | Element |
|---|---|
| `groups` | the group list container in `ServiceRail` (the element holding the `[data-service]` buttons) |
| `features` | the `<nav>` in `FeatureRail` |
| `search` | the search button in `ServiceRail` (`onClick={onOpenSearch}`, line ~316) |
| `search_filters` | the root `<div>` of `SearchFilterBar` |
| `chat_menu` | the ⋯ `IconButton` in `ConversationMenu` |
| `favorite` | every message bubble's outer element; the runner picks the last visible one |
| `sync` | the element that already has `data-testid="sync-pill"` |
| `settings` | the gear `IconButton` in `SettingsMenu` |

```ts
// features/search/SearchModal.tsx
export interface SearchModalHandle {
  open: (opts?: { filtersExpanded?: boolean }) => void;
  close: () => void;
  isOpen: boolean;
}
```

`RailItemProps` gains `'data-tour'?: string`, passed to the `<button>`.

- [ ] **Step 1: Write failing tests**: `RailItem` renders `data-tour` when given; `ServiceRail` has exactly one `[data-tour="search"]`, one `[data-tour="groups"]`, one `[data-tour="settings"]`; `open({ filtersExpanded: true })` shows `[data-tour="search_filters"]` at once, and plain `open()` still does not.
- [ ] **Step 2: Run them** — FAIL.
- [ ] **Step 3: Add the attributes and the `open` option.** `open` applies `filtersExpanded` after `resetState()`.
- [ ] **Step 4: Run** the touched test files and `npx vitest run src/design/guard.test.ts` — PASS.
- [ ] **Step 5: Commit** `feat(tour): add tour anchors and search open option`.

### Task 3: Spotlight primitive

**Files:**
- Create: `design/tour/Spotlight.tsx`, `design/tour/useTargetRect.ts`, `design/tour/placeCard.ts`, `design/tour/index.ts`, tests beside each
- Modify: `constants/zIndex.ts` (add `TOUR: 1050` and one line in its comment: above menus and dialogs, below toasts), `docs/design/DESIGN_SYSTEM.md` (short "Tour spotlight" entry)

**Interfaces — Produces:**

```ts
export interface Rect { top: number; left: number; width: number; height: number }
export function useTargetRect(el: HTMLElement | null): Rect | null; // follows resize, scroll (capture) and ResizeObserver
export type CardSide = 'right' | 'left' | 'bottom' | 'top' | 'center';
export function placeCard(target: Rect | null, card: { width: number; height: number }, viewport: { width: number; height: number }, gap?: number): { side: CardSide; top: number; left: number };

export interface SpotlightProps {
    target: HTMLElement | null;      // null = no lit area, card centred
    title: string; body: string;
    stepLabel: string;               // already translated, e.g. "3 / 8"
    nextLabel: string; backLabel: string | null; skipLabel: string; // backLabel null hides Back
    onNext: () => void; onBack: () => void; onSkip: () => void;
}
export const Spotlight: React.FC<SpotlightProps>;
```

Behaviour the tests pin:
- Portaled to `document.body`, `style.zIndex = Z_INDEX.TOUR`, wrapped in `BrandScope`.
- A full-window layer takes every pointer event; four `bg-scrim` panels surround the lit rectangle (padding 6 px, clamped to the viewport); a neutral ring sits on it. With `target === null` one panel covers the window.
- The card is `role="dialog"`, `aria-modal="true"`, labelled by its title, described by its body; focus goes to the Next button on mount and on every step change; Tab and Shift+Tab cycle inside the card.
- A `window` keydown listener in the capture phase calls `stopPropagation()` and `preventDefault()` on every key except Tab, then: Enter / ArrowRight → `onNext`, ArrowLeft → `onBack` (when Back is shown), Escape → `onSkip`. A capture-phase `wheel` listener (non-passive) swallows wheel events with `ctrlKey`.
- `useReducedMotion()` true: no transition classes on panels or card. Forced colours: the ring uses a system-colour outline (follow the forced-colours rules in `index.css`).
- `placeCard`: prefers right, then left, bottom, top; result is always fully inside the viewport with 12 px margin and never overlaps the target; `target === null` gives `center`.

- [ ] **Step 1: Write failing tests** `placeCard.test.ts`:

```ts
const vp = { width: 1000, height: 700 }, card = { width: 320, height: 160 };
expect(placeCard({ top: 300, left: 10, width: 48, height: 48 }, card, vp).side).toBe('right');
expect(placeCard({ top: 300, left: 940, width: 48, height: 48 }, card, vp).side).toBe('left');
expect(placeCard(null, card, vp)).toEqual({ side: 'center', top: 270, left: 340 });
// Review Focus 1: window barely larger than the card
const small = placeCard({ top: 0, left: 0, width: 48, height: 400 }, card, { width: 400, height: 420 });
expect(small.left).toBeGreaterThanOrEqual(12); expect(small.left + 320).toBeLessThanOrEqual(388);
expect(small.top).toBeGreaterThanOrEqual(12);  expect(small.top + 160).toBeLessThanOrEqual(408);
```

and `Spotlight.test.tsx`: focus lands on Next; Tab from the last control returns to the first; Enter, ArrowRight, ArrowLeft, Escape call the right handler; a `keydown` for `k` with `ctrlKey` does not reach a `document` listener registered by the test; Back is absent when `backLabel` is null; with reduced motion mocked no element has a `transition` class.

- [ ] **Step 2: Run** `npx vitest run src/design/tour` — FAIL.
- [ ] **Step 3: Implement** the three files and the z-index entry.
- [ ] **Step 4: Run** `npx vitest run src/design/tour src/design/guard.test.ts` — PASS.
- [ ] **Step 5: Commit** `feat(design): add tour spotlight primitive`.

### Task 4: Steps and runner

**Files:**
- Create: `shell/tour/steps.ts`, `shell/tour/useTour.ts`, `shell/tour/Tour.tsx`, tests beside each
- Modify: the five locale files (new `tour` namespace)

**Interfaces — Consumes:** Task 1 marks, Task 2 anchors and `SearchModalHandle`, Task 3 `Spotlight`.

**Interfaces — Produces:**

```ts
export type TourStepId = 'welcome' | 'groups' | 'features' | 'search' | 'search_filters'
    | 'chat_menu' | 'favorite' | 'sync' | 'settings';
export const TOUR_STEPS: readonly { id: TourStepId; needs: 'none' | 'search' | 'messages' }[]; // spec order
export function findTarget(id: TourStepId): HTMLElement | null;
// welcome → null by design; others: document.querySelectorAll(`[data-tour="${id}"]`), visible ones only
// (el.checkVisibility(), non-zero rect); 'favorite' returns the last visible one.

export type TourTrigger = 'first_run' | 'invite' | 'replay';
export type TourEnd = 'finished' | 'skipped' | 'interrupted';
export interface TourEnv {
    search: SearchModalHandle;
    activeService: string | null;
    getFeature: () => FeatureId;
    setFeature: (f: FeatureId) => void;   // store.setActiveFeature(activeService, f), never the rail's click handler
    interrupted: boolean;                 // Task 5: a call, login prompt, blocking sync or other dialog appeared
}
export function useTour(env: TourEnv): {
    active: boolean; start: (trigger: TourTrigger) => void;
    step: { id: TourStepId; target: HTMLElement | null; index: number; total: number } | null;
    next: () => void; back: () => void; skip: () => void;
};
export const Tour: React.FC<{ tour: ReturnType<typeof useTour> }>; // renders Spotlight with translated copy
```

Runner rules:
- Entering a step with `needs: 'search'` calls `search.open({ filtersExpanded: true })`; leaving it for a step without that need calls `search.close()`. `needs: 'messages'` calls `setFeature('messages')` once and remembers the feature that was showing.
- After the needs are met, wait up to 600 ms (poll each animation frame) for `findTarget`; if none, log `tour` `{ phase: 'step_skipped', target: id, reason: 'no_target' }` and go on in the same direction. `total` counts only steps shown so far plus those whose target can be found now; it may shrink, never show "5 / 4".
- While a step is showing, if its target stops being visible (checked on the rect hook's updates and a 500 ms interval), treat it as `no_target` and move forward.
- `finished` and `skipped` call `markTourSeen()`. `interrupted` (env flag turns true while active) does not. Every end closes search if the tour opened it and restores the remembered feature.
- Breadcrumbs: `start` (`kind: trigger`), `step` (`target`, `index`), `step_skipped`, `end` (`outcome: TourEnd`, `target`: the step it ended on).
- After every step change the card retakes focus (search focuses its own input on open).

Copy (`tour` namespace; keys `tour.<id>.title` / `tour.<id>.body`, plus `tour.next`, `tour.back`, `tour.skip`, `tour.start`, `tour.progress` = `{{n}} / {{total}}`):

| id | en title / body | zh-TW title / body |
|---|---|---|
| welcome | A quick look around / About a minute, to show where things are. You can watch it again from Settings whenever you like. | 帶你看一圈 / 大約一分鐘，看看東西都放在哪裡。之後想再看，設定裡隨時都有。 |
| groups | Your groups / Switch between groups here. Right-click one to move it or take it off the list. | 團體 / 在這裡切換團體。在圖示上按右鍵，可以調整順序或移除。 |
| features | Messages, Blog, Memories / Three places for each group. Memories gathers what you have kept so far. | 訊息、Blog、回憶 / 每個團體都有這三個地方。回憶會把你留下的東西整理起來。 |
| search | Search / Messages and blogs can both be found here. Ctrl+K opens it from anywhere. | 搜尋 / 訊息和 Blog 都能在這裡找。隨時按 Ctrl+K 也可以打開。 |
| search_filters | Narrow it down / Pick a member, match the exact words, include unread messages, or choose a type and a period. | 縮小範圍 / 可以指定成員、只找完全相符的字、把未讀也算進來，或選類型和時間。 |
| chat_menu | More for this chat / Jump to a day, browse photos, videos and voice, see your favourites, or change the background. | 這個聊天的更多功能 / 跳到某一天、瀏覽照片影片和語音、看我的最愛，或換個背景。 |
| favorite | Keep a message / Right-click a message to add it to your favourites. | 留下喜歡的訊息 / 在訊息上按右鍵，就能加入我的最愛。 |
| sync | Backup / New messages are saved by themselves. Click here if you want to sync right now. | 備份 / 新訊息會自動存下來。想馬上同步的時候，點這裡就好。 |
| settings | Settings / Language, sync, AI and updates are here. This tour is here too. | 設定 / 語言、同步、AI 和更新都在這裡。這個導覽也放在這裡。 |

On Mac the search body uses a second key `tour.search.bodyMac` with ⌘K (same `isMac` test as `features/search/components/SearchInput.tsx`).

- [ ] **Step 1: Write failing tests** (`useTour.test.tsx`, DOM fixtures with `data-tour` nodes, fake `TourEnv`, fake timers):
  - all targets present → `step.id` walks the nine ids in order with `next()`; `search.open` called with `{ filtersExpanded: true }` on entering `search_filters`, `search.close` on leaving it; `setFeature('messages')` called before `chat_menu`.
  - no `chat_menu` / `favorite` nodes → both skipped, two `step_skipped` logs, last step `index + 1 === total`.
  - Review Focus 2: remove the current target node while its step shows, advance timers 500 ms → the next step is showing.
  - `skip()` at step 5 → search closed, feature restored to the starting one, `markTourSeen` called.
  - Review Focus 5: set `interrupted: true` mid-tour → `active` false, search closed, feature restored, `markTourSeen` not called, `end` logged with `outcome: 'interrupted'`.
  - `back()` from `chat_menu` returns to `search_filters` and reopens search.
- [ ] **Step 2: Run** `npx vitest run src/shell/tour` — FAIL.
- [ ] **Step 3: Implement** `steps.ts`, `useTour.ts`, `Tour.tsx`; add the copy to all five locales.
- [ ] **Step 4: Run** `npx vitest run src/shell/tour src/i18n` — PASS.
- [ ] **Step 5: Commit** `feat(tour): add tour steps and runner`.

### Task 5: Start, invitation and replay

**Files:**
- Create: `shell/tour/TourInvite.tsx`, `shell/tour/TourInvite.test.tsx`, `shell/tour/useTourStart.ts`, `shell/tour/useTourStart.test.tsx`
- Modify: `shell/App.tsx`, `shell/components/SettingsModal.tsx`, `core/common/SettingsMenu.tsx`, `core/layout/ServiceRail.tsx`, `core/layout/Layout.tsx`, the five locale files

**Interfaces — Consumes:** Tasks 1 and 4.

**Interfaces — Produces:**

```ts
// shell/tour/useTourStart.ts
export function useTourStart(args: {
    prefsLoaded: boolean; idle: boolean;
    start: (t: TourTrigger) => void;
}): { inviteShown: boolean; acceptInvite: () => void; declineInvite: () => void; replay: () => void };

export const TourInvite: React.FC<{ onAccept: () => void; onDecline: () => void }>;
```

Wiring in `App.tsx`:
- In `handleSetupComplete`, right after `setShowSetupWizard(false)`: `markTourPending()`.
- `idle` = `!isOnboarding && !showSyncModal && !showFirstSyncToast && !!activeService && !anyDialogOpen && !callShowing && settingsErrorKey === null` (`useAnyDialogOpen()`, `useCallShowing()`).
- `TourEnv.interrupted` = `isOnboarding || showSyncModal || callShowing || (anyDialogOpen && !searchRef.current?.isOpen)`. A dialog other than the search the tour opened counts; the tour's own search does not.
- `useTourStart`: evaluates `decideTourStart` when its inputs change. `'start'` → `start('first_run')` and remembers that this launch has started one. `'invite'` → `markTourInvited()`, show the invitation, log `tour` `{ phase: 'invite', outcome: 'shown' }`; accept → `start('invite')`, decline → hide; both log the outcome.
- `replay()`: closes every open dialog (Settings calls its own `onClose` first; the gear menu closes itself), calls `rearmKeyCards()`, then on the next animation frame once `useAnyDialogOpen()` is false calls `start('replay')`.
- Render `<Tour />` next to `<UsageInvite>`; `UsageInvite` gets `held={settingsErrorKey !== null || tour.active || inviteShown}`.
- `TourInvite` sits where `UsageInvite` sits (`fixed bottom-20 left-32`, `Z_INDEX.DROPDOWN`, `BrandScope`, `rounded-card bg-card p-4 shadow-card`), is announced once with `announce()`, hides while a dialog or a call shows.

Replay entries:
- `SettingsModal` General tab: a `SettingRow` after the UI zoom row, label `settings.tour`, description `settings.tourDesc`, a ghost `Button` `settings.tourAction`; new prop `onReplayTour: () => void`.
- `SettingsMenu`: a `MenuItem` between "Report" and the separator before "About", icon `Compass` from lucide-react, label `tour.menu`; new prop `onStartTour`, threaded `App → Layout → ServiceRail → SettingsMenu` like `onOpenAbout`.

Copy:

| key | en | zh-TW |
|---|---|---|
| `settings.tour` | Feature tour | 功能導覽 |
| `settings.tourDesc` | A short walk through where things are. | 帶你看一遍東西都放在哪裡。 |
| `settings.tourAction` | Watch again | 再看一次 |
| `tour.menu` | Feature tour | 功能導覽 |
| `tour.invite.title` | There is a short tour now | 多了一個小導覽 |
| `tour.invite.body` | About a minute, to show where things are. It stays in Settings if now is not a good time. | 大約一分鐘，帶你看看東西放在哪裡。現在不方便的話，設定裡隨時都有。 |
| `tour.invite.accept` | Take a look | 看一下 |
| `tour.invite.decline` | Later | 之後再說 |

- [ ] **Step 1: Write failing tests** (`useTourStart.test.tsx`):
  - pending mark set, idle → `start('first_run')` once; rerender with new props → not again.
  - Review Focus 3: `prefsLoaded: false` with pending mark → nothing; and with `markTourSeen` mocked to do nothing, finishing and going idle again in the same launch does not start a second time.
  - no marks, idle → invitation shown, `markTourInvited` called; accept → `start('invite')`; decline → hidden, no start.
  - not idle → neither.
  - Review Focus 4: `replay()` while `useAnyDialogOpen` (mocked) is true → `start` not called until it turns false; `rearmKeyCards` called.
  And component tests: Settings General tab shows the row and its button calls `onReplayTour`; the gear menu shows the item and it calls `onStartTour`; `TourInvite` buttons call their handlers.
- [ ] **Step 2: Run** `npx vitest run src/shell/tour src/shell/components src/core/common` — the new cases FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the same command plus `src/i18n src/design/guard.test.ts` — PASS.
- [ ] **Step 5: Commit** `feat(tour): start the tour on first run and add replay`.

### Task 6: Key cards

**Files:**
- Create: `core/media/KeyCard.tsx`, `core/media/KeyCard.test.tsx`
- Modify: `core/media/PhotoDetailModal.tsx` (`MediaViewerModal`), the five locale files

**Interfaces — Consumes:** `KeyCardKind`, `keyCardSeen`, `markKeyCardSeen` (Task 1).

**Interfaces — Produces:**

```ts
export const KEY_CARD_ROWS: Record<KeyCardKind, readonly { keys: readonly string[]; labelKey: string }[]>;
export const KeyCard: React.FC<{ kind: KeyCardKind; onDismiss: () => void }>;
```

Rows (key caps are literal symbols, labels are translated):

| kind | keys → `labelKey` |
|---|---|
| photo | `← →` → `keyCard.otherPhoto`; `↑ ↓` → `keyCard.zoom`; `keyCard.wheel` → `keyCard.zoom` (merge into one row "↑ ↓ / wheel"); `keyCard.doubleClick` → `keyCard.zoomToggle`; `keyCard.drag` → `keyCard.move`; `Esc` → `keyCard.close` |
| video | `Space` → `keyCard.playPause`; `↑ ↓` → `keyCard.volume`; `M` → `keyCard.mute`; `F` → `keyCard.fullscreen`; `← →` → `keyCard.otherItem` |
| voice | `Space` → `keyCard.playPause`; `↑ ↓` → `keyCard.volume`; `M` → `keyCard.mute`; `← →` → `keyCard.otherItem` |

zh-TW labels: 上一張／下一張, 放大縮小, 滾輪, 按兩下, 放大或還原, 拖曳, 移動畫面, 關閉, 播放／暫停, 音量, 靜音, 全螢幕, 上一個／下一個; title `keyCard.title` = 鍵盤也可以操作 / "The keyboard works here too"; button `keyCard.gotIt` = 知道了 / "Got it"; reopen button name `keyCard.show` = 快捷鍵 / "Keyboard shortcuts".

Behaviour:
- In `MediaViewerModal`, the kind is the current item's type. When the viewer shows an item of a kind whose card was never seen, show the card (bottom centre of the frame, above the existing bottom controls, `bg-toast text-viewer` like the viewer's other overlays) and call `markKeyCardSeen(kind)` at once; log `key_card` `{ phase: 'shown', kind }`. Stepping to an item of another unseen kind shows that kind's card.
- The card is not a dialog, takes no focus and handles no keys; the viewer's shortcuts keep working. "Got it" hides it (`phase: 'dismissed'`); closing the viewer drops it.
- A keyboard-icon `IconButton variant="overlay"` (lucide `Keyboard`, `aria-label` and `title` = `keyCard.show`) left of the close button toggles the card for the current kind (`phase: 'reopened'`).
- Key caps use `<kbd>` with the classes `SearchInput.tsx` uses for its Ctrl+K cap, adapted to the viewer tone with tokens only.

- [ ] **Step 1: Write failing tests**: first open with a photo → card with the photo rows, `markKeyCardSeen('photo')` called; second open → no card; navigating photo → video with video unseen → video card; pressing ArrowRight while the card shows still calls `onNavigate`; "Got it" hides it; the keyboard button shows it again when seen; `KEY_CARD_ROWS.voice` has no "5 seconds" row and its ← → row uses `keyCard.otherItem`.
- [ ] **Step 2: Run** `npx vitest run src/core/media/KeyCard.test.tsx` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx vitest run src/core/media src/i18n src/design/guard.test.ts` — PASS (update the viewer's snapshots only for the added button, and say so in the commit body).
- [ ] **Step 5: Commit** `feat(media): show a key card on first open of each viewer`.

### Task 7: Changelog, full checks and Windows check

**Files:**
- Modify: `CHANGELOG.md` (`[Unreleased]` → `### Added`), `README.md` or `docs/` user guide only if it lists features in Settings

- [ ] **Step 1: Changelog entry**, written for end users per `docs/DOC_FORMATS.md`, for example: "**A short tour shows new users where things are**, lighting up each control in turn. It can be watched again from Settings or the gear menu, and each media viewer now shows its keyboard shortcuts the first time it opens."
- [ ] **Step 2: Full checks.** `cd frontend && npx vitest run && npm run lint && npm run build`; `uv run pytest backend/tests/test_client_log_api.py`. Move `frontend/dist` away before any backend suite run and rebuild after (a memories test fails when it exists). Expected: all pass, lint warnings not above the current count.
- [ ] **Step 3: Commit** `docs(changelog): add feature tour entry`.
- [ ] **Step 4: Windows check** on a verify build with CDP (tools in `C:\D\saka-verify\tools\`), never the live data folder, never a login from WSL:
  - fresh data folder: after the wizard with no login, the tour starts; Esc skips; relaunch does not start it again.
  - existing verify profile with the three tour prefs absent: invitation once; "Take a look" runs all nine steps with search opening on step 5 and closing after; the feature showing before the tour is showing after.
  - Settings → General → "再看一次" and gear → 功能導覽 both replay.
  - photo, video and voice viewers each show their card once, again after a replay; every key listed on each card works from a freshly opened viewer (the video keys after a slider click are a known separate bug: record, do not fix here).
  - 100 % and 125 % UI scale; zh-TW, en, ja; a 1000×700 window.
  - Ctrl+K and Ctrl+wheel during the tour do nothing; an incoming-call test ring ends the tour.
- [ ] **Step 5:** Report results with screenshots; open the PR only when the owner says so.
