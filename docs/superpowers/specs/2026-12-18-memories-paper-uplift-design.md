# Memories pages: one visual language ("paper") — design

Status: direction approved by the owner on 2026-12-18 (the home proposal:
"very good, I like it a lot; lift the other Memories features in a similar
style"). The other pages below follow the same language; their proposal images
were sent the same evening. Builds after the poster wave
(`2026-12-18-recap-posters-personal-design.md`) on the same branch.

## 1. Goal

The year recap has its own look: a paper ground, a display serif, a
letter-spaced eyebrow, large quiet numerals. The other Memories pages are
plain utility screens next to it (a small title, white cards, grey slabs).
This wave gives every Memories page the recap's language without changing
what the pages do. No new feature, no new data rule; the gacha stays parked.

Principles:

- **One language, each page keeps its character.** The favourites board stays
  a cork board, the radio stays a night studio, the binder stays a binder.
- **A number is a quiet figure, never a dashboard.** One figure per block at
  most, in the display serif, with its unit small beside it.
- **Accent restraint** (design system, R-e): the group colour is for identity
  (the eyebrow), state (selected, today), a page's key figures and the one
  primary action. ★ and the oshi heart keep their own colours.
- **Japanese sensibility in every locale**: soft wording ("together for
  376 days", not "subscribed for 376 days"); Japanese copy never says 彼女.
- Tokens and primitives only; `guard.test.ts` passes without a new baseline
  entry. Every string in five locales.

## 2. The shared pieces

| Piece | What it is |
|---|---|
| Paper ground | Every light Memories page sits on the paper surface with one faint wash of the accent at the upper right. Under High Contrast the wash is not drawn. The radio keeps its night ground. |
| `PageHeader` | Back (a round hairline button), the eyebrow "{group} ・ MEMORIES" (small, letter-spaced, accent; not a heading), the title in the display serif (about 40 px at the reference width, the page's `h1`), an optional one-line subtitle beside it (a count and/or what the page is for), and the right slot (filters, pickers). The home uses it without Back. |
| `Figure` | A numeral in the display serif in the accent with its unit small and muted beside it. Three sizes (about 84 / 64 / 40 px). |
| `SectionHeading` | Display serif title, a small muted caption, a hairline rule to the right edge. |
| `MonthHeading` | The month as a `Figure`, "月", the year muted, an optional count, the rule. Shared by the calendar and the album. |
| `PaperTile` | The standard block: paper-white, a hairline border, the large radius, no drop shadow. A locked or parked tile is dashed and transparent. |
| `PhotoCard` | One featured photo with a white border, a soft shadow and a small fixed tilt (decided by its index, never random). |
| `MemberRail` | The member list of the memoir and the album: rows on the paper; the selected row is a white tile with an accent bar; the oshi heart keeps the oshi pink; the count sits at the right edge. |
| Text tabs | Page-level views ("Binder / Timeline") are underlined text tabs in the display serif. Filters stay pills. |

> **Note (2026-12-20):** as built, the radio is a paper page like the others: its `PageHeader` (`tone="night"`) and the station's own surface carry the night (`PaperGround`'s `night` tone is not used by any page). `Figure` has four sizes (`xl`, `lg`, `md`, `sm`) and an `ink` tone besides the accent.

Each piece is previewed on the design page (`?view=design`) and documented in
`docs/design/DESIGN_SYSTEM.md` ("Memories paper").

## 3. Pages

### 3.1 Home (approved proposal)

- Header: eyebrow, "Memories" title; under it the existing same-time line
  ("now 20:39 ・ at this time last year, {name} said: …", her words in
  `lang="ja"`).
- **Recap hero** (in the recap's season, December and January; the existing
  `season` flag): a full-width tile with the eyebrow "Year recap ・ until
  January 31", the year as the largest figure, the title line, a quiet line
  ("with {n} people ・ so far" while the year is partial), the primary button
  **Start the recap** and, when the personal poster is offered, the text link
  **My year ›**. On the right, a fan of up to five `PhotoCard`s from different
  months with their month labels. The title line is the personal poster's
  title when the poster wave's payload offers one (for the slope groups "a
  year on the same slope"), else the year's heading ("a year on the same
  slope" for the slope groups, "a year walked together" for any other). No
  photo available → no fan. The hero is for the season's own year (December's
  year, or in January the year just ended); out of season, or when the year
  it would open is an older one, the recap is an ordinary card of the grid
  (its figure is the year).
- **Today row**: the On This Day card (a date stamp "{n} years ago / 12.18",
  the member's name, the heading, two lines of her message in `lang="ja"`,
  "Open this day ›") and the countdown card (the days left as a `Figure`,
  "{name}'s birthday", the date).
- **Entry grid** (three columns, two at the minimum window): each card has its
  icon, its title in the display serif, a `Figure` (album: pictures; members:
  people; favourites: items; radio: voice messages; calendar: days) and one
  line that says what is inside. The favourites card wears the cork surface
  and a pin; the radio card wears the night surface and an "ON AIR" tag (its mood, hidden
  from assistive technology); the
  parked gacha card is dashed with its "Coming soon" corner label (as built)
  and one line, without a figure.

  > **Note (2026-12-20):** as built, the favourites card's cork carries a washi strip at its top right, not a pin.

- At the minimum window (960 × 640) the hero's photo fan is not drawn and the
  hero keeps its text and buttons.

### 3.2 Member memories (memoir)

- Header: title "Member memories", subtitle "{n} people ・ a binder and a
  timeline each".
- Left: `MemberRail` with each member's binder progress ("35 / 43").
- **Member hero**: her photo as a `PhotoCard`, her name in the display serif
  (large, `lang="ja"`), "together for {n} days" with the days as a `Figure`,
  one quiet line of facts ("called your name 1,707 times ・ 53 minutes of
  voice ・ Her 24 hours ›" — each part only when it exists today; the last is
  today's link), and at the right the binder progress as a `Figure` with a
  thin bar. This replaces the row of pills.
- Text tabs "Binder / Timeline".
- Binder sections use `SectionHeading`; cards are `PaperTile`s (the nickname
  card keeps its holographic wash). A card not yet earned is the dashed tile
  with its label and its progress bar; when its date is known in advance (an
  anniversary) it says "{n} days to go".
- The timeline tab keeps its content and takes the ground, the headings and
  the type.

### 3.3 Calendar

- Header: title "Calendar", subtitle "open any day", the member picker in the
  right slot.
- `MonthHeading` with the previous / next buttons around it, and at the right
  a quiet line: "{n} days with photos this month" and, in the current month,
  "today {m.d}".
- A day with photos keeps its photo, with the day number on a small white
  chip and the count at the lower right. A day without photos is a paper cell
  with a hairline and a faint numeral (no grey slab). Days of the neighbouring
  months are not drawn. Today has an accent ring. Sundays and holidays keep
  their red, Saturdays their blue, holiday names as today.

  > **Note (2026-12-20):** as built, a day with messages shows up to five member dots at the lower right, never a digit (the count is only in the cell's accessible name).

### 3.4 Album

- Header: title "Album", subtitle "{n} pictures ・ leaf through them month by
  month", the filter pills in the right slot.
- Left: `MemberRail` with "Everyone" first and each member's count.
- Each month starts with a `MonthHeading` (with its count). The month's
  featured photo is a `PhotoCard`; the grid keeps its behaviour, with the
  shared radius. The colour scrubber at the right edge stays.

  > **Note (2026-12-20):** as built, the month's featured photo is the album's polaroid cover (`album/PolaroidCover.tsx`), not a `PhotoCard`.

### 3.5 The other pages

Favourites, Voice radio, On This Day, the day page, Her 24 hours, Then and
now and the recap's member list get the new `PageHeader` (eyebrow, serif
title, a subtitle where one is natural) and, where the page is light, the
paper ground. Nothing else changes there. On the radio the header is drawn in
the night palette.

## 4. Layout and accessibility

- The header is taller than today's (about 96 px instead of 56 px): pages
  with a fixed layout under it are adjusted so nothing scrolls that did not
  scroll before at 1280 × 800 and at the minimum window.
- Heading order: the title is the only `h1`; section headings are `h2`; the
  eyebrow and figures are not headings. A figure's numeral and unit are read
  as one phrase by a screen reader.
- Contrast: text on the paper meets AA; the muted tone is checked on the paper
  and on the wash.
- High Contrast (forced colours): no wash; tiles and dashed tiles keep a
  visible border; the selected rail row and today's ring use system colours.
  Rules stay in the one forced-colours block.
- Interface zoom and the minimum window: the grids reflow (three → two
  columns), the hero's fan and the memoir hero's right block drop first.
- No new motion.

## 5. Copy

New strings (five locales, zh-TW reference): the page subtitles; "together for
{n} days"; "{n} days to go"; "{n} days with photos this month"; "today
{date}"; the home cards' one-line descriptions; "Start the recap"; "My year";
"Open this day". The memoir's pills' strings that are replaced are removed.

## 6. Verification

- Unit tests for each shared piece and each page's changed structure; the
  locale parity test; `guard.test.ts`; the forced-colours test.
- The design page shows every shared piece.
- Real data on the verify copy: every page in each group (the three 坂 groups
  and the fourth service), the home in and out of the recap's season, a member
  with few cards, a month without photos, High Contrast, the minimum window,
  interface zoom 80 % and 125 %.

## 7. Delivery plan

1. Tokens, `PageHeader` and the shared pieces, the design page, the docs.
2. Home.
3. Member memories.
4. Calendar and album.
5. The other pages' headers; CHANGELOG; whole-branch review.
6. Real-data verification.

## 8. Decisions

- The home proposal is approved as shown (2026-12-18).
- The other pages follow the three proposal images (member memories,
  calendar, album); the owner may still ask for changes to them.
- Out of scope: new features or data rules, the gacha, the chat and blog
  screens, the settings.

## 9. As built (R7)

- **Shared pieces.** `PageHeader`, `PaperGround`, `SectionHeading`, `MonthHeading`, `PaperTile`,
  `PhotoCard`, `TextTabs` and `MemberPane variant="rail"` (the `MemberRail` of section 2) live in
  `frontend/src/features/memories/shared/`; `Figure` lives in
  `frontend/src/design/primitives/`. `Figure` has `tone` (`accent`, `night`, `ink`), `mark` (in
  English the month name is the figure) and `rest` (`quiet`, `title`). The accent is for a page's key figures:
  the home's hero year and countdown figure, the month numerals of the calendar and the album,
  and the memoir's together-days figure; every other figure is ink. Links on the paper are neutral ink. They are described in
  `docs/design/DESIGN_SYSTEM.md` ("Memories paper") and previewed on the design page.
- **The hero's photo fan** reads the album's cached months list (the one `warm_album` warms after
  a sync), and only in the recap season, while the hero is shown. It adds no new rule.
- **"My year".** The home asks for the personal poster through the seam hook `usePersonalOffer`.
  "My year" opens the personal poster directly (route `personal: true`, surface `home`), and its
  Back reads the generic Back and returns to the home.
- **Two names, kept on purpose.** The home's link says 我的年表 / わたしの一年 (from the approved
  mock), while Plan A's card on the recap's member list says 我的{{year}}.
- **The countdown's date line** leaves out the mock's 「到時候會提醒你」: nothing in this wave
  promises a reminder.
- **The calendar** draws member dots on a day, never a count of photos or people in a cell; the
  month's quiet line counts the days with photos. The month title is a button inside the month
  `h2`. Today's ring is the accent's strong step, and `aria-current="date"` is set once. On a day
  with messages but no photo the dots are neutral ink.
- **The album** keeps each month band's tint from its cover photo.
- **The radio** is a paper page whose header band is the night's top colour, so it runs straight
  into the station's own night surface; Back there is a translucent night control with a light
  icon.
- **The day page** says the date once: the header's title, with the weekday, the holiday and the
  count as its subtitle; the day view draws no date line of its own there. In "same day, every
  year" the title is the month and day alone, with no subtitle.
- **Her 24 hours and the names list** are memoir tabs, not pages, and **Then and now** is a toggle
  (a pill) in the timeline's month header, so none of them has a header of its own. Favourites, the radio, On This Day, the day page, the parked gacha and the
  recap's member list each have the `PageHeader` on the `PaperGround`; the recap's member list
  puts its year chevrons in the header's right slot and the partial-year line in its subtitle. A
  member's wait, failed load and quiet card, and the wait for "My year", stay on that same page
  (Back to the list in the header). Only the recap's opening, player and poster pages are
  full-screen.
- **Member panes** wrap a long detail line under a name instead of cutting it.
