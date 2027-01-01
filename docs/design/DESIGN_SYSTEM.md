# SakaDesk design system (language v2)

Every screen uses one design language. This file says what it is and how to
use it. **Read it before you add or change any UI.**

## 1. How to use this file

- Tokens live in `frontend/src/design/tokens/`. They are the only place
  design-system style values are defined. Pre-D1 code still reads the legacy
  `frontend/src/config/colors/` and `frontend/src/config/serviceThemes.ts`;
  those are not design tokens and are not scanned by the guard.
- Primitives live in `frontend/src/design/primitives/`.
- See everything live at `http://127.0.0.1:5173/?view=design` (dev server
  only; `npm run dev` in `frontend/`). The page has a **context switcher**
  (brand, or one of the groups), contrast labels, the brand ink and aurora,
  every colour role, the expression tiers and every primitive state.
- Components ask for a **role** (`accent`, `accent-strong`, ...), never a hue.
  The surrounding context decides what the role resolves to.
- Token colours are CSS variables, so Tailwind opacity modifiers such as
  `bg-sheet/50` do not work. Add a token instead.

## 2. Brand personality

**A skeleton + C surface.**

- **A, the archive:** calm, refined, trustworthy. Governs working screens:
  stable layout, clear type hierarchy, few but well-made decorations.
- **C, airy:** light, soft glow, frosted glass, pastel gradients. Governs
  expressive moments.
- Rejected: loud, saturated "cheering" styles. The frame must not fight the
  four group colours.

**Doing vs. waiting/finishing.** While the user is **doing** something
(reading, finding, configuring), use tiers L0 and L1. When the user is
**waiting, starting, finishing or looking back**, L2 and celebrations are
allowed. Why: a calm working surface is the product; expression is a reward at
the edges.

## 3. Contexts

The rule is **whose content is it?**

- Content of one group: **group context**.
- The app, the user's account, or anything that spans groups: **brand
  context**.
- A dialog inherits its opener's context (`scope="inherit"`: the scope in `ScopeContext`, which a `BrandScope` or a brand `Modal` provides as brand, else the active group). App-level dialogs are always brand (`scope="brand"`). A group-scoped surface hands its scope to a portalled child dialog with `<ScopeContext.Provider value={{ scope: 'group', style }}>` (`design/scopeContext.ts`); the login dialog does this for the Yodel location warning.
- **Viewer mode** (dark, full screen) belongs to no context; only the content
  shows.
- **Group markers:** inside a brand screen, a piece that names one specific
  group (a group card, a per-group settings row, a search result's source) uses
  `groupScopeStyle(groupId)`.

| Context | Screens |
|---|---|
| Brand | boot screen; ToS; setup wizard; landing; add service (group cards are markers); settings (per-group rows are markers); search, always, even when opened from a chat (each result carries a group marker); about; diagnostics; report issue; update prompt; sync progress and first sync (rows are markers); the group rail frame (search and settings icons use ink; logos keep their colours) |
| Group | feature rail; member list; chat and letters; member profile card; member and message context menus; dialogs opened from a chat (calendar jump, favourites, media gallery, background, sent letters); blogs (feed, reader, member select, timeline); login dialog (that group); incoming call screen and call popup (the member's group); confirm dialog (inherits) |
| Viewer | media viewer, photo detail, blog photo gallery, avatar viewer (stay dark; only the controls are restyled) |

How a context is set:

- **Group context** is the default: `applyTokens` writes the active group's
  variables on the document, and the `*-accent-*` / `*-expressive-*` utilities
  read them.
- **Brand context:** `brandScopeStyle()` (`design/brandScope.ts`) returns inline
  custom properties that set every accent / expressive variable to the brand
  values (ink and aurora) on one element. `<BrandScope>` is a `div` that applies
  it (`data-scope="brand"`). `Modal scope="brand"` applies it to the dialog.
  Brand screens and app-level dialogs apply it to themselves, so a brand dialog
  is brand whichever group is active.
- **Group scope:** `groupScopeStyle(groupId)` (`design/groupScope.ts`) sets one
  specific group's variables on a surface that belongs to that service (its login dialog, its inline sync view, a group marker inside a brand screen). Every `*-group-*` utility, and the
  official layer, inside then follows that group. It is never used in lists
  that mix groups. A primitive never takes a group id.
- **Group markers in a brand dialog** use `useGroupMarker(serviceId, target)`
  (`design/useGroupMarker.ts`): it returns `groupScopeStyle` for that service's
  group, so the `*-accent-*` utilities inside follow it (the add-service cards, the per-group rows in Settings' Sync tab with a chip naming the group, the landing cards, the ToS links, each step of a sequential sync and its chip). An
  unknown service leaves the piece in brand and logs `group_marker_fallback`
  (`target`: `add_service`, `settings_row`, `landing`, `tos_link` or `sync_row`; `reason`: `unknown_service`).
  It is a hook: call it in a small per-item component, never inside a `.map` callback.

Status: the frame and chat screens (group rail, feature rail, member list, chat,
letters, profile card, chat menus, call popup) and the blog screens (feed, reader,
rail, member select, member timeline) and the dialogs (settings, search, about,
diagnostics, report issue, add service, confirm, login, and the chat dialogs:
calendar, favourites, media gallery, background, sent letters) apply this table.
The entry screens (boot, ToS, landing, setup, sync) apply it too: the screen re-apply is complete.

## 4. Colour

### Brand: ink and aurora

The brand never takes a group's place; it hosts them (`design/tokens/brand.ts`).

- **Ink scale** (`brandInk`, hue 262, chroma at most 0.06): 50 `#f4f7fc` ·
  100 `#e9eef7` · 200 `#d5deee` · 300 `#bac8e0` · 400 `#9dafce` ·
  500 `#8296b9` · 600 `#63769a` · 700 `#4d5e7d` · 800 `#3a4860` ·
  900 `#293345`. Step 600 carries white text at 4.6:1. The solid ink sits next
  to group logos on the rail and never competes with them.
- **Aurora** (`aurora.gradient`, `bg-aurora`): `linear-gradient(120deg, #cfe6ff
  0%, #e3dcff 38%, #ffdcea 72%, #fff0dc 100%)`, sky to lavender to pink to
  peach. Text on it is always dark (`text-primary`), never white. Its orbs are
  `#bfdcff`, `#ffd0e4`, `#e2d6ff`.
- The aurora mixes the groups' hues on purpose: the app exists to serve the
  Sakamichi groups.

### Group colours

Every group colour comes from `frontend/src/design/tokens/groups.ts` through
one of two layers:

- **Official layer** (`groupTokens[id].official`): title gradient, thin bar and
  title text, the canvas (sidebar) gradient, unread-shelter colours and the
  `shelterStyle` / `headerStyle` switches. For Hinatazaka, Sakurazaka and
  Nogizaka these were copied from the official apps and are kept verbatim;
  tests pin them. Do not "fix" them to match the scale. Hinatazaka's unread
  shelters were re-taken from the official app screenshots on 2026-11-08
  (picture `#b2caed`, video `#ceadec`, voice `#b7acec`, text `#85badd`, style
  `classic`). Nogizaka's shelter values are approximations from the first theme
  commit, not yet verified against the official app (code comments mark them;
  to be re-taken from screenshots later). Yodel's shelters are logo-derived on
  purpose (owner decision 2026-11-09); a per-OG penlight layer is planned.
  Shelter icons are drawn at full opacity.
- **System layer:** each group has its logo colour and a 10-step scale (50
  lightest to 900 darkest, logo colour snapped into its step).

**Yodel** is based on its logo periwinkle `#6060e0` (step 600): 50 `#f3f6ff` ·
100 `#e7ecff` · 200 `#d2daff` · 300 `#b5c0ff` · 400 `#98a2ff` · 500 `#7e85ff` ·
600 `#6060e0` · 700 `#4c4bbb` · 800 `#393992` · 900 `#28286b`. The old green
was the colour of one member's page. Yodel has no official periwinkle data, so
its official fields are **system-derived** from the scale (title gradient
200 → 400 → 600, bar 200 → 600, title text 700, canvas 100 → 50 → near white,
shelters 300 / 400 / 500 / 600, bubble border and glow from the logo). They are
labelled that way in `groups.ts`. The logo-derived shelters are on purpose
(owner decision 2026-11-09); a per-OG (penlight) colour layer is planned.

**Reserved: per-OG layer.** A room-level Yodel override through
`groupScopeStyle`, falling back to periwinkle. Not built.

Group roles come from `groupRoles(id)` in `design/tokens/roles.ts`. Contrast
floors are pinned by tests: the action colour with white text at 3:1 or better
(Hinatazaka 600 `#389DD1`, 3.0:1, is an accepted deviation, see section 12).

### Ink neutral and the "no tint on large surfaces" rule

Surfaces, text and borders (`color.surface`, `color.text`, `color.border`) are
the **ink neutral**: Tailwind grays at hue 257-264 and chroma at most 0.03, the
same hue as the brand ink. They are the same in both contexts.

**Large surfaces (sheet, card, bubble, chat background, dialog body) stay pure
white or near-white with no tint. Tint lives only in text, borders and
inputs.** A tinted, darker surface set was tried and rejected as too blue and
dark.

Neutral utilities: the level-0 background (`Canvas`, `bg-group-canvas`) is the
official sidebar gradient; everything else is `bg-sheet`, `bg-card`, `bg-pill`,
`bg-elevated`, `bg-sunken`, `bg-window` (the window base behind the app, the
colour of pywebview's `background_color`), `bg-frost` (the frosted bar over the blog
feed's orbs: `--ds-overlay-frost`, white at 72 %, paired with `backdrop-blur-frost` (20 px), `backdrop-saturate-180` and
`border-b border-frost`, the white hairline at 40 %: `--ds-overlay-frost-border`), `bg-scrim` (the modal backdrop,
carries its own alpha, never `bg-black/NN`), `text-primary`, `text-secondary`,
`text-muted` (`#6b7280` since 2026-11-08, darker than the old `#9ca3af` for readable metadata),
`text-inverse`, `border-subtle`, `border-strong`. Search matches
use `bg-mark-exact`, `bg-mark-reading` and `border-mark-underline`. The white
gap around avatars and selection rings is `ring-surface` / `border-surface` /
`ring-offset-surface` (there is no `bg-surface`: use `bg-sheet`). Toasts use
`bg-toast` with `text-viewer`. The calendar's Sundays and public holidays use
`text-calendar-holiday` (`#DC2626`) and its Saturdays `text-calendar-saturday` (`#2563EB`)
(`color.calendar`, `--ds-calendar-*`; see "Date-search calendar"), and About's heart
`text-heart`. `bg-control-off` is an off switch.

Chat header pills: `bg-header-glass` (unread) and `bg-header-shade` (sync) on a
title gradient; on a light header `bg-group-title-tint` / `bg-group-title-wash`
with `text-group-title` (official layer).

Unread shelters: `bg-` / `border-` / `text-group-shelter-{picture,video,voice,text}`
(official layer, `--ds-group-shelter-*`).

Viewer chrome (dark photo and video viewer): `bg-viewer-scrim`,
`bg-viewer-stage`, `bg-viewer-control` (+ `-hover`), `text-viewer`,
`text-viewer-muted`, `decoration-viewer`.

Photo zoom in the dark viewer (`core/media/useZoomPan.ts`, 1–4×): the mouse wheel zooms around
the cursor anywhere in the viewer (a non-passive listener that never scrolls the page behind);
↑ / ↓ step 0.25× around the centre; the top-left zoom out / fit / zoom in controls are `overlay`
`IconButton`s (full circles, `aria-disabled` at the limits so focus and ← / → survive); when
zoomed the photo pans by dragging (`cursor-grab` / `cursor-grabbing`, pointer capture, clamped so
the photo always covers its own box), and a double-click toggles fit ↔ 2× at the click point.
← / → always step older / newer, never pan. The transform eases with `duration-fast`, not while
dragging and not with reduced motion. Zoom and pan reset when the item changes. Video and voice
have no zoom and leave the wheel and ↑ / ↓ to the player.
The media gallery's own detail view (`MediaGalleryModal`, photos only) uses the same hook and
the same three controls, with ↑ / ↓ zoom and ← / → still older / newer.

Developer console (the hidden Diagnostics panel only): `bg-console`, `bg-console-badge`,
`text-console`, `text-console-muted`, `text-console-prompt`, `text-console-error`,
`text-console-warning`, `text-console-badge`.

### Semantic colours

Global: they never follow context. Danger is always the same brick red, in
brand and in group screens. They are harmonized (chroma about 35 % below signal
colours) so they sit with the aurora. `color.semantic` has five steps per set:

| | subtle (banner bg) | icon (icon circle bg) | border | solid (destructive fill) | text |
|---|---|---|---|---|---|
| success | `#f0fbf4` | `#e3f6ea` | `#cae8d7` | `#2e805a` | `#216a49` |
| warning | `#fff5ed` | `#feedde` | `#f6dac3` | `#9b5e1e` | `#824c13` |
| danger | `#fff3f1` | `#ffe7e4` | `#ffd1cd` | `#b44543` | `#963635` |
| info | ink 50 | ink 100 | ink 200 | ink 600 | ink 700 |

- Utilities: `bg-semantic-{success,warning,danger,info}-subtle`,
  `bg-semantic-{...}-icon`, `border-semantic-{...}`, `text-semantic-{...}`
  (the `text` step). The old names still work and map to the new steps:
  `bg-status-danger`, `bg-status-success`, `bg-status-attention` (solid; attention
  is warning) and `text-status-danger`, `text-status-success`,
  `text-status-warning` (text).
- Icons: an icon-step background, a border-step outline and a text-step glyph.
  The solid step is only for destructive buttons and finished-step marks.
- Danger is deliberately not pulled toward the brand, which would read as
  Sakurazaka pink. Info uses the brand ink; there is no separate blue (it
  would be confused with Hinatazaka).
- Danger text is 4.8:1 on white only. Never put danger text on `bg-sunken`.

### Semantic over context

An element with a fixed meaning keeps its meaning colour in every context. The
group accent says where you are; a meaning colour says what a thing is.

- **Muted text on grey.** `text-muted` (#6b7280) is for white and near-white surfaces only. On a grey fill
  (`bg-sunken`, the segment track, the Background preview) use `text-secondary` (#4b5563, at least 4.5:1).
- **Windows title bar.** The main window keeps the native frame; on Windows 11 (build ≥ 22000) the
  caption, caption text and window border are recoloured to `color.surface.window` (#F0F2F5) and
  `color.text.primary` (#1F2937) through DWM (`window_chrome.py`, which mirrors these two values; a test
  cross-checks them against `design/tokens/color.ts`). Older Windows keeps the default bar.
- **Scrollbars** are slim and app-wide (`index.css`): a constant 10 px scrollbar box with a 6 px
  rounded thumb drawn inside a transparent border, which grows to 8 px and darkens on hover (no
  layout change). Scrollers that reach a rounded sheet's bottom corner (the chat timeline and a Modal body with no footer and not `tone="viewer"`) carry
  `sd-sheet-scroll`, which insets the track bottom by `--ds-radius-xl` (24 px, the sheet
  radius) so the thumb is not clipped by the corner; there is no top inset (a header sits above). Thumb colours are the `--ds-scrollbar-thumb*`
  tokens (`color.scrollbar`: translucent ink on light surfaces; `thumbOnDark*`, translucent white, inside
  `[data-surface="dark"]`, which `Modal tone="viewer"` sets, the call overlay and the Diagnostics console). Firefox gets
  `scrollbar-width: thin` + `scrollbar-color` only where `::-webkit-scrollbar` is unsupported.
- **Favourites video cards** show a shimmer sweep and a centred `Film` icon (`text-secondary`) on `bg-skeleton`
  (`--ds-border-strong`) and mount the `<video>` only when the card nears the dialog body's visible area.
  Favourites voice cards lazy-mount the same way: until the card nears the visible area a same-height
  placeholder holds the layout and the voice player (and its audio request) is not mounted.
- **推 (oshi)** hearts and the Favorite filter use the global oshi pink,
  `color.semantic.oshi`: subtle `#fff0f8`, border `#ffcbe1`, solid `#de5f99`
  (white glyph 3.4:1, icons only), text `#aa376f` (6.0:1 on white, 5.5:1 on
  subtle). Utilities: `text-semantic-oshi`, `bg-semantic-oshi-subtle`,
  `bg-semantic-oshi-solid`, `border-semantic-oshi`, `ring-semantic-oshi`,
  `fill-semantic-oshi`. The blog feed's All / Favorite control shows its selected
  segment in `text-semantic-oshi` (the heart `text-semantic-oshi-solid`), and
  `Pill tone="oshi"` gives any other 推 filter the oshi roles. An unselected
  heart outline uses `text-semantic-oshi-solid` (the vivid pink, 3:1 for an icon).
- **The favourite star** on a bookmarked chat message is the original yellow,
  `color.semantic.star` `#facc15` (`text-semantic-star`, with a small drop
  shadow for definition on white), the same in every group. Favourites shows the
  same yellow star on each bookmarked message, and so does the favourite icon in
  the message context menu. The favourite button beside a chat bubble (trailing column, outside the
  bubble, never on a sheltered or read-only one) is neutral (`text-secondary hover:text-primary`)
  and yellow only while the message is a favourite; it shows on row hover and keyboard focus, and the
  message's resting star (header or trailing column) fades meanwhile. Every
  change is told by one toast (`FavoriteToast`: `bg-toast`, below the chat header, on the toast
  layer over the Favourites dialog too): added, removed, or not saved, with the star put back.
- **Favourites cards** each carry a neutral remove button (`StarOff`) and a ghost "View in chat",
  which closes the dialog and jumps to the message; clicking the text of a text message does the same.
  A photo or video opens the shared media viewer (`MediaViewerModal`), whose link does the same jump.
- **"View in chat"** is one control everywhere a message is shown: `ViewInChatButton`
  (`core/common/`, label `memories.common.jumpToChat`, `MessageCircle`). `label` (ghost in cards and
  lists, `secondary` in a dialog footer), `icon` (beside a card that is itself a button: cork board
  items, name moments, the radio's track on air) or `row` (a read-only bubble's trailing column,
  neutral, shown on row hover and keyboard focus like the favourite button). Never hand-write it.
  The album's month cover has the `label` form under the polaroid; the recap player has the `icon`
  form beside Pause (`RecapJump`) on every slide whose registry entry names messages (`jump`),
  `overlay` where the controls are dark: one message jumps straight, several open a `Menu` of rows
  (date and her words, nickname applied) and the slide holds while it is open. The recap payload
  names the message of every piece it shows (`message_id` / `member_path`). A sent letter's jump carries
  `letter_id` (`jumpToChat` → `openChat`), and the chat scrolls to the letter's row.
- **Copy and download** (offered only with golden finger) come from one module everywhere media
  is shown: `useMediaActions` (`core/media/`: `active`, `download()`, `copy()`, the result toast,
  the optional D and Ctrl+C keys) with the controls of `MediaActionControls` (`MediaDownloadButton`
  in a viewer or footer, `MediaActionMenuItems` in a player's "⋯" menu, `MediaActionIconButtons` on
  a compact bar, `MediaActionToast`). A still in a Memories card opens the shared viewer through
  `MemoryStill` and `useDayMediaViewer`. Never hand-write these.
- **Copying text** is for everyone (no golden finger). Message text (a bubble's text, a
  translation, a transcript line, her words in Memories, a letter, a blog body) is marked with
  `MESSAGE_TEXT` (`core/common/messageText.ts`): only marked text can be selected. A message's
  right-click menu is always `MessageContextMenu` (favourite, copy text, copy translation, view in
  chat: it draws the items it is given). Text is copied only through `requestCopyText`
  (`core/common/copyText.ts`); the one `MessageTextMenuHost` in the shell writes the clipboard,
  shows the toast, and gives the menu to marked text no component has claimed.
- Danger and success stay semantic as above.
- Not oshi: About's "made with love" heart (`text-heart`, `decor.heart`) and
  anything else that is merely pink.

### Accent roles (the context mechanism)

Components ask for a role; the context decides the value
(`design/tokens/accent.ts`, `AccentRoles`):

| Role | Brand context | Group context | Utilities |
|---|---|---|---|
| `accent` (step 600) | ink 600 | group 600 | `bg-accent`, `text-accent`, `border-accent`, `ring-accent`, `accent-accent` (native controls) |
| `strong` (700) | ink 700 | group 700 | `text-accent-strong` |
| `subtle` (50) | ink 50 | group 50 | `bg-accent-subtle`, `ring-accent-subtle` (the running sync step's halo) |
| `border` (200) | ink 200 | group 200 | `bg-accent-border`, `border-accent-border`, `ring-accent-border` |
| `logo` | ink 400 | group logo | the light end of the gradient; `bg-accent-logo` (the member-timeline expanded month disc); `ring-accent-logo` (the landing card selection ring) |
| `glow` | ink 500 at 0.35 | group glow | `shadow-accent-glow`, `shadow-accent-glow-hover`, `shadow-accent-halo` (selection halo on avatars and the rail logo) |
| `gradient` | ink 400 → 600 | logo → 600 | `bg-accent-gradient` (primary button) |
| `wash` / `wash-border` | logo 8 % → accent 6 % at 135°; logo 19 % hairline | same | `bg-accent-wash` / `border-accent-wash` (a quiet accent control at rest: Select Member, Photo Album; hover fills with the gradient or `bg-accent-subtle`) |
| `tonal`, `tonalText` | ink 200 → 400 mixed 35 % with white; ink 800 | the same from the group scale | `bg-accent-tonal`, `text-accent-tonal` |
| `unread` | ink 400 glow | group unread shadow | `shadow-accent-unread` |
| `soft` | aurora | group 50 → 100 | `bg-expressive-soft` |
| `header`, `headerText`, `headerBar` | aurora, dark text, no bar | title gradient (Sakurazaka: white sheet, dark text, bar) | `bg-expressive-header`, `text-expressive-header`, `bg-expressive-header-bar` |
| `headerFocus` | dark text (= `headerText`) | white (= `headerText`) on a gradient header; step 700 (`strong`) on a light header | `ring-expressive-header-focus` (focus ring of buttons on the expressive header) |
| `progress` | aurora | the title gradient (a light header: the official bar) | `bg-expressive-progress` (the sync progress fill) |
| `orb1`-`orb3` | aurora orbs | the group's ambient orbs | `bg-expressive-orb-1`, `-2`, `-3` |

The CSS variables are `--ds-accent-*` and `--ds-expressive-*`
(`design/cssVars.ts`). The `--ds-group-*` variables stay for the official layer
(title, canvas, shelters) and the legacy group utilities.

**Pre-token media parts** (voice player, transcript and transcribe
buttons) mix their accent in inline styles: they default to `ACCENT`
(`var(--ds-accent)`) and mix through `withAlpha(colour, percent)`
(`design/colorMix.ts`). New components use utilities. On the compact voice
player's `bg-sunken` card, the mute and menu buttons hover one step darker
(`hover:bg-sunken hover:brightness-94`), never lighter.

### When to use the group colour

The group colour does exactly three jobs: **A. identity** (whose space this is: the group canvas and rail block, the chat header, the group's own content, group markers in cross-group lists, the dialog expressive header); **B. current state** (active tab, selected nav item or row, slider fill, switch on, checked, progress); **C. the one primary action** of a view (primary `Button`). Everything else is neutral: secondary and tertiary actions, disclosure and utility controls, counts and metadata, tooling surfaces. Decoration that stays group-coloured is pastel strength, never solid. Nothing accent-coloured sits on the accent gradient header. Semantic colours (danger, warning, success, oshi pink, yellow star) are unchanged. The 翻譯 translate control (`TranslateButton`, dark variant) is a neutral utility control: `text-secondary hover:text-primary`, no accent. In chat it is one icon-only "文A" button (`iconOnly`, lucide `Languages`; the label is its `aria-label` and `title`; spinner while loading, alert icon on error) in the trailing column at the bubble's bottom-right of every message, run start and continuation alike (never in the run-start header); the blog reader keeps the text-label form. Both draw it only while a translation language is in force: the one chosen in Settings, else the interface language. Under a Japanese interface with nothing chosen there is none, so neither draws it. The voice/video transcript 「顯示文字」 control (`TranscribeButton`, dark variant) is neutral in the same way: `border-subtle text-secondary hover:text-primary`.

| Job | Examples |
|---|---|
| A. identity | chat header, group rail block, group markers in cross-group lists, dialog expressive header |
| B. state | active tab, selected rail item, slider fill |
| C. primary | Done, Save |
| Neutral | the transcript "Show text" control, Reset to Default, Jump to Date, Today, Refresh, Cancel, Verify now, Check now, counts, the letter viewer's date link and older / newer buttons |
| Pastel decoration | empty-state soft circle, milestone card surface |

Pre-existing accents from the original design stay until the owner revisits
them: the ⋯ conversation-menu icons, the
member-timeline row hover tint and expanded month count pill, the sent-letters
hover, the blog-feed "Select member" pill (pastel tint with a gradient hover), the
blog nav footer glow, and the ToS per-group links.

## 5. Expression tiers

Expression is about intensity, not on or off.

| Tier | What | Where it is allowed |
|---|---|---|
| **L0 Quiet** | accent roles only: subtle selected background, selection bar, link colour | dense reading and work surfaces: lists, settings rows, message text, blog body |
| **L1 Interactive** | primary button gradient; hover glow; selection glow; badge and unread glow; gradient dialog headers; modal accents (subtle background, border, selected states) | everything interactive, in both contexts |
| **L2 Atmosphere** | slow drifting orbs and frosted glass (`Atmosphere`) | low-density screens only: blog feed, landing, empty states, about, incoming call, first launch |

The restore inventory: the expressive elements of the pre-D2 look, as tokens.

| Element | Utility or primitive |
|---|---|
| Button gradient `linear-gradient(135deg, logo, 600)` | `bg-accent-gradient` (primary `Button`) |
| Hover glow on interactive cards | `shadow-accent-glow-hover` (`hover:` on the card) |
| Dialog gradient header (and the bar under a light header) | `Modal` expressive header: `bg-expressive-header`, `text-expressive-header`, `bg-expressive-header-bar` |
| Modal accents (selected row, border, tint) | `bg-accent-subtle`, `border-accent-border`, `text-accent-strong` |
| Unread shadow | `shadow-accent-unread` |
| Ambient orbs | `Atmosphere` (`bg-expressive-orb-*`); the blog feed's `DynamicBackground` draws `bg-expressive-orb-*` with the per-group size and opacity from `design/tokens/ambient.ts` (orb 1 at its pre-D2 strength under the frosted header) |
| Soft panels (empty-state circle, milestone card) | `bg-expressive-soft` |
| Landing per-group cards, ToS gradient button | group markers (`useGroupMarker(…, 'landing')`, selected ring `ring-accent-logo`, check disc `bg-accent`) + the primary `Button` |
| ToS per-group links | group markers (`'tos_link'`), `text-accent-strong`, underline on hover |
| ToS amber disclaimer, sync media warning and unresolved list | `bg-semantic-warning-subtle`, `border-semantic-warning`, `text-semantic-warning` |
| Sync progress bar (pastel in the dialog, title gradient inline) | `bg-expressive-progress` |

## 6. The four levels

| Level | Primitive | Corners | Shadow | Holds |
|---|---|---|---|---|
| 0 Background | `Canvas` | none | none | rails, the space around the sheet |
| 1 Sheet | `Sheet`, `Modal` | `rounded-xl` (24px) | `shadow-sheet` | the one content area: chat, blog, dialogs |
| 2 Card | `Card` | `rounded-lg` (16px) | `shadow-card` | bubbles, photos, info cards |
| 3 Tag-like | `Pill`, `Badge`, `DatePill` | `rounded-full` | `shadow-pill` | tabs, filters, dates, badges |

A level sits on the level below it. Do not put a sheet on a card. `Button` is
not a level-3 pill: it is `rounded-md`. The primitives still write the
deprecated names (`rounded-sheet`, `rounded-card`, `rounded-pill`), which are
aliases for the same values.

## 7. Radius

Six steps (`design/tokens/radius.ts`), used through `rounded-*`:

| Step | px | Use |
|---|---|---|
| `xs` | 4 | bubble tail corner (`rounded-tl-xs` is the target name; `MessageBubble` still uses `rounded-tl-tail` today), small inner chips |
| `sm` | 8 | menu items, list items, tabs inside a container |
| `md` | 12 | buttons, inputs, small cards, toasts |
| `lg` | 16 | cards, bubbles, popovers, member cards |
| `xl` | 24 | sheet, dialogs, heroes |
| `full` | 9999 | tag-like items only: date pill, filter chips, badges, avatars, switches |

`rounded-none` is also defined.

- **Concentric rule:** a nested box has inner radius = outer radius minus
  padding, never below `xs`.
- **Deprecated aliases** still resolve: `rounded-tail` (= `xs`), `rounded-card`
  (= `lg`), `rounded-sheet` (= `xl`), `rounded-pill` (= `full`). New code uses
  the steps.
- `rounded-2xl` / `rounded-3xl` are banned (the guard counts them): Tailwind's
  2xl (16 px) reads larger than the token `xl` (24 px). Use `lg` / `xl`.

## 8. Typography

- **Faces:** `font-sans` (default, body and UI) and `font-display` (serif, for
  brand-moment headings only: landing hero, empty-state titles, about,
  celebration numbers, year-recap slide titles).
  The year recap's slides keep three type roles apart, all from the slide kit
  (`features/memories/recap/slides/kit/`, see "Recap stage"): the slide title (`SlideTitle` in
  `kit/chrome.tsx`: serif display semibold on the stage ladder, UI language, never `lang="ja"`),
  her words (`HerText` / `HerVertical` in `kit/HerText.tsx`: the reading serif, always
  `lang="ja"`) and the app's narration (`Eyebrow` and `Stamp` in the sans, `SlideSub` in the
  display serif at 18 in `text-secondary`, all in the UI language and never marked Japanese, so
  none reads as her words). The multi-member opening (`OpeningSlides.tsx`) uses the same frame and ladder: the `warm` ground, a centred 960 × 616 column, `SlideTitle` 46 and `SlideSub`; star captions are sized in container units capped at 16 stage px. It plays through the same story player (`recap/Opening.tsx`): member names as `lang="ja"` (sans under a star, serif 22 over a title), role titles as neutral `bg-expressive-soft` sans 16 chips (up to four in one column, more in two, an odd last one centred); the stars are drawn at most 56 stage px, and when one star carries the first-message label every star keeps that line, so a row's stars stay level; that label is never cut: one line (`whitespace-nowrap`) centred on its star, wider than the cell when a large roster needs it (each cell clips only its height, `overflow-y-clip overflow-x-visible`; the label line under every other star is empty, so it covers no neighbour's caption, and the column's 160 px side margins keep it on the stage); its stars are one equal size in `text-primary` (never the yellow favourite star, never sized by message volume), laid out by `starGrid` in a size-container grid whose star and caption sizes are container units, so every member fits the stage at any roster size (names truncate, stars never clip). The container-unit sizing needs CSS that has no token, so it lives in named `tailwind.config.js` utilities rather than arbitrary values: `recap-star-grid` (the size container: `--star-cols` x `--star-rows` equal cells, at most 9rem a row and 10rem a column, so a few stars stay compact), `recap-star-size` (the star, `--star-size`) and `recap-star-label` (the captions, `--star-label` at line height 1.2, `STAR_LINE_HEIGHT`); the slide sets the four variables from `starGrid`. `size-em` sizes an inline icon (the oshi heart) to one text height. `font-reading` is the Japanese serif for blog titles
  only; post bodies stay in the sans.
- **Per UI language** (`design/fonts.ts`, `fontStacks`): the UI language picks
  the glyph set. Every face is self-hosted from the `@fontsource-variable/*`
  packages (bundled into `/assets` in `unicode-range` slices; no font host).
  The Japanese faces load with every entry point; another language's faces are
  their own stylesheet chunk, requested when that language is applied
  (`faceLoaders`). `installLanguageFonts()` runs once in `shell/main.tsx` and
  again on every language change.

  | UI language | Sans | Serif |
  |---|---|---|
  | `ja` | Noto Sans JP Variable | Noto Serif JP Variable |
  | `zh-TW` | Noto Sans TC Variable | Noto Serif TC Variable |
  | `yue` | Noto Sans HK Variable | Noto Serif HK Variable |
  | `zh-CN` | Noto Sans SC Variable | Noto Serif SC Variable |
  | `en` | Noto Sans Variable | Noto Serif Variable |

  Every stack falls back to the Japanese stack.
  Every stack, `font-mono` included, ends with `glyphFallback` (`tokens/type.ts`): our own faces in
  `design/glyphFallback/`, built by `scripts/build_glyph_fallback.py`, for member text no other font
  draws (a mark on a Japanese dot, borrowed scripts, emoji newer than Windows). A new font stack
  must end with it too, or that text shows boxes. A saved poster embeds the face that holds a
  character and its marks together (`pickFontFaces`).
- **Japanese content rule:** `[lang="ja"]:not(html)` in `@layer base`
  (`frontend/src/index.css`) switches the font variables to the Japanese
  families for any element marked `lang="ja"`, whatever the UI language. It is
  scoped to marked content, not `<html>`, so the UI's stacks keep working.
  Companion rules (`:is([lang="ja"], [lang="zh-TW"], [lang="zh-CN"],
  [lang="yue"], [lang="en"]):not(html)` followed by `.font-reading` or
  `.font-display`) keep the serif reading and display faces on marked titles
  (the base rule would otherwise win on the same element and render them sans).
  The same content rule exists for `zh-TW`, `zh-CN`, `yue` and `en`
  (translations shown in their own glyphs), and the companion rules apply to
  all five languages. The stacks come from the CSS variables
  `--ds-font-sans-<lang>` / `--ds-font-serif-<lang>` that `writeLanguageStacks`
  (`design/fonts.ts`) writes from `fontStacks`; index.css never copies a stack.
  A translation's faces load when it is shown (`loadLanguageFaces`).
  Translations are upright in CJK (`isCjkLanguage`); English blog translations
  stay italic.
  Marked so far: message text, member names (member list, chat header,
  bubbles, profile card, call screen), letter text and voice transcripts. Blog
  content (post titles, bodies, member names on cards, in the reader, in the member
  select and the timeline) is marked too. Dialogs mark member names and message text
  in favourites and the media gallery (lists and their viewer captions), letter text, search results
  (member, room, blog title, snippet) and filter chips, and group names shown as data
  (add service, the settings marker chip). Entry screens mark the ToS article quotes, group names on the landing cards and the sync chip, and member names in the sync's unresolved list. UI chrome is never marked.
- `design/fonts.ts` imports Noto Sans JP and Noto Serif JP statically, because
  Japanese content always needs them.
- **Sizes** (`text-*`, size / line height): `text-caption` 11/16,
  `text-small` 13/20, `text-body` 14/22, `text-title` 16/24,
  `text-heading` 20/28, `text-display` 32/40 (brand moments only),
  `text-reading` 16/28 (long-form reading, blog posts only).
- Use Tailwind's `tabular-nums` for stats, times and counters.
- Headings that wrap use `text-balance` (EmptyState, landing); long prose
  `text-pretty` (blog bodies); Japanese titles `phrase-break`
  (`word-break: auto-phrase`, blog reader and feed cards, and the `InfoTip` note). Never on `*`: both
  have a layout cost.

## 9. Buttons and states

`Button` and `IconButton` (`design/primitives/Button.tsx`).

| Variant | Look | Rule |
|---|---|---|
| `primary` | `bg-accent-gradient`, white bold text, glow shadow | at most one `primary`, `warning` or `danger` per screen and one per dialog (each dialog counts on its own) |
| `tonal` | `bg-accent-tonal`, dark accent text | reserved: no production call site. Do not use it for secondary actions under the colour rule (those are `secondary` or `ghost`); never competes with primary |
| `secondary` | white, neutral border, neutral text | cancel and so on |
| `ghost` | text only, `text-secondary`, `hover:bg-sunken` | neutral secondary / tertiary action; never the group colour (matches `IconButton` ghost) |
| `warning` | `bg-status-attention`, white text | a cautionary confirm; takes the place of the primary |
| `danger` | `bg-status-danger`, white text | a destructive confirm; takes the place of the primary |
| `overlay` | `bg-viewer-control` | controls on the dark viewer |

Buttons have a minimum height (`min-h-8` / `min-h-10`) and never wrap their label.

`IconButton` (an `aria-label` is required) has `secondary`, `ghost`, `overlay`,
`accent` (a floating action, e.g. the chat's unread arrows) and `soft` (the
accent on its subtle tint, filled on hover: the group rail's actions). `shape`
is `circle` for floating buttons (`overlay` and `accent` by default) and
`rounded` (12 px) for inline ones. Sizes: `sm` (`h-8`) and `md` (`h-10`). It takes `disabledReason` like `Button`
(focusable, 40 %, the reason as title and description).

| State | Rule |
|---|---|
| default | as specified per variant |
| hover | `hover:brightness-106` and `hover:-translate-y-px`; the glow grows (`shadow-accent-glow-hover`) |
| pressed | `active:scale-97` and `active:brightness-94`; the glow shrinks |
| focus-visible | 2 px `ring-accent` with a 2 px `ring-offset-surface` gap. **Exception, buttons on the expressive header** (the dialog close button, the chat header ⋯): no accent on the title layer, so `ring-expressive-header-focus` with `ring-offset-0`. That ring is the header text colour on a gradient header (the same colour as `ring-expressive-header`) and the group's strong title tone (step 700) on a light title header (Sakurazaka: `#a72f5d`, 6.5:1 on white, where the pale title text is only 2.4:1) |
| loading | `loading` prop: a decorative `Spinner` (`sm`, `tone="current"`) is overlaid in the centre, the label stays (at `opacity-0`) so the width does not change, clicks are swallowed, `aria-busy` is set |
| loading, reduced motion | the glyph stops and moves to the leading edge (`motion-reduce:left-1 motion-reduce:right-auto`), the label stays readable at `motion-reduce:opacity-60` (nudged clear of the glyph with `motion-reduce:translate-x-2`, a transform, so the width is unchanged): never an icon alone |
| selected | `bg-accent-subtle` background + `border-accent-border` + `text-accent-strong` text |
| **disabled** | **keeps its colour** at 40 % opacity, no shadow, `cursor-not-allowed`, and **always shows a reason** |

- `disabledReason` (a translated string) makes the button `aria-disabled`: it
  stays focusable, the reason is its `title` and its `aria-describedby` text,
  and clicks do nothing. A native `disabled` **without** a reason logs a
  development warning.
- **`Pill` and `Switch` take `disabledReason` too**, with `Button`'s contract: the
  control is `aria-disabled`, stays focusable and dims (`Pill` 40 %, `Switch`
  50 %, `cursor-not-allowed`), the press or the change is ignored inside the
  primitive, and the reason is its `title` and its `aria-describedby` text. On
  all three a caller's own `aria-describedby` is kept in front of the reason, a
  reason wins over a caller's native `disabled` (the held control stays
  focusable), and a caller's own `title` is kept when there is no reason. A
  caller that passes a bare `aria-disabled` without the prop gets the dimming
  only: the press still goes through. `?view=design` shows a held sample of
  each.
- **A held setting also says why in the page.** Where a settings page holds
  controls (the notification settings while Notifications is off), the reason
  is one muted line (`text-small text-muted`) in the page as well as the
  tooltip: one line for a group whose held controls share the reason, placed
  under the group's heading before the controls, else one line in the held
  control's row. A `Switch` given that line's id as `reasonId` is described by
  the line in place of its own hidden copy, so the reason is read once (its
  `title` stays). A native `select` stays natively disabled (a held select
  would still open and seem to take a pick) and points `aria-describedby` at
  the line.
- **A swallowed press is logged where it can be traced.** A press that a held
  `Button`, `IconButton`, `Pill` or `Switch` ignores (and a press on a `Button`
  while `loading`) leaves one `control_blocked` breadcrumb when the caller tags
  the control with a `logTarget` code: `kind`, `reason` (`held` or `loading`)
  and `target` (the tag). An untagged control logs nothing.
- **Greying out is banned** (grey background, grey text): it looks broken.
- **Forms never disable the submit button** (login, add service, setup). They validate
  on click and show what is missing. Setup logs a missing folder as `entry_validation` (`surface` `setup`, `reason` `missing_folder`).

## 10. Brand moments

Brand moments are for waiting, starting, finishing and looking back
(`design/primitives/`).

- **`EmptyState`** (`icon`, `title`, `description`, `action`): a fixed
  pattern. A `bg-expressive-soft` circle (aurora in brand context, group 50 →
  100 in group context) holding a line icon in `text-muted` (the pre-D2 grey), a `font-display` title, one
  sentence and one action. `StatusBlock` draws its `empty` kind with it (the hint is its sentence, `action` its action); the chat's no-conversation screen uses it too, and so does the Talk sidebar's failed-load state (a `CloudOff` icon, a reassuring sentence and a `secondary` Retry). A meaning icon keeps its own colour (the blog feed's Favorite-filter heart stays oshi).
- **`Atmosphere`** (`fade`): L2. Three drifting orbs (`bg-expressive-orb-*`,
  `animate-orb-drift-1/2`, `animate-orb-breathe`) behind its children.
  Each orb is a square box (a width plus `aspect-square`, never a separate height),
  so the circular gradient ends inside its `rounded-full` box and never shows a
  straight edge. `fade` wraps only the orb layer in `mask-fade-y` (transparent at
  the top and bottom edges, a `tailwind.config.js` utility) for a short box that
  would otherwise cut the orbs flat; About's hero uses it.
  Low-density screens only. The blog feed pairs its orbs with a `bg-frost` header
  (L2: orbs + frosted glass); the reader is L0 and has no glass. The feed's
  All / Favorite filter is one segmented control (see "The blog feed").
- **`CelebrationToast`** (`title`, `description`, `icon`): tier B. A solid
  sheet toast (`bg-sheet`, `animate-toast-in`; the caller positions it, typically bottom-right) with one aurora shimmer (`animate-shimmer`)
  and ten sparkles (`animate-sparkle`). `role="status"`.
- **`MilestoneCard`** (`value`, `label`): tier C. A card in the timeline
  (`font-display` number with `tabular-nums` in `text-primary`, `bg-expressive-soft`
  surface with an accent border, no glow, `animate-pop`) with 26 pieces of short confetti (`animate-confetti`) in the
  context accent colours.

Celebration events (tiers B and C only; there is no full-screen tier):

| Event | Context | Tier | Form |
|---|---|---|---|
| First complete sync | brand | B | toast + one shimmer + about 10 sparkles; once ever |
| A member reaches 1,000 / 5,000 / 10,000 messages | group | C | the next time that chat opens, a milestone card in the timeline + confetti of at most 1.2 s in the group colours |
| Subscription day 100, then every full year | group | C | the same card |
| Member birthday | group | C | later, together with the Memories project |

Rules: each event is celebrated once; a celebration never blocks input and
never needs dismissing; with `prefers-reduced-motion` only the static card
shows (the motion classes carry `motion-reduce:` variants). The primitives
exist and are shown on `?view=design`.

Wiring:

- **First complete sync:** `FirstSyncToast` (`shell/components/FirstSyncToast.tsx`) at the
  bottom right on the toast layer for 6 s, `pointer-events-none`, in brand scope, with the
  saved message count from `GET /api/archive/stats` when known. Shown once, after the
  first-launch sequential sync when every service finished (`shell/firstSyncCelebration.ts`,
  pref `first_sync_celebrated_at`). Breadcrumb `celebration` (`target` `first_sync`,
  `outcome` `shown`, or `skipped` with `reason` `already_celebrated` / `sync_cancelled` /
  `sync_failed`). The sequence itself logs `sync_sequence` (`outcome` `all_complete` /
  `partial` / `none` / `cancelled`, `count` of finished services); Cancel ends the whole
  first-launch sync, not just the running step.
- **Milestones:** `useMilestone` (`features/messages/milestones.ts`) decides once per chat
  open for member chats (not group chats); pref `celebrated_milestones`. The first time a
  chat is seen its already-reached milestones are recorded silently; then at most one card
  per open (a messages milestone first, else a days one). A milestone not shown waits for a
  later open, and an empty room seeds nothing. `MilestoneFooter` shows the card in
  `MessageList`'s `footer` slot, after the newest message. Breadcrumb `celebration`
  (`target` `milestone_messages` / `milestone_days`, `outcome` `shown` with `count`, or
  `seeded`, or `skipped` with `reason` `no_messages`).

Other brand moments: first launch (ToS, the login carousel, setup and the first sync) sits on `EntryBackdrop` (`shell/components/EntryBackdrop.tsx`: the brand orbs over `bg-window`, also behind a blocking sync); the boot screen is brand with an ink spinner and no orbs (it shows on every launch); the landing page is a brand sheet on the orbs with a serif `text-display` heading. About opens on a hero of brand orbs under its aurora header (logo, `text-display` serif wordmark, version) and the tagline, credits and repository link. About shows only SakaDesk's own information; the archive statistics (`GET /api/archive/stats`, `core/modals/archiveStats.ts`) now feed only the first-sync toast, and the personal-summary view is their long-term home (ROADMAP P1.1 Phase 4).

## 11. Motion and elevation

- `motion.duration` (`design/tokens/motion.ts`): `fast` 150, `base` 200,
  `glide` 400, `landing` 1400, `toast` 350 ms. Utilities: `duration-fast`,
  `duration-base`, `duration-glide`, `ease-standard`
  (`cubic-bezier(0.2, 0, 0, 1)`). framer-motion reads numbers:
  `transition={{ duration: motion.duration.base / 1000, ease: motion.easing.standard }}`.
- `motion.loading` is wait timing, not an animation: `reveal` 200, `slow` 3000,
  `verySlow` 10000, `minVisible` 400 ms (CSS `--ds-loading-reveal`, `--ds-loading-slow`,
  `--ds-loading-very-slow`, `--ds-loading-min-visible`). See "Loading and waiting".
- Every animation is 150-200 ms. The listed exceptions: `duration-glide`
  (scroll glides, and the blog feed caption card's hover nudge through
  `transition-caption`), `animate-landing` (1400 ms, the landed-row highlight),
  the ambient orbs' 22-34 s drift (`animate-orb-drift-1/2`,
  `animate-orb-breathe`), About's easter egg (`animate-heart-float` 800 ms,
  `animate-heartbeat` 1.2 s), and the celebrations: `animate-toast-in` 350 ms
  (the toast entrance), `animate-shimmer` 1.2 s, `animate-shimmer-sweep` 1.4 s (the looping
  loading sweep on a Favourites video placeholder; hidden under reduced motion),
  `animate-progress-indeterminate` 1.4 s (the indeterminate `ProgressBar` segment; a static
  segment under reduced motion), `animate-pop` 500 ms,
  `animate-confetti` 1.2 s, `animate-sparkle` 900 ms, the year recap's slide motion
  (`animate-fan-in` 500 ms on the `ease-standard` curve, and on the recap stage
  `animate-recap-ring` 2.6 s, `animate-recap-pulse` 1.8 s, `animate-recap-grow` 600 ms, `animate-recap-mark` 900 ms and `animate-recap-push` 8 s, see "Recap stage"; every recap
  slide's motion holds while the player is paused through `animation-play-state`), and the blog feed's
  original motion (`duration-lift` 500 ms, `duration-zoom` 700 ms and the
  caption's `transition-caption` on the feed tile, `duration-lens` 300 ms on the
  timeline rail's zoom; see "The blog feed"). All stop or become static with reduced motion
  (`motion-reduce:`).
- `animate-reveal` (a fade in with an 8 px rise, `duration-base`) is for cards
  appearing in a feed and for a sheet dialog entering; pair it with
  `motion-reduce:animate-none`.
- Three shadow levels, `shadow-pill`, `shadow-card`, `shadow-sheet`, stay
  neutral. The blog feed tile keeps its original shadows (`shadow-tile`,
  `shadow-caption` and their logo-glow `-hover` forms). L1 glows are coloured through the accent `glow` role
  (`shadow-accent-glow`, `shadow-accent-glow-hover`, `shadow-accent-unread`).
- `bezierEasing` in `design/tokens/motion.ts` evaluates the standard curve in JS.

## Reference (kept from v1)

### Scales

| Scale | Utilities |
|---|---|
| Spacing | Tailwind default scale (`p-4` = 16px), multiples of 4px only |
| Layout helpers | `justify-safe-center`, `items-safe-center` (centre inside a scroller without clipping its start), `scrollbar-stable` (a scroller whose content height changes under the user) |
| Group-only roles | `bg-group-canvas`, `bg-group-title`, `bg-group-title-bar`, `text-group-title`, `border-group-bubble`, `decoration-group`, `ring-group-logo`, `animate-landing` |

### Which primitive when

| Need | Use |
|---|---|
| Group background behind everything | `Canvas` |
| Main content area or dialog body | `Sheet` / `Modal` |
| A boxed item on a sheet | `Card` |
| Tab or filter | `Pill` (`selected`: `bg-accent-subtle`, `text-accent-strong`, `ring-accent-border`; `tone="oshi"` for a 推 filter; `tone="star"` for a ★ favourite filter: a neutral `bg-sunken` / `text-primary` / `ring-strong` selected state beside the yellow `text-semantic-star` icon, never the accent). The blog feed's All / Favorite is its own segmented control (see "The blog feed") |
| Unread count | `Badge count={n}` (hidden at 0, `99+` cap, unread glow) |
| Person or member | `Avatar` (`selected`: accent ring with a white gap + halo; a muted look or hover zoom goes on the image via `imgClassName` / `imgStyle`, never on a wrapper, so the ring stays sharp and in place; an archived avatar drawn small gets `resizedAvatarUrl(url, useAvatarWidth(<drawn CSS px>))`, a resized copy matched to the screen density, never the ~1000 px original) |
| Timeline date | `DatePill` (`sticky` inside scrolling timelines) |
| Action | `Button` (variants in section 9) |
| Icon-only action | `IconButton` |
| Feature-rail entry | `RailItem` |
| A short note on how something on screen is meant or counted | `InfoTip` (a small neutral ⓘ button with the dark app tooltip; see "Tooltips and info tips") |
| Dialog, sheet or dark viewer | `Modal` (`tone="viewer"` for photos and videos). A sent letter opens in `LetterViewerModal`, a wide sheet (not the dark viewer, because the letter's full text is read beside the image): the image on a `bg-sunken` stage, the text in message type, and the photo viewer's footer (a neutral date link that jumps to the letter in the chat, the `n / total` counter, older / newer buttons and ← / →, always in time order (› / → newer, from the chat and from the newest-first Sent letters list alike), and with golden finger a ghost Download). Clicking the image opens it in the dark viewer on top for zoom and golden-finger copy / download; Escape returns to the letter |
| Menu or dropdown of actions | `Menu` + `MenuItem` (`radio` for one-of options) |
| On/off setting | `Switch` |
| Text field / choice | `Input` / `Select` |
| Text of several lines | `Textarea` (controlled; the translated `label` is shown above the box and names it; `hint`, `error` and the count sit below and describe it). The field look with `rounded-md` corners. `error` marks the field and says what is wrong. `countMax` turns the count on (`12 / 4,000`, in code points; `countedText` is what it counts when the limit measures only a part of the text, as in a form that trims); a text past the limit is never cut, the count turns `text-semantic-danger` and the form says so on submit |
| Loading, empty, error or timeout of a pane, block or dialog | `StatusBlock` (see "Loading and waiting"); a Memories view reaches it through `MemoriesStatus` (below). It is the only status component: the older per-feature ones are gone |
| A layout-shaped placeholder while a first load runs | `Skeleton` inside a `StatusBlock` `skeleton` |
| A small wait that does not gate content (a row, a play control) | `Spinner` after `useDelayedLoading` |
| A long job, or a known total | `ProgressBar` (indeterminate until the total is known) |
| A refresh or step inside a loaded view | `BusyContent` around the kept content (`useKeepPrevious`) |
| Empty list or screen | `EmptyState` |
| Image still loading | `Skeleton` (`shape="tile"`, or `SafeImage` `skeletonClassName` with `SKELETON_PULSE` and `bg-sunken`); keep the `<img>` laid out at `opacity-0`, never `hidden`, so `loading="lazy"` can fire |
| Video or voice buffering / failed | `useMediaPlayback` (`core/media/useMediaPlayback.ts`). Buffering (waiting for data while playing): a `Loader2` spinner with `animate-spin motion-reduce:animate-none`, centred over the video in `text-viewer` (`role="status"`, `common.loading`), or in place of the voice player's play icon (`aria-busy`). Failed: a neutral message (`videoPlayer.playbackError` / `voicePlayer.playbackError`, never danger red) with a Retry (`common.retry`) that reloads the element at the same position and plays: on the video a `bg-viewer-scrim` panel with an `overlay` Button, on the voice player a `text-secondary` caption with a `ghost` Button. Every `<video>` / `<audio>` element gets its source through `useMediaSource` (`core/media/mediaElement.ts`), which releases it (pause, drop `src`, `load()`) before the source changes and on unmount; viewers key the player by source. One exception: in the chat list a voice that still plays when its row is unmounted is kept, in a hidden holder, by the voice keeper (`core/media/voiceKeeper.ts`), which gives it back to the row or stops and releases it. The one detached preload `Audio()` in `preloadAudio.ts` has no element to hook, so it is released manually |
| Low-density screen background | `Atmosphere` |
| One-time celebration | `CelebrationToast` / `MilestoneCard` |

Screen-specific components (message bubble, member grid cell, chat header)
are composed from these in the feature folder. They are not primitives.

### Dialogs

Every dialog renders through `Modal` (`design/primitives/Modal.tsx`) on the dialog layer
(`design/dialog/`). The frame is `role="dialog"` with `aria-modal`, and it is named by
`title` (the visible h2), `aria-label` or `labelledBy` (an element inside a bare dialog).

| Prop | Values |
|---|---|
| `tone` | `sheet` (default: a level-1 sheet, `bg-sheet rounded-xl shadow-sheet` on `bg-scrim`) or `viewer` (dark, full screen, on `bg-viewer-scrim`; photos and videos) |
| `layout` | `standard` (header with the title and a ghost close button, body, footer) or `bare` (children straight in the frame: search, the profile card, the entry flows) |
| `scope` | `inherit` (default: the scope in `ScopeContext`: brand from a `BrandScope` or a brand `Modal`, or a group scope a parent provides with `ScopeContext.Provider`, else the active group) or `brand` (applies `brandScopeStyle()` and provides the brand context to nested dialogs) |
| `header` | `expressive` (default: the context's gradient header and bar, L1; `ConfirmDialog` uses it too, with a semantic icon tile), `plain` (a quiet white header; the member timeline uses it) or `console` (a dark ink header, `bg-console` / `text-console`, no bar and no group or brand colour; Developer Diagnostics only) |
| `icon` | A decorative lucide icon before the title, in the header text colour; plain dialog icons are drawn at 20 px, while `ConfirmDialog` passes its own 32 px semantic tile (drawn as given). Only the standard layout with a title draws it (`Modal` ignores it, with no title or in the bare layout). Used by Calendar, Favorites (star), Sent letters and the letter viewer (mail), Background (palette), Media gallery and Blog photo gallery (image), Report issue (bug) and Diagnostics (terminal); `ConfirmDialog` passes its icon tile |
| `placement` | `center` (default) or `top` (15 vh from the top: search) |
| `dismissible` | `true` (default); `false` for flows that must not be skipped (ToS, setup, sync, a missing save folder): no close button, and Escape and the backdrop do nothing |
| `closeLabel` | Required whenever the dialog has a close button: `t('common.close')`. Without it there is no close button |
| `logId` | Required on every dialog: its `DialogLogId`, which logs the `dialog` open / close breadcrumbs (data loads inside log `dialog_load`; the report dialog's own steps log `report_flow`) |
| `footerDivider` | A `border-subtle` hairline and 16 px above the footer, for a long body that scrolls under it (Diagnostics) |
| `toolbar` | Standard layout only (the bare layout ignores it, with a development warning). A non-scrolling strip between the header and the body (the media gallery's tab bar): opaque `bg-sheet`, outside the scroller so the scrollbar starts below it; a body with sticky headers under it takes `pt-0` and the headers stick at `top-0` |
| `bodyRef` | Standard layout only. A ref to the scrolling body element, for callers that must move its scroll (the media gallery resets it to the top when the tab changes) |
| `titleClassName` | Extra classes for the title (the member timeline sets `text-accent-strong` on its plain header) |
| `initialFocusRef`, `onKeyDown`, `headerExtra`, `footer`, `className`, `bodyClassName` | first focus, the content's own keys, header extras, footer actions, frame and body classes |

- **Escape** goes to the **top-most** dialog only, which closes and claims it
  (`preventDefault`) so the incoming-call overlay does not also decline. It is skipped when
  the key was already handled, during IME composition (`isComposing` / key code 229) and
  while something is fullscreen (the browser leaves fullscreen first).
- **Non-dismissible dialogs do not claim Escape:** a handler further out (the call overlay)
  still sees the key.
- **Focus** moves into the dialog on open (`initialFocusRef`, else the frame) and is restored
  to the opener on close, after the commit. **Tab is trapped:** it cycles over the frame's
  tabbable elements in DOM order, and focus that lands outside the top-most frame is pulled
  back (except in a menu).
- **The rest is inert:** while any dialog is open, `#root` and every dialog below the top one
  carry `inert` (`dialogStack.ts`), so clicks and a screen reader's virtual cursor stay in the
  top dialog too, not only Tab. Dialogs, portaled menus and the lifted call render in `<body>`
  outside `#root` and stay usable; anything rendered inside `#root` (a toast) does not respond
  while a dialog is open, so it waits (`useAnyDialogOpen`): the settings error toast appears
  once the dialogs close. The start-up notice is the one message that does not wait (see
  "Layering").
- **Nested stacks:** dialogs stack in opening order (`dialogStack.ts`), even when a parent
  and a child open in the same render. Each level is `Z_INDEX.DIALOG` + depth ×
  `Z_INDEX.DIALOG_STEP`, the body scroll is locked while any dialog is open, and closing the
  top one returns focus and Escape to the one below.
- **Scrims:** `bg-scrim` behind sheet dialogs, `bg-viewer-scrim` behind the dark viewer.
  Never `bg-black/NN`.
- **Motion:** a sheet dialog enters with `animate-reveal` (`motion-reduce:animate-none`).
- **Header title:** `text-title font-bold` in the header text colour (white on a title
  gradient, the official title colour on Sakurazaka's white header, dark on the brand
  aurora), as the pre-D2 dialog header.
- **Content:** a dialog has at most one `primary`, `warning` or `danger` Button, confirms are
  `ConfirmDialog` (expressive header of its opener's context, the warning / danger / info
  meaning in a semantic icon tile, a `secondary` Cancel where focus starts, then `primary`,
  `warning` or `danger`; `busy` keeps it open and blocked while the confirmed action runs) and
  never `window.confirm`, and loading, empty and
  error states are `StatusBlock` (`variant="dialog"`; spinner `text-accent`; the error tile is
  `bg-semantic-danger-icon`, the empty state `EmptyState`; `retryVariant` is
  `secondary` by default and `primary` for the gradient retry the blog dialogs use).
- **Hidden feature:** Inside a feature kept mounted behind another one (`useFeatureActive()` false,
  `design/featureActive.ts`), `Modal` and `Menu` render nothing; their open state is kept, so
  they come back with the feature.

### Loading and waiting

Every wait must look like loading: never a blank area, never a control that seems to ignore the
click. The timing lives in `motion.loading` (`design/tokens/motion.ts`); the hooks in
`design/loading.ts`; the primitives in `design/primitives/`.

| Elapsed | What the user sees |
|---|---|
| 0–200 ms (`reveal`) | Nothing new; the previous content stays, so fast loads never flash. Only a button's pressed state and an optimistic change apply at once |
| ≥ 200 ms | The indicator for this kind of wait (table below) |
| ≥ 3 s (`slow`) | One line of specific "still working" copy, `text-small text-secondary` (default `loading.slow`) |
| ≥ 10 s (`verySlow`) | Why it is slow (default `loading.verySlow`), plus Cancel when the job can be cancelled, or progress: a determinate `ProgressBar`, or an indeterminate one next to the explanation when there is neither (decision D-L1). The rest of the screen stays usable |
| Timeout (per surface) | `StatusBlock kind="timeout"`: Retry, with copy that differs from a failure. Never an endless spinner |

A shown indicator stays at least 400 ms (`minVisible`; `settleDelay(elapsed)` gives the hold).

**Hooks** (`design/loading.ts`):

| Hook | Use |
|---|---|
| `useLoadingStages(active, { surface?, startedAt? })` | `{ stage, waitMs }`: `hidden` → `shown` → `slow` → `verySlow`; resets when `active` turns off. With `surface` it logs `ui_wait` once for `slow` and once for `very_slow`. Measured on `performance.now()`, and an early timer is re-armed, so a wait never sticks. Keep `startedAt` stable (state or a ref): a new value restarts the wait |
| `useDelayedLoading(active)` | true from `reveal` until `active` is off and the indicator has shown `minVisible`; for indicators that do not gate content |
| `useKeepPrevious(data, { scope, loading })` | `{ shown, stale }`: while loading, the last ready payload of the same scope (`stale: true`); a new scope keeps nothing. Pass a primitive `scope`; `data` may be rebuilt every render |
| `settleDelay(elapsedMs)` | ms to hold a finished result so a shown indicator stays `minVisible` |
| `logWait(surface, phase, waitMs)` | the `ui_wait` breadcrumb (`surface` a code `^[a-z0-9_]{1,40}$`, `phase` `slow` / `very_slow` / `timeout` / `cancelled`, `wait_ms`); never throws |

**Primitives:**

| Primitive | Props | Look |
|---|---|---|
| `Spinner` | `size` `sm` / `md` / `lg` (`h-4` / `h-6` / `h-8`), `tone` `accent` / `muted` / `current` / `viewer`, `label` (default `loading.label`), `labelVisibility` `auto` / `always` / `compact`, `decorative` | lucide `Loader2`, `animate-spin motion-reduce:animate-none`; `role="status"` named by its label. `decorative` (aria-hidden, no role, no label) only next to visible text that describes the wait |
| `Skeleton` | `shape` `line` / `block` / `circle` / `tile`, `tone` `sunken` (default, `bg-skeleton-veil`: the primary ink at 12 % (`--ds-overlay-skeleton`), a veil that darkens whatever it sits on, so tiles show on sheets, cards, the sunken band and cover-tinted bands alike) / `paper` (`bg-skeleton`) / `data` (no colour; the caller paints `style`), `className`, `style` | `SKELETON_PULSE` (`animate-pulse motion-reduce:animate-none`); always `aria-hidden`, the parent carries `role="status"` and a label |
| `StatusBlock` | `kind` `loading` / `empty` / `error` / `timeout`, `surface` (a `ui_wait` code), `variant` `pane` / `dialog` (default) / `block` / `fill` / `inline`, `title`, `hint`, `icon`; loading: `label`, `skeleton`, `slowHint`, `verySlowHint`, `onCancel`, `cancelLabel`, `progress`, `stage` (previews only); empty: `title` (required), `action`; timeout: `onRetry` (required); error: `onRetry` (give it whenever the load can run again; without it the alert shows with no button); both: `retryLabel`, `retryVariant` | loading: an empty `role="status"` box with `aria-busy` (same size) until `reveal`, then (without `aria-busy`, so the label, the slow line and the explanation are announced) the skeleton or an accent spinner, then the hints, Cancel (ghost) and bar as in the timing table. error: `role="alert"`, danger icon tile, `loading.error`, Retry (`secondary`). timeout: `role="alert"`, neutral `Clock` tile (`bg-sunken text-muted`, never danger), `loading.timeout` + `loading.timeoutHint`, Retry. empty: `EmptyState` |
| `ProgressBar` | `value` (0..1; null / undefined = indeterminate), `label` (required, the accessible name), `valueText`, `size` `thin` / `sm` / `md` (`h-0.5` / `h-2` / `h-4`), `showLabel`, `labelClassName` | `bg-sunken rounded-full` track, `bg-expressive-progress` fill (`transition-all duration-base`, none under reduced motion); indeterminate: a `w-1/3` segment on `animate-progress-indeterminate` |
| `BusyContent` | `busy`, `label`, `children`, `className`, `contentClassName`, `inertWhileBusy` | keeps the previous content, `aria-busy` (with `inertWhileBusy` also `inert` and `pointer-events-none` at once, for kept content whose clicks would act on the old selection); after `reveal` the content dims to `opacity-60` and a thin indeterminate `ProgressBar` sits on the top edge (no pointer events). Under reduced motion its label shows on a small `bg-sheet` pill under the bar, never painted straight over the content |

Variants of `StatusBlock`: `pane` fills a flex pane (`flex-1 p-6`: Memories, chat), `dialog`
sits in a dialog body (`px-6 py-12`), `block` is a fixed `h-72` block, `fill` fills the scroll
area (`h-full min-h-96`, a `lg` spinner), `inline` is one row (`sm` spinner with its label
visible, `text-small text-secondary`; error and timeout drop the icon tile and use a ghost Retry).

**Memories views** (`features/memories/shared/`): `useMemoriesQuery` reports `failure`
(`timeout` / `error`), `stale` (kept payload) and `polling` (a quiet `refreshWhile` reload is
pending), and holds a visible result for `settleDelay` so a revealed indicator stays `minVisible`
(`settle: false` commits on arrival: the album months and month bands, so a D4 fetch slot frees the
moment its answer lands).
`MemoriesStatus` maps a query onto `StatusBlock` (surface `memories_<view>`, the Memories slow /
very-slow copy, `memories.common.loadError` or the `memories.common.timeout` copy, Retry). A step
inside a loaded view (timeline month, On This Day month-day, 那一天, calendar month, album person
or filter) passes `keepPrevious: { scope, isEmpty }` and wraps the kept body in
`BusyContent busy={query.stale}` (`inertWhileBusy` for the timeline, On This Day and 那一天). An
empty payload is never kept (the next selection shows the loading state, never "nothing here"),
and a failed load forgets the kept payload, so its Retry shows the loading state too.
`MemberPane` takes `status` / `onRetry`: six `Skeleton` rows after `reveal`, or an inline error /
timeout line with Retry below the 「全員」 row.
The hub's first load reserves the moment's place from mount (`min-h-48`), draws a `Skeleton block`
shaped like the On This Day card from `reveal`, the Memories slow line at 3 s and
`memories.home.firstVerySlow` with an indeterminate bar at 10 s (no Cancel: the entry cards stay
usable and never move at the reveal). Under the title an empty `role="status"` region is always
mounted; while the board on screen is `refreshing` and still re-polled it holds one row in the
inline `StatusBlock` look (decorative spinner beside the visible line, no second live region, shown
at once) saying it is still gathering. When the polling
ends at its cap (`pollCapped`) the line drops quietly and logs `ui_wait` `timeout` once.
An album band without its grid shows its skeleton in the very grid box of the real grid, measured
with `useGridColumns`: its `minHeight` reserves `ceil(cells / cols)` rows at the measured tile edge
(one cell per item, plus one pinned ★ when the month has a favourite and the filter pins them), and
at most 12 `Skeleton tile`s pulse (the `minHeight` sits on the wrapper, so the grid box stays the
real grid's and its rows stay packed at the top). Bursts and further favourites are unknown until the grid lands,
so a month with them can still change height then. On a warm reopen the top band takes the page's
newest-month prefetch: it holds its reveal until that prefetch settles or `PREFETCH_REVEAL_MS`
(1 s) after the band mounts (then the normal skeleton and its `minVisible` apply; a hold that
outlasts the normal reveal logs `memories_skip` `album_prefetch` `prefetch_reveal_held`), and no
other band's fetch starts until it has landed or failed; the member list, the ribbon colours and the
thumbnail status are asked for only then too (at most 1.5 s later), the `MemberPane` showing its
loading rows and the ribbon each month's cover tint meanwhile. The first open of a session and every
other band keep the normal timing. Before `reveal` the box is the same size, empty;
under reduced motion the label floats as a pill over the tiles, so it never changes the height. A
shown band skeleton stays `minVisible` for display only (the answer reaches the album's cache on
arrival, which frees the D4 fetch slot, and the loader unmounts, so a band that leaves and returns
never refetches; the band settles, and a ribbon jump re-aligns, after the real grid commits). Band
errors and timeouts are inline with Retry. Slow copy is not repeated per band: one page-level wait
line floats as a pill over the top of the bands (`memories_album_month`; its clock starts at the
oldest band still waiting), with `memories.album.waitSlow` at 3 s and
`memories.album.waitVerySlow` plus a thin indeterminate bar at 10 s.

Which primitive for which wait:

| Kind of wait | Pattern |
|---|---|
| First load of a page or pane with a known layout (chat, sidebar, member pane, album month, binder, hub moment) | `StatusBlock` with a layout-shaped `Skeleton` |
| First load with an unknown layout, or inside a dialog | `StatusBlock` with its spinner |
| Refresh, filter or step inside a loaded view (month, year, member, sync refresh) | `BusyContent` (keep-previous: dimmed content plus a top `ProgressBar`) |
| Image, video still or thumbnail | the media pipeline's `MediaTile` (below), or `SafeImage` with a `Skeleton` look until migrated |
| Media playback (video, voice, radio) | `useMediaPlayback` buffering: a `Spinner` on the play control, never a lit "playing" state before sound |
| Small write (favourite, setting, cover, capsule) | Optimistic UI plus a row `Spinner` after `useDelayedLoading`; revert plus a quiet error |
| Button-triggered job under about 10 s (login, export PNG, pull) | `Button loading`, with Cancel kept enabled |
| An action that needs data still loading (the year poster's Save while a picked photo is prepared) | the button held with a `disabledReason` that names the wait (`recap.poster.preparingPhoto`, "Preparing this photo…"), shown and announced once, by the surface the wait concerns (the poster preview's own line, see "Recap stage", poster page); a bounded wait, after which the action goes on without the data (the poster draws the photo as it is) |
| Long job (sync, export, upgrade, index build, transcription) | `ProgressBar` (indeterminate until a total is known), phase copy, Cancel |
| Background work the user did not trigger (hub refresh, search index, blog backup) | `StatusBlock variant="inline"`, never blocking |

**Reduced motion:** nothing spins, pulses, sweeps or fades. A spinner becomes a static glyph
**with a visible label** (`labelVisibility="auto"` shows it through
`motion-reduce:not-sr-only`), never an icon alone; an indeterminate `ProgressBar` shows its
label the same way, and so does a `StatusBlock` drawn with a `skeleton` (the placeholder stops
pulsing, so its label shows from `reveal`). The only exception is `labelVisibility="compact"`, for media tiles and
bubbles under 160 px, where the label stays in the accessibility tree only.

**Media hand-off** (the media pipeline's `MediaTile` and its grid build on these, with no
shimmer or spinner of their own):

- The placeholder layer is `<Skeleton shape="tile" tone="data" style={{ backgroundColor: meta?.color ?? undefined }} />`,
  or `tone="sunken"` when there is no colour; it is static under reduced motion.
- Under reduced motion a tile still waiting after `reveal` shows
  `<Spinner size="sm" tone="muted" labelVisibility="compact" />` centred. `Spinner` has no
  reduced-motion-only mode: `MediaTile` itself wraps it in `hidden motion-reduce:inline-flex`
  (so it shows only under reduced motion, where the skeleton stops pulsing) and gates it with
  `useDelayedLoading`. Do not add a `Spinner` variant for this.
- A failed tile uses the media plan's own retry state. Grid-level states (first page, more pages,
  pre-generation running) use `StatusBlock` (`variant="dialog"`, surfaces `media_gallery` /
  `blog_gallery` / `memories_album`), or a `ProgressBar` for the "Preparing thumbnails… done / total" row.
- The fade-in stays `transition-opacity duration-base ease-standard motion-reduce:transition-none`.

**Media tile** (`core/media/grid/MediaTile`, built in M5): the photo's mean colour is runtime
data, so it is applied through `style` on the placeholder `Skeleton` (`tone="data"`), the
documented data-driven exception like the album band tint; never as a class or a literal. The
colour sits on the pulsing layer, not on the tile box, so the pulse stays visible. When the meta
store has a 16 px preview, an `aria-hidden` `<img>` with `blur-placeholder scale-110 object-cover`
(the `blur-placeholder` token, 12 px) pulses on top of it. The thumbnail mounts at `opacity-0` and
fades to `opacity-100` with `duration-base ease-standard`; with `motion-reduce` there is no fade
and no pulse, and the compact spinner above stands in. A failed picture shows a quiet
`bg-sunken text-muted` state (an image-off glyph and `loading.error`; a ghost Retry only where the
tile is not already inside a button, and it retries by itself when scrolled back into view),
never an empty box. A video without a poster is the `Film` tile (`bg-sunken text-muted`); a grid
never mounts a `<video>`. A gallery that wraps each tile in its own button keeps the tile's
`onFail(retry)` handle and calls it when a failed tile is clicked, instead of opening the viewer;
`MediaTileButton` does this for the galleries and, through the tile's `onStateChange`, switches the
button's accessible name to the retry action while the tile is failed. The rule itself is
`useTileRetry()`, which the Memories album's photo tiles and burst-sequence frames use too, naming
a failed tile `memories.album.retryTile`. Only a tile whose click would show that same file
retries: a burst stack always opens its sequence (named `memories.album.openBurst`; its still
still shows the failed state), where each frame owns its retry. Tiles in a portalled dialog or
viewer sit under `MediaGridContext.Provider value={null}`, so they observe against the viewport,
not the grid's scroll container. Every Memories still is a `MediaTile` through `MemoryThumb`
(with `px`); `loading="eager"` (the recap poster export and the recap slides) is the synchronous
`<img>` variant with no pulsing placeholder, using a `v` the meta store already holds, and a failed
eager tile is a plain `bg-sunken` box with no caption (it is decorative or baked into an export).
A `MemoryThumb` without `px` is the original file as a plain `<img>`. The album shows
`PregenProgressBar` at the end of its filter row (its status reads log `memories_load`
`album_pregen`, through `usePregenProgress`'s `log` parameter, not as a dialog load).
For the grid-level states, `core/media/grid/galleryStatus.ts` has `useHeldLoading(active)` (keeps
the first-load `StatusBlock` mounted until `minVisible`), `pregenProgress(status, service)` (the one
"thumbnails are still being prepared" rule, shared with Settings: `{done, total, paused}`) and
`usePregenProgress(active, service)` (polled from `/api/media/status` only while the gallery shows
thumbnails and pre-generation runs or is paused; each activation reads afresh and logs one `ok`).
`PregenProgressBar` draws it in a gallery footer: "Preparing thumbnails… done / total" as a thin
bar, or, while the worker is paused (a sync, a refresh, a blog backup or the gallery itself in
use), "…paused · done / total", dimmed, so a bar that is not moving never looks frozen. Settings
shows the same states as a line (a spinner only while running).

**Breadcrumb:** `ui_wait` (`surface`, `phase`, `wait_ms`) is allow-listed in
`utils/clientLog.ts` and `backend/api/client_log.py` (a `ui_wait` phase must be one of the four
codes; `wait_ms` is a non-negative integer on every event). Ids and codes only.

### Developer surfaces

The hidden Developer Diagnostics panel uses no brand or group colour in its chrome, on purpose, so it
is unmistakable next to user screens (it still sits in brand scope for any nested dialog): a dark ink `Modal` `header="console"`, a terminal icon in
`text-console-prompt`, a monospace uppercase "Hidden Panel" badge (`bg-console-badge`,
`text-console-badge`), a solid ink Copy JSON button (`Button variant="secondary"` with a
`bg-console text-console` override, kept dark on hover and when disabled) and the log block in
`bg-console text-console-muted font-mono` (errors `text-console-error`, warnings
`text-console-warning`). The `console` tokens (`color.console`, `--ds-console-*`) hold the
pre-D2 panel's values; use them for developer tooling only.

### Date-search calendar

`CalendarModal` follows the Japanese wall-calendar convention (owner decision, R-h):

- **Week** starts on Sunday. Sundays and Japanese public holidays (祝日, from the offline
  `@holiday-jp/holiday_jp` dataset through `utils/jpHolidays.ts` `holidayName()`) are
  `text-calendar-holiday` (`#DC2626`, 4.8:1 on white), Saturdays `text-calendar-saturday`
  (`#2563EB`, 5.2:1); the weekday header labels use the same colours, the other labels
  `text-muted`. These are fixed meanings ("semantic over context"): they never follow the group
  accent. Out-of-month days are uniformly `text-muted opacity-80` (3.3:1), without weekend colour.
- **Day tooltip:** a day's holiday name (in Japanese, `lang="ja"`) and its item count show in the
  dark app tooltip (`bg-toast text-viewer`, as the feature rail's) above the cell on hover and
  keyboard focus (below it in the first row, so it never covers the weekday header or gets
  clipped); edge columns align it to their edge. The holiday is part of the day's accessible
  name ("3, 文化の日") and the count is its accessible description.
- **Month title:** numeric in Chinese, Cantonese and Japanese (`2026年11月`), "November 2026" in
  English (`calendar.monthYear` with `calendar.months.*`; the picker's month grid uses the same
  month names).
- **Year / month picker:** the month title is a button (`aria-expanded`) that swaps the day grid
  for a year list (the first dated year, or the last ten years when there are no dates, up to
  this year; the selected year is scrolled into view) and a 12-month grid. Years and months with dates are `text-primary` (months with
  the accent dot), the others `text-muted` but still selectable; the selected year and the
  month on screen are the state (`bg-accent-subtle text-accent-strong`). Picking a month, the
  back button or Escape (claimed, so the dialog stays open) returns to the day grid, and
  focus goes back to the title. Opening the picker moves focus to the month on screen; opened
  while the dates are still loading, focus stays on the title and moves into the picker once it
  renders (unless the user has moved focus elsewhere). `calendar_picker` breadcrumbs: `phase` `open` (`count` years),
  `select` (`has_target`: the month has dates) and `back` (`reason` `escape` / `button`).
- **Free date picker:** in Dates mode, `selectAnyDay` makes every day selectable and
  `text-primary` (On This Day's 日付をえらぶ picks any month-day); dated days keep their count, and
  the year / month picker shows every year and month as available. `initialMonth` (any mode)
  sets the month shown on each open (On This Day opens on the month being viewed).

### Menus

`Menu` (`design/primitives/Menu.tsx`) is a level-2 popover (`bg-card rounded-card shadow-card`)
with `role="menu"` and an `aria-label`. Opening focuses the first enabled item that is not
destructive (an item with a `disabledReason` is skipped unless all have one; a `destructive`
item, marked `data-destructive`, is never the opening focus, so Enter right after a right-click
cannot remove anything); when no such item exists the menu itself takes focus and logs
`menu_open_focus` (`outcome` `container`). Items show the 2 px accent ring, inset, on keyboard
focus only; mouse hover keeps `bg-sunken`. Its parts:

- `MenuItem`: a `rounded-sm` row with an optional icon; `radio` + `selected` for one-of
  options (`menuitemradio`), `destructive` for a danger action. `disabledReason` keeps the
  item focusable (`aria-disabled`) at 40 % with the reason as tooltip and description; a
  click is swallowed and logged (`menu_item_blocked`). A plain `disabled` item also keeps
  its colour at 40 %.
- `MenuLabel`: a small heading over a group of items.
- `MenuSeparator`: space between groups, never a line.

Uses: a **point** menu (context menus pass `point` and an `estimatedSize`; it is portaled to
`document.body`, fixed, clamped to the viewport and on `Z_INDEX.POPOVER`), a **dropdown**
anchored inside the frame and positioned by the caller (`Z_INDEX.DROPDOWN`), and a
**popover** the caller portals itself (`layer="popover"`, the player menus).

Keys: the menu takes focus on open; ↑ / ↓ / Home / End move between enabled items; Enter
and Space activate; Tab and an outside mouse-down close it; focus returns to the trigger
(`returnFocusRef`). Escape is handled in the **capture phase**, before a dialog sees it, and
only by the top-most open menu (`menuStack.ts`), so a menu inside a dialog closes alone. The
menu stops its keys from bubbling to a dialog around its trigger (the viewer's arrows).

A text field's suggestion list is not a `Menu` (focus must stay in the field): give it the
same surface classes and `role="listbox"`. While it shows it joins the same stack and takes Escape
in the capture phase, so Escape closes the list and not the dialog around it (search's member list,
whose items are Tab stops in a `role="group"`).

Inside a feature kept mounted behind another one (`useFeatureActive()` false,
`design/featureActive.ts`), `Modal` and `Menu` render nothing; their open state is kept, so they
come back with the feature.

### Tooltips and info tips

The app has one tooltip look: the neutral dark note (`bg-toast text-viewer`, `text-caption`,
`rounded-md shadow-card`), never the accent or the group colour. A **name tooltip** repeats a
control's name (the feature rail's `RailItem`, the calendar's day): one line, `whitespace-nowrap`,
`aria-hidden` (the name is already on the control), shown on hover and keyboard focus after a short
delay.

`InfoTip` (`design/primitives/InfoTip.tsx`) is for a short note that explains something on screen
(how a figure is counted): a disclosure, so neutral. Its control is a 24 × 24 `<button>` with
lucide's circled i (`Info`, 16 px) in `text-secondary`, `text-primary` on hover and focus, with the
app-wide 2 px focus ring; `label` is its accessible name. The note wraps at `max-w-xs` (20 rem,
`text-pretty break-words`, and `phrase-break` so Japanese breaks between phrases, never mid-word), is `role="tooltip"` and the button's `aria-describedby`, and stays in
the DOM while hidden (`invisible`), so it is read as the description when the button takes focus
(never through a live region). It shows on hover, on keyboard focus and on a press; a press (click,
Enter, Space) pins it open, a second press hides it. It hides on Escape (claimed only while open,
in the capture phase like `Menu`; focus stays on the button), on blur, on pointer leave when not
pinned, on a press outside, and while its feature is hidden (`useFeatureActive()`). A press on the
note's own text (to read or select it) keeps it open: the blur that follows is skipped, and the note
hides on the next Tab (the capture `keydown` hides it on Tab whenever the button does not have focus,
as that Tab can leave the page without a `focusin`), once focus lands outside the button and the
note, or on the next press outside. The pointer can
move onto the note: its layer touches the button (the 4 px gap is the layer's own padding). No
timeout (WCAG 1.4.13). The note is portaled to `document.body`, `position: fixed` on
`Z_INDEX.POPOVER`, centred on the button below it (above it when there is no room below; beside it,
right then left, in a window too short for both) and clamped inside the window with
`clampToViewport`, so no ancestor's `overflow` clips it. When no side has room it goes below or
above, wherever there is more room, and may run past the window's edge: it never covers its
button, so the button stays reachable. It is
placed again on scroll and resize while open, and it closes (a pin ends) once the button leaves
the visible area of the window or of a scrolling ancestor (an `IntersectionObserver` on the button),
so a note never stays clamped at the edge without its button. It fades in and out on `duration-fast`: opacity and
visibility share one transition (`transition-[opacity,visibility]`), so visibility turns visible as
the fade in starts and hidden only once the fade out ends; a closed note leaves hit testing at once
(`pointer-events-none`) and the accessibility tree once faded. With reduced motion there is no fade
either way (`motion-reduce:transition-none`). In forced colours the note keeps an edge through the
`shadow-card` hairline and the system colours, on an opaque `Canvas` background (the forced-colours
rule on `.bg-toast`, shared by every surface on the token: its alpha would otherwise let the row
behind it show through); the button's focus shows as the `Highlight` outline. Use: the memoir header's "together for N days" (`memoir-together-info`).

### Tour spotlight

`Spotlight` (`design/tour/`) shows one step of a guided tour: the window is dimmed with `bg-scrim`
panels around a lit rectangle (the target plus 6 px, kept inside the window) with a neutral
`ring-2 ring-surface`, and a level-2 card (`bg-card rounded-card shadow-card`, `w-80`) sits beside
it. Without a target one panel covers the window and the card is centred. A target that is removed,
hidden or outside the window is not lit either, and the card stays where it was. The caller passes the
element and every string, translated; Next is the one `primary` button, Back `secondary`, Skip
`ghost`. With `busy` (the next step is being got ready) Next shows the button spinner after
`motion.loading.reveal` and takes no click; Skip and Escape keep working.

- **Layer.** Portaled to `<body>` at `Z_INDEX.TOUR`, in brand scope. It is the exception to "open
  dialogs with `Modal`": it stays off the dialog stack and never makes `#root` inert, so the app,
  or a dialog the tour opened, stays as it is behind it. Use it for tours only.
- **Input.** Its layer takes every pointer event. While it shows, every key but Tab is kept from
  the app, and so is Ctrl + wheel. Enter / → is next, ← back, Escape skip; with the focus on Skip or
  Back, Enter presses that button instead, and Space presses whichever button has the focus; no other
  key acts, and a key with Ctrl, Alt or Meta is swallowed and does nothing. A held key acts once (its repeats are swallowed; Escape's still skip). The card is a `role="dialog"`
  with `aria-modal`; Next takes the focus on mount and on every step change, and Tab cycles inside
  the card. The caller gives the focus back when the tour ends.
- **Placement.** `placeCard` tries right, left, bottom, then top, 12 px from the lit area and from
  the window's edge. Only when no side has room does the card cover part of the lit area.
- **Following.** The lit area is measured on every frame, so it follows a target that moves for any
  reason (a dialog's reveal, content loading above it).
- **Motion.** The panels, ring and card glide between steps (`duration-base ease-standard`); with
  reduced motion they change at once. In forced colours the ring is a 2 px system-colour outline.

### Cross-group markers

In lists that mix groups (search results and their member filter chips), a 6–8 px dot shows
each row's group in that group's logo colour. The colour is data:
`groupMarkerStyle(getServicePrimaryColor(service))` (`features/search/groupMarker.ts`) sets
`--ds-group-marker` on the dot and `bg-group-marker` draws it (default `transparent`). No other
element uses another group's colour.

### Member penlight colours (data-driven exception)

The blog reader's corner wash uses the current member's two penlight colours from member data
(`getMemberPenlightHex`), never a literal. `memberWashStyle()` (`features/blogs/memberWash.ts`)
sets `--ds-member-wash-1/2` on the wash element, and the `bg-member-wash` utility mixes them at
`--ds-member-wash-alpha` (`memberWash.alpha`, 10 %). Both default to `transparent` (no wash for
the mascot or an unknown member). `resolveWash` also reports why there is none
(`mascot`, `no_member_data`), logged as `blog_fallback` (`target`: `card_thumb` or
`wash`; `reason`: `image_error`, `mascot`, `no_member_data`). No other element uses
member colours.

### The blog feed (the original look)

The blog feed keeps its original design (commit `e4e4118`), restored with tokens after the
D2b replacements were rejected. Its values live in `design/tokens/blogFeed.ts`.

- **Feed tile** (`BlogCard`): the photo tile fills the whole 3:4 card (`rounded-md`, featured
  `rounded-lg`; `bg-accent-tile`, the logo 9 % → accent 7 % placeholder; `shadow-tile`; a
  `bg-tile-vignette` fade along the bottom). The caption is a small frosted card
  (`bg-tile-glass`, `border-tile-glass`, `backdrop-blur-lg backdrop-saturate-180`,
  `shadow-caption`) anchored at the bottom-right and deliberately offset past the photo edge
  (`-bottom-2 -right-2`, padding `px-2.5 py-2`, `rounded-sm`, 95–150 px wide; featured
  `-bottom-3 -right-3`, `px-3.5 py-3`, `rounded-md`, 130–200 px). It holds the date in small
  caps (`text-tile-date`, `uppercase tracking-wider text-muted`), the serif title
  (`text-tile-title`, `font-reading`, `lang="ja"`) and the member name (`text-tile-name`,
  `text-accent-strong`, `lang="ja"`); featured cards use the `-lg` sizes. On hover the card
  lifts 6 px (`duration-lift`, 500 ms), a blurred `bg-accent-aura` glows behind it, the tile
  shadow becomes `shadow-tile-hover` (logo-colour glow), the photo zooms to 105 %
  (`duration-zoom`, 700 ms) and the caption nudges 4 px up-left with `shadow-caption-hover`.
  The caption uses `transition-caption` (a `tailwind.config.js` utility, as e4e4118's inline
  transition): `transform` on `ease-spring` and `box-shadow` on `ease`, both `duration-glide`
  (400 ms), so only the nudge overshoots, never the glow. Reduced motion keeps the hover look
  (aura, glows) but nothing moves: no transitions, no lift, zoom or nudge
  (`motion-reduce:hover:translate-y-0` and the like). Focus shows a
  `ring-2 ring-inset ring-accent` over the photo.
  The caption's min / max widths (`min-w-[95px] max-w-[150px]`, featured
  `min-w-[130px] max-w-[200px]`) are arbitrary width values on purpose: fixed layout sizes the
  guard allows, copied from e4e4118, with no matching spacing step.
- **All / Favorite filter** (`RecentPostsFeed`): one segmented control, not two pills. A grey
  track (`role="group"`, `rounded-full bg-segment-track`, black at 5 %; `p-0.5` plus a
  transparent 1 px border for the original 3 px inset, `gap-0.5`) holds two `aria-pressed`
  segments (`rounded-full px-3.5 py-1.5 text-segment font-medium`, 12 px). The unselected one
  is `text-muted` on the track (`hover:text-secondary`); the selected one is a raised white pill
  (`bg-pill shadow-segment`) in the oshi colour (`text-semantic-oshi`; the Favorite heart
  `text-semantic-oshi-solid`), for All as well, as in the original: the control is the 推 filter.
- **Resting line** (`RecentPostsFeed`): while the backend says that blog checks are resting,
  one line under the filter says so (`role="note"`, `text-small text-secondary`): a note, not
  an alert, so no icon, no accent, no danger colour, no live region and no countdown. It has
  one text per kind (the site is busy, the site cannot be reached, anything else) and, while
  posts are listed, a second sentence that they stay listed. During a rest an empty feed shows
  no empty text, under All and under Favorite, because an empty list proves nothing then; only
  the "anything else" kind keeps a quiet Retry (`Button variant="secondary" size="sm"`), since
  reading the stored list again can help there. When the rest ends while the feed is on
  screen, the feed checks once by itself.
- **A post whose time is not known** (`date_only` on the row: only its day came from the
  site's list) shows that day as it is in Japan, with no time and no conversion to the local
  time zone, and is grouped under that day, month and year. Every blog date goes through one
  helper (`formatBlogRowDate` / `blogRowDate` in `utils/dateFormatters.ts`): the card, the
  reader header, the timeline rail, the member timeline, the navigation footer and the photo
  gallery. A blog search result carries no such mark, so a result at exactly 0:00:00 in Japan
  is read as a day-only post (`blogSearchResultDate`).

- **Timeline rail** (`TimelineRail`): the current post is a `bg-accent-strong` dot with
  `shadow-accent-beacon` (the strong colour glowing at 38 % / 25 %). After an 800 ms dwell the
  fisheye zoom shows the original "light through a lens": the `border-subtle` track widens from
  2 to 3 px and a 20 px `bg-accent-lens` band (a radial glow of the strong colour at 8 %)
  fades in (`ease-out`, as e4e4118) over the magnified zone, centred by `--ds-rail-lens-y` (set
  on the element from the last zoom centre, kept in state). Unlike e4e4118, which removed it at
  once, it also fades out on leave. The 3 px zoomed track is `border-l-[3px]`, an arbitrary
  border width kept on purpose: Tailwind has no 3 px border step and the value is e4e4118's. The hover ring is `border-accent-strong` when
  zoomed (`border-strong` otherwise) and the tooltip glows with `shadow-accent-glow`. The zoom
  transitions run `duration-lens` (300 ms): track width, year markers and dot `ease-in-out`,
  the lens `ease-out`; none with reduced motion.

### Memories keepsake surfaces

The Memories screens (hub, memoir, On This Day, album, favorites) show the fan's keepsakes on
neutral materials. Their values live in `design/tokens/memories.ts` and are written as
`--ds-mem-*` variables; none of them follows the group accent.

| Utility | Variable | Use |
|---|---|---|
| `bg-memories-paper` / `border-memories-paper` | `--ds-mem-paper` / `--ds-mem-paper-line` | Letter and polaroid white (a warm paper, never pure white) and its hairline. |
| `bg-memories-cork` | `--ds-mem-cork` | The favourites cork board base. |
| `bg-memories-washi` | `--ds-mem-washi` | Translucent washi tape pinning a polaroid. |
| `bg-memories-foil` | `--ds-mem-foil` | The holographic sheen of a special card, built from the aurora stops (`aurora.stops`). |
| `bg-memories-ruled` | `--ds-mem-ruled` | The ruled lines of a 特別な日 postcard's back: a paper-line hairline every 20 px, the `text-small` line height (pair it with `bg-local` in a scroller). |
| `shadow-memories-polaroid` | `--ds-mem-shadow-polaroid` | A polaroid lying on a surface. |
| `border-memories-silhouette` | `--ds-mem-silhouette` | The dashed outline of an unearned card (`border-dashed`), the neutral `border-strong` value. |
| `sepia-memories-1/2/3` | `--ds-mem-sepia-1/2/3` | A photo aged by its year (see below). |
| `bg-memories-rarity-n` | `--ds-mem-rarity-n` | Gacha N rarity: the neutral `border-strong` value. |
| `bg-memories-rarity-r` | `--ds-mem-rarity-r` | Gacha R rarity: a warm rose gold, its hue well away from the magenta oshi pink. |
| `bg-memories-rarity-sr` | `--ds-mem-rarity-sr` | Gacha SR rarity: the foil's gold, a gold sheen through the aurora peach stop (not the star yellow). |
| `bg-memories-night` / `text-memories-night-ink` | `--ds-mem-night` / `--ds-mem-night-ink` | The voice radio's night surface (deep navy into the brand ink, lit by the aurora lavender) and the text on it (the aurora sky stop). |
| `bg-memories-night-top` | `--ds-mem-night-top` | The night's top colour as a flat band: the radio page's header, which so ends in the colour the station's night begins with (13.3 : 1 for the night ink). |
| `bg-memories-onair` | `--ds-mem-onair` | The radio's ON AIR lamp: a warm red-orange, apart from danger red. Non-text only (a lamp dot on the night surface); there is no text utility. |
| `bg-memories-sky` | `--ds-mem-sky` | 彼女の24時間's vertical sky: dawn, day, dusk, night. |
| `bg-memories-note` | `--ds-mem-note` | A 時光膠囊 sticky note: a warm paper yellow, apart from the favourite star. |

- **Sepia by age.** `sepiaClass(year)` (`features/memories/shared/sepia.ts`) gives a keepsake
  from this year no filter, last year `sepia-memories-1`, two years ago `sepia-memories-2` and
  three or more years ago `sepia-memories-3` (full sepia). Years are counted in JST. Apply it to the photo or card, never to text
  you need to read at full contrast. `sepiaClass` returns literal class names from a lookup, so
  Tailwind sees them; never build a `sepia-memories-${n}` name at runtime.
- **Foil only for special cards.** `bg-memories-foil` marks a binder card the catalogue flags as
  foil (`foil: true`) and a gacha SR card, and nothing else: not hover states, not headings, not
  the hub.
- **These Memories surfaces are semantic.** Rarity, night, on-air, sky and note have fixed meanings
  and never follow the group accent; none of them reuses the oshi pink, the favourite star yellow
  or danger red. Group colour stays for identity, the current state and one primary action. The
  on-air lamp is an indicator, not an error: never use it for failures (that is
  `semantic-danger`). Rarity colours mark a gacha card's tier only.
- **Inks on the fun surfaces.** On `bg-memories-night` use `text-memories-night-ink` (at least
  4.5:1 over the whole gradient). The on-air lamp is a non-text indicator (at least 3:1 on the
  night). Rarity fills, `bg-memories-note` and the light top of `bg-memories-sky` take the
  ordinary dark text roles (`text-primary`); the night end of the sky carries no text.
- **Paper, cork and tape are materials, not colours.** Use them for the surfaces they name; text
  on them uses the ordinary text roles.
- **Album colour ribbon and month tint (data-driven exception).** Like the member penlight
  colours, the album's monthly colours are runtime data (`#rrggbb` probed from her photos),
  applied through `style`, never written as literals in source, and used by exactly two
  elements: the colour ribbon's segments take the `/album/colors` values as their background,
  and each month band (`album/MonthSection.tsx`) is tinted from its own `cover_color` as
  `color-mix(in srgb, <colour> 18%, transparent)` (spec 8: the band tint comes from the cover
  photo). A `null` colour falls back to the neutral `bg-sunken` segment in the ribbon and, for a
  band, to no fill: a hairline paper band (`border-memories-paper`) on the page's paper.
- **The album** (`features/memories/album/`): month bands each open with the month's
  `MonthHeading` (the band's `h2`: the month as a serif `Figure` and its count; the band's
  `section` is named by it through `aria-labelledby`) and hold a polaroid
  cover (`bg-memories-paper`, `shadow-memories-polaroid`, her nearby words in `font-display
  text-small` on one line, no caption without words) and a square grid; photos are aged with
  `sepiaClass` by year. A ★ photo wears the yellow `text-semantic-star` and, except under the
  ★ filter (where every photo is one), spans 2×2 with a `bg-memories-washi` strip; a burst of
  three or more is one stacked still with 「{{count}} 枚」 (the star on the stack and beside the
  frame when it holds a ★) that opens the sequence (`Modal`) with each caption beside its frame.
  The month is said once, always by the band's heading. A tile's hover / focus caption is a frosted card (`bg-frost
  backdrop-blur-frost`). Stills come from the thumbnail route (`thumbnailUrl`, full file on
  error); a video still mounts its player only while in view. The filters are `Pill`s, the ★
  one `tone="star"`. The ribbon on the right is a scrubber (click, drag, ↑ / ↓ / Home / End, one
  Tab stop) whose segments share its height; its jumps are instant (never an animated scroll
  through every band) and the tilt is static under reduced motion.
  Cover choice: a picture / video tile's context menu (right-click, the context-menu key or
  Shift+F10, all claimed so the WebView's native menu never opens beside it) is a point `Menu`
  with 「この月の表紙にする」; a burst's sequence frames offer it too. A cover the fan chose (rule
  `override`) sits in a menu button (`role="button"`, `aria-haspopup="menu"`, named by the month;
  the `figure` carries no ARIA) whose click or menu keys offer 「表紙を自動にもどす」. A failure
  shows the dark inline toast (`bg-toast text-viewer`, `role="status"`) over the pane.
- **The calendar album** (`features/memories/calendar/`), on the Memories paper: the page header
  says 「打開任何一天」 and holds the member filter (a `Select`) at its right. Above the grid the
  month row: the month title is a button (`aria-expanded`, the shared `MonthTitleButton` with a
  `MonthHeading` inside) within the month's `h2` (drawn only once the month is known: never an
  empty heading), ‹ / › beside it step to the older / newer month
  (the month on screen stays, dimmed and `aria-busy`, while the next one loads), and at its right a
  quiet line counts the days with photos this month (with today's date when today is in it;
  today follows Japan's midnight and a window that comes back, `shared/useJstToday.ts`). Then the date-search calendar's grid
  (`core/calendar/monthGrid.ts`, `MonthYearPicker`, shared with `CalendarModal`) fills the pane: a
  weekday header in the calendar tones, then 6 × 7 `rounded-md` cells in `grid-rows-6` (no page
  scroll at the smallest window). Every day of the month shows its numeral in the serif (holidays,
  Sundays and Saturdays in the calendar tones). A day with its best photo is a `bg-card shadow-card` button under the photo
  (thumbnail route at the measured cell size; a video-only day shows the clip's first frame with a
  small play mark), the numeral on a `bg-card` chip and the holiday name (`lang="ja"`, truncated)
  on a `bg-frost` chip, with at most five white member dots (`bg-card ring-1 ring-strong`). A day
  with messages but no photo is a paper cell button (`bg-memories-paper`, a hairline
  `border-memories-paper`) whose dots are neutral ink (`text-muted` as a filled `currentColor`
  border). The people count is never printed, only in the button's accessible name. A day without
  messages is an inert paper cell with its numeral. Days of the neighbouring months are not drawn:
  an empty cell, `aria-hidden`, keeps the grid's shape. Today wears a `ring-2 ring-accent-strong`
  and `aria-current="date"` once (on its button, or on the cell of a day that does not open). The
  toolbar, weekday header and picker host are the shared `core/calendar` pieces (`MonthNav.tsx`,
  `useMonthPickerView`), the same as `CalendarModal`.
- **The favorites board** (`features/memories/favorites/`): a `bg-memories-cork` board scrolling
  inside the pane. Text favourites are `bg-memories-paper` notes (her words clamped to six
  lines), photos and videos are paper prints with her words as the caption, voices are paper
  cards whose `VoicePlayer` (and its audio) mounts only on ▶ (`shared/LazyVoice`: one Memories
  voice plays at a time; opening the strip or leaving the page stops it). Each item is held by a
  `bg-memories-washi` strip, names her and the JST date, and leans by a tilt picked from a
  literal class list by its id (`tiltClass`, −2…2°; upright under reduced motion). The board
  carries no ★ on every item (they all are); the film strip (`FilmStrip`, a `Modal`) shows the
  focused message larger on paper with the yellow `text-semantic-star` when it is a favourite,
  its neighbours of that day as dimmed frames, ‹ / › (and ← / →) for older / newer. The focused
  photo or video is a button that opens the media viewer over that day's media. Long boards
  mount only the chunks near the viewport.
- **The voice radio** (`features/memories/radio/`): a paper page whose header is the night band
  (`PageHeader tone="night"`: `bg-memories-night-top`, the colour the station's night begins with,
  so header and station read as one night ground; Back is a night control, see "Memories paper").
  The member pane is on the paper; the station is a `bg-memories-night`
  surface in `text-memories-night-ink` at any hour (the station's brand moment, not a clock).
  The ON AIR lamp is a `bg-memories-onair` dot lit only while sound plays (off: a dimmed
  `bg-current` dot) beside the serif station title. Program cards, the now-playing card and the
  prev / next controls sit on the translucent `bg-viewer-control` (the dark-viewer control
  surface); the picked card wears the accent ring (current state) and ▶ / ❚❚ is the one
  `accent` button. Each card shows at most one number (its track count, once loaded). The
  waveform's bars are `bg-current`, so they take the night ink; they are a still row under
  reduced motion or without Web Audio. Lyrics dim the lines around the current one
  (`opacity-60`) and scroll inside their own box. The cassette tapes take the year's probe colour
  through `style` (the album ribbon's data-driven exception; a `null` year is the neutral
  `bg-sunken` tape) under a `bg-memories-paper` label. The sleep timer is a `Pill` with a `Menu`.
- **The gacha** (`features/memories/gacha/`), parked: its hub card says "Coming soon"
  and no route opens the page. What follows describes the page as built. The capsule machine is
  CSS shapes from tokens: a
  `bg-frost backdrop-blur-frost` dome of capsules over a neutral `bg-card` base with a
  `bg-memories-paper` knob and a `bg-sunken` slot. A capsule's top half is its rarity fill
  (`bg-memories-rarity-n/r/sr`, from a literal lookup), its bottom half paper; the history row
  repeats the capsules with their JST pull dates and scrolls inside itself. The knob turns by
  drag, click, Enter or Space and shows 「今日はあと {{count}} 回」 under it, or 「また明日」 at 0
  (never the number). The capsule rolls out (`duration-base`) and the card opens; under reduced
  motion both fade. The card is `bg-memories-paper` with `shadow-memories-polaroid`: the rarity
  label in its fill with the reason line, her words, photo or voice (`LazyVoice`), her name and
  the message's real JST date and time, the context link (the film strip) and the ★ in the yellow
  `text-semantic-star`. SR wears the still `bg-memories-foil` sheen with one `animate-shimmer`
  sweep (removed under reduced motion).
- **The memoir binder** (`features/memories/memoir/`): each shelf has a serif Japanese title
  (`lang="ja"`, an `h3` under her name, Japanese in every language) and a localised subtitle.
  Every card has a condition line for its silhouette. An earned card is a
  `bg-memories-paper` print with `shadow-memories-polaroid`: her photo or her words (four lines),
  the date and the serif title. An unearned card is a locked `PaperTile` (a dashed
  `border-memories-silhouette` edge, transparent, the card radius) with the condition, for an
  anniversary a quiet days-to-go line (never 0) and, when there is progress, a thin `bg-sunken` bar
  filled with the neutral `bg-skeleton` (never danger; the bar itself carries no digit). A foil
  card (earned only) has a still `bg-memories-foil` sheen under its face and one `animate-shimmer`
  sweep over it (`motion-reduce:hidden`: under reduced motion only the still sheen stays). The
  graduation card's memorial foil never sweeps. The あなた shelf shows an envelope and the fan's
  date, never her words, and opens the fan's own letter. The 記念日 shelf's subtitle and its cards'
  conditions speak of the days walked together ("Milestones along the way", "On day 500
  together"), never of the subscription.
- **特別な日 postcards** (`memoir/Postcard.tsx`, `postcardModel.ts`): an earned 特別な日 card is a
  `bg-memories-paper` postcard (`rounded-sm`, `shadow-memories-polaroid`) with a stamp (a
  `border-2 border-dotted border-memories-silhouette` box on `bg-memories-washi` holding the day's
  lucide glyph in `text-secondary`) and a round postmark (`rounded-pill border border-current
  text-muted`, tilted `-rotate-12`: year and `M.D`, plus the JST clock on a back; the shelf's
  day name sits in the caption under the stack, so nothing is cut inside the circle). On the front
  the greeting (two lines at most), the postmark and the stamp share a `h-14` top zone that her
  words never enter; her words clamp at three `text-small` lines (an ellipsis on a line boundary),
  in a plain block (never as a flex item, which WebView2 blockified to `flow-root`) and capped by
  `max-h-small-3` (three `text-small` line heights). The caption stays above the fanned cards (`z-40`).
  The stack and its caption fill the shelf tiles' `h-52`, so bottom edges line up. A dev-only
  sample (a 3-year stack and its backs, `PostcardPreview`) sits on `?view=design`. Several years stack (at most three layers, the newest on top, resting at `rotate-1`
  / `-rotate-3` / `-rotate-6`); hovering or focusing the stack fans the layers out with
  `motion-safe:group-hover:` / `motion-safe:group-focus-visible:` rotate and translate steps on
  `duration-base ease-standard`, so under reduced motion nothing moves. One focusable button per
  stack, named by the title and described by 「はがき N 枚 ・ years」. Themes come from fixed roles,
  never the accent for decoration beyond pastel: 元旦's 謹賀新年 is `text-calendar-holiday`, the
  birthday card carries a thin `bg-memories-foil` band, the anniversary cards (加入紀念日, the
  subscription anniversary) a thin `bg-accent-subtle` band; the only pink is the ♥
  (`fill-semantic-oshi text-semantic-oshi-solid`) beside her name for the fan's 推し. The card
  detail shows the postcard backs newest first: her words on `bg-memories-ruled bg-local`, the stamp,
  the postmark, the day's photo aged with `sepiaClass` and 「{{name}} より」; each back is an
  `aria-pressed` button (the picked one wears `ring-accent-border`) in one roving Tab stop moved by
  the arrow keys, Home and End, and leans by a still `±rotate-1`.
- **The hub board** (`features/memories/MemoriesHome.tsx`, `home/`): a fixed viewport on a `PaperGround`, the `PageHeader` (`titleSize="home"`, no Back)
  with the same-time line under the title, over one board that scrolls inside the pane when it is
  short, so every card stays reachable at the smallest window. In the recap season (December 1 to
  January 31, JST) an open recap of the season's own year is the **hero** (an older shelf year
  stays a card in the grid) (`RecapHero`): a `PaperTile` with the eyebrow
  "until January 31", the year as an `xl` `Figure`, the personal title's last row (else the
  year's heading: "a year on the same slope" for a 坂 group, "a year walked together" for any
  other, as the recap list's `h1` says) in the semibold display serif (`text-display`), a quiet people line (`text-secondary`; her name `lang="ja"` when it is one
  person), the page's one primary `Button` "Start the recap" and a quiet "My year ›" text link
  (`text-secondary`; it opens the personal poster directly, whose Back then reads the generic
  Back and returns home), and at the right
  a decorative fan of up to five `PhotoCard`s (`aria-hidden`, `hidden lg:flex`). The **today
  row** puts On This Day (5/9) beside the countdown (4/9) from `lg`, one column below. On This Day
  is a `PaperTile`: her name, the rule's serif label (never "today" for a nearby or first
  moment), her words (two lines), "Open this day", a bordered stamp turned `rotate-3` in neutral
  ink (`border-strong text-secondary`, the serif month.day in `text-primary`) and that day's photo
  in a `PhotoCard`, aged with `sepiaClass` (a photo that cannot load hides its frame). The
  誕生日・記念日 card draws the days left as an `md` `Figure`, the occasion in serif and the date
  under it (the button is named by the whole sentence; on the day itself no figure, the "today"
  sentence). The entry cards (`hubCards.ts` registry, in its `HUB_CARDS` order) are left-aligned
  `PaperTile`s: the icon (`text-muted`) and the semibold serif title (`text-heading`) on one row,
  the count as an `sm` ink `Figure` (hidden when the count is zero; the hero's year and the
  countdown are the home's only accent figures) and a one-line description. The favourites card
  is light cork (an `aria-hidden` `bg-memories-cork` layer at `opacity-30` over the white tile:
  `text-primary` 11.3 : 1 and `text-secondary` 5.8 : 1 at its darkest stop, pinned in
  `paperContrast.test.ts`) with the board's `bg-memories-washi` strip; the radio card
  is `bg-memories-night` in `text-memories-night-ink` with its ON AIR tag (the `bg-memories-onair`
  lamp is a non-text dot; the tag is the card's mood, `aria-hidden`, so nothing is read outside
  the card's button). A card can be parked (`parked`): a dashed `PaperTile locked` with a
  quiet title, its description and "Coming soon", not a button (the gacha). Out of the
  season the recap card stays in the grid after the favourites, its ink figure the year. The grid
  is two columns below `lg` and three from `lg`. The group colour appears only on the eyebrows,
  the hero's year, the countdown's days, the one primary button, the hover glow and the focus ring.
- **The time capsule** (`features/memories/capsule/`): the fan's own notes are `bg-memories-note`
  sticky notes under a `bg-memories-washi` strip, leaning by the cork board's id tilt (static; flat
  under reduced motion), body in `text-primary` with the written date in `text-secondary`. The
  body is the fan's words, so it never carries `lang="ja"`. A day view (unless its host passes `showCapsule={false}`) and
  an earned binder card carry a strip of notes with a ghost 「メモを貼る」 button; the editor is a
  plain `Modal` whose textarea uses the field look, shows a remaining count only past 1800 of
  2000 characters (a line without a number at the limit) and asks before 「はがす」. A resurfaced
  note sits beside her message of that day on `bg-memories-paper` (serif 「N年前のあなたが書いたメモ」
  over both), below the hub's today row and above On This Day's year strip.
- **The same-time line** (`home/SameTimeLine.tsx`): a quiet one-line button in the hub's page
  header, under the title, `text-small text-secondary` with the JST clock in `text-muted` and her words in
  `text-primary`, truncated to one line; `hover:bg-sunken`, no group colour beyond the focus ring.
- **初見と今** (`features/memories/thenNow/FirstMeetPanel.tsx`): the memoir timeline's month
  header holds an あの頃と今 `Pill` (ja; zh-TW 初見與現在) (pressed while the rows replace the month). Column heads あの頃 / 今 (ja)
  (serif, her avatar at the time, a `text-caption text-muted` caption), then one row per kind under
  a `border-subtle` rule: the kind label, her first message and a recent one as
  `bg-memories-paper shadow-memories-polaroid` buttons (below `lg` the two sides stack, each with
  its 初見 / 今 label, and the column heads hide) (JST date and clock in `text-caption
  text-muted`, the photo, the voice length or her words in three lines; the older photo wears
  `sepiaClass`), and between them an arrow over the time apart (「1 年 8 天」, `font-display
  text-small text-secondary`, never 0; the voice row adds 「長了 N 秒」 in `text-caption`), under a panel header with the serif title and, on the right (wrapping below when narrow), a
  `text-small text-secondary` subtitle with the whole span. A side opens her day (`MemberDayDialog`). No motion beyond the
  shared lift on hover (`motion-reduce:` none).
- **歷年同一天** (`features/memories/day/YearLanes.tsx`, `yearLanesLayout.ts`): the day view's third mode
  `Pill`. A sticky `w-12` hour axis (`text-caption tabular-nums text-muted`; `z-30`, above the `z-20` year headers, its top cell sticky too so the corner stays fixed both ways) beside one `w-56` column
  per year (a sticky serif year over its date with the weekday and its message count), each a `bg-sunken` lane holding the
  swimlanes' `LaneCard`s placed by JST time of day (`clockLayout`: a busy hour is at least 96 px
  and grows to hold its cards; hours with no message in any year collapse into one 28 px row with
  a dashed `border-subtle` rule and the range 「08:00–15:00」). Year columns are `min-w-56 flex-1`,
  so few years fill the pane; the axis and the lane bodies start `mt-2` below the header so the
  first hour label is not hidden, and the day view's scroller drops its side padding in this mode
  so the opaque axis is flush with its left edge. Neighbouring
  years' matching kinds are joined by an `aria-hidden` SVG of dotted lines in `text-muted
  opacity-60` across the 40 px gutter; an hour quiet in this year but not in another is a
  `border-dashed border-strong` outline with 「這個時段沒有訊息」 in `text-caption text-muted` when
  tall enough. An older year's stills wear `sepiaClass`; with several people each card shows her
  small avatar. The columns keep their width and the day view's scroller scrolls sideways. A picture
  in an expanded card opens the media viewer, as in the day view's other two modes (one hook,
  `shared/useDayMediaViewer.tsx`).
- **彼女の24時間** (`features/memories/day24/`): the memoir's `day24` tab (reached from the link in
  the memoir hero's facts line, neither text tab pressed). A serif title with her name `lang="ja"`, a `text-secondary`
  subtitle, and a narrow `bg-memories-sky` day line (morning at the top, night at the bottom, no
  text on it) beside `bg-card shadow-card` slots: the JST time in serif `tabular-nums`, the year in
  `text-caption text-muted` (both metadata) and her words, still or voice. 🎲 is a secondary
  `IconButton`. A thin day is an `EmptyState` with no number. No animation.

#### Memories paper

The Memories pages sit on warm paper with the group's wash at the upper right. The pieces live in `features/memories/shared/` (plus `Figure` in
`design/primitives/`) and are previewed on `?view=design` under "Memories paper".

- **Ground**: `PaperGround` is `bg-memories-paper` plus an `aria-hidden` layer
  (`[data-memories-wash]`, `bg-memories-wash`, `--ds-mem-wash`) under the content. The wash is the
  group's step-100 tint (`--ds-recap-tint`) at the upper right, written with the group variables
  (`memoriesGroupVars`), so it follows the group scope. `PaperGround` also has a `night` tone
  (`tone="night"`: `bg-memories-night`, `text-memories-night-ink`, no wash) that no page uses: the
  radio is a paper page whose `PageHeader tone="night"` and station surface carry the night.
- **Header**: `PageHeader` is about 96 px tall: a round hairline Back (`IconButton` secondary,
  circle, left out on the home; named by `backLabel` when it leads to a list rather than out of the
  page), the letter-spaced eyebrow "{group} ・ MEMORIES"
  (`text-memories-eyebrow font-semibold uppercase tracking-memories-eyebrow text-accent-strong`; a
  `p`, not a heading; the group's name is `lang="ja"`, the word MEMORIES and the dot are not), the semibold serif title (`font-display font-semibold text-memories-page-title`;
  `titleSize="home"` draws the home's `text-memories-home-title`) which is the page's only `h1`,
  carries `tabIndex={-1}` so a route change can focus it and never shrinks for the subtitle
  (`shrink-0 max-w-full`: cut only when it alone is wider than the row), a quiet subtitle beside it
  that takes the shrink (cut to one line, or with `wrapSubtitle` moved under the title when the row
  is too narrow), a right slot and children under the title row. Back and the right slot sit in boxes as
  tall as the eyebrow and the title (`h-16`, at the top), so a wrapped subtitle or a line under the
  title never moves them off the title row. The eyebrow stays at the left edge, where the wash is
  transparent. On the night tone the band is `bg-memories-night-top` and Back is a night control:
  the translucent `bg-viewer-control` (the station's control fill) with a `text-memories-night-ink`
  icon (7.0 : 1 at rest, 4.95 : 1 on hover, pinned in `paperContrast.test.ts`), the shared focus
  ring and, since its fill is its only edge, the High Contrast hairline (`data-tonal-button`).
- **Type** (fixed px; the interface zoom scales them; `tokens/memories.ts` `type`):

  | Utility | Size / leading | Use |
  |---|---|---|
  | `text-memories-page-title` | 40 / 1.1 | every page's `h1` |
  | `text-memories-home-title` | 54 / 1.05 | the home's title |
  | `text-memories-figure-xl` | 112 / 0.9 | the recap hero's year |
  | `text-memories-figure-lg` | 84 / 0.9 | the calendar's month |
  | `text-memories-figure-md` | 64 / 0.95 | album month headings, the countdown |
  | `text-memories-figure-sm` | 40 / 1 | a card's count, the memoir's figures |
  | `text-memories-eyebrow` | 12 / 1.4 | the eyebrow |
  | `tracking-memories-eyebrow` | `--ds-mem-tracking-eyebrow`, .32em | the eyebrow's spacing |
  | `bg-memories-wash` | `--ds-mem-wash` (group) | the wash layer |

  The utilities are registered in `TW_MERGE_CLASS_GROUPS` (`font-size`, `tracking`, `bg-image`), so
  `cn()` keeps a token colour beside a token size.
- **`Figure`**: a key number as a serif numeral in the accent (`tone` `accent`, `night` or `ink`)
  and the rest of the localised phrase small beside it. It reads as one phrase (an `sr-only` copy;
  the drawn parts are `aria-hidden`). The number is matched as the language formats it and never
  inside a longer number (no digit beside it, and no separator joining it to one, as in "1,707"
  or "1.5"; a comma or full stop that ends a clause, as in "2026, so far" or "Day 376.", is fine). When it is not in the phrase (an English month name), the optional `mark`
  prop (the part to draw as the figure: "November" in "November 2026") is split out the same way,
  the year small and quiet beside it, as with "11" and "月 2026"; the number wins when both are
  found. When neither is found the phrase is drawn once, in the figure face, with no split. The
  numeral or mark never breaks across rows (`whitespace-nowrap`). `MonthHeading` always passes the
  month name it used as `mark`. `rest` sets how the words around the figure are drawn: `quiet`
  (default) small and muted beside it; `title` as part of a title, in the display serif at
  `text-heading` (`xl`, `lg`) or `text-title` (`md`, `sm`), in the same colour. `MonthHeading`
  passes `rest="title"`, so 「月 2026」 reads as part of the month's title, not as a caption.
- **Titles on the paper are semibold** (`font-semibold`, weight 600): every page's `h1`, the
  `SectionHeading`, the pressed `TextTabs` tab, the memoir's name, the hub card titles, the home's
  On This Day heading and the countdown's occasion (both forms; her `lang="ja"` name inside it carries
  `font-display` too, since the `[lang]` rule resets the family to sans). Her words on the home's today card
  are drawn in the Japanese serif (`font-reading`, `lang="ja"`).
- **Pieces**: `SectionHeading` (semibold serif title, small caption, hairline rule; `h2`, or `h3` under a
  person's name), `MonthHeading` (the month as a `Figure`, the muted year, a count outside the
  heading's name, a rule; `as="span"` inside the calendar's title button, which sits inside the page's month `h2`), `PaperTile` (white,
  hairline, card radius, no shadow; `locked` is dashed and transparent), `PhotoCard` (paper border,
  `shadow-memories-polaroid`, a fixed tilt from `PHOTO_TILTS` by index), `TextTabs` (serif toggle
  buttons in a labelled group, the pressed one semibold and underlined in the accent; High Contrast
  marks `[aria-pressed="true"]`) and `MemberPane variant="rail"` (the selected row a white tile with
  an accent bar; from `lg` the count at the right edge of the name line while both fit, and the row
  wraps so the count drops under the name when they do not; below `lg` always under the name as a
  second quiet line; so a name is never cut for a number, and truncates only when it alone is wider
  than the row; the oshi heart keeps its semantic pink). The all row's label ("all favourites") is
  words, not a name: it wraps instead of being cut.
  In both the rail and the default stacked pane the detail under a name wraps onto another line
  when it is too long, never cut with an ellipsis, and only at its spaces (`break-keep`), so
  「ボイス合計 / 2時間30分」 keeps its figure whole.
- **Group colour** is used only for state and identity here: the eyebrow, a page's key `Figure`
  numerals (the home's hero year and countdown figure, the month numerals of the calendar and the
  album, the memoir's together-days figure; every other figure is `tone="ink"`, e.g. the memoir
  hero's binder count and the recap card's year), the selected
  `TextTabs` underline, the selected rail bar, a progress fill (the memoir hero's binder bar) and the
  calendar's today ring (`ring-accent-strong`, 3 : 1 or more on the paper cell and on the card in
  every group, pinned in `paperContrast.test.ts`; `aria-current="date"` once, on the day's button or,
  for a day that does not open, on the cell, which High Contrast outlines in Highlight). Tiles,
  headings, rules and text links are neutral. The calendar's member dots on a paper cell are ink
  (`text-muted` as a filled `currentColor` border, at least 3 : 1 on paper and kept in forced
  colours); on a photo they stay white with a hairline ring.
- **Contrast** (pinned by `design/paperContrast.test.ts`): `text-primary`, `text-secondary` and
  `text-muted` are AA on the paper. On the wash only `text-primary` / `text-secondary` carry small
  text (`text-muted` measures about 4.1 : 1 on the full tint, so never at the upper right); small
  accent text stays at the left edge (Hinatazaka's `accent-strong` is 4.10 : 1 on its tint);
  accent-strong figures (large text) pass 3 : 1 on the full tint.
- **Reflow**: at the 960 px window `lg:` is off. Grids drop to two columns, and decorative right
  blocks (the hero fan, the memoir hero's right block) are `hidden lg:flex`. The memoir hero is
  compact below `lg` (no photo, her name and the together figure with its `InfoTip` on one row, tighter padding), so
  the timeline keeps room above its month rail; the rail's counts move under the names. The hero's
  facts line wraps without a row that begins or ends with its dot: each dot sits in a `w-5` slot
  leading its fact (`pl-5`, one flex item per fact), and the row (`-ml-5`) reaches one slot past an
  `overflow-hidden` wrapper, so the first fact of every row has its slot cut off. The recap's Year
  map pin cards wrap their date line the same way: the number and its date are one item, each
  detail leads with its joiner in a `w-7` slot (`pl-7`), and the row (`-ml-7`) reaches one slot
  past the clip, so no row begins with a joiner (nothing there takes focus, so the clip keeps no
  room for a focus mark).
- **Where it is used**: every Memories page has the `PageHeader` and the `PaperGround`, except the
  recap's opening, its player and its poster pages, which are full-screen pieces of their own:
  - the home (`titleSize="home"`, no Back);
  - the memoir and the album (with `MemberPane variant="rail"`);
  - the calendar;
  - the favorites (the board keeps its cork, `bg-memories-cork`, inside the paper);
  - the radio: a paper page whose header takes `tone="night"` (the night's top colour, where the
    station's night begins; the night ink is 13.3 : 1 there and 7.25 : 1 at the station's lightest
    stop);
  - On This Day (its date steps and date picker in the header's right slot);
  - the day page: the date is said once, the header's title, with the weekday, the holiday and
    the count of messages shown as its subtitle (in 歷年同一天 the title is the month and day
    alone, with no subtitle, as the lanes span several years); the day view under it draws no date line of its
    own there (elsewhere it keeps it);
  - the parked gacha;
  - the recap's member list (the year chevrons in the right slot, the space of a hidden chevron
    kept so the year never jumps; the partial-year line as the subtitle, under the title when the
    row is narrow), and on the same page a member's wait, failed load and quiet card (Back to the
    list in the header) and the wait for the home's "My year" (the loading state, never a flash of
    the list).

  Her 24 hours and the names list are memoir tabs, not pages, and Then and now is a toggle (a pill)
  in the timeline's month header: none has a header of its own. The favorites and the radio keep the default member pane; only the memoir and the
  album use the rail.

### Recap stage

The year recap plays on a fixed **1280 × 800** landscape layer that one `transform: scale()`
fits to the pane. Slides are laid out on that grid in design px: positions and sizes use
Tailwind's arbitrary position / size utilities (`left-[72px] top-[118px] w-[500px]`,
`aspect-[…]`, `rotate-[…]`, `translate-…-[…]`); paddings, margins and gaps snap to the default
spacing scale (at most 2 px drift). Everything else on the layer uses the tokens below, from
`design/tokens/recap.ts`, written as `--ds-recap-*` variables. Outside the stage only the year
and personal posters (artwork of the same family, see below) and the Memories wash, which reads
`--ds-recap-tint` (see "Memories paper"), use them.

- **Fixed px type.** The app's text roles (`text-body`, `text-title` …) follow the user's
  text-size setting; inside a layer that is already scaled they would scale twice. Text on the
  stage uses only the ladder `text-stage-N`, whose sizes are fixed design px with a default line
  height; override the line height only with Tailwind's named `leading-*`. A reference size that
  is not on the ladder snaps to the nearest step (ties go down), and fitted text picks a step,
  never a continuous size.

| Utility | Size / line height |
|---|---|
| `text-stage-11` … `text-stage-18` | 11 / 1.5, 12 / 1.7, 13 / 1.6, 14 / 1.7, 15 / 1.8, 16 / 1.8, 18 / 1.9 (labels, meta, sub-lines, the letter) |
| `text-stage-22` … `text-stage-46` | 22 / 1.6, 25 / 1.6, 30 / 1.5, 34 / 1.42, 38 / 1.42, 42 / 1.42, 46 / 1.4 (headlines, fitted bubbles and cards) |
| `text-stage-60` … `text-stage-170` | 60 / 1.1, 72 / 1.2, 84 / 1.05, 132 / 1, 170 / 1 (dates, the big call, the year numeral, the minutes) |

| Utility | Variable | Use |
|---|---|---|
| `tracking-stage-eyebrow` / `tracking-stage-meta` / `tracking-stage-tight` / `tracking-stage-vertical` | `--ds-recap-tracking-*` | .32em eyebrows; .14em meta (dates, hour labels); −.02em large serif numerals; .08em the vertical sentence. The only letter-spacing on the stage. |
| `leading-stage-vertical` | `--ds-recap-leading-vertical` | 1.9: the vertical sentence's column pitch. Put it after the `text-stage-N` class (`cn` drops a line height that comes before a size); Tailwind emits it after the size, so it wins over the step's own line height. |
| `line-clamp-7` / `line-clamp-8` / `line-clamp-9` | `theme.extend.lineClamp` | Tailwind's own steps stop at 6. The stars slide's ★ text tile clamps at the lines its text room holds per size (6 at 22, 7 at 18, 8 at 16, 9 at 15), so any overflow ends in an ellipsis inside the tile. |
| `bg-recap-tint` / `from-recap-tint` | `--ds-recap-tint` (group step 100) | The group wash: the no-photo tile, the warm and you washes. |
| `bg-recap-heat-1` / `bg-recap-heat-2` / `bg-recap-heat-3` / `bg-recap-heat-4`, `border-recap-heat-2` | `--ds-recap-heat-1..4` (group steps 200 / 300 / 500 / 700) | Year-map heat cells (data state); heat-2 is also the ask bubble's border. |
| `bg-recap-black` | `--ds-recap-black` | Under the sentence slide's photo. |
| `bg-recap-highlight` / `text-recap-highlight` | `--ds-recap-highlight` | The letter's highlight yellow; the ★ chip's text on a dark photo. |
| `bg-recap-cell-line` / `border-recap-cell-line` | `--ds-recap-cell-line` | Year-map cell borders (empty, future, the hatch). |
| `text-recap-letter-ink` | `--ds-recap-letter-ink` | The letter sheet's warm ink. |
| `text-recap-letter-sepia` | `--ds-recap-letter-sepia` | The letter slide's eyebrow on the tan paper (both modes): sepia, 4.84 : 1 on the paper's darkest tone. |
| `bg-recap-on-dark-faint` / `bg-recap-on-dark-soft` / `bg-recap-on-dark-mid` / `bg-recap-on-dark-strong`; `text-recap-on-dark-mid` / `text-recap-on-dark-strong`; `border-recap-on-dark-soft` / `border-recap-on-dark-mid` / `border-recap-on-dark-strong` | `--ds-recap-on-dark-*` | White at .12 / .28 / .55 / .75 on a dark slide (or a dark span of a paper slide, `darkSpan`): chips, segments, hour bars, hairlines. |
| `bg-recap-on-dark` / `text-recap-on-dark` / `border-recap-on-dark` | `--ds-recap-on-dark` | Full white on a dark slide (or a dark span of a paper slide, `darkSpan`), the step above `-strong`: the current progress segment, numerals. |
| `bg-recap-ink-faint` / `text-recap-ink-faint` / `border-recap-ink-faint` | `--ds-recap-ink-faint` | The stage ink (`text-primary`'s value) at .14: progress segments still to come, on paper. |
| `bg-recap-ink-mid` / `text-recap-ink-mid` / `border-recap-ink-mid` | `--ds-recap-ink-mid` | The stage ink at .5: progress segments already played, on paper. |
| `bg-recap-ink` | `--ds-text-primary` | The stage ink itself as a fill (no copy of it): a pinned year-map cell and a pin card's number disc, with `text-inverse` on it. |
| `bg-recap-warm` | `--ds-recap-warm` (group) | Two corner washes (the group tint, a peach) over paper: first_words, year_map, reminders, for_you, stars. |
| `bg-recap-you` | `--ds-recap-you` (group) | A blush and the group tint over paper: you. |
| `bg-recap-day` | `--ds-recap-day` | her_day: a white haze over the day sky, dawn to night left to right (the time of day, not the group). |
| `bg-recap-night` | `--ds-recap-night` (group) | voice: a glow of the group's step 500 (`var(--ds-recap-heat-3)`, one step lighter than the accent) over a deep navy. |
| `bg-recap-letter` | `--ds-recap-letter` | letter: tan paper; the member poster's quiet month tile (at `opacity-60`). |
| `bg-recap-scrim-corner` | `--ds-recap-scrim-corner` | sentence (both layouts): a soft ellipse 1000 × 440 px from the stage's bottom-left corner behind the name, the date or count line and the ★ label, navy .7 easing out as `(1 − r⁴)²` to nothing at its rim (many stops, no edge); the meta block is 320 px wide (`SENTENCE_SCRIM.metaWidth`) and truncates a longer line, so the corner keeps every line at 4.9 : 1 or more on a pure white photo (the bottom centre of the stage at about .48, some 70 % of the maximum). With the text on the left (her face on the right, `kit/textSide.ts`), both boxes are mirrored with `-scale-x-100` (the column box at the stage's left edge); the same curves and contrast hold. |
| `sentenceColumnScrim(span)` (inline `backgroundImage`) | — | sentence (both layouts): the column scrim, on a box from 320 px left of the vertical text to the stage's right edge, built per text width in `tokens/recap.ts`: one eased curve (two C¹ Hermite pieces, many stops) from 0 to navy .6 at the text's left edge (4.83 : 1 on a pure white photo) and on to .7 at the stage's edge. Maxima are single constants in `SENTENCE_SCRIM`. With the text on the left (her face on the right, `kit/textSide.ts`), both boxes are mirrored with `-scale-x-100` (the column box at the stage's left edge); the same curves and contrast hold. |
| `bg-recap-scrim-top` | `--ds-recap-scrim-top` | months: behind the numeral at a photo's top. |
| `bg-recap-hatch` | `--ds-recap-hatch` | year_map: a day before the subscription (`off`). |
| `bg-recap-mark` | `--ds-recap-mark` | letter: the highlight band under a marked phrase. |
| `rounded-recap-bubble` / `rounded-recap-ask` / `rounded-recap-bar` / `rounded-recap-card` | `--ds-recap-radius-*` | 30 30 30 8 (first_words bubble), 20 20 20 6 (ask), 10 10 4 4 (hour bar), 20 (cards, the year-map grid). Other radii snap to the app steps (16 → `lg`, 14 → `md`, 8 → `sm`, 6 / 4 / 3 → `xs`). |
| `shadow-recap-card` | `--ds-recap-shadow-card` | White cards and bubbles. |
| `shadow-recap-print` | `--ds-recap-shadow-print` | Prints on a surface: photos, tiles, notes, the polaroid, the letter sheet. |
| `shadow-recap-ask` | `--ds-recap-shadow-ask` (group) | The ask bubble: a drop tinted with the accent's strong step. |
| `shadow-recap-ring` | `--ds-recap-shadow-ring` | Avatar and pinned-cell rings: a paper gap, an ink ring and a drop that only a large element casts. |
| `shadow-recap-segment-edge` | `--ds-recap-shadow-segment-edge` | The player's progress segments on a dark slide (or a dark span of a paper slide, `darkSpan`; not a slide's shadow): a 1 px navy ring at .55, so a white segment reads at 4.08 : 1 against it on a white photo, with no band over the photo (`SEGMENT_EDGE` in `tokens/recap.ts`). |
| `blur-recap-hero` | `--ds-recap-blur-hero` | The portrait hero's blurred full-bleed backdrop (40 px). |
| `text-shadow-recap` | `--ds-recap-text-shadow` | Text on a photo: the months numeral, the vertical sentence. |
| `mask-recap-fade` | `--ds-recap-mask-fade` | The portrait hero's right-edge fade (alpha only). |
| `bg-recap-badge` | `--ds-recap-badge` | The cover video badge's fill: the months scrim's navy (`COVER_BADGE.navy`, written once; the rgba forms are built from it) at .7, so the white 12 px label reads at 4.5 : 1 or more and the white icon at 3 : 1 or more (rest and hover) on a pure white photo (`recapTokens.test.ts`). Cover video badge: `bg-recap-badge text-viewer rounded-pill`, `text-stage-12`, with an `overlay` `IconButton` that pauses or plays the clip; the clip fades in with `duration-glide`. Also the pill behind the player's Pause and Close where the ground under them is dark (`RecapPlayer`, `recap-controls`: a dark slide, or her_day's night side). Not the viewer's `bg-viewer-control`: that is white glass at .2, made for the viewer's black stage, and reads at 1 : 1 on a white photo. |
| `animate-recap-ring` / `animate-recap-pulse` | — | voice: a ring widening off the avatar (2.6 s) and the answer button's pulse (1.8 s), both infinite on `var(--ds-ease-standard)`. |
| `animate-recap-push` | — | sentence: the hero photo's slow push-in (scale 1.04 → 1), once, 8 s (the slide's length) on `var(--ds-ease-standard)`, `both`. |
| `animate-recap-grow` | — | her_day: an hour bar growing from the floor (`scaleY(0)` → the bar's own transform; put `origin-bottom` on the bar), once, 600 ms on `var(--ds-ease-standard)`, staggered per column with an inline `animationDelay`. |
| `animate-recap-mark` | — | letter: a highlight band (`bg-recap-mark`) drawn left to right (`background-size` 0 → 100 %), once, 900 ms on `var(--ds-ease-standard)`, `both`; with `box-decoration-clone` each line of a wrapped mark draws on its own line. Delayed with an inline `animationDelay`. |

The stage's eyebrow spacing is the Memories one: `recap.tracking.eyebrow` reads `memories.tracking.eyebrow` (see "Memories paper"), and `--ds-recap-warm` starts with `var(--ds-mem-wash)` (the same upper-right group wash), then the peach corner and the paper.

**Poster.** The year poster is a 448 × 560 design-px card (exported at 1080 px wide, 1350 tall)
laid out by `features/memories/recap/poster/fitPoster.ts` from `recap.poster` (token data, no
variable): vertical sizes 30 / 28 / 26 / 24 / 22 / 20 / 18 / 16, horizontal 19 / 17 / 15, the paper
layout's range 24 down to 13, and 20 px as the size at which the DOM measures a block. Its tokens:

| Utility | Variable | Value | Use |
|---|---|---|---|
| `text-recap-poster-fit` | `--ds-recap-poster-fit-size` | default `20px` | The poster's text size: one variable set inline on the text block by `PosterView` to the size `fitPoster` picked; not a ladder step. |
| `tracking-recap-poster-column` | `--ds-recap-tracking-poster-column` | .07em | The vertical sentence's glyph spacing. |
| `tracking-recap-poster-row` | `--ds-recap-tracking-poster-row` | .05em | The horizontal sentence's letter spacing. |
| `tracking-recap-poster-foot` | `--ds-recap-tracking-poster-foot` | .28em | The foot line (name, year). |
| `tracking-recap-poster-mark` | `--ds-recap-tracking-poster-mark` | .22em | The small mark on the poster. |
| `leading-recap-poster-column` | `--ds-recap-leading-poster-column` | 1.8 | The vertical sentence's column pitch (`POSTER.COLUMN_PITCH`). |
| `leading-recap-poster-row` | `--ds-recap-leading-poster-row` | 1.75 | The horizontal sentence's row pitch (`POSTER.ROW_PITCH`). |
| `bg-recap-poster-scrim-right` / `bg-recap-poster-scrim-left` | `--ds-recap-poster-scrim-right` / `-left` | navy (10, 14, 28) .5 → 0 over 54 % from the text's side, plus a top .30 → 0 (24 %) and a bottom 0 → .82 shade | Full-bleed photo with vertical text on that side. |
| `bg-recap-poster-scrim-bottom` | `--ds-recap-poster-scrim-bottom` | navy .18 → 0 (20 %), 0 to 38 %, .86 at the foot | Full-bleed photo with horizontal text below. |
| `rounded-recap-poster` | `--ds-recap-radius-poster` | 10px | The preview wrapper. |
| `rounded-recap-poster-photo` | `--ds-recap-radius-poster-photo` | 3px | The paper layout's photo box. |

The poster's navy is deeper than the slide scrim's (`posterNavy` against `scrimNavy` in
`tokens/recap.ts`). It reuses `shadow-recap-card` (preview wrapper) and `shadow-recap-print` (the
paper photo box), `bg-recap-black`, `bg-memories-paper`, `text-recap-on-dark`,
`bg-recap-on-dark-strong` / `-soft` (bars on a full-bleed photo), `bg-recap-heat-3` / `-1` (bars on
paper), `text-accent-strong` (the small line on paper), `text-primary` and `text-secondary`; the
nickname's mark is `border-recap-on-dark-strong` on a photo and `border-accent` on paper.

- **Poster text size.** The poster's text takes its size from `--ds-recap-poster-fit-size`, set inline
  on the text block by `PosterView` (`poster/posterText.tsx`); it never adds a stage-ladder step and
  never writes an inline `font-size`. The DOM measurer (`poster/useMeasure.ts`) sets the same
  variable to `measureAt` on its hidden `lang="ja"` node and writes the drawn markup itself
  (`posterTextHtml` in `poster/posterTextStyle.ts`: the same classes, the nickname's marked span,
  the upright-digit spans), and scales the result to the size asked. Columns never wrap, so one
  measurement serves every size; rows are measured in a box as many ems wide as the drawn one
  (`(W − 2M) × measureAt / size`), so they break where the drawn rows break. A row longer than the
  box wraps there, and a run with no break point is broken inside it (`break-words` on the rows'
  block and on the measurer's node), never run past the poster's edge.
- **Poster page.** `poster/PosterPage.tsx` sits on the app's sheet (`bg-sheet`), not on the stage:
  app type roles (`font-display text-heading` heading, the view's one `h1`, `text-small` / `text-caption text-secondary`
  lines), `Pill` for Full-bleed / Paper (selected through `aria-pressed`, so High Contrast outlines
  it), `Switch` for Soft focus and Show my nickname, a `Pill` group for the style (`StylePicker`, first in the
  controls column, drawn only when more than one style is served; the selected pill is state), `secondary` Buttons for the swaps, Pick… and
  Watch again, `ghost` for Use paper, Reset and Back, and **Save as the page's one `primary`** (the
  only group colour there besides the selected pill and the on switches). A held Save names its
  wait (`disabledReason`, the same words in a `text-small text-secondary` polite live region
  under it, always mounted and empty while Save is free). During a photo wait that line stays
  empty: the preview's own "Preparing this photo…" line already shows and announces it, and Save
  still carries it as its description. From Save's press until the save ends, and while Watch
  again waits for a press to be stored (Watch again shows `loading`), every control that changes
  the poster is held through its own `disabledReason` (`Button`, `Pill`, `Switch`): the reason is
  its `title` and its description. The layout pills keep their
  caption as description too. A sentence the paper layout cannot hold whole is drawn full-bleed
  whatever is selected (`shownLayout` in `poster/posterFits.ts`): the Paper `Pill` is then held
  with its own reason (`recap.poster.paperTooLong`; a save's reason comes first), the Full-bleed
  pill shows as selected, Use paper is not offered, and the fan's layout comes back with a
  sentence that fits. That reason is also one line of the status region under the counter, shown
  once: after the rows' note (or alone) while the fan has Paper selected, and in place of the
  covers-face line (which recommends paper) while her face is covered; it goes when Full-bleed is
  selected over a face it leaves clear, or the sentence fits. When Reset or Use paper leaves while
  focused (pressed, or Use paper taken away by a reverted write), focus moves to the first enabled
  action of the swaps' row, never to the page. A fan without a
  nickname gets no Show my nickname switch. The
  heading and the two columns are one group, bounded (`max-w-5xl`) and centred; the preview
  grows up to 1.25× (560 × 700) where its box allows, else it scales down. The Soft focus and nickname
  rows are `label`s, so clicking their text toggles the switch. The
  preview's radius and shadow sit on its wrapper only (`rounded-recap-poster shadow-recap-card`,
  plus `forced-colors:outline` so it keeps a boundary in High Contrast); the poster inside is
  scaled with a transform. The poster is artwork, like an image: `PosterView`'s root sets
  `[forced-color-adjust:none]`, so High Contrast never puts backplates under its text or drops its
  scrim, and the preview (and the export copy) look exactly like the saved PNG. Two columns from
  `md` (768 px, below the app's 960 px minimum window); one scrolling column below it. The export copy is a second, unscaled copy of the style shown in a portal on
  `document.body` (`aria-hidden`, `fixed left-[-10000px]`, the group's `groupScopeStyle`); Save
  draws it at each element's exact font size, so the PNG breaks its lines where the preview does
  (`npm run check:poster-breaks` checks every gallery poster in every locale, at 100 % and 150 % display scaling).
  A line that must not wrap says so (`whitespace-nowrap`): the image keeps the width measured on screen,
  which display scaling can make narrower than the text.
- **Poster styles.** The page draws the style shown: Sentence (`PosterView`) or one of the Title page,
  Year map and Twelve months views in `poster/styles/`. Each style root is 448 × 560 with
  `[forced-color-adjust:none]` (the poster is artwork) and every style ends in `PosterFoot`
  (`poster/PosterFoot.tsx`). Type comes from the stage ladder (`text-stage-11 … -46`), except
  the Sentence style's fitted text (`text-recap-poster-fit`, its size from `fitPoster`);
  geometry lives in `poster/styles/styleGeometry.ts` only, and the gallery's shooter checks it
  (`--poster-style`). On the three paper styles the solid group colour is the eyebrow and the
  foot's year line (`text-accent-strong`); the foot's weekly bars (Twelve months; the Sentence
  style's own rule keeps the nickname mark) and the Year map's cells are data, drawn with the
  group's heat tokens (`bg-recap-heat-*`). A Year map pin card's label is balanced and broken between
  phrases (`text-balance`, `phrase-break`) and clamped to four rows (`line-clamp-4`,
  `MAP.PIN_LINES`, as the slide's pin note), so the longest card ends above the foot; the saved PNG
  is the same DOM, so it keeps the same wrap. A month tile without a photo is the quiet tile: `bg-recap-letter` at
  `opacity-60`, no outline, no shadow. Soft focus is a look: a bitmap made once per photo and
  drawn by the preview and the export alike (`poster/softFocus.ts`).
- **Poster picker.** "Pick…" opens `poster/PosterPicker.tsx`, a `Modal` with `header="plain"` that follows
  the page's group context (not `scope="brand"`). Its two tabs sit in the `toolbar` and follow the
  tab pattern of `MediaGalleryModal`: native `role="tab"` buttons (no `Pill`: a tab carries
  `aria-selected`, never `aria-pressed`), ← / → / Home / End, roving `tabIndex`, the selected one
  `text-accent-strong` over a `bg-accent-border` bar (hidden in High Contrast, where the global
  `aria-selected` outline marks it). Photos are a `grid grid-cols-4 gap-2` of `MemoryThumb` tiles with `px`
  (`aspect-square`, `rounded-sm`, a `forced-colors:outline` per tile), named by their date for a
  screen reader. Her sentences are `HerText` inside `lang="ja"` with the date in `text-caption
  text-secondary`. ★ is `text-semantic-star` with an sr-only name. The filter is an `Input type="search"`
  with a `forced-colors:border` (the pill's fill is dropped in High Contrast). Loading, empty and error
  states use `StatusBlock` (the loading block only when nothing is shown yet: a new filter keeps the
  rows, `aria-busy="true"` and `opacity-60`, until its answer), and Load more is a `secondary` Button.
  Each tab's `aria-controls` names the one panel.
- **Four shadows.** Every reference shadow maps to the nearest of the four; there is no fifth.
- **Group colour on the stage** keeps this system's rule ("When to use the group colour"):
  identity (the eyebrow, the year numeral, her forms of address: `text-accent-strong`), data
  state (year-map heat cells, the current progress segment: `bg-recap-heat-*`) and
  the one primary action (the cover's ▶). The washes use the single `recap-tint`; the night glow
  reads the group's step 500 and the ask shadow the accent's strong step. ★ is `text-semantic-star`; decline and answer use the status
  colours. Text on paper uses `text-primary` / `text-secondary` / `text-muted`.
- **Group-scoped.** `--ds-recap-tint`, `--ds-recap-heat-1` … `--ds-recap-heat-4` and the four
  composites that read a group colour (`--ds-recap-warm` / `bg-recap-warm` and `--ds-recap-you` /
  `bg-recap-you`, which read `var(--ds-recap-tint)`; `--ds-recap-night` / `bg-recap-night`, which
  reads `var(--ds-recap-heat-3)`; `--ds-recap-shadow-ask` / `shadow-recap-ask`, which reads
  `var(--ds-accent-strong)`) are written by `groupTokenVars`, beside the colour they read: a
  `var()` inside a custom property resolves where it is declared, so a slide inside
  `groupScopeStyle(otherGroup)` takes that group's tint and heat with no code of its own.
- **Motion** holds on Pause and is static in `still` and under reduced motion (`playState`,
  `heldReveal` in `recap/slides/style.ts`). A slide reached by a step taken while paused is
  drawn at its final frame: the player's `STILL_CLASS` sets every animation inside it far in the
  past, except an element marked `data-ambience` (a looping ambience: the voice slide's rings
  and answer pulse), which keeps its own staggered delay and follows only Pause and reduced
  motion.
- **Stage and chrome** (`recap/RecapStage.tsx`, `useStageScale.ts`). The stage box is a
  clipped `rounded-xl` 16:10 `section` on paper (`bg-memories-paper`, `shadow-sheet`) as large as
  fits the pane; the scale `min(W / 1280, H / 800)` is written as `--recap-scale` on it. The
  progress bar, Pause and Close are app chrome off the layer, so they never shrink below a
  legible size. The bar keeps the grid's place by reading the scale: 22 design px down and 40 in
  (`top-[calc(22px*var(--recap-scale))]`, left and right alike), segments
  `max(2px, 3 px × scale)` high with `rounded-xs`, a `max(3px, 6 px × scale)` gap. On paper the
  track is `bg-recap-ink-faint`, done `bg-recap-ink-mid`, current `bg-recap-heat-3`; on a dark
  ground `bg-recap-on-dark-soft` / `bg-recap-on-dark-strong` / `bg-recap-on-dark`, each segment
  edged with `shadow-recap-segment-edge` so it reads on a white photo. Pause and Close
  sit at `calc(40px * var(--recap-scale))` from the right and `calc(36px * …)` down (`overlay`
  icon buttons on a dark ground, both on one `rounded-pill bg-recap-badge` pill: a dark slide's
  photo may be white under them, and with the closing sentence on the left no scrim is there;
  white glass at .2 alone reads 1 : 1 on white, on the badge 3.99 : 1 at rest and 3.23 : 1 on
  hover, as the cover's clip badge). Three cases, from the registry (`slideDarkSpan`): a paper
  slide (all light, `data-tone="light"`), a `dark` slide (all dark, `"dark"`), and a paper slide
  with a `darkSpan` (`"mixed"`): her_day's ground turns to night from `DAY_NIGHT_FROM` (.66 of
  the width, `design/tokens/recap.ts`, which also builds that stop of `bg-recap-day`), so each segment
  whose centre lies right of it, and Pause / Close (centre .93), take the dark look; the stage's
  own `data-dark` stays the slide's. The step zones are plain thirds of the box (`w-1/3` / `w-2/3`
  from `top-12`), under the layer. A zone's focus ring cannot show there (each slide paints an
  opaque background), so it is drawn by a `pointer-events-none` sibling above the layer (`z-30`,
  `ring-inset ring-accent`, `peer-focus-visible/prev:ring-2` / `/next`: a named peer, so only its
  own zone lights it). A mouse-down on a zone does not move focus (Tab still does) and drops a
  zone's earlier Tab focus, so Space after a click pauses. The cover (a gate) has no bar, zones or Pause. The player's view
  has one visually hidden `h1` that names the story (the cover's title for her, her name `lang="ja"`;
  the opening's 「わたしの{year}」); every slide's title stays an `h2`. Proof in pixels: the gallery's
  player case (`&player=<key>`, `npm run shoot:recap -- --player --slide <key> --focus next`).
- **Slide kit** (`recap/slides/kit/`). A slide is built from these, never from the app's text
  roles: `SlideFrame` (the 1280 × 800 ground: `paper` `bg-memories-paper`, `warm`, `you`, `day`,
  `letter`, and the dark `night` / `black`, which switch the kit to its light inks); `Eyebrow`
  (13, `tracking-stage-eyebrow`, `text-accent-strong`), `SlideTitle` (serif semibold, 42 unless
  the slide says 46 / 38 / 34 / 30 / 25), `SlideSub` (serif 18, `text-secondary`) and `Stamp`
  (sans, `tracking-stage-meta`, `text-muted`); `HerText` (her words: `MemoryText` in
  `font-reading`, the nickname underlined) and `HerVertical` (her sentence in `vertical-rl`
  columns from `vsplit`, a kaomoji never cut (`kaomoji.ts`), 1–2 digit numbers upright, the nickname marked by a line beside it,
  `leading-stage-vertical` and `tracking-stage-vertical`); `StagePhoto` (`object-cover` at the focus of `objectPosition`;
  `ImageOff` on a paper card, or on the frame's own ground on a dark frame, when the photo is
  missing or fails). Fitted text picks a ladder
  step: `vsplit` 46 / 42 / 38 / 34 / 30 / 25, `fitLetter` 16 / 15 / 14 / 13.
- **Slides** (`recap/slideRegistry.ts`, `SLIDE_KEYS` in play order; each in `recap/slides/`).
  `cover` (`Cover.tsx`, paper; the gate: no timer, bar, zones or Pause; its hint estimates the
  show from the registry's durations), `first_words` (`FirstWords.tsx`, warm), `her_day`
  (`HerDay.tsx`, day), `year_map` (`YearMap.tsx`, warm), `months` (`Months.tsx`, paper; 1.5 s a
  month, then a 2 s grid, `kit/monthsClock.ts`), `you` (`You.tsx`, you), `reminders`
  (`Reminders.tsx`, warm), `for_you` (`ForYou.tsx`, warm), `voice` (`Voice.tsx`, night, dark;
  holds for the call it plays), `letter` (`Letter.tsx`, letter; 14 s for a letter, 8 s for notes,
  holds while a reader scrolls), `stars` (`Stars.tsx`, warm) and `sentence` (`Sentence.tsx`,
  black, dark). Every other slide shows 8 s (`DEFAULT_SLIDE_MS`). A slide draws only what its
  data serves; what it cannot draw as served it draws plain and logs once per visit
  (`data_fallback`, `kit/useDataFallbacks.ts` or the slide's own effect).
- **Gallery** (dev only). `?view=design` holds an index (`#recap-gallery`): a row per
  contract-fixture case with a link per registered slide; it draws no stage.
  `&recap=<case>` draws that case's registered slides in play order, each labelled, photos drawn
  as generated pictures (a photo served with an empty URL keeps it, so a variant can show a failed
  load); `&recap=<case>&slide=<key>` shows one alone on the bare layer,
  `&stage=fit` through `RecapStage` filling the window.
  `?view=design&recapOpening=<key>[&roster=<n>][&stage=fit]` draws one slide of the multi-member
  opening still (`o1_stars`, `o2_titles`), on the fixture's overview or a generated roster of
  `n` members (`recap/__fixtures__/openingRoster.ts`, 2 to 200). `npm run shoot:recap`
  (`frontend/scripts/shoot-recap-gallery.mjs`) reads the index and photographs the slides into
  `frontend/.recap-shots/` (`--lang`, zh-TW by default; `--reduced-motion` shoots with reduced
  motion emulated, so a looping ambience gives the same picture every time; `--opening <key>
  [--roster <n>]` shoots an opening slide). Named variants
  (`recap/__fixtures__/galleryVariants.ts`, `v-…`) follow the fixture cases in the index: one per
  thin or boundary state a slide's reference section names, synthetic text only.

### Personal poster

The personal year poster (`features/memories/recap/personal/`) is drawn on `bg-recap-warm` at 448 × 560 and exported at
1080 × 1350. Its geometry is written in export units (`slope.ts`) and scaled by 448 / 1080 when drawn;
an inline `style` carries positions, sizes, the line's rotation and line heights only. Type sizes
follow the poster rule: the variable `--ds-recap-poster-fit-size` with `text-recap-poster-fit`, never
an inline font size. The rising line and its dotted stretch are `fill-recap-heat-2`; a dot is
`fill-accent-strong` in a `fill-memories-paper` ring, each colour an SVG over the poster with its fill on the
root (the export drops classes inside an SVG, and snaps a CSS box this small to whole px, which turns a dot oval); the eyebrow, the year and the signature are
`text-accent-strong` (identity); each date is `text-secondary` (metadata, not identity); notes and
the footnote are `text-muted`. A pure fit (`fitPersonal.ts`) steps the type down for the whole
poster, then lets a line wrap to two rows and drops its note (a wrapped line is balanced and broken
between phrases: `text-balance`, `phrase-break`); its step is logged. Names are drawn
`lang="ja"`. The drawing is the same for every group; the title's words come from `personalTitle`
(`features/memories/recap/slopeGroups.ts` `walksTheSlope`; the 坂 groups: "a year on the same slope"; others: "a year walked
together"). The foot ends with the wordmark alone: no tagline, for any group. The page
(`PersonalPosterPage.tsx`) reuses the member poster page's pattern (focus on its `h1`, held Save,
live status, Esc; the poster's own title is an `h2`); its chrome keeps the group colour to the one primary action (Save), and the entry's "My
{year}" card and the opening's last-slide button are `secondary`. The slide's button is sized
for the stage as the cover's buttons are (`text-stage-16`, the step of the title above it, a pill,
`min-h-0`). Preview: `?view=design&personal=<variant>`; `npm run shoot:recap -- --personal
<variant>` photographs it, and fails when the poster says it does not fit (`data-fits="false"`) or a
row's text leaves the poster box.

### The group rail and the profile card

The group rail's selected logo has a selection ring: a 2 px white gap plus a 2 px ring in the
group logo colour (`ring-2 ring-offset-2 ring-group-logo`, from `--ds-group-logo`) and the group
glow. It is the only place the logo colour is used as a ring. The member profile card's banner is
the official layer, drawn like that group's chat header: `bg-group-title` (gradient groups) or
`bg-sheet` with the thin `bg-group-title-bar` under it (Sakurazaka's `light` header).

The rail's bottom actions (add service, search, settings, update) sit in a `BrandScope`:
`soft` ink circles; the update icon uses the semantic info / success / danger colours. The
selected logo's halo is `shadow-accent-halo` in the active group's context.

The feature rail is icon-only (a `w-12` column of 40 px `RailItem` tiles, 20 px icons). The
feature name is the button's `aria-label` and a neutral dark tooltip (`bg-toast text-viewer`,
never the group colour) to the right of the tile, shown on hover and keyboard focus after a short
delay. The selected `RailItem` is a white card with a `text-accent` icon and a `bg-accent` bar on
the left.

### Left is older, right is newer

Everywhere something steps through items in time (the photo / video / voice viewer, the media
gallery detail, the blog photo gallery, member image history, the sent-letter viewer, blog posts,
the calendar), ← / ‹ goes to the **older** item and → / › to the **newer** one, whichever way the
list is sorted on screen. A newest-first grid therefore steps with its index reversed, and a
visible counter counts the oldest item as 1. Buttons that step carry older / newer labels
(`letterViewer.older` / `letterViewer.newer`), not previous / next. `utils/timeOrder.ts`
(`timeNeighbours`) is the one helper; `MediaViewerModal` takes `order` (`oldest_first` by default,
`newest_first` for a newest-first list).

The rule is for time-ordered items only. Images inside one blog post are not a timeline: the blog
reader's photo viewer keeps the post's reading order (← / ‹ the image above, → / › the one below).
Its step buttons say previous photo / next photo (`MediaViewerModal` `sequence="reading"`), and the
buttons are not drawn when a viewer holds a single item.

### Layering

`Z_INDEX` (`frontend/src/constants/zIndex.ts`) is the only source of layering for
overlays: `DROPDOWN` 50 (menus anchored in the frame), `DIALOG` 100 plus `DIALOG_STEP` 10 per
stacked dialog, `POPOVER` 1000 (portaled menus, above any dialog), `TOUR` 1050 (the tour
spotlight, above menus and dialogs; see "Tour spotlight") and `TOAST` 1100 (above
everything, e.g. the settings error toast, which waits for open dialogs to close). No
`z-[…]`, `z-40` or `z-50` classes; `z-10` / `z-20` stay for stacking inside one frame (sticky
headers, viewer chrome).

**The start-up notice** (`shell/components/StartupNotice.tsx`) is the exception to "a toast
waits": one quiet card at the top centre of the window that says a saved file could not be read
(settings, preferences and notes), or that a sign-in of this run could not be stored and holds
for this run only. A start with an unreadable file usually opens on the terms or the setup
dialog, so the card cannot wait for the dialogs to close. It is portaled to `<body>` at
`Z_INDEX.TOAST`, outside the inert `#root`, in brand scope (`bg-card`, `shadow-card`,
`text-small text-secondary`, an `Info` icon in `text-muted`: a note, with no danger colour), and
its text is announced through `LiveRegion`. Above an open dialog it can be read and dismissed
with the pointer; the keyboard reaches its Dismiss button only once the dialogs are closed,
because the dialog layer pulls focus back into the top dialog. It stays until it is dismissed;
the line about a sign-in also goes by itself once every service it was about has a stored
sign-in or was removed, and a dismissed line does not come back in the same run.

While it shows, sheet dialogs and the welcome page open below it, so it does not cover their
heading. The notice publishes the bottom edge of the fixed frame around its card (px from the
top of the window, rounded up) as `--sd-notice-inset` on the root element, updates it when the
frame or the window changes size and removes it when the notice goes. The card itself is not
measured: it slides up as it enters, so its own rectangle is not its resting place. The
property name and the padding built from it are defined once, in
`frontend/src/design/noticeInset.ts`. `Modal` uses the value as the
top padding of its backdrop: `calc(var(--sd-notice-inset, 0px) + 1rem)` for the standard
placement and `max(15vh, calc(var(--sd-notice-inset, 0px) + 1rem))` for `placement="top"`,
which without a notice are the usual 1rem and 15vh. A standard dialog is then centred in the
space below the card and, through `max-h-full`, no taller than that space. A dialog that
sets its own max height writes it as `max-h-[min(<value>,100%)]` (Settings, the blog member
dialogs), so it stays inside that space too: a plain `max-h-[90vh]` replaces `max-h-full`
and would let the dialog's top reach under the card and its bottom leave the window. Two
dialogs keep their own value. The poster picker (`h-full max-h-[40rem]`) is already limited
to that space by `h-full`. The search dialog (`placement="top"`, `max-h-[60vh]`, with a
result list sized from the window height) is left as it is: it stays inside the window
unless the notice's bottom edge is lower than about 40% of the window height, and then the
end of a full result list is below the window until the notice is dismissed. The dark
viewer (`tone="viewer"`) stays full-bleed, so the notice lies over it.

The welcome page (`LandingPage`) is a page, not a dialog, and can follow the Terms dialog
while the notice still shows. The wrapper that centres its sheet takes the same top padding,
`calc(var(--sd-notice-inset, 0px) + 1rem)`: the sheet starts below the card, and the page
scrolls when the sheet is taller than the space left. No other page is moved: over the main
view the notice lies above the content while it shows.

**The app usage invitation** (`shell/components/UsageInvite.tsx`) is a card in `#root` at
`Z_INDEX.DROPDOWN`, brand scope, beside the rails (`left-32`) and above the row of floating controls
at the bottom (`bottom-20`). It is hidden, still mounted, while a dialog, a call or the settings
error toast is on screen.

**Announcements.** A transient message that is not an alert (a clipboard toast, the incoming
call's text) is announced through the one announcer: `LiveRegionHost`, an always-mounted,
visually hidden polite `role="status"` mounted once beside `App` (`shell/main.tsx`). Components
call `announce(message)` or render `<LiveRegion message>` (a client that announces when its
message changes to a non-empty text); the visible toast is `aria-hidden` so it is not read
twice. Where the region lives follows the dialog stack: while a dialog is open `#root` and the
lower dialogs are inert and an `aria-modal` dialog hides everything outside it from assistive
tech, so the region is portaled into the top dialog's frame and moves when the top dialog
changes; with none open it is in `<body>`. An identical message announces again (the text is
cleared, then set a moment later). A message stays announceable for 3 s: if the region moves in
that window the text is set again in its new place, after it the message is stale and is not
replayed. Errors that need a decision stay `role="alert"` (the settings error toast).
A short result shown beside the control that was pressed (search's load more and rebuild, "View
images", a saved output folder, a poster handed to the save window) uses `InlineToast` with
`useInlineToast` (`core/common/`): 4 s, announced by the hook, gone when the action is tried again.
A media copy's result is the same toast (`MediaActionToast`): a larger pill at the top centre of a
viewer or video, inline under a voice card.
`SettingRow` links its control to the row's description and error (`aria-describedby`;
`aria-invalid` on an error, for fields and switches only, not a plain button). Real screen-reader
behaviour (NVDA / Narrator on WebView2) has to be checked by hand on Windows.

**The incoming call.** A call that starts with no dialog open is drawn inside the chat
frame (its `z-30` is local to the chat area). A call that starts while a dialog is open is
**lifted**: portaled over the chat area's rectangle at `interleavedZIndex(order)`
(`dialogStack.ts`), half a `DIALOG_STEP` above the dialogs that were open when it rang, so a
dialog opened during the call still goes above it. It is not on the dialog layer: the layer
leaves Escape and Tab pressed inside it to the call (`useDialog`), and focus there is allowed.
Because the layer does not track the call, a lifted call that goes away with focus inside it
hands focus back to the top-most dialog itself (breadcrumb `call_layer`, `phase` `focus`).

### High Contrast (forced colours)

Windows High Contrast replaces colours with system colours and drops shadows and gradients. One
`@media (forced-colors: active)` block in `frontend/src/index.css` redraws what would vanish:
surface edges (`shadow-sheet`/`card`/`pill`, `accent-glow` (primary and accent buttons), dialogs except the full-screen dark viewer, menus,
list boxes, the ghost `Button`, marked `data-ghost-button`, which has no edge at all, and the
controls whose fill was their only edge: the tonal `Button` (`data-tonal-button`) and the voice
slide's round call buttons (`data-call-button`)) get an
inset 1 px `CanvasText` outline (not `IconButton`: its ghost form is an icon the theme draws, and a
box round every toolbar icon would add one the normal theme lacks); the `Switch` gets an inset 1 px `ButtonText`
outline (not a border: a border would shrink the padding box and move the thumb), a `ButtonText`
thumb and a `Highlight` track when on (the stylesheet's only `forced-color-adjust: none`; the
posters set it on their roots, as artwork), and its own
`:focus-visible` rule (2 px `Highlight`, offset 2 px; `ButtonText` when on). Anything selected
through ARIA (`aria-pressed`, `aria-current`, `aria-selected`, checked `menuitemradio`) gets a
2 px `Highlight` outline inside its edge (offset -2 px). **So a selected or current state must
always carry its ARIA attribute**, not only a tint or a ring. Keyboard focus keeps working
because Tailwind's `outline-none` is a transparent outline: forced colours discard that colour
and draw `Highlight`, 2 px outside the edge. The geometry tells the states apart: selected is
inside, focused is outside, and a selected item that has focus gets a 4 px double ring outside
the edge. A held control (`aria-disabled="true"`, from a `disabledReason`, or native
`disabled`) is told apart by more than its dimming: its text and icon turn `GrayText`, a button's
edge becomes a 1 px dashed `GrayText` outline inside it (a selected held pill keeps its `Highlight`
selection ring; a focused held button keeps the 2 px `Highlight` focus ring), and a `Switch` gets
a dashed `GrayText` track edge and a `GrayText` thumb (on: a `GrayText` track with a `Canvas`
thumb). Users who ask for more contrast also get a darker scrollbar thumb
(`prefers-contrast: more`).

**Rule of thumb: a mark that carries data or state must survive forced colours** (give it an edge
or a system-colour fill, keyed on a `data-…` attribute, never a class that changes the normal
look); decoration may go. A system colour the page sets is kept; a fill behind text is not a safe
choice, as the UA draws a `Canvas` backplate behind every text run (ring the mark instead).

- Recap progress bar: `[data-recap-progress]` segments get system backgrounds: `GrayText` track,
  `CanvasText` done, `Highlight` current.
- Recap print surfaces (`shadow-recap-print`: paper cards, photos, the marked hour bar) get the
  1 px `CanvasText` hairline on their edge (offset 0), except inside the year poster
  (`[data-recap-poster]`), which is never restyled.
- Her day: the marked hours (`[data-day-bar][data-marked="true"]`) are filled `Highlight`.
- Year map (`[data-year-map-day]`, on the cells and the legend samples): heat levels 1-2 `GrayText`,
  3-4 (and an unlevelled message day) `CanvasText`, a quiet day keeps its ring, a day not subscribed
  a 2 px dashed `GrayText` ring, the faint dot (`[data-year-map-dot]`) `GrayText`; pinned days and
  the cards' numbers (`[data-year-map-pin-number]`) a 2 px `Highlight` ring on `Canvas`.
- Playback progress (`[data-voice-progress]`: the progress bar of the chat, gallery and viewer
  players, and the voice slide's call meter): a `GrayText` track and a `CanvasText` fill.
- Memoir hero: the binder bar (`[data-memoir-progress]`) a `GrayText` track and a `CanvasText` fill.
- The dark tooltip token (`.bg-toast`: the rail and calendar name tooltips, the `InfoTip` note,
  the chips over photos and the inline toasts): one rule on the utility, so every user is covered
  and none needs a mark of its own. An opaque `Canvas` background (forced colours keep the token's
  alpha, so what lies behind would show through), `CanvasText` text and the inset 1 px `CanvasText`
  hairline. Use the bare utility only (no variant prefix, no opacity suffix, never the token's
  variable directly): `forcedColors.test.ts` walks the sources and fails on any other use.
- Months strip: the current month's frame (`[data-state="current"] > [data-months-frame]`) keeps
  its ring as a 2 px `Highlight` outline.
- Eyebrows (`[data-voice="eyebrow"]`) are positioned, so a big numeral's backplate just below never
  paints over them.
- Memories wash (`[data-memories-wash]`, the paper pages' group wash layer): `display: none`, so
  the system background shows. Tile borders (`border-memories-paper`, `border-memories-silhouette`)
  are kept: borders are system colours already. `TextTabs` and the rail's selected row carry
  `aria-pressed` / `aria-current`, which the ARIA rule above marks.

### Adding or changing a token

1. Edit the right file in `frontend/src/design/tokens/`.
2. Expose it in `frontend/src/design/cssVars.ts`, and in `tailwind.config.js`
   if it needs a utility. **Register every new token utility in
   `frontend/src/utils/classnames.ts`** (`extendTailwindMerge`), or `cn()` will
   treat it as a conflicting built-in class and drop one of them. All the v2
   utilities (`accent`, `expressive`, `semantic`, `shimmer`, `toast-in`, ...)
   are registered there.
3. Show it on `DesignPage.tsx`.
4. Document it here.
5. Changing a pre-D1 value changes pixels on existing screens. Update
   `design/__fixtures__/legacy-theme-values.json` only when that change is
   intended, and say so in the PR.

### The guard (ratchet)

`frontend/src/design/guard.test.ts` counts hard-coded style values per file: hex
colours, `rgb()`/`hsl()`, arbitrary radius / shadow / text / spacing values, and
the D1 group role utilities superseded by `*-accent-*` (`bg-group-accent`,
`bg-group-badge`, `bg-group-subtle`, `text-group-strong`, `border-group-subtle`,
`ring-group`, `accent-group`, `shadow-group-glow`; the official layer is not
counted) and Tailwind's `rounded-2xl` / `rounded-3xl`. Width, height and
position arbitrary values are allowed. Comments are ignored, but string contents
are still scanned (hex colours live in strings). Named palette classes (e.g.
`bg-gray-100`, `bg-black/40`) are counted by the drift ratchet below. Token
files (`design/tokens/`), `config/colors/`, `config/serviceThemes.ts`, tests and
`.d.ts` files are not scanned. The test compares the counts with
`guard-baseline.json`:

- A new file must have 0.
- An existing file may not go up.
- When a file goes down, the test fails until you lower its number (or
  remove the entry at 0).
- No file under `design/` may appear in the baseline.

To rewrite the baseline after converting screens, from `frontend/`:

    UPDATE_GUARD_BASELINE=1 npx vitest run src/design/guard.test.ts

Review the diff: numbers should only go down.

The v2 foundation added the superseded group-role utilities to the ratchet, so
the baseline lists the files that still use them; counts only go down from
here.

#### The loading ratchet

The same test file runs a second ratchet over hand-built loading indicators
(`countLoadingViolations`, `isLoadingScanned` in `design/guard.ts`): a raw
`animate-spin` (with any variant prefix, counted once) and any use of the
`common.loading` text (a child, a prop such as `sub=`, a ternary, a variable).
Only a primitive's accessible name (`aria-label={t('common.loading')}`,
`label={t('common.loading')}`) is not counted. It scans the same files as the style guard minus `design/primitives/`
(the primitives own the animation) and compares them with
`loading-guard-baseline.json` under the same rules: a new file must have 0,
counts only go down, an improved count must be written back, and no `design/`
file may be listed. Use `Spinner` / `StatusBlock` instead. To rewrite it, from
`frontend/`:

    UPDATE_LOADING_BASELINE=1 npx vitest run src/design/guard.test.ts

The loading-UX wave started it at the hand-built spinners of the time and
ended it empty (`{}`); `guard.test.ts` pins that it stays empty, so any new
hand-built spinner fails the build.

#### The drift ratchet

The same test file runs a third ratchet (`countDriftViolations`,
`isDriftScanned`) over what the first one does not count: named palette classes
(`bg-gray-100`, `text-white`, `bg-black/40`), `z-40` / `z-50` / `z-[…]`,
Tailwind's default font sizes (`text-xs` … `text-9xl`), arbitrary `leading` /
`tracking` / `duration` / `delay` / `ease` / colour-utility / `blur` values, and
hex / `rgb()` / `hsl()` literals in every CSS file under `src` and in
`tailwind.config.js`. CSS system colours (`CanvasText`, `Highlight`, …),
`transparent`, `currentColor` and `inherit` are keywords and are not counted. It
compares with `drift-guard-baseline.json` under the same rules (new files 0,
counts only go down, no `design/` entries); the test also pins that no file
created by the UI-health plans F, G and H is in it. The entries left are
deliberate or pre-token: the call screen's own stylesheet (accepted glass look),
the body colour that must match the native window and the scrollbar fallbacks,
the media players' viewer chrome and the transcribe button, the translate
button and the safe-image fallback's pre-token default text sizes, the dynamic
background's 100 px blur, the blog rail's 3 px track and its tooltip layer, and
the postcard caption's local stacking. The file `drift-guard-baseline.json` is
the exact list. To rewrite it, from
`frontend/`:

    UPDATE_DRIFT_BASELINE=1 npx vitest run src/design/guard.test.ts

#### The dialog style ratchet

`frontend/src/core/dialogs.style.test.ts` checks what the guard does not, for every file D2c
moved onto the system (its `FILES` list; add a file when you restyle it). Each file must have:

- no named palette classes (`bg-gray-100`, `text-white`, `bg-black/50`, …);
- no colour through inline styles (`color:`, `background:`, `boxShadow:` …), except the files
  whose colour is data (`DATA_COLOUR`: the background presets, the search chips' group dot);
- no legacy theme reads (`getServiceTheme`, `useBlogTheme`, `serviceThemes`, …);
- no `window.confirm` / `alert(`, no `z-[…]` / `z-40` / `z-50` classes and no old modal
  shells (`BaseModal`, `DetailModal`, `useModalClose`, the old modal state components).

### Dark mode

Not built yet. Token names are roles so a dark value set can be added
later without renaming anything. Until then `color-scheme: light` is pinned
in two places, `<meta name="color-scheme">` in `frontend/index.html` and on
`:root` in `frontend/src/index.css`, so native controls and scrollbars stay
light under a dark OS theme; a dark mode must change both.

## 12. Accepted deviations

Do not "fix" these.

- **Primary button gradient contrast.** It stays the original `logo → 600`.
  White text at the gradient's middle is about Hinatazaka 2.4:1, Sakurazaka
  3.1, brand 3.1, Yodel 3.3 and Nogizaka 6.6. The user compared four options
  and chose the original: "I don't see any place where it is actually hard to
  read."
- **Hinatazaka 600 `#389DD1`** (white 3.0:1) stays the badge and action colour.
- Sakurazaka keeps its white `light` header (official layer).
- **Chat header pills** keep the pre-D2 white glass / title-text tint: on light
  parts of the title gradient and on Sakurazaka's white header their caption text
  is below 4.5:1, like the official title beside them.
- **Dialog header titles** keep the header text colour: white on the title
  gradients (about 1.8:1 at Hinatazaka's light end) and the official `#d892aa` on
  Sakurazaka's white header (2.4:1), as the pre-D2 dialogs and the chat header
  beside them (user decision D1, R-c).
- **Sync progress fill** is the aurora (brand) or the official title gradient (inline sync) on a grey track, about 1.0–1.2:1, as the pre-D2 pastel bar; the count and percent above it carry the value (user decision D5, R-d).

## 13. Do / Don't

| Do | Don't |
|---|---|
| Separate blocks with spacing and levels | Draw straight divider lines (`border-b` between list items, `<hr>`) |
| Give a fixed-meaning element its meaning colour in every context (推 hearts `text-semantic-oshi`, the favourite star `text-semantic-star`) | Recolour it with the group accent, or use oshi pink for a heart that is not 推 (About's `text-heart`) or for anything just because it is pink |
| Keep secondary and tertiary actions neutral (`ghost`, `secondary`); spend the group colour on identity, current state and the one primary action | Tint a utility, disclosure or Cancel-style control with `text-accent-strong` or an accent wash |
| Use token classes (`rounded-lg`, `text-body`, `bg-sheet`) | Hard-code `#hex`, `rgb()`, or arbitrary `rounded-[..]`, `shadow-[..]`, `text-[..]`, `p-[..]` |
| Dim overlays with `bg-scrim` | Dim overlays with `bg-black/NN` or `bg-white/NN` |
| Ask for a role (`bg-accent`, `text-accent-strong`, `bg-expressive-soft`) so the component follows its context | Hard-code a colour, or use group colour in brand screens |
| Pick an expression tier (L0, L1, L2) for a place that needs life | Use neutral grey where the original design had colour: pick the tier instead |
| Keep a disabled control's colour and give it a reason (`disabledReason`) | Grey out disabled controls, or disable a form's submit button |
| Translate every visible string (`t('…')`) | Put text in primitives; callers pass translated labels |
| Use role names for new tokens (`surface.x`) | Name tokens after hues (`lightBlue`): dark mode will reuse the names |
| Open dialogs with `Modal` and confirm with `ConfirmDialog` | Build a fixed overlay by hand, or call `window.confirm` / `alert` |
| Layer with `Z_INDEX` | Use `z-[…]`, `z-40` or `z-50` classes |
| Use `groupScopeStyle(groupId)` for a marker that names one group | Put a primitive's group id in its props |

## 14. Migration note

The screen re-apply (R-a frame and chat, R-b blogs, R-c dialogs, R-d entry screens and brand moments) is done. No screen applies the `default` group's roles any more; it remains only as the document-level fallback before a group is chosen (its accent roles equal the brand).

The `*-group-accent`, `*-group-strong`, `*-group-subtle` and `*-group-badge`
utilities (`bg-group-accent`, `bg-group-badge`, `bg-group-subtle`,
`text-group-strong`, `border-group-subtle`, `ring-group`, `accent-group`,
`shadow-group-glow`) still work and still read the group variables. No re-applied screen uses them; `guard-baseline.json` lists the files that still carry ratcheted literals (pre-token media parts and data files).

The guard ratchets the old utilities: a file may not use more of them than its
baseline entry. New code uses `*-accent-*` and `*-expressive-*`.
