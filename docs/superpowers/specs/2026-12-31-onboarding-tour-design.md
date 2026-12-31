# Feature tour and key cards — design

Date: 2026-12-31. Branch: `feat/onboarding-tour` (from dev `ebdbe92e`).

## Intent

SakaDesk is about to be promoted to people who have never seen it. An audit of the dev build
(2026-12-31) found little that is broken and a lot that cannot be found: the feature rail is
icon-only, search and its filters are behind one small button and Ctrl+K, favourites are added
only by right-click, and no viewer or player shortcut is shown anywhere.

The owner asked for: a tutorial for a newly installed user, shown with a spotlight ("focus")
effect on the real interface, that can be watched again from Settings. The owner chose the
approach "spotlight tour plus contextual hints" (see Approaches).

## Goals

- A new user who finishes first-run setup is walked once through where the main things are.
- Each step dims the app and lights the real control it talks about.
- The viewer and player shortcuts are taught at the moment they are useful: the first time a
  photo, a video or a voice message is opened.
- Everything can be seen again: the tour from Settings and the gear menu, the key cards from a
  button inside each viewer.
- An existing user who upgrades is told once that the tour exists, and is not forced through it.

## Non-goals

- Fixing the audit's findings (dead buttons, shortcut bugs, wording). Separate change.
- Deep tours of Memories, Blogs or Settings. The tour names them and moves on.
- Hover tooltips for icon buttons across the app.
- Images, GIFs or video in the tour.
- Sending anything anywhere. Tour progress is logged locally only.

## Anti-goals

- The tour blocks or breaks the app because a control it wants is missing.
- The tour shows again uninvited after it was finished or skipped.
- The tour leaves the app changed: search left open, another feature selected, a menu open.
- A key card names a key that does not work.
- The tour mentions the About-heart unlock or the diagnostics tap.
- Copy that reads as machine-written, or that is blunt. All five locales follow the soft,
  indirect tone used elsewhere; zh-TW uses 你 throughout.

## Approaches

| | What | Trade-off |
|---|---|---|
| **A (chosen)** | Spotlight tour after first-run setup, plus a key card on first open of each viewer | Covers the media shortcuts where they matter. Two pieces to build. |
| B | Spotlight tour only | Smaller, but shortcuts could only be described in words, away from the viewer. |
| C | Static intro pages with screenshots | Simplest. No spotlight, and screenshots in five locales go stale. |

The owner picked A on 2026-12-31.

## What the user sees

### The tour

A dimmed app with one lit control and a small card beside it:

```
┌──────────────────────────────────────────────┐
│▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒│
│▒┌────┐ ┌────────────────────────────┐▒▒▒▒▒▒▒▒│
│▒│ 🔍 │ │ 搜尋                  3 / 8 │▒▒▒▒▒▒▒▒│
│▒└────┘ │ 訊息和 Blog 都能在這裡找。  │▒▒▒▒▒▒▒▒│
│▒▒▒▒▒▒▒ │ 隨時按 Ctrl+K 也可以。      │▒▒▒▒▒▒▒▒│
│▒▒▒▒▒▒▒ │ 略過        上一步  下一步 │▒▒▒▒▒▒▒▒│
│▒▒▒▒▒▒▒ └────────────────────────────┘▒▒▒▒▒▒▒▒│
└──────────────────────────────────────────────┘
```

Steps, in order. A step whose target is not on screen is left out and the count adjusts.

| # | Id | Target | Says |
|---|---|---|---|
| 1 | `welcome` | none, card centred | What this is, that it takes about a minute, that it can be watched again from Settings. |
| 2 | `groups` | the group rail | Switch groups here. Right-click a group to move or remove it. |
| 3 | `features` | the three feature-rail items together | Messages, Blog, Memories. |
| 4 | `search` | the search button | Search messages and blogs. Ctrl+K from anywhere (⌘K on Mac, as the search box already shows). |
| 5 | `search_filters` | the filter bar, with search opened and filters expanded by the tour | Narrow by member, exact match, unread, type and date. |
| 6 | `chat_menu` | the chat header's ⋯ button | Jump to a date, media, favourites, background. |
| 7 | `favorite` | the newest visible message bubble | Right-click a message to keep it in favourites. |
| 8 | `sync` | the sync pill | Backup runs by itself; click to sync now. |
| 9 | `settings` | the gear | Settings live here, and so does this tour. Final button reads "Start". |

Steps 6 to 8 live in the Messages view (the sync pill is in its member list; a new install
lands on Blogs). The tour switches the active group to Messages for them, through the store and
not through the rail's click handler, which would open a login prompt. Steps 6 and 7 also need
an open conversation. Whatever is not visible after the switch (not signed in, no conversation)
is left out. On Yodel, step 3 lights the whole feature rail, which has two items.

Behaviour:

- The user moves only with the card: Next, Back, Skip. Keys: Enter or → next, ← back, Esc skip.
  While the tour runs, every key and Ctrl+wheel belongs to the tour (handled in the capture
  phase), so Ctrl+K, UI zoom and the search dialog's own keys do nothing. Tab stays inside the
  card.
- The app behind is not interactive, including the lit control. The tour blocks pointer input
  with its own full-window layer; it does not set `inert` on `#root` and does not join the
  dialog stack, because the stack toggles `inert` on every push and pop. The tour itself
  performs what a step needs (open search, expand filters, switch to Messages) and takes focus
  back to its card afterwards, since search focuses its input on open.
- On finish or skip the tour undoes what it did: closes search (which also resets its filters)
  and returns to the feature and conversation that were showing.
- If something more important appears while the tour runs (a blocking sync, a login prompt, an
  incoming call, an update prompt), the tour ends at once, undoes what it did and is not marked
  as seen; see "When the tour starts".
- The lit area follows its target on window resize, UI zoom change and scroll.
- Reduced motion: the lit area and card change without a glide. Forced colours: the lit area is
  shown with a system-colour outline, since the scrim cannot be relied on.

### When the tour starts

- **New install**: completing the setup wizard records `tour_pending_at`. While that mark is
  set and `tour_seen_at` is not, the tour starts by itself the first time the main layout is
  showing with nothing in the way: no onboarding, no sync dialog, no first-sync toast, no dialog
  open. That covers a first run with no login (no sync happens at all), a first sync that was
  cancelled, and a first run the user quit half-way: the tour starts on the next launch
  instead. It starts by itself at most once per launch.
- **Existing user after upgrade** (neither mark set): no automatic tour. One small,
  non-blocking invitation, shown once, in the place the app-usage invitation uses: "There is a
  short tour of where things are" with "Take a look" and "Later". Showing it records
  `tour_invited_at`.
- Finishing or skipping records `tour_seen_at`, and nothing starts by itself after that.
- **Replay**: Settings → General gets a row "Feature tour" with a button; the gear menu gets an
  item "Feature tour". Both close whatever is open and start the tour from step 1. Replay also
  re-arms the three key cards.
- The app-usage invitation (`UsageInvite`) is held while the tour or its invitation is showing.

### Key cards

The first time each of these opens, a small card appears at the bottom of the viewer. It has no
scrim and takes no keys; the viewer keeps working under it. "Got it" or closing the viewer
dismisses it.

| Card | Keys listed |
|---|---|
| Photo | ← → other photo · ↑ ↓ or wheel zoom · double-click zoom · drag to move · Esc close |
| Video | Space play/pause · ↑ ↓ volume · M mute · F full screen · ← → other item |
| Voice | Space play/pause · ↑ ↓ volume · M mute · ← → other item |

"Viewer" means the shared full-window media viewer (`MediaViewerModal`), wherever it is opened
from: Messages, Blogs, Memories, letters, profile images. A card is shown once per kind, not
once per place, and is rendered inside the viewer's own frame so it is not inert. Voice players
inside a chat bubble and the media dialog's voice tab get no card; their keys differ.

Each viewer also gets a small keyboard-icon button that shows its card again at any time.

A card lists only keys verified to work in that viewer on the build being shipped. The audit
found that the video keys stop after a slider is clicked. That is a bug to fix separately; the
card describes the intended behaviour, and the Windows check below must confirm each listed key
from a freshly opened viewer.

## Constraints

- No hardcoded strings: all copy under a new `tour` namespace in the five locale files
  (`keyParity.test.ts` must pass).
- Design-system rules (`design/guard.test.ts`): tokens only, no colour literals, no arbitrary
  radius or shadow, no new `z-40`/`z-50`. The tour layer gets a named entry in
  `constants/zIndex.ts` above `POPOVER` (1000) and below `TOAST` (1100), because it must sit
  above the search dialog.
- Accent restraint: the group colour is used only for the card's primary button. Scrim uses
  `--ds-overlay-scrim`; the ring round the lit area is neutral.
- `Modal` makes `#root` inert and traps focus (`design/dialog/useDialog.ts`,
  `dialogStack.ts`); focus is allowed to move to another `role="dialog"`. The tour card is
  rendered in a portal on `body` as a labelled dialog so it can hold focus while search is open.
- "Seen" marks are prefs via `persisted.getPref/setPref` (pattern: `shell/firstSyncCelebration.ts`),
  read only after prefs are loaded. Keys: `tour_pending_at`, `tour_seen_at`, `tour_invited_at`,
  `key_card_photo_at`, `key_card_video_at`, `key_card_voice_at` (ISO strings). They are written
  only after the prefs were read, so they do not join `DERIVED_PREF_KEYS`.
- Targets are found by a new `data-tour="<step id>"` attribute, never by translated label.
  `RailItem` and other primitives that take no extra attributes gain a pass-through for it.
  Hidden-but-mounted features mean a target only counts when it is visible
  (`checkVisibility`, not inside `[inert]` other than the tour's own handling of search).
- Breadcrumbs on every path (`clientLog('tour', …)`): start (trigger `first_run` | `replay` |
  `invite`), each step shown, each step left out with a reason code, skip (at which step),
  finish, invitation shown / accepted / declined, key card shown / dismissed / reopened. Step
  ids and codes only, never text.
- The search dialog's handle (`SearchModalHandle`: open, close, isOpen) gains a way to open with
  the filters expanded; `filtersExpanded` is local state today and `open()` resets it.
- The app-usage invitation hides only for stack dialogs, so the tour drives its `held` prop.
- The decision "start, invite or nothing" is a pure function with its own tests, like
  `decideFirstSync`.

## Left to the builder

- Component structure and file layout (suggested: `design/tour/` for the spotlight and card,
  `shell/tour/` for steps, decisions and wiring).
- How the cut-out is drawn (four scrim panels, SVG mask or clip-path) within the token rules.
- Card placement logic (side, flip near edges, small windows).
- Exact copy in the five locales, within the tone rules above; the owner reviews zh-TW.
- Whether the invitation reuses an existing toast component.

## Verification

- Unit: start/invite decision; step list with missing targets; undo on finish and on skip.
- Component: keys, focus stays on the card with search open, reduced motion, forced colours.
- Windows build with a fresh data folder: tour starts after first sync; with the existing
  verify profile: invitation once, replay from Settings and the gear menu, three key cards once
  each and again after replay; 100 % and 125 % UI scale; zh-TW, en, ja.
