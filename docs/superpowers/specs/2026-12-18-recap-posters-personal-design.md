# Year recap: poster styles and the personal year poster — design

Status: draft for owner review (2026-12-18). Extends
`2026-12-17-recap-2-design.md` (Recap 2.0, shipped in 0.5.0). Target: the
next release (the owner decides the version), before the public launch at
the end of December 2026.

> **Note (2026-12-20):** built and shipped in 0.5.0 (released 2026-12-19), with the Recap 2.0 work it extends. The "Today (0.5.0)" column of §2 describes the development build before this work, not a release.

## 1. Goal and principles

The recap's poster is what a fan keeps and shows to others. Today it holds one
photo and one sentence, and there is one poster per member only. This wave
adds:

1. three more **member poster styles** that carry the year (the fan picks the
   one to save);
2. a **light "soft" look** for the photo, in place of the heavy blur, and the
   removal of the Share version button;
3. a **personal year poster**, one per group: the fan's own year as a short
   list of dated things that happened, drawn along a slope.

Principles (unchanged from Recap 2.0, restated because every item below must
pass them):

- **No AI.** Every statement comes from a rule the app computes from the fan's
  own data. No statement is made that the data cannot prove (for example
  "subscribed all year": the service only reports the current streak).
- **Not a statistics card.** A number is a footnote or a milestone on a date,
  never the headline. "Days with a message" and "longest run of days" are not
  used anywhere: with daily messages they say nothing.
- **Members are never ranked against each other.** On the posters a milestone
  names a member and nothing says who was "most". The recap's only
  superlatives are the role titles of the multi-member opening (Recap 2.0):
  a member holds at most one title, only one she truly leads ("said good
  morning most"), and the opening shows no list and no order.

  > **Note (2026-12-20):** as built, titles go only to members of tier `short` and above, and "been with you longest" (`first`, by together days) goes to nobody when a listed member below that tier has been with the fan longer (`recap.first_withheld`); the other titles are then given as if it did not exist.

  > **Note (2026-12-20):** the together days behind `first` (and behind withholding it) are counted up to the last day of the recap's year, or up to today in the current year (the earlier of the two), so a past year's recap keeps its title whatever happens later; a member whose start is after that year holds no `first` for it. The memoir header's "together for N days" still counts up to today.
- **Japanese sensibility in every locale.** Soft, indirect copy; Japanese copy
  never says 彼女.
- **Every piece takes `year`.** Past years can be rebuilt at any time from the
  synced data, exactly like the recap itself (`phase`: `partial` until
  January 1 of the next year, then `final`).
- Her words are never translated (`lang="ja"`); narration is in the UI
  language. Times are Japan time, as in the rest of the recap.

## 2. What changes at a glance

| Area | Today (0.5.0) | After |
|---|---|---|
| Member poster | One style: photo + one sentence (full-bleed or paper) | Four styles: Sentence, Title page, Year map, Twelve months |
| Photo treatment | Switch "Blur the photo" (32 px frost) | Switch "Soft focus" (light blur, a look) |
| Share version | Preset button (blur on, nickname off) | Removed; "Show my nickname" stays |
| Poster page opens | Only when the recap has a sentence and a hero photo | Whenever at least one style can be drawn |
| Personal | Opening of two slides before the member list | Plus a personal year poster per group, reached from the entry page and the opening |

## 3. Member poster styles

All styles are 4:5, drawn in poster units (448 × 560) and exported at
1080 × 1350 through the existing export flow. All share today's footer (first
line "{year} ・ {group}" plus "with {nickname}" when shown, on one line that
ends in an ellipsis; her name; the wordmark and tagline). The footer's right
column and the 53 weekly bars stay as they are in the Sentence style and are
described per style below.

### 3.1 Sentence (existing)

Unchanged: §8 of the Recap 2.0 spec (full-bleed / paper, swap, pick, the
stored choice).

### 3.2 Title page (style A)

The year as a book's title page.

- Upper 58 %: the poster's photo (the same photo pool, swap and pick as the
  Sentence style; cropped by the existing her-box rules so her face is whole).
- Lower part, on paper: eyebrow "{group} ・ MEMORIES", the year in the large
  display serif, then **up to three facts** and **one line of hers**; her
  name is drawn by the shared foot, below them.
- Facts are chosen by the backend, in this order, taking the first three whose
  floor is met (a fact below its floor is skipped, never shown as zero):

  | Key | Reads (zh-TW reference) | Floor |
  |---|---|---|
  | `nickname` | 叫了你的名字 {n} 次 | n ≥ 30 |
  | `voice` | 打來 {n} 通，共 {m} 分鐘 | n ≥ 5 and m ≥ 5 |
  | `oyasumi` | {n} 個晚上說了晚安 | n ≥ 10 (days with おやすみ) |
  | `letters` | 你寫了 {n} 封信 | n ≥ 1 |
  | `stars` | 你收藏了 {n} 則 | n ≥ 5 |
  | `photos` | 傳來 {n} 張照片 | n ≥ 12 |
  | `messages` | 傳來 {n} 則訊息 | always |

  The counts are the recap's own (same period, same rules as the slides that
  show them). Fewer than two facts → the style is not offered.
- The line of hers is the poster's current sentence when it is at most
  26 display columns, otherwise her most-said eligible signature phrase
  (§7.11 fallback of the Recap 2.0 spec); none → the line is left out.
- No weekly bars (the facts take their place).

### 3.3 Year map (style B)

The year at a glance, with **no photo and none of her words**: the one member
poster that is free to share.

- The `year_map` slide's grid, redrawn for the poster: one cell per day, a row
  per month, the four intensity levels, ★ days, not-subscribed days hatched.
- Up to three of the slide's pinned days as **date + label only** (the label
  is the app's phrase, e.g. "the day she wrote most", "her birthday"; her line
  is not drawn). Order: the slide's pin order, then by date.

  > **Note (2026-12-20):** as built (`poster/posterStyles.ts` `mapPins`), pins of one date are merged into one card first; the three cards are chosen by the slide's pin order (a date ranks by its best-ranked kind: the lowest pin-order index among its pins; ties by date) and drawn in date order. A letter pin's label keeps the letter's length, a number and none of her words.
- Under the grid, one quiet footnote: "{n} messages ・ {k} photos" (each part
  only when above zero). No "N of M days" line.
- Offered whenever the recap has a `year_map` slide (always, today).

### 3.4 Twelve months (style C)

- A 4 × 3 grid of the month-best photos (the cover's film strip, §6.3 of the
  Recap 2.0 spec), each with its month label. A month without a photo is a
  quiet paper tile with the month label only (as built: whatever the reason,
  a photo that cannot be read or has no file included); a month outside the
  period is the same quiet tile, not blank.
- Offered when at least six months have a photo.
- No sentence. The weekly bars stay in the footer.

### 3.5 Style picker

- A row of four pills, first in the controls column beside the preview (as
  built; not above it, so the poster stays large): "Sentence", "Title page",
  "Year map", "Twelve months", in that order; a style that cannot be drawn is
  not listed. One style → no row.
- The page opens on the first available style in that order. The last style
  used is kept for the session; nothing new is stored in `app_state.db`.
- Controls follow the style: layout (Full-bleed / Paper), Another sentence
  and Pick sentences belong to Sentence only; Another photo / Pick photos to
  Sentence and Title page; none to Year map and Twelve months. The exact
  table is in the as-built note at the end of §3.
- Save writes the style on screen. File name as today
  (`SakaDesk {year} {name}.png`).
- The end of the story and the cover's **Poster** button open the page
  whenever at least one style is available.

### 3.6 Soft focus, nickname, and what the notice says

- **Soft focus** (default off) replaces "Blur the photo". It is a look, not a
  privacy measure: a slight Gaussian blur in proportion to each photo's own
  size (0.45 % of the width of the photo's box at export size, never below
  1.6 export px: 4.86 px for a full-width photo at 1080, 1.6 px for a Twelve
  months tile), made once as a bitmap (canvas) and used by the preview and the
  export alike. It applies to every photo of the Sentence, Title page
  and Twelve months styles; the switch is not shown for Year map.
- The 32 px frost and the **Share version** button, its hints and its preset
  are removed.
- **Show my nickname** (default on) stays, on every style. Off: the "with …"
  part of the footer disappears and a nickname inside her sentence is drawn as
  『＊＊＊』, as today.
- The line "this image contains her original photo; please keep it for
  yourself" is shown whenever the style on screen draws a photo, soft or not.
  It is not shown for Year map. (This replaces the Memories rule "no raw
  member photo in a share export": the app no longer offers a share export of
  a photo at all.)

**As built (R6 Plan B).** The backend serves `poster.styles`
(`recap_slides.poster_styles`, the fixed order, a style left out when its
floor is not met), `facts` (at most three, each above its floor), `phrase`
(her most-said phrase when it fits 26 columns) and `counts` (`messages`,
`photos`); the payload is v8 and `RULES_VERSION` is 33. A poster can exist
without a sentence slide (the other styles carry it), and the page still
opens. The month photos are the cover's film strip, not a new field. The
page draws each style as its own 448 × 560 view (`poster/styles/`) and
shares the foot (`poster/PosterFoot.tsx`), whose Japanese tagline is
「同じ坂道を歩いた一年」 for the three 坂 groups and 「一緒に歩いた一年」 for
the fourth, one line in every locale (`lang="ja"`). The marks helpers live in
`poster/posterMarks.tsx`.

- **Style picker.** `StylePicker` is a `Pill` group, first in the controls
  column (§3.5 above says so), drawn only when more than one style is served.
  The style is remembered per member and year for the session only.
- **Controls per style** (`posterStyles.styleControls`; `canChoose` is whether
  the Sentence style is served, so the choice of photo and sentence exists):

  | Style | Layout | Another sentence | Another photo | Pick… | Soft focus | Nickname |
  |---|---|---|---|---|---|---|
  | Sentence | yes | yes | yes | both tabs | yes | yes |
  | Title page | no | no | when `canChoose` | Photos tab, when `canChoose` | yes | yes |
  | Year map | no | no | no | no | no | yes |
  | Twelve months | no | no | no | no | yes | yes |

- **Year map.** A month row is 18 px (the grid is 216 px); at most three
  pinned days, each a date (one type step larger than its label) and the
  app's label, never her line; a letter pin's label keeps its count (the
  app's phrase for her long letter; the number is its length, none of her
  words); one footnote of messages and
  photos; no photo and none of her words. Its geometry lives in
  `poster/styles/styleGeometry.ts` only.
- **Twelve months.** Every month without a photo, whatever the reason (none
  that month, before the subscription, still to come, a photo that cannot be
  read or has no file), is one quiet paper tile (`bg-recap-letter` at
  `opacity-60`, no outline, no shadow, label kept); this replaces "left
  blank". So the poster stays savable when a photo is unreadable, as long as
  one tile still holds a photo; with none, Save is refused like any style
  without her photo (an all-quiet poster is not worth saving). `photo_error`
  is logged once per photo.
- **Soft focus** (`poster/softFocus.ts`) blurs by 0.45 % of the export width
  of the photo's own box (`SOFT_RADIUS_SHARE`), never below 1.6 export px
  (`SOFT_RADIUS_MIN_PX`), made once per photo and box as a bitmap and drawn by
  the preview and the export alike. The soft-bitmap cache keeps at most four
  entries; a failed soften is not cached and is retried on the next request;
  a photo that cannot be softened is drawn as it is and the page says so. It
  is a look, not a privacy measure. The Share version and the 32 px frost are
  gone.
- **Saving.** A refused Save for a photo says `saveFailedPhoto` (asks for
  another photo) where the style has a photo swap, and `saveFailedPhotoFixed`
  (asks for another style) where it has none.
- **Logging.** The `open`, `style`, `save` and `save_failed` lines carry
  `style` (the other lines do not); the save variant's boolean `blur` became
  `soft`, and the phase `blur_failed` became `soft_failed`.

## 4. The personal year poster

One poster per group and year: **"My {year}"**. It holds no photo and none of
her words, so it is the poster meant for sharing.

### 4.1 What it shows

```
日向坂46 ・ MEMORIES
2026            和 5 個人，
                走在同一條坡道上的一年

                         12.15 ●  月丘 みのり 的聲音，累計滿 1 小時
                       11.1 ●  和 4 個人的 1 週年
                     8 月 ●  這個月寫了 21 封信
                                今年寫得最多的一個月
                   7.17 ●  空野 ひかり 的第 5,000 則訊息
                 4.10 ●  雲井 つばさ 的訊息，從這一天開始
               2.8 ●  和 4 個人的第 100 天
             1.1 ●  新年一到，海辺 しずく 傳來今年的第一封

5 個人 ・ 你寫的 64 封信 ・ 她們說的 812 次晚安
2026 ・ 日向坂46 ・ ゆき                              SakaDesk
```

(Invented data.) The entries climb a straight slope from the lower left
(January) to the upper middle (December): date on the left of the dot, the
line on the right, an optional quiet note under the line. While the year is
`partial` a dotted stretch continues past the last dot; a `final` year ends at
its last dot.

- Title: "with {n} people, a year on the same slope" (n ≥ 2) or
  "with {name}, a year on the same slope" (n = 1), where n is the number of
  members the fan received a message from in the year.
  For a group that is not a 坂 (`yodel`), the title is "with {n} people, a
  year walked together" / "with {name}, a year walked together".
- Footnote (each part only when above zero; the people part only when n ≥ 2):
  people, letters the fan wrote, good-nights received.
- Footer: "{year} ・ {group} ・ {nickname}" (nickname only when shown) and the
  wordmark.

### 4.2 Events

Sources: the photocard rules of every member of the group
(`memories/cards.py`, cards with a `date` inside the year), the fan's sent
letters (`letters_local`), and the opening's first message of the year.
`record.*` cards (all-time records) and `special.newyear` / `valentine` /
`sub_anniversary` / `join_day` are not used.

| Kind | From | Line (zh-TW reference) | Weight |
|---|---|---|---|
| `first_of_year` | opening `first_message` | 新年一到，{name} 傳來今年的第一封 (on Jan 1, before 01:00) / 今年的第一封，來自 {name} | always first |
| `began` | `first.message` in the year | {name} 的訊息，從這一天開始 ("Messages from {name} began") | 90 |
| `anniv` | `anniv.y1…y5`, `d1000` | 和 {name} 的 {k} 週年 / 第 1000 天 | 85 |
| `anniv` | `anniv.d500` | 和 {name} 的第 500 天 | 80 |
| `anniv` | `anniv.d100` | 和 {name} 的第 100 天 | 70 |
| `letter_first` | `you.letter.1` | 第一次寫信給 {name} | 80 |
| `letter_n` | `you.letter.N`, N ≥ 50 | 寫給 {name} 的第 {N} 封信 | 75 |
| `letter_n` | `you.letter.10` | 寫給 {name} 的第 10 封信 | 65 |
| `letter_longest` | longest letter of the year, ≥ 200 characters | 寫了今年最長的一封信 · note "{chars} 個字，給 {name}" | 70 |
| `letter_month` | month with most letters, ≥ 10 and total ≥ 20 | 這個月寫了 {n} 封信 · note "今年寫得最多的一個月" | 60 |
| `voice_hour` | `count.voice_hour` | {name} 的聲音，累計滿 1 小時 | 60 |
| `count` | `count.messages.N`, N ≥ 5000 | {name} 的第 {N} 則訊息 | 60 |
| `count` | `count.nicknames.100` | {name} 第 100 次叫你的名字 | 55 |
| `count` | `count.pictures.N`, N ≥ 1000 | {name} 的第 {N} 張照片 | 50 |
| `birthday` | `special.birthday` | {name} 的生日 · note "這天也收到了訊息" | 50 |
| `count` | `count.messages.1000` | {name} 的第 1,000 則訊息 | 45 |
| `moment` | `moment.oyasumi.100`, `moment.daisuki.100` | {name} 的第 100 次晚安 / 第 100 次「大好き」 | 40 |

A member the fan marked as oshi adds 10 to the weight of an event about her
alone.

> **Note (2026-12-20):** the lines above and in the sketch that say 今年 (zh-TW) now
> read 這一年 (zh-CN 这一年, yue 呢一年, ja この一年) in the shipped copy, so that
> a past year's poster is true.

An `anniv` event enters only when, on its date, the fan was still receiving
that member's messages (the owner's ruling of the final review):

- the date lies in her recap period of the year (`recap_period.build_period`,
  the recap's own rule) and is not one of its not-subscribed days; while the
  period has not ended it runs on to the year's last day so far, and a day
  of that tail the recap proves not subscribed (`Period.tail_off`, the
  recap 2.0 spec §4 *the tail*) drops the line too;
- for a graduated member, the date is not after her last own message.

So a quiet but subscribed stretch keeps the line; a lapse, the gap of a fan
who left and joined again, and the days after a graduation drop it. Each
dropped anniversary is counted in one `memories_skip` line per reason
(`view` `personal`; `anniv_unsubscribed`, `anniv_after_graduation` or
`anniv_no_period`), counts only. Whether the period has ended is the
recap's own shared decision (`reach.period_ended`, the member recap's
`period.ended`; see the recap 2.0 spec §4): for the year that contains today
the server's subscription state decides (subscribed now and not graduated,
it runs on to today whatever her silence; otherwise it stops at her last
message of the year); for a past year with no own message of hers after the
period's end, it has ended when the fan no longer receives her messages,
it stays open when the server explicitly states the subscription active
now and no subscription start of hers after the end is known (that proves
a break), and otherwise the 21-day silence rule stands, as it does
whenever she wrote again after the end. The poster's anniversaries are a
subset of the binder's earned cards: the binder earns an anniversary when its
date is not after the last day the fan was still receiving her messages
(today while subscribed and not graduated, else her last own message), with
no per-day check, so it may hold one the poster leaves out.

### 4.3 Choosing and merging (deterministic)

1. **Merge.** Events of the same kind and key on the same day become one
   entry: one member → her name; two → both names; three or more → "with {n}
   people" (和 {n} 個人的 1 週年). A merged `anniv` entry whose members share
   one start date gets the note "counted from {date}".
2. **Pick.** `first_of_year` is taken when it exists. Then entries are taken
   in order of weight (ties: earlier date, then lower member id) while all of
   these hold: at most **9** entries in all; at most **2** per calendar month;
   at most **3** of one kind; and, when the group has three or more members in
   the year, at most **2** entries about one member alone.
3. **Order** by date. `letter_month` sits at the first day of its month and
   shows the month instead of a day.
4. Fewer than **4** entries → the personal poster is not offered for that
   group and year (the entry page shows nothing about it).

> **Note (2026-12-20):** as built, step 1 merges events of the same kind, key, number and day (`merge_events`), and step 2's ties go on to the key and the number after the member id (`_pick_key`).

The same input always gives the same poster. A rules change bumps
`RULES_VERSION`.

### 4.4 Where it lives

- **Entry page** (`RecapEntry`): above the member list, a quiet card "My
  {year}" with the poster's title and a button "See my year". Not shown when
  the poster is not offered.
- **Opening**: the last opening slide gains the same button.
- **Personal poster page**: heading, the preview, **Show my nickname**
  (default on; hidden when the fan has no nickname), **Save**, and **Back to
  the list**. No photo, so no notice line and no Soft focus. File name
  `SakaDesk {year} {group}.png`.
- Keyboard and screen-reader behaviour as on the member poster page (heading
  focused on open, a live status for saving, held controls say why).

### 4.5 As built (Plan A)

- **Event keys.** The lines are keyed `first_of_year.newyear`,
  `first_of_year.plain`, `began`, `anniv.years`, `anniv.days`,
  `letter_first`, `letter_n`, `letter_longest`, `letter_month`, `voice_hour`,
  `count.messages`, `count.nicknames`, `count.pictures`, `birthday`,
  `moment.oyasumi` and `moment.daisuki`. `count.messages.100`,
  `count.pictures.100` and the `record.*` family are not used. `anniv.years`
  covers every `anniv.y{k}`.
- **Member ids** are strings, as in the members overview.
- **`began`.** The kind of a member's first message is `began` ("Messages
  from {name} began"); §4.2's row says so, and no line speaks of meeting.
- **Fit.** The ladder has 16 steps (8 sizes down to 0.58, then the same
  sizes with a line allowed to wrap to two rows), and it measures the
  footnote too.
- **Foot.** It draws the wordmark only, with no tagline, for every group.
- **Card.** The "My {year}" card is drawn whenever the poster is offered,
  also above the empty state when no member has a recap.
- **Partial year.** The stretch past the last dot is drawn as round dashes
  3 long and 2.5 thick, along the line.
- **Title.** The title follows the group (`personalTitle`, the controller's
  amendment): "a year on the same slope" for the three 坂 groups, "a year
  walked together" for any other.
- **Counts.** `people` and the footer's letters count only members with a
  message in the year.

## 5. Payload and API

- `GET /api/memories/{service}/recap/{year}/personal` →

  ```json
  {
    "year": 2026, "phase": "partial", "offered": true,
    "people": 5, "single": null,
    "entries": [
      {"date": "2026-01-01", "month_only": false, "kind": "first_of_year",
       "key": "first_of_year.newyear", "n": null,
       "members": [{"member_id": "12", "name": "海辺 しずく"}],
       "note": null}
    ],
    "footer": {"people": 5, "letters": 64, "oyasumi": 812}
  }
  ```

  `entries` holds keys and numbers only; every sentence is built by the
  frontend from i18n. `single` is the member when `people` is 1. Built in a
  worker thread from the members' card inputs, cached in process and checked
  against the same data hash as the recap overview.
- Recap payload: `poster` gains `facts` (the chosen Title page facts, `[{key,
  n, m?}]`), `phrase` (the fallback line for the Title page, or null) and
  `styles` (the styles that can be drawn). `PAYLOAD_VERSION` 7 → 8,
  `RULES_VERSION` bumped; the digest pin is updated in the same commit.
- Export: the personal poster uses the existing export token flow with its
  own kind; PNG only, same size caps.

  > **Note (2026-12-20):** as built, the personal poster's cache key is the overview's plus the oshi set, `cards.CARDS_VERSION`, a stat of every room's `letters.json`, a stat of `subscriptions.json` and the server's stated groups (`recap_personal` module docstring). Its export uses the same token flow and the same `png` kind as the member poster; there is no kind of its own.

## 6. Architecture

Backend (`backend/services/memories/`):

- `recap_personal.py` (new): `collect_events`, `merge_events`, `pick_events`,
  `build_personal` — pure functions over card lists, letters and the opening
  data, plus the thin loader that gathers them per group and year.
- `recap.py`: the `poster.facts` / `phrase` / `styles` block; version bumps.

  > **Note (2026-12-20):** as built, the poster block is built in `recap_slides.py` (`poster_block`, `poster_facts`, `poster_phrase`, `poster_styles`); `recap.py` holds the version bumps.
- `backend/api/memories.py` (the recap routes' module): the `personal` route.

Frontend (`frontend/src/features/memories/recap/`):

- `poster/styles/TitlePage.tsx`, `YearMapPoster.tsx`, `TwelveMonths.tsx`:
  one view per style, pure of data fetching, drawn in poster units like
  `PosterView`.
- `poster/StylePicker.tsx`; `PosterPage.tsx` learns the style and which
  controls apply.
- `poster/softFocus.ts`: the soft bitmap (replaces the frost for the poster).
- `personal/PersonalPoster.tsx` (the slope), `personal/PersonalPosterPage.tsx`,
  `personal/personalCopy.ts` (entry → line / note per locale),
  `personal/api.ts`.
- `RecapEntry.tsx` and the opening's last slide: the "My {year}" entry.
- Dev gallery variants for every style and for the personal poster (2, 4, 9
  entries; one and many members; long names; all five locales' longest lines).

Each view is a function of its props, so the gallery, the preview and the
export draw the same thing. The saved image breaks every line where the
preview does: the export draws its clone at each element's exact font size
(`withExactFontSizes` in `posterImage.ts`; the export library alone would
draw each size 0.1 px under its whole-pixel floor), and
`npm run check:poster-breaks` compares the line starts of the live poster
and of the saved SVG for every gallery poster in every locale.

## 7. Logging, i18n, design system

- Client log: `recap_poster` lines gain `style`; a new `recap_personal` event
  (open, save outcome, entry count). Counts and codes only: no name, nickname
  or text.
- All new strings in the five locales, with the same parameters; Japanese
  copy reviewed against the sensibility rule (no 彼女, nothing spelled out
  bluntly, no "most" on the posters).
- Design-system tokens and primitives only; the posters' own palette stays in
  the recap tokens. `guard.test.ts` must pass without a new baseline entry.

## 8. Verification

- Unit tests for every rule in §3.2 and §4.2–4.3 (floors, merging, each cap,
  ties, the `offered` floor, a group with one member, a leap day, a `final`
  and a `partial` year), with invented data only.
- Frontend tests per style and for the picker's control rules; export tests
  for each style's size (1080 × 1350).
- Gallery shots of every variant in zh-TW, ja and en.
- Real-data pass on the verify copy: every style on a full-tier and a
  standard-tier member, the personal poster of every group that offers one,
  a past year, real saves, High Contrast, the minimum window.

## 9. Delivery plan

1. Personal poster backend (rules, route, tests).
2. Personal poster frontend (view, page, entry, export, copy in five locales).
3. Member poster: payload block, the three styles, the picker.
4. Soft focus; removal of the frost and the Share version.
5. Gallery, docs (this spec "as built", CHANGELOG), whole-branch review.
6. Real-data verification, then the next release.

The Memories pages' visual uplift (home, entry list, shared page header) is a
separate design with its own mock-up and spec.

## 10. Decisions and open points

Decided by the owner on 2026-12-18:

- Build all three data styles and keep the Sentence style; the fan chooses.
- Blur only as a light look; remove the Share version button.
- The personal poster is the main thing to share; one per group first,
  across groups later.
- No "days with a message", no "longest run", no "four seasons" headline.
- Three statistic / label headlines (fan titles, times called, time together)
  were rejected; the personal poster is the fan's year as dated milestones.
- Layout: the slope (entries climb from January at the lower left).

Open (the controller's defaults stand unless the owner says otherwise):

- Soft focus strength: tuned on real saved posters (rc14): 0.8 % of the
  export width was too strong and turned the Twelve months tiles into blobs;
  it is now 0.45 % of the photo box's own export width, floored at 1.6 px.
- An animated "my year" slide in the opening is left out of this wave; the
  opening only gains the button.
