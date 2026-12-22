# Recap 2.0 — slide reference (stage and slides)

The approved previews of the Recap 2.0 slides written down slide by slide: composition on the
1280 × 800 design grid, typography, the zh-TW narration strings with their i18n keys, the payload
fields each element reads, states and thin-data variants. It serves the implementation plan
`docs/superpowers/plans/2026-12-17-recap-2-r2-stage-slides.md` and the spec
`docs/superpowers/specs/2026-12-17-recap-2-design.md` (§3, §7, §9, §12).

No member names, message text or nicknames appear here: "her line" is a payload text and
`{nickname}` is the fan's nickname.

**Precedence.** The plan governs where it differs from this file. Inside this file, the
"Decisions" section below governs where sections A – E differ from it: those sections were written
from the preview generator before the payload contract was settled, and they keep the generator's
class names (`.h`, `.sub`, `.big` …) only as labels for the elements they describe. "Prototype" in
those sections means that preview generator; it is not part of the repository.

Conventions: all px values are **design px on the 1280 × 800 grid** (§C.3). i18n keys are
`recap.<slide>.<leaf>`; placeholders are i18next `{{name}}`. zh-TW strings are quoted exactly as
approved (half-width spaces around numbers are part of the string).

## Decisions

### 1. Payload fields (spec §9 is authoritative)

- **Voice.** `pick` is flat: `pick.date`, `pick.time`, `pick.seconds`, `pick.media_url`,
  `pick.why`; `longest` has `date`, `time`, `seconds`. Read `pick.message.*` below as `pick.*`.
- **Times** are JST `HH:MM`, zero-padded, as served.
- **Letter highlights** are UTF-16 code-unit offsets `[start, end)` into `text` as served: cut
  with `String.prototype.slice` before the nickname is substituted. No code-point conversion.
- **`chars`** (letter slide and the letter pin) is shown as served; the frontend does not recount.
- **`you`.** `bubbles[].kind` is `form`, `ask` or `note`; `bubbles[].form` is the form of address
  inside that bubble, or null. The name-only example is the separate `only_name` field
  (`{ n, text, date }`; `text` and `date` are null when no example is free), which the slide
  renders as the dashed bubble when it has a text. `form_counts[i]` is how many
  times she wrote `forms[i]`.
- **`first_words.count_from`** is the number of her messages from that first one to `period.end`.
- **Thresholds live in the backend.** `her_day.ohayo_days`, `oyasumi_days`, `mata_ashita_days`
  and `voice.night_count` are null below their thresholds; a null hides its sentence.
- **Month lines** are sentences: `cells[].line` is `{ text, date, … }` or null.

### 2. Tokens (supersedes §D.2's names)

- **Type sizes** are the stage ladder `text-stage-N` with
  N ∈ 11, 12, 13, 14, 15, 16, 18, 22, 25, 30, 34, 38, 42, 46, 60, 72, 84, 132, 170. A size in
  sections A – B that is not on the ladder snaps to the nearest step (ties go down): 11.5 and
  12.5 → 12; 13.2 and 13.5 → 13; 14.5 → 14; 15.5 → 15; 16.5 and 17 → 16; 19 → 18; 23 → 22;
  26 → 25; 29 and 32 → 30; 35 → 34; 37 → 38; 40 → 42; 78 → 72.
- **Fitted text** picks a ladder step, never a continuous size: first-words bubble
  46 / 38 / 30 / 22; reminder card 25 / 22 / 18; the big call 72 / 60 / 46 / 42 / 38; the vertical
  sentence 46 / 42 / 38 / 34 / 30 / 25; the letter 16 / 15 / 14 / 13. As built (the kit,
  `recap/slides/kit/`): `fitLetter` runs §B.9.2's `estLines` / `rows` at the ladder sizes themselves
  (16 / 15 / 14 for one column, then 15 / 14 / 13 for two balanced columns, else one scrolling column
  at 14), not at the fractional sizes written there; `vsplit`'s computed size is floored to the
  vertical steps, and a computed size under 25 (24 included) takes 25.
- **Her words are measured as drawn.** A placeholder keeps the form she wrote (`%%%` or `％％％`;
  the kit does not normalise one into the other) and is measured as the name drawn in its place:
  the nickname, or the mask 『＊＊＊』 when the nickname is blank.
- **Ink** on paper is the app's `text-primary` / `text-secondary` / `text-muted`; there are no
  `recap.ink*` tokens.
- **Shadows** are four: `shadow-recap-card` (white cards and bubbles), `shadow-recap-print`
  (photos, tiles, notes, the letter sheet), `shadow-recap-ask` (accent-tinted) and
  `shadow-recap-ring` (avatar and pinned-cell rings).
- **Letter-spacing** is four steps: `tracking-stage-eyebrow` (.32em), `tracking-stage-meta`
  (.14em), `tracking-stage-tight` (−.02em), `tracking-stage-vertical` (.08em, the vertical
  sentence, with its column pitch `leading-stage-vertical`, 1.9).
- The full utility list is in the plan (Task 2).

### 3. Open questions of §E, resolved

| § E | Decision |
|---|---|
| 1 voice time | Served by the backend (`pick.time`, `longest.time`). |
| 2 scale and legibility | The stage scales freely with the pane and never scrolls. The letter floor is 13; a letter that still does not fit renders as one scrollable column. Legibility at the 960 × 640 minimum window and at 125 % / 150 % display scaling is checked on a real Windows build. |
| 3 group colour | Heat cells are data state; eyebrows, numerals and her forms of address are identity; washes use the single `recap-tint`. Shown to the owner at acceptance. |
| 4 highlight offsets | UTF-16 code units (see 1). |
| 5 letter character count | As served. |
| 6 sentence chips | The ★ label only; "another sentence" / "another photo" arrive with the pickers (R4). |
| 7 three reminder cards | The third card spans both columns. |
| 8 notes duration | 14 s in letter mode, 8 s in notes mode. |
| 9 name-only bubble | The `only_name` field, not a bubble kind. |
| 10 months while playing | The single-month layout of §B.4; shown to the owner at acceptance. |
| 11 cover without a photo | A tinted panel; the grid does not collapse. |
| 12 ink colours | App text roles. |
| 13 ring easing | `var(--ds-ease-standard)`. |

### 4. Code locations

Pure helpers live in `frontend/src/features/memories/recap/slides/kit/` (`text.ts`, `vsplit.ts`,
`fitLetter.ts`, `objpos.ts`), not in `recap/slides/text.ts`.

---

## A. Canvas and vocabulary

### A.1 Frame
- Prototype `.frame` is exactly **1280 × 800**, `border-radius: 22px`, a drop shadow, `overflow: hidden`.
  This is the spec's design grid, so prototype coordinates map 1:1 to slide coordinates.
- Stage radius 22 → use `rounded-xl` (24) on the stage box (outside the scaled layer; see §C.3).
- Every slide is `position: absolute; inset: 0` inside the 1280 × 800 layer; children are placed
  with absolute `left/top/right/bottom` in design px.

### A.2 Base palette (prototype `:root`)
| Prototype var | Value | Role | Maps to |
|---|---|---|---|
| `--paper` | `#fffdf8` | slide paper, cards | `memories.paper` (`bg-memories-paper`) — exists |
| `--paper-line` | `rgba(120,96,64,.14)` | hairlines | `memories.paperLine` — exists |
| `--ink` | `#293345` | headings | → `recap.ink` (new) or `text-primary` (`#1f2937`, close) |
| `--ink2` | `#4d5e7d` | sub-lines | → `recap.ink2` (new) or `text-secondary` |
| `--ink3` | `#8296b9` | meta, dates | → `recap.ink3` (new) or `text-muted` |
| `--sky50…900` | group scale | eyebrow, numerals, heat cells, chips | accent roles + new group-scoped recap vars (§D.2) |
| `--pink` | `#ff5c93` | unused in the 12 slides | — |
| `--star` | `#f5b301` | ★ marks | `semantic.star` (`#facc15`) — reuse, do not add |

`GROUPS` gives one sky scale per service (hinatazaka blue, sakurazaka pink, nogizaka purple,
yodel). In the app these come from the group scale behind `groupTokenVars` — never literal.

### A.3 Fonts
| Prototype | Stack | App equivalent |
|---|---|---|
| `--serif` | Noto Serif TC → Noto Serif JP → Yu Mincho | `font-display` (UI-language serif, `--ds-font-family-serif`) |
| `--serif-jp` | Noto Serif JP → Yu Mincho | `font-reading` (Noto Serif JP); her words also carry `lang="ja"` |
| `--sans` | Noto Sans TC → Noto Sans JP → Segoe UI | `font-sans` |

Rule: narration (UI language) = `font-display`; her words = `lang="ja"` + `font-reading`;
meta (dates, counts, labels) = `font-sans`. As built (final round): her name is Japanese text
wherever it is drawn — `lang="ja"` on it in `first_words`, `sentence`, `voice`, the entry rows
and the opening, so its kanji keep their Japanese forms in a Chinese UI. On the cover the title
places it with an empty `<name></name>` tag (`recap.cover.title`); the slide fills the tag with
a `lang="ja"` `font-display` span holding the name as its own prop, never a value the string
interpolates, so `<Trans>` never parses it. Gallery: `v-cover-name-kanji` (直, 海).

### A.4 Shared classes
| Class | Spec (design px) |
|---|---|
| `.eyebrow` | 13 px, `letter-spacing .32em`, weight 500, colour sky700 (→ `text-accent-strong`) |
| `.h` (headline) | serif 600, **42 px**, line-height 1.42, `letter-spacing .01em`; slides override the size (35 / 34 / 38 / 32 / 30 / 25) |
| `.sub` | `margin-top 18`, 18 px, line-height 1.9, ink2 |
| `.nick` | `inline-block; padding 0 .12em; border-bottom 2px solid` currentColor at 35 % — wraps the substituted nickname inside her words (vertical text: `border-left 2px rgba(255,255,255,.5)`) |

### A.5 Progress segments — `segs()`
- Position: absolute, z 5, `top 22`, `left 40`, `right 40`; flex, `gap 6`.
- Segment: `flex 1`, height 3, radius 3, colour `rgba(41,51,69,.14)`; done (`.on`) the same at .5;
  current (`.cur`) sky500.
- On `.dark` slides: `rgba(255,255,255,.28)` / `.75` / `#fff`.
- As built (wave fix round): the tone is chosen per segment. A paper slide whose ground turns dark
  in part declares `darkSpan` in the registry (her_day: `[DAY_NIGHT_FROM, 1]`, .66 to the right
  edge); a segment whose centre lies in the span takes the dark tone (with its navy edge), and
  Pause / Close take the `overlay` look on the badge pill when their centre (.93) does.
- Prototype always draws 12; the app draws **one per slide after the cover** (spec §3), none on the cover.
- The current segment fills over the slide's own duration (today's `Segment` transition), not a step.

### A.6 Cover play button (`.go`)
`margin-top 34`; pill; padding `15px 30px`; bg sky700; white; 17 px; weight 500;
`letter-spacing .06em`; inline-flex `gap 12`. Text 「▶ 開始回顧」. Hint after it: `margin-left 16`,
ink3, 14 px, 「約 2 分鐘 ・ 可隨時暫停」. This is the **one primary action** → group gradient /
`Button variant="primary"` look, sized up (§D).

### A.7 Background variants
| Variant | CSS | Used by |
|---|---|---|
| `warm` | `radial-gradient(900px 600px at 100% 0%, sky100, transparent 60%), radial-gradient(700px 500px at 0% 100%, #fff0dc, transparent 60%), paper` | first_words, year_map, reminders, for_you, stars |
| plain | paper | cover, months |
| `name` (you) | `radial-gradient(800px 520px at 0% 0%, #ffeef4, transparent 60%), radial-gradient(900px 600px at 100% 100%, sky100, transparent 62%), paper` | you |
| `day` | see her_day | her_day |
| `dark` voice | see voice | voice |
| `letter` tan | `linear-gradient(135deg, #f3e7d3, #ead9bf)` | letter |
| `one` | `#111` under the photo | sentence |
`.dark` sets text white and the dark segment colours.

---

## B. Slides

Common to every slide: R2 has `face: null` on every photo, so the face-aware branches of `objpos`
/ `hero_layout` always take their fallback (`object-position: 50% 25%` unless a slide says
otherwise; sentence never flips in R2, R3b flips it, §B.11). Implement `objpos(photo, boxW, boxH, fx, fy)` now so R3 only
has to fill `face`:

```
objpos: if photo.face is null → "50% 25%"
  s = max(boxW / w, boxH / h); scaled = (w·s, h·s)
  cx, cy = face centre in px (scaled); ox = cx − fx·boxW; oy = cy − fy·boxH
  px = clamp(0..100, ox / (scaledW − boxW) · 100); same for py   (0 when no overflow)
```
`w` / `h` may be null → treat as `face` null. `is_land(photo) = w ≥ h × 1.15`.

Shared text helpers (port into `recap/slides/text.ts`, pure, unit-tested):
- `dlen(s)` = display width: ASCII 0.55, U+FE0F / U+200D / U+1F3FB–1F3FF / U+20E3 (keycap) /
  U+E0020–U+E007F (tag characters) 0, a regional indicator 0.5 (a flag = 1), `%%%` / `％％％` =
  dlen(the drawn name: the nickname, or 『＊＊＊』 when blank), else 1.
- `md(date)` = `{M} 月 {D} 日` (spaces); `clock(min)` = `{(min//60)%24}:{min%60 padded 2}`;
  `dur(s)` = `{m} 分 {ss padded 2} 秒`. These become locale functions (§E), zh-TW shape shown.

### B.0 cover (`f0`, `.cover`)
1. **Composition.** Grid `560px | 1fr`, full height.
   - Photo column 560 × 800: `img` cover, `objpos(cover, 560, 800, .5, .4)` (→ `50% 25%` in R2);
     `::after` gradient 90deg transparent 70 % → paper at .9, 100 % (fades into the text column).
   - Optional video (R3; `cover.video` is always null in R2): muted, loop, autoplay over the photo,
     opacity 0 → 1 on `playing` (.6 s); loops `[a, b]`, b = a + min(run, 6). Badge `.live`
     left 18 / bottom 18, 12 px, white on `rgba(20,27,51,.55)`, pill, padding `5px 12px`.
     As built (R3b): `CoverVideo`; no `loop` attribute (seek back at `end`); fades in with
     `duration-glide` (400 ms, the nearest named duration to .6 s); no autoplay under reduced
     motion or `still`; the badge carries a pause / play button; a failed clip leaves the photo.
     The badge is `bg-recap-badge`: navy (20, 27, 43) at .70, not the design line's .55, so that
     white 12 px text keeps 4.5 : 1 on a white photo. It is about 40 px tall, because it carries
     a 32 px `overlay` button, with padding `4px 4px 4px 12px` (`py-1 pr-1 pl-3`) and an 8 px gap.
     It shows from the start when calm, otherwise from the clip's first frame. A window that
     cannot play (`end <= start`, `start` past the duration) leaves the photo quietly; a clip that
     fails while its badge has focus hands focus to ▶, and after the fan's own press says so.
   - Text column `.tx` padding `92px 64px 0 40px`.
   - Film strip `.film`: absolute left 40, right 48, bottom 44; flex gap 8; each figure `flex 1`,
     `max-width 100`; img aspect `1 / 1.18`, radius 6, small shadow; odd `rotate(-1.2deg)`, even
     `rotate(1deg) translateY(3px)`; figcaption 11 px ink3 `letter-spacing .1em` `margin-top 6`.
     12 thumbs ≈ 45 × 54; ≤ 5 thumbs reach the 100 px cap and sit left-aligned.
2. **Typography.** eyebrow; `.yr` serif 300, **132 px**, lh 1, `letter-spacing -.02em`, sky700;
   `.t` margin-top 22, serif 600, **46 px**, lh 1.4; `.m` margin-top 18, ink2, 17 px, lh 1.9.
3. **Strings.**
   | Key | zh-TW | Condition |
   |---|---|---|
   | `recap.cover.eyebrow` | `{{group}} ・ MEMORIES` | always |
   | `recap.cover.year` | `{{year}}` (no text; numeral only) | — |
   | `recap.cover.title` | `和 {{name}}<br>走過的這一年` (line break before 走) | always |
   | `recap.cover.period` | `{{start}} — {{end}} ・ {{count}} 天` | `days_subscribed` = the days from `start` to `end` (both counted) |
   | `recap.cover.periodSubscribed` | `{{start}} — {{end}} ・ 訂閱 {{count}} 天` | `days_subscribed` < the days from `start` to `end` |
   | `recap.cover.tailEnded` | `這是到 {{end}} 為止，你們一起走過的日子。` | `period.ended` |
   | `recap.cover.tailOngoing` | `到 {{yearEnd}}的晚安為止，這份回顧還會繼續長大。` (`yearEnd` = Dec 31 of the year, formatted) | not ended and `phase` `partial`; not ended and `final` → no tail |
   | `recap.cover.play` | `開始回顧` (▶ is the icon) | — |
   | `recap.cover.hint` | `約 {{count}} 分鐘 ・ 可隨時暫停` (minutes = ⌈slides after the cover × 8 s / 60⌉, at least 1) | — |
   | `recap.cover.live` | `你收藏的影片` (▶ icon) | video shown (R3) |
   | `recap.cover.videoPause` | `暫停影片` (the badge button's name) | the clip is wanted (playing, or held by a hidden window or a paused cover) |
   | `recap.cover.videoPlay` | `播放影片` (the badge button's name) | the fan paused it, or reduced motion / `still` before a press |
   | `recap.cover.videoUnavailable` | `這段影片無法播放。` (announced politely, not shown) | the clip failed after the fan pressed its button |
   | `recap.cover.filmMonth` | `{{month}}月` | each film figure |
   Line breaks: put `\n` in the string and render with `whitespace-pre-line`; never `<br>` HTML.
4. **Data.** `year`; `member.name`; `period.start/end/ended/days_subscribed`; `cover.photo`
   (nullable), `cover.video` (nullable, R3), `cover.film[{month, photo}]`.
   **Gaps.**
   - Group name: not in payload → derive from the service id with `getServiceDisplayName(id)`
     (`data/services.ts`); the member's service is known to the page. No backend change.
   - Elapsed days: prototype prints `elapsed` (days from start to end/today) and prefixes 訂閱 when
     there are unsubscribed days. Use `period.days_subscribed` always and choose the 訂閱 variant
     when it is smaller than the days from `period.start` to `period.end`, both counted (as built
     in R2 Task 5; the cover reads only `period`, not another slide's data). No backend field.
5. **States / motion.** Spec §3: the cover **does not auto-advance**, has **no progress bar**, and
   waits for ▶ (button, Space or →). Enter: text column `reveal` stagger (eyebrow → year → title →
   meta → button), film figures fade up 60 ms apart; reduced motion = static.
6. **Thin data.** `cover.photo` null → photo column shows a group-tinted panel (`bg-accent-subtle`
   + `Atmosphere`-like orbs) — do not collapse the grid. `film` empty → strip omitted. One-film
   item still renders at 100 px.

### B.1 first_words (`f1`, `.first.warm`)
1. **Composition.** Left block `.l` left 72, top 118, width 500. Right block `.r` left 610,
   right 64, top 0, bottom 0, flex column, centred (vertically), items start.
   - `.who` (avatar 54 px + member name, 15 px ink2, gap 14, margin-bottom 18).
   - `.bubble`: white, radius `30 30 30 8` (tail bottom-left), padding `30px 38px`,
     shadow `0 2px 4px rgba(41,51,69,.06), 0 30px 50px -24px rgba(13,60,100,.45)`,
     `max-width 600`, `font-reading`, lh 1.75, weight 500, `white-space: pre-wrap`.
   - `time` under the bubble: sans 13 px, `letter-spacing .14em`, ink3, margin-top 12.
2. **Typography.** eyebrow; `.date` serif 300, **84 px**, lh 1.05, sky700, margin `22px 0 20px`,
   nowrap; its `small` (time) 30 px, margin-left 16, ink3. `.h` **35 px**. `.sub` default.
   Bubble font size by the drawn length n of her text (`dlen` with the nickname in place of
   the placeholder, not the raw string), on the stage ladder as built (R2 Task 5,
   `bubbleSize` in `recapCopy.ts`): **46** if n ≤ 12, **38** if ≤ 30, **30** if ≤ 56, else
   **22** (`text-stage-46 / 38 / 30 / 22`). The bubble is `shadow-recap-card`, padding
   `py-7 px-9`, `leading-relaxed`, and breaks Japanese by phrase (`phrase-break text-pretty`,
   the nickname kept on one line).
3. **Strings.**
   | Key | zh-TW | Condition |
   |---|---|---|
   | `recap.firstWords.eyebrow` | `序 ・ 第一句` | |
   | `recap.firstWords.date` | `{{month}} 月 {{day}} 日` + small `{{time}}` (en: short month, `Jan 2`) | |
   | `recap.firstWords.titleNewYear` | `{{year}} 年，\n她對你說的第一句話。` | `new_year` |
   | `recap.firstWords.title` | `這一年，\n你收到她的第一句話。` | otherwise |
   | `recap.firstWords.sub` | `從這一句開始，到 {{end}}，\n她一共傳了 {{count, number}} 則。` | `count` = `first_words.count_from`, grouped; omitted when `period` is null |
   | `recap.firstWords.stamp` | `{{date}}　{{time}}` (full-width space; `date` = `M/D` from `monthDaySlash`) | under bubble |
4. **Data.** `first_words.text` (already clipped to 84 chars / 4 lines with …), `.date`, `.time`
   ("H:MM", JST), `.new_year`; `period.end`; `member.avatar_url`, `member.name`.
   **Count.** As built, the sub-line counts `first_words.count_from` (her messages from this
   one to `period.end`, Decisions §1), not `period.messages`.
   `avatar_url` null in fixture → `Avatar` primitive's initial fallback.
5. **States / motion.** Default 8 s. As built, the bubble enters with the existing
   `animate-fan-in` (translateY 12 px + scale .92 → its own transform, `--ds-ease-standard`)
   from `origin-bottom-left`, held by Pause through `playState`; no new keyframes for the
   reference's 0.96 → 1 scale. The date counts nothing (no count-up). Still and reduced
   motion render the final state.
6. **Thin data.** Slide absent when no self-written text. Very short text (n ≤ 12) at 46 px is
   intended; the bubble shrink-wraps.

### B.2 her_day (`f2`, `.day`)
1. **Composition.** Background: `linear-gradient(180deg, rgba(255,255,255,.28) 0%, transparent 45%)`
   over the day sky `linear-gradient(90deg, #ffe3c4 0%, #d9eefb 14%, #bfe2f8 40%, #d3c8ee 56%,
   #8d8fd0 66%, #3c4680 78%, #141b33 100%)` (→ `bg-recap-day-sky`; global, not group-coloured — it is
   the time of day).
   - Head: left 72, top 84, width 620.
   - Chart: left 72, right 72, bottom 64, height 290; flex, `align-items: end`, gap 10; **24
     columns in order 5 … 23, 0 … 4** (label shows `24` for hour 0, plain number otherwise).
     Bar height = `max(3, round(hours[h] / hours[peak] × 250))`. Bar: radius `10 10 4 4`,
     `rgba(255,255,255,.55)`, inset ring `0 0 0 1px rgba(255,255,255,.6)`. Marked bars (each
     phrase hour and the peak, only if non-zero): `#fff` + shadow `0 10px 30px -6px rgba(20,27,51,.45)`.
     Labels 11 px, margin-top 10: columns 1–15 `rgba(41,51,69,.6)`, columns 16–24 `rgba(255,255,255,.78)`
     (the sky turns dark from 21:00).
   - Phrase cards `.says`: right 64, top 74, flex column, `align-items: end`, gap 14. `.say` paper,
     radius 16, padding `14px 20px 15px`, shadow `0 1px 2px rgba(0,0,0,.08), 0 16px 30px -12px
     rgba(20,27,51,.5)`, no tail. Inside: `time` `{{hour}}:00` 12 px, `.14em`, sky700, weight 600;
     `p` her phrase `font-reading` 22 px weight 600 nowrap; `u` 13 px sans ink3 margin-left 10.
2. **Typography.** `.h` 42 px default, margin-top 16; `.sub` **16.5 px**, lines joined by `\n`.
3. **Strings.**
   | Key | zh-TW | Condition |
   |---|---|---|
   | `recap.herDay.eyebrow` | `第一章 ・ 她的一天` | |
   | `recap.herDay.title` | `{{hour}}，\n是她最常出現的時間。` | hour = hourLabel(peak) |
   | `recap.common.hour.midnight` | `深夜 {{h}} 點` (h = 12) | h = 0 |
   | `recap.common.hour.lateNight` | `深夜 {{h}} 點` | 1–4 |
   | `recap.common.hour.morning` | `早上 {{h}} 點` | 5–11 |
   | `recap.common.hour.noon` | `中午 {{h}} 點` (h = 12) | 12 |
   | `recap.common.hour.afternoon` | `下午 {{h}} 點` (h − 12) | 13–17 |
   | `recap.common.hour.evening` | `晚上 {{h}} 點` (h − 12) | ≥ 18 |
   | `recap.herDay.range` | `她的一天，通常從 {{first}} 的第一則開始，到 {{last}} 的最後一則結束。` | `last_median_min − first_median_min ≥ 90` |
   | `recap.herDay.around` | `她通常在 {{first}} 左右出現。` | otherwise |
   | `recap.herDay.greetLead` | `這一年，她對你說了` + parts joined `、` + `。` | any greeting ≥ 10 |
   | `recap.herDay.greetMorning` | `早安 {{count}} 天` | `ohayo_days ≥ 10` |
   | `recap.herDay.greetNight` | `晚安 {{count}} 天` | `oyasumi_days ≥ 10` |
   | `recap.herDay.mataAshita` | `有 {{count}} 個晚上，她說了「また明日」。` | `mata_ashita_days ≥ 30` |
   | `recap.herDay.noPhrase` | `她沒有固定的招呼語，每天說的都不一樣。` | `phrases` empty |
   | `recap.herDay.phraseCount` | `× {{count}} 次` | each card |
   Build greetings with one key per combination rather than string concatenation, so other
   locales can reorder: `greetBoth` `這一年，她對你說了早安 {{morning}} 天、晚安 {{night}} 天。`,
   `greetMorningOnly`, `greetNightOnly` (recommended over the concat form above).
   「また明日」 is her language — keep it inside the string but wrap it with `lang="ja"` via
   `<Trans>` or split the key.
4. **Data.** `hours[24]`, `peak_hour`, `first_median_min`, `last_median_min` (**can exceed 1440**,
   pre-05:00 counted +1440 — `clock` takes mod 24), `ohayo_days`, `oyasumi_days`,
   `mata_ashita_days`, `phrases[{text, count, hour}]` (0–3, already ordered through the day).
   **Gaps.** none blocking; `peak_hour` ties are resolved by the backend.
5. **States / motion.** 8 s. Bars grow from 0 height in column order 5 → 4 (staggered 30 ms,
   glide), then phrase cards drop in. Paused / still: final state. Reduced motion: static.
6. **Thin data.** 0 phrases → no cards, the `noPhrase` sub line appears (as built: only without a
   greeting or `mataAshita` line, §7 below). A sparse histogram still
   draws 24 columns (min height 3). Screenshot of a short-range member shows only `around` + night
   greeting — valid.
7. **As built (R2 Task 6).**
   - **Her greetings stay hers.** The greeting sentences name her words, not a translation:
     `greetBoth` `這一年，她對你說了 {{morning}} 天「<ja>{{ohayo}}</ja>」、{{night}} 天「<ja>{{oyasumi}}</ja>」。`,
     `greetMorningOnly` / `greetNightOnly` the same with `{{count}}`, `mataAshita`
     `有 {{count}} 個晚上，她說了「<ja>{{phrase}}</ja>」。`. おはよう / おやすみ / また明日 are
     parameters (`HER_GREETINGS` in `recapCopy.ts`), drawn through `<Trans>` with `lang="ja"` in the
     reading serif; no locale writes or translates them (早安 / 晚安 above are superseded).
   - **`noPhrase`** reads `這一年，她沒有掛在嘴邊的口頭禪。` (final round, follow-up: no "every
     day", which no rule computes; the i18n guard holds it like every other line): its rule is
     "no sentence of hers came back often enough to be a phrase card", so it speaks of a
     catchphrase, never of greetings, and is drawn only when `phrases` is empty **and** neither the
     greeting line nor the `mataAshita` line is drawn (`herDayNoPhraseCopy`), so it never sits under
     a greeting count. Gallery: `v-her-day-no-phrases` (drawn), `v-her-day-greeting-no-phrases`
     (not drawn).
   - **Malformed data** (final round, `herDayDrawable`): `hours` entries that are not whole numbers
     ≥ 0 draw as 0 (`bad_hours`, also for a list that is not 24 long); a `peak_hour` that is not a
     whole hour 0–23 gives way to the busiest drawable hour, or no title when she wrote in none
     (`bad_peak_hour`); a phrase whose `hour` is not 0–23 keeps its card without the hour stamp and
     marks no bar (`bad_phrase_hour`); a median that is not a finite number is left out
     (`bad_median`). Each logs `data_fallback` once per visit (`kit/useDataFallbacks.ts`); the
     hours, the peak, the phrase hours and the medians never print "NaN". The counts
     (`ohayo_days`, `oyasumi_days`, `mata_ashita_days`, `phrases[].count`) are not guarded.
   - **Hours.** `around` is also chosen when only `first_median_min` is served; with no first
     median the sentence is left out.
   - **Colours.** The phrase card's hour is a muted stamp (`Stamp` 12, semibold), not sky700: group
     colour is for identity, data state and the primary action only. Bars: `bg-recap-on-dark-mid`
     with a `border-recap-on-dark-strong` edge; marked bars `bg-recap-on-dark` + `shadow-recap-print`.
     Ticks `text-muted` for 5 – 19, `text-recap-on-dark-strong` from 20.
   - **Type.** Sub 16.5 → `text-stage-16`; title and sub break Japanese by phrase
     (`phrase-break text-pretty`). Phrase cards are `max-w-[500px]` (they never reach the head's
     620 px column) and her phrase wraps by phrase there instead of `nowrap`.
   - **Motion.** Bars grow with the new `animate-recap-grow` (600 ms, `origin-bottom`, 30 ms per
     column); the cards `animate-reveal` after the last bar. Pause holds both; still / reduced motion
     draw the final state.
   - **Accessibility.** The chart is one `role="img"` labelled by the title and the hours sentence.

### B.3 year_map (`f3`, `.map.warm`)
1. **Composition.**
   - Head: left 72, right 72, top 62; flex `space-between`, `align-items: end`. Left: eyebrow +
     `.h` **34 px** margin-top 10. Right `.foot`: 13.5 px ink3, right-aligned, lh 1.8.
   - Body: left 72, right 72, top 160, bottom 22; flex column, centred, gap 24.
   - Grid card: padding `24px 30px 14px`, `rgba(255,255,255,.72)`, 1 px paperLine border, radius 18.
     Rows `width: fit-content`, centred. Row: flex, gap 8, margin-bottom 8; month label `{{m}}月`
     width 34, 12 px ink3, right-aligned, margin-right 8. **31 cells per row**, 19 px circles; when
     ≤ 8 rows (`.big`) cells 24 px and gap 9.
   - Cell states:
     | State | Look |
     |---|---|
     | level 1–4 (`n ≤ q0`, `≤ q1`, `≤ q2`, else: a count at a cut takes the lower level) | sky200 / sky300 / sky500 / sky700 fill |
     | day does not exist (29–31) | `visibility: hidden` (keeps the column) |
     | before start / after end when ended | a faint centred dot (about a fifth of the cell, ink-faint), no fill, no border |
     | future (not ended, after end) | 1.5 px dotted `#c5d0e3` |
     | no message | white fill, 1.5 px `#c9d3e4` |
     | not subscribed (`off`) | `repeating-linear-gradient(135deg, #d3dbe8 0 2px, transparent 2px 5px)` |
     | pinned | ink fill, ring `0 0 0 3px paper, 0 0 0 4.5px ink`, number inside 11.5 px bold white |
     | ★ day | 12 px ★ overlapping its own cell's top-right corner by about a third (combines with any fill) |
   - Legend (inside card, margin-top 10, flex space-between, 12.5 px ink3); items with an 11 px
     sample dot, `margin-left 14`.
   - Pin cards: grid `repeat(max(n, 3), 1fr)`, gap 14 (so 1–2 pins leave empty thirds, as in the
     screenshot). Card `rgba(255,255,255,.82)`, paperLine border, radius 14, padding `13px 16px 12px`.
     `.t` 12.5 px ink3 with a 20 px ink number disc + `md(date)`; `em` label 15.5 px weight 600
     margin-top 6; `p` quote `font-reading` 14.5 px lh 1.65 ink2, `line-clamp-3`.
2. **Typography.** As above; nothing fitted.
3. **Strings.**
   | Key | zh-TW | Condition |
   |---|---|---|
   | `recap.yearMap.eyebrow` | `第一章 ・ 這一年` | |
   | `recap.yearMap.title` | `這一年裡，有幾天特別不一樣。` | |
   | `recap.yearMap.foot` | `{{days}} 天裡，有 {{present}} 天收到她的訊息\n一共 {{count}} 則` | no off days |
   | `recap.yearMap.footSubscribed` | `訂閱的 {{days}} 天裡，有 {{present}} 天收到她的訊息\n一共 {{count}} 則` | `off` non-empty |
   | `recap.yearMap.month` | `{{month}}月` | row label |
   | `recap.yearMap.legend` | `一格一天 ・ 顏色越深，那天她說得越多` | |
   | `recap.yearMap.legendNone` | `沒有收到訊息` | present < days |
   | `recap.yearMap.legendOff` | `沒有訂閱` | off non-empty |
   | `recap.yearMap.legendStar` | `你收藏的日子` (★ glyph drawn as icon) | star_days non-empty |
   | `recap.yearMap.legendFuture` | `還沒到` | not ended and end < Dec 31 |
   | `recap.yearMap.legendOutside` | `不在回顧期間` | a day before the start or after an ended period is drawn |
   | `recap.yearMap.pin.topDay` | `話最多的一天`; its count is `recap.yearMap.pin.topDayCount` (`{{count, number}} 則`), drawn on the date line (revised 2026-12-18) | kind `top_day` |
   | `recap.yearMap.pin.birthday` | `她的生日` | `birthday` |
   | `recap.yearMap.pin.letter` | `她寫了一封 {{chars}} 字的信` | `letter` |
   | `recap.yearMap.pin.latest` | `最晚的一則`; its time is drawn on the date line as is (revised 2026-12-18) | `latest` |
   | `recap.yearMap.pin.quiet` | `安靜的一天` | `quiet` |
   | `recap.yearMap.pin.quietNote` | `＊這一天的安靜，是一種默契。` (revised 2026-12-18) | `quiet` quote (narration, not `lang="ja"`); a note that names no cause and no one |
   | `recap.yearMap.pin.thousandth` | `第 1,000 則訊息` | `thousandth` |
   | `recap.yearMap.pin.first` | `第一則訊息` | `first` |
   | `recap.yearMap.pin.join` | `・` | before each detail on the date line |
4. **Data.** `month_from`, `month_to`, `counts{date: n}`, `quartiles[3]`, `off[date]`,
   `star_days[date]`, `pins[{date, kind, quote|null, n?, chars?, time?}]` (several pins may share a
   date → merge into one card, one line per label, first non-null quote); `period.*`.
   **Gaps.** Quiet quote is UI copy (key above). `present` = `period.days_with_messages`;
   `days` = `period.days_subscribed`; count = `period.messages`. Pin `chars` is the backend count of
   the raw text (`%%%` = 3) — the 1.0 code shows `letterCharCount` after substitution; recommend
   the same substitution-aware count on both year_map and letter so they agree (§E).
5. **States / motion.** 8 s. Cells fade in row by row (40 ms per row), then pin rings pop and pin
   cards rise. Reduced motion static.
6. **Thin data.** Few months → `.big` cells. No pins → pin row omitted, grid centres. One pin →
   one card in a 3-column grid (left-aligned).
7. **As built (R2 Task 6).**
   - **Cells** (`slides/kit/yearGrid.ts`, served dates compared as strings, no time zone): `missing`
     (`invisible`, keeps its column: an impossible date carries no mark), `outside` (before
     `period.start`, or after `period.end` when ended: a centred `bg-recap-ink-faint` dot, 4 px on
     the small cell and 5 px on the large one, quieter than every other state, so every real day
     carries a mark and a month's shape stays readable), `future` (after the end of a running
     period: `border-2 border-dotted border-recap-cell-line`), `heat` 1 – 4 (`bg-recap-heat-N`), `off`
     (`bg-recap-hatch`), `none` (`border-2 border-recap-cell-line bg-card`). A pinned day is
     `bg-recap-ink text-inverse shadow-recap-ring` with its card number over any state; a ★ day
     carries a filled 12 px `Star` (`text-semantic-star`) overlapping its own cell's round top-right
     edge by about a third of the star (`-top-[5px] -right-[5px]` on the small cell, `-top-1
     -right-1` on the large one), so it never floats in the row gap above. The
     1.5 px borders snap to `border-2`; the large-cell gap 9 snaps to 8 (`gap-2`, both sizes), so 31
     large cells stay inside the 72 px margins. `shadow-recap-ring`'s drop layer (−10 px spread)
     vanishes on a 19 / 24 px cell: no smaller ring was needed.
   - **Heat levels (changed on purpose from the prototype's `<` rule).** A count at a cut takes the
     lower level: `n ≤ q0 → 1`, `≤ q1 → 2`, `≤ q2 → 3`, else 4. On real payloads the `<` rule put
     25 – 56 % of message days on the darkest step and painted a year of one-message days dark;
     with `≤` the darkest step holds the rarer days (9 – 23 %), and tied cuts read light (`[1, 1, 1]`:
     one message → 1, more → 4). A drawing rule on the served cuts; the payload is unchanged.
     Fewer than three usable cuts: every message day takes level 1 and `bad_quartiles` is logged.
   - **New fill.** `bg-recap-ink` (`var(--ds-text-primary)`) for the pinned cell and the number disc.
   - **Legend** lists only what the reader can see: an item shows when an unpinned day is drawn in
     that state (`none`, `off`, `future`, `outside`), or a ★ is drawn. A pinned day is drawn in ink,
     so its state does not count. Order: none, off, ★, future, outside. Samples match the cells.
   - **Pins.** Cards come from `yearMapPinCards` (pins sharing a date merge: the labels in served
     order, the first served quote, numbered in served order). Each label is a block of its own
     (one `map-pin-label` paragraph per label, no joiner), so a line breaks between labels and never
     inside a word of one. `pin.thousandth` takes the number
     as `{{n, number}}` and `pin.letter` / `pin.topDayCount` count with `{{count, number}}`. A number is a detail, not the headline: the busiest day's count and the latest message's time are drawn on the date line (a wrapping flex row with one gap: the date, then for each detail in label order a `whitespace-nowrap` unit of the trimmed `pin.join` glyph, `aria-hidden` and `map-pin-joiner`, and the detail itself, `map-pin-detail`; the line may wrap between units, never inside one), so a label is a phrase and never breaks inside a parenthesis; `thousandth` and `letter` keep their number in the phrase. A `quiet` card
     shows `quietNote` (narration, plain `t()`: the note has no tag and no parameter since 2026-12-18); a card
     without a quote shows its label only. The card row has
     `max(n, 3)` columns. With up to three pins it is exactly as wide as the calendar card (`w-0
     min-w-full`: the cards' text never widens the map); with four or five it spans the slide's
     content width (72 … 72, 1136 px), centred under the calendar, whose card keeps its own width
     (`self-center`). At five cards a text column is then about 184 px (13 characters) instead of
     142; the row ends at y ≤ 776 in zh-TW, en and ja (`v-year-map-five-quiet`, `v-year-map-four`,
     `v-year-map-five-both`).
   - **Surfaces.** The grid card and the pin cards are paper (`bg-memories-paper`, hairline
     `border-memories-paper`); radius 18 → `rounded-recap-card`, 14 → `rounded-md`. Foot 13.5 →
     `text-stage-13 leading-relaxed`; pin label 15.5 → 15; quote 14.5 → 14 `leading-relaxed`.
   - **Motion.** Rows `animate-reveal` 40 ms apart; pinned cells `animate-pop` and the card row
     `animate-reveal` after the last row; Pause holds them; still / reduced motion draw the final state.
   - **Accessibility and fallbacks.** The calendar is one `role="img"` labelled by the foot (the
     title without a period); the legend and cards stay readable. Without a period, with a pin date
     or a ★ date not on the map (the ★ is dropped), with an undrawable month range, or with unusable
     cuts the slide draws its plain form and logs `recap_play` `data_fallback` with `no_period` /
     `bad_date` / `bad_star` / `bad_months` / `bad_quartiles`.
   - **Quiet note** (revised 2026-12-18, the Japanese-sensibility pass). The rule behind the pin
     guarantees only that she sent nothing that day and that at least three (never fewer than two) of
     the fan's regularly-writing members were silent too and next wrote with a cause word, so the note
     names no cause, no member, no count, no next message and no "everyone", and does not say the
     custom out loud. It starts with its note mark (ja `※`, en `* `, the others `＊`):
     zh-TW `＊這一天的安靜，是一種默契。`, zh-CN `＊这一天的安静，是一种默契。`,
     yue `＊呢一日嘅安靜，係一種默契。`, ja `※この日は、そっと言葉を控えていました。`,
     en `* A day when words were quietly held back.`
     Every form is whole in four lines at five cards (row bottom ≤ 776). It is the only block on the
     slide without a served bound, so it is clamped at four lines (`line-clamp-4`) and broken by
     phrase (`phrase-break text-balance`, so a short note breaks after its comma rather than leaving a two-character last line).
   - **Title** stays even in the (never served) case of no pins: `top_day` is pinned whenever she
     wrote at all.

### B.4 months (`f3b`, `.months`, plain paper)
1. **Composition (grid state).** Padding `60px 56px 36px`, flex column. eyebrow; `.h` serif
   **30 px** weight 600 margin-top 10. `.mgrid` margin-top 22, `flex 1`, `align-content: center`,
   gap 14, columns = 6 when > 6 cells, else cell count (5 cells → one row of 5).
   - Figure: `img` / `.noph` aspect `1 / 1.18`, cover, radius 8, bg sky100, shadow
     `0 1px 2px rgba(0,0,0,.06), 0 10px 20px -12px rgba(41,51,69,.35)`; `object-position 50% 25%`.
   - `::before` top scrim height 64, `linear-gradient(180deg, rgba(20,27,43,.46), transparent)`.
   - Month numeral `b` left 10, top 6, serif 400 26 px white, text-shadow `0 1px 8px rgba(0,0,0,.5)`;
     `small` 「月」 12 px.
   - `figcaption` her line: margin-top 8, `font-reading` 12.5 px, lh 1.55, height 3.1em (2 lines),
     overflow hidden.
   **Playing state (spec §3, not in prototype — new design):** one month full-stage: photo left
   (560 × 800 like the cover, or centred 4:5 card 440 × 520 on paper), big month numeral (serif 300,
   132 px token reused), her line in `font-reading` 29 px; a 12-thumb strip at bottom (cover film
   geometry: left 40, right 48, bottom 44, thumbs ≤ 100 px) with past months full opacity, the
   current one ringed in accent-strong, future at 40 %. Strip shows only months present in `cells`.
2. **Typography.** Fixed sizes above.
3. **Strings.** `recap.months.eyebrow` `第一章 ・ 十二個月`; `recap.months.title`
   `一個月一個月地，再走一次。`; `recap.months.month` numeral + `月` (render `{{month}}` big and
   the 月 suffix small — two keys `recap.months.monthSuffix` `月`, since ja/en differ).
4. **Data.** `cells[{month, photo|null, line: Sentence|null}]` (`line.text` → `lang="ja"`,
   nickname substituted). **Gaps.** none; null photo → `.noph` pastel tile (`bg-accent-subtle`
   in the screenshots reads as group-100; see §D.2 tint token).
5. **States / motion.** Duration `1500 × cells.length + 2000` ms. While playing: crossfade one
   month every 1.5 s, final 2 s shows the grid. Paused, `still`, stepped to by key/click, or
   reduced motion → the grid at once. Needs a `paused`-aware internal clock synchronised to the
   player (see §C.2: pass `elapsedMs` or derive from `paused` + mount time with the same
   held-reveal technique).
6. **Thin data.** Shown only with ≥ 4 cells and ≥ 3 lines. 4 cells → one row of 4 (figures grow;
   cap figure width at 180 so it does not become huge — prototype grows; keep a `max-w` of 180).
7. **As built (R2 Task 7).**
   - **Clock.** `slides/kit/monthsClock.ts` (pure): `MONTH_STEP_MS` 1500, `MONTHS_GRID_MS` 2000,
     `monthsDurationMs(n)` (the registry's `durationMs`, so both clocks read the same constants),
     `monthsPhaseAt(ms, n)` → `{ month, index }` for `[i × 1500, (i + 1) × 1500)`, else `grid`.
     `slides/kit/useSlideClock.ts` feeds it time: wall time from mount (`Date.now()`, as the
     player's timer), banked while not running, a timeout only at the next phase change; a remount
     (the player's restart) starts at 0. It runs only when not `paused`, not `still` and not reduced
     motion. Pause shows the grid and holds the clock; resume returns to the month it stopped at.
     Tested: for 1, 6, 7 and 12 months the grid begins exactly 2000 ms before the registry's
     duration with and without a pause, also through `RecapPlayer`.
   - **Layers.** The grid is always in the DOM, over the playing view on `bg-memories-paper`; the
     two crossfade (`transition-opacity duration-glide ease-standard`, 400 ms), and each month's
     photo and text crossfade the same way. Nothing moves when Pause shows the grid. The playing
     view is `aria-hidden`; the grid is an `ol` labelled by `recap.months.summary` (the months it
     shows, listed by `Intl.ListFormat`), her lines readable in it.
   - **Grid.** Ref padding 60 56 36 as the column's position; `mt-6` (22); columns
     `repeat(min(n, 6), minmax(0, 180px))`, centred. Figure `aspect-[1/1.18] rounded-sm
     bg-recap-tint shadow-recap-print`; numeral 26 → `text-stage-25` with the suffix at 12. A month
     with a photo has the top scrim and a white numeral (`text-shadow-recap`); a month without one is
     the plain tint with the numeral in `text-accent-strong` and no scrim (the scrim greyed the light
     tile). Her line `text-stage-12` (12.5 → 12), `line-clamp-2`, broken by phrase. A month without
     a line has no caption at all.
   - **Playing.** The photo in the cover's column (`560 × 800`, `mask-recap-fade`, face at
     `(0.5, 0.4)`; a month without a photo the cover's tinted panel with its two orbs). The text
     column runs from 600 to 64 px short of the right edge; the eyebrow (top 92), the month block
     and the strip share it, so they end on one right edge. The month block (the label
     `text-stage-132 font-light text-accent-strong`, the small word at 34; her line `text-stage-30`
     (29 → 30), `line-clamp-4`) is centred vertically between y 130 and y 600 (above the tallest strip), so a
     long line, a short one and none all sit in the middle; only the centring moves it between
     months. The strip: bottom 44, thumbs ≤ 100 px with month captions on one baseline; past months
     whole, the current one's frame raised 8 px and ringed (`ring-2 ring-accent`: there is no
     `ring-accent-strong` utility), its caption semibold; the months to come at 40 %. A month without
     a photo is `bg-recap-heat-1` on the strip (one step over the tint, so it stays visible at 40 %).
   - **Strings.** `recap.months.eyebrow` (`第一章 ・ 十二個月`) only with twelve months; otherwise
     `eyebrowCount` (`第一章 ・ {{count, number}} 個月`), so a part year never reads "twelve".
     A month is labelled by one selector (`monthLabel` → numeral + small word, either may be
     empty) from `recap.months.label`: `{{month}}<small>月</small>` in zh / ja / yue, the short
     month name alone in English (`Apr`; a number beside a name would read as a date). The
     playing view, the grid tile and the strip draw the same label. A month outside 1–12 draws its
     bare number and logs `recap_play` `data_fallback` / `bad_month`; more than twelve cells draw
     (and time) the first twelve and log `bad_cells`.

### B.5 you (`f4`, `.name`)
1. **Composition.** Bg `name` (A.7). `.l` left 72, top 96, width 470. Bubbles `.asks` left 570,
   right 56, top 86, bottom 60; flex column, centred, gap 15. Bubble `.ask`: white, 1.5 px sky300
   border, radius `20 20 20 6`, padding `14px 22px 16px`, shadow `0 12px 26px -14px
   rgba(13,122,171,.45)` (→ accent-tinted `shadow-recap-ask` using `color-mix` on `--ds-accent-strong`),
   `max-width 600`. Odd (1st, 3rd…) `align-self: start; rotate(-1deg)`, even `align-self: end;
   rotate(1deg)`; every 3rd also `margin-left 44`. `time` `{{m}}/{{d}}` 11.5 px ink3 `.1em`; `p`
   `font-reading` 22 px weight 500 lh 1.5 margin-top 3. `only` bubble (kind = only-name): dashed border.
   Topic pills `.cats` margin-top 34, gap 8, wrap: 13.5 px, padding `7px 15px`, pill, border
   `#c5d0e3`, ink2, bg `rgba(255,255,255,.6)`; first `.on` = sky700 fill + white. Each pill
   `{icon} {label} {n}`.
2. **Typography.** `.call` (the big form): `font-reading` 600, sky700, margin `26px 0 18px`, nowrap,
   lh 1.2, **font size = max(40, min(78, floor(430 / bigLen)))** where `bigLen = dlen(form)+2`
   (one form, brackets), `+4` total for two forms (`dlen(A)+dlen(B)+4`), `+5` for a shift
   (`dlen(A)+dlen(B)+5`, arrow). Nickname `%%%` inside a form expands with `.nick`. `.h` **32 px**.
   `.sub b` ink, weight 600.
3. **Strings.**
   | Key | zh-TW | Condition |
   |---|---|---|
   | `recap.you.eyebrow` | `第二章 ・ 你` | |
   | `recap.you.call.one` | `「{{form}}」` | nickname, pronoun |
   | `recap.you.call.two` | `「{{a}}」「{{b}}」` | two |
   | `recap.you.call.shift` | `「{{a}}」→「{{b}}」` | shift (arrow as `ArrowRight` icon or glyph) |
   | `recap.you.titleHonorific` | `她總是這樣叫你，{{count}} 次。` | nickname, form ends with さん/様 |
   | `recap.you.titleNickname` | `她這樣叫你，{{count}} 次。` | nickname, form ≠ bare `%%%` |
   | `recap.you.titleName` | `她直接叫你的名字，{{count}} 次。` | nickname, form = `%%%` |
   | `recap.you.titleShift` | `年初，她叫你「{{a}}」。\n{{month}} 月以後，變成「{{b}}」。` | shift |
   | `recap.you.titleTwoNone` | `她不叫暱稱。\n她叫你「{{a}}」，也叫你「{{b}}」。` | two, `nickname_count == 0` |
   | `recap.you.titleTwoRare` | `她很少叫暱稱。\n她叫你「{{a}}」，也叫你「{{b}}」。` | two, > 0 |
   | `recap.you.titlePronounNone` | `她不叫暱稱。\n她叫你「{{a}}」。` | pronoun, 0 |
   | `recap.you.titlePronounRare` | `她很少叫暱稱。\n她叫你「{{a}}」。` | pronoun, > 0 |
   | `recap.you.asks` | `其中 <b>{{count}} 次</b>，是在問你的事。` | `asks` not null |
   | `recap.you.subNickname` | `這些，是她對你說過的話。` | no asks, nickname mode |
   | `recap.you.subSentences` | `這一年，她對你說了 {{count}} 句話。` | no asks, other modes (`you_sentences`) |
   | `recap.you.onlyName` | `還有 <b>{{count}} 次</b>，她只是叫了你的名字。` | `only_name` not null |
   | `recap.you.topic.eat` | `吃了什麼` | |
   | `recap.you.topic.doing` | `在做什麼` | |
   | `recap.you.topic.sleep` | `睡了沒、醒了沒` | |
   | `recap.you.topic.like` | `喜歡哪一個` | |
   | `recap.you.topic.watch` | `看了沒、聽了沒` | |
   | `recap.you.topic.day` | `今天過得好嗎` | |
   | `recap.you.stamp` | `{{month}}/{{day}}` | bubble time |
   `<b>` via `Trans` components (`{ b: <b className="text-primary font-semibold" /> }`).
   The forms inside 「」 are her words → wrap the `{{form}}` span `lang="ja"`.
4. **Data.** `mode` (`nickname|pronoun|two|shift`), `forms[]`, `shift_month`, `nickname_count`,
   `you_sentences`, `asks {n, topics[{key, n}]}|null` (topics empty when < 2 → no pills),
   `only_name {n, text, date}|null`, `bubbles[{text, date, kind}]` (≤ 6, date order; `kind` is
   `ask`, `note`, or a form string). **Gaps.** `forms[0]` in nickname mode may be `%%%` + suffix
   (ねぇ / さん…) → substitute then measure `dlen`. Which bubble is the only-name one: `kind` does
   not say it; recommend backend adds `kind: "only_name"` for the example from `only_name`, or the
   frontend matches `only_name.text + date` (fragile). The `{{month}}` of a shift is `shift_month`
   (number). "counts are not headlines" (§15) is contradicted by the nickname titles — the owner
   approved these previews, keep as is.
5. **States / motion.** 8 s. Call text reveals first, bubbles pop in one by one (120 ms) in their
   rotated positions. Pills static (they are labels, not buttons — no hover, not focusable).
6. **Thin data.** ≥ 2 bubbles to show. With 2 bubbles the column centres them; no pills when < 2 topics;
   asks null → sub line instead.
7. **As built (R2 Task 8).**
   - **Selectors** (`recapCopy.ts`, each tested per branch): `youCall` (key, forms, `bigLen` = the forms'
     `dlen` after substitution + 2 / 4 / 5), `youCallSize` (72 / 60 / 46 / 42 / 38, the largest not above
     `floor(430 / bigLen)`, else 38), `youCallWraps` (past the floor), `youTitleCopy`, `youSubCopy`,
     `youOnlyNameCopy`, `youAskPills`, `youBubbles`, `youBubbleFit`. A mode that needs two forms but is
     served one draws the first alone and logs `data_fallback` / `bad_forms`. A nickname form served
     without its count takes the plain title `recap.you.titlePlain` (`她這樣叫你。`, `no_count`; never
     `nickname_count` in its place); a `shift_month` outside 1 – 12 takes the two-form title (`bad_month`).
   - **Second-person rule, accepted limits** (backend `_KIMI` / `_KUN`, design spec Appendix A;
     invented examples):
     - `きみ達` is not counted (達 is allowed after 君 only).
     - A kana word that ends in `きみ` before a particle is counted (`はるきみに会った`).
     - A hiragana name followed by `君` is counted (`はるか君がね`).
   - **Call.** `font-reading` semibold `text-accent-strong`, `leading-tight`, `mt-6 mb-4`, the opening
     bracket trimmed at the line start (`text-spacing-trim: trim-start`) so the call shares the title's
     left edge. Her forms are `<f1>` / `<f2>` tags in the strings, filled with `HerText` (the nickname
     drawn and marked); the shift's arrow is the `ArrowRight` icon (`<arrow>`, `mx-3`), and the two brackets
     beside it (`<t>`) are set in their half-width forms (OpenType `halt`), so the arrow's gaps read as a
     word gap, not two bracket spaces plus a margin. Fitted to 430 px the call
     is one line; past the floor (a long nickname) it may break only where the nickname meets her own
     letters (`<wbr>`), never inside the nickname and never before a closing bracket.
   - **Titles kept within the fields.** `titleHonorific` drops 總是 ("always"): `她這樣稱呼你，{{count}} 次。`.
     `titleShift` says 起初 / 從 {{month}}起 instead of 年初 / 以後 (the period may begin mid-year; the
     cut month belongs to the later form). The two / pronoun titles say only what `nickname_count`
     carries: 0 → no clause about the nickname at all (revised 2026-12-18: a headline never says what she did not do; the title is `這一年，\n她叫你「…」。`); > 0 →
     `你的暱稱，她也叫過。` after her forms (not 很少: a pronoun member can have used the nickname more
     often than a pronoun). The asks line drops 其中 ("of these"): asks are sentences, not part of the
     form count — `她問起你的事，<b>{{count}} 次</b>。`; the name-only line drops 還有:
     `有 <b>{{count}} 次</b>，她只叫了你的名字。`. English titles quote her forms with “ ”; the call keeps 「」
     in every language. There is no `recap.you.stamp` key: the bubble date is `M/D` (`monthDaySlash`),
     the same in every language. `recap.you.shiftMonth` names the month (zh `6 月`, ja `6月`, en `June`).
     English joins two forms without a comma: `She called you “f1” and “f2”.`
   - **Title clauses.** The shift, two-form and pronoun titles mark their clauses (`<c>` in the strings,
     e.g. `<c>她叫你「f1」，</c><c>也叫你「f2」。</c>`), drawn as `inline-block max-w-full`: a line breaks
     between clauses, and a clause wraps inside itself only when it alone is wider than the column (a
     long Latin nickname). The title is drawn by a small parser of the two tags, not `<Trans>` (whose
     parser turns the `\n` between two clauses into a space). The title has the call's start trim, so a
     line starting with 「 keeps the left edge.
   - **Pills** are labels (`li`, not `Pill`, which is a button): `rounded-pill border-recap-cell-line
     bg-card`, 13, the topic icon (Ref §D.3) and the served count with its unit (`recap.you.topicCount`,
     `{{count, number}}<small>次</small>`, ja `回`, en ` time` / ` times` with the space inside, so a
     screen reader hears "4 times"; the unit 11 px muted); all alike — the first is not filled
     (a filled first pill would rank the topics and spend the group colour on neither identity nor state).
     An unknown topic key is left out and logs `data_fallback` / `unknown_topic`; pills need two named topics.
   - **Bubbles.** The column is left 570, right 50 (6 px wider than the reference, so a served line of
     26 columns stays on one line at 22), top 86, bottom 60, centred, `gap-5` (20: at 15 the opposite
     tilts of two wide bubbles nearly touched). Bubble: `rounded-recap-ask border-2 border-recap-heat-2
     bg-card shadow-recap-ask px-5 pt-3.5 pb-4`, as wide as the column allows (no 600 px cap); the stamp
     12, her line `text-stage-22 leading-normal font-medium`, phrase-broken, the nickname unsplit,
     `line-clamp-2`. Odd bubbles `self-start -rotate-1`, even `self-end rotate-1` (static), every third
     `ml-11` (44) only when it stays one line with the indent: a two-line bubble is as wide as the column,
     so an indent would push it past the column's right edge. An indented bubble is also capped at the
     column less 44 px (`max-w-[calc(100%-44px)]`), so a line wider than estimated wraps inside the column. `youBubbleFit` estimates each line from `dlen`
     (+1.5 em for emoji) and sets 22, else 18 when the column cannot hold them, else 18 at one line each
     (logged `bubbles_tall`; served widths never need it). More than six served are capped (`bad_bubbles`);
     the name-only example is merged by its date when fewer than six are served and it has a text
     (dashed border, `data-kind="only"`); an example date that does not parse goes last (`bad_date`).
   - **Motion.** The call `animate-reveal`; bubbles `animate-pop` on an inner box (the tilt stays on the
     outer one) 300 ms + 120 ms apart; both held by Pause, none when still or reduced.

### B.6 reminders (`f5`, `.care.warm`)
1. **Composition.** `.l` left 72, top 118, width 400. `.cards4` left 500, right 60, top 84,
   bottom 60; grid 2 columns `1fr`, auto rows `1fr`, gap 18. Card `.cc`: white, radius 20, padding
   `22px 26px 20px`, shadow `0 2px 4px rgba(41,51,69,.05), 0 20px 36px -22px rgba(13,60,100,.4)`,
   flex column. Head `.k`: 15 px ink2 weight 500, gap 10, icon 26 px (accent-strong stroke),
   label, count `b` serif 400 30 px sky700 `margin-left: auto` + `small` 「次」 13 px sans ink3.
   `p` her line: `font-reading` weight 500 lh 1.6 `margin-top: auto` padding-top 14; size **25**
   if `dlen ≤ 17`, **22** if ≤ 30, else **19**. `time` 12 px ink3 `.1em` margin-top 8.
2. **Typography.** `.h` **38 px** margin-top 20; `.sub` default.
3. **Strings.**
   | Key | zh-TW |
   |---|---|
   | `recap.reminders.eyebrow` | `第二章 ・ 叮嚀` |
   | `recap.reminders.title` | `她提醒過你的事。` |
   | `recap.reminders.sub` | `不是什麼大事。\n但她說了一次又一次。` |
   | `recap.reminders.count` | `{{count}}` + small `次` (`recap.reminders.times` = `次`) |
   | `recap.reminders.topic.umbrella` | `記得帶傘` |
   | `recap.reminders.topic.water` | `多喝水` |
   | `recap.reminders.topic.warm` | `穿暖一點，別感冒` |
   | `recap.reminders.topic.monday` | `星期一替你打氣` |
   | `recap.reminders.topic.easy` | `不要太勉強` |
   | `recap.reminders.topic.sleep` | `早點睡，好好休息` |
   | `recap.reminders.topic.health` | `保重身體` |
   | `recap.reminders.topic.side` | `我站在你這邊` |
   Date `md(date)`.
4. **Data.** `cards[{topic, n, text, date}]` (3–4, ranked). **Gaps.** none.
5. **States / motion.** 8 s. Cards deal in 1 → 4 (100 ms). Reduced motion static.
6. **Thin data.** 3 cards → 2 × 2 grid with the bottom-right cell empty (rows stay `1fr`, as the
   prototype). Recommend instead: 3 cards → the third spans both columns (`col-span-2`) so the
   block stays balanced — owner decision (§E).
7. **As built (R2 Task 8).**
   - **Grid** left 500, right 60, top 84, bottom 60, two columns, `gap-4` (18 → 16). Three or four cards:
     `auto-rows-fr`, the third of three `col-span-2`. One or two (never served: the backend shows the slide
     from three topics) sit in one centred row at the two-row layout's row height (320 px), one card
     spanning both columns. At most four are drawn (`MAX_REMINDER_CARDS`); more log `data_fallback` /
     `bad_cards`; an unknown topic is left out with `unknown_topic`.
   - **Card** `rounded-recap-card bg-card shadow-recap-card px-6 pt-5 pb-5`; head sans 15 medium
     `text-secondary`, the topic icon 26 px in `text-secondary` (not the group colour: the icon is neither
     identity nor state), the label wrapping beside it with balanced lines (`text-balance`), the count
     serif 30 `text-accent-strong` with its small word (`recap.reminders.count`,
     `{{count, number}}<small>次</small>`, English `time` / `times`).
   - **Her line in the card's middle (departs from the reference; owner acceptance).** The reference
     anchors the line to the bottom (`margin-top: auto`), which left 120 – 180 px of blank paper under
     the head in cards about 320 px tall. As built, the date closes the card and her line sits in the
     vertical middle of the space between the head and the date (`flex-1 justify-center py-3`); one,
     two and four lines all look placed. Its size follows what the card can hold
     (`reminderLineSize(text, nickname, wide)`): 25 / 22 / 18 at `dlen` ≤ 17 / ≤ 30 in a one-column
     card (19 → 18), and the thresholds doubled (≤ 34 / ≤ 60) in a card spanning both columns (the third
     of three, a single card); `leading-relaxed`, phrase-broken, `line-clamp-4`; the date `monthDay` at 12.
   - **Repeated topic.** A topic served twice is malformed: the first is kept, the rest dropped with
     `data_fallback` / `dup_topic` (so each card's key is unique).
   - **Strings.** zh-TW as above, except `recap.reminders.topic.side` `站在你這邊` (no 我: a label in the
     app's voice must not speak as her). ja title `気にかけて\u200bくれたこと。` (a zero-width space marks the
     one break; the title is `text-balance`, so at 38 it reads 気にかけて / くれたこと。 instead of
     orphaning こと。).
   - **Motion.** Cards `animate-reveal` 100 ms apart, held by Pause, none when still or reduced.

### B.7 for_you (`f6`, `.gift.warm`)
1. **Composition.** Head left 72, top 66 (eyebrow, `.h` **34 px**). `.gcards` left 72, right 72,
   top 196, bottom 44; flex, centred both ways, gap 40. Card `.gc`: width 330, paper, padding
   `13px 13px 16px`, shadow `0 1px 2px rgba(0,0,0,.08), 0 24px 40px -18px rgba(41,51,69,.5)`
   (stronger `memories-polaroid`), flex column. Rotation: 1st `-2deg`; 2nd `translateY(10px)
   rotate(.8deg)`; 3rd `2deg`. `img` 304 × 380 cover, `objpos(304, 380, .5, .4)`. `p` caption
   `font-reading` 16.5 px lh 1.65 margin-top 12 `white-space: pre-line` `line-clamp-3`. `time`
   `margin-top: auto`, 11.5 px ink3 `.12em`.
2. **Strings.** `recap.forYou.eyebrow` `第二章 ・ 給你的照片`; `recap.forYou.title`
   `有些照片，她說是給你的。`; date `md`.
3. **Data.** `items[{photo, caption, date}]` (≤ 3), `total` (unused on the slide; keep for poster).
   **Gaps.** none.
4. **States / motion.** 8 s. Cards drop with their rotation (fan-in from the centre, existing
   `fan-in` animation is a precedent). Images: `MemoryThumb large` style loading; broken image →
   paper with `ImageOff` icon.
5. **Thin data.** 2 items → centred pair (screenshot); rotations of cards 1 and 2 only.
6. **As built (R2 Task 9).**
   - **Selector** `forYouItems` (`recapCopy.ts`): the served gifts in served order, at most three
     (`MAX_FOR_YOU_PRINTS`); more log `data_fallback` / `bad_items`.
   - **Head** left 72, right 72, top 66: the eyebrow, then the title at 34 `mt-3`.
   - **Prints** in a row centred in left 72, right 72, top 196, bottom 44, `gap-10` (40). Print
     `w-[328px] bg-memories-paper px-3 pt-3 pb-4 shadow-recap-print` (330 and padding 13 snapped to 12;
     the print shadow, not a stronger one). Tilts on the outer `li`: `-rotate-2`, `translate-y-2.5
     rotate-[0.8deg]`, `rotate-2`; `animate-fan-in` (`origin-bottom`) on the inner `figure`, 120 ms
     apart, held by Pause, none when still or reduced. Photo `StagePhoto` 304 × 380, focus (.5, .4)
     (R2: the default crop), on `bg-memories-washi`, so a photo that fails leaves a cream window with
     `ImageOff` inside the print. Her caption `HerText` 16 (16.5 snapped) `leading-relaxed`,
     phrase-broken, the nickname unsplit, `line-clamp-3` with its ellipsis and `min-h-[78px]` (three
     lines), so the prints of a row stand at one height; the date `monthDay` at 12 `mt-2`.
   - **Strings.** zh-TW as above. The title keeps within the rule: the backend picks a photo because
     her caption names the fan and gives the photo to them, so 她說是給你的 is what the caption says;
     nothing about why she took it or that it is her best. ja `あなたに、と届いた写真。` (no subject).

### B.8 voice (`f7`, `.voice.dark`)
1. **Composition.** Bg `radial-gradient(620px 520px at 74% 46%, color-mix(in srgb, sky500 60%,
   transparent), transparent 70%), linear-gradient(160deg, #18203c, #0b1022)` (→
   `bg-recap-night` group-scoped). `.l` left 72, top 118, width 520. Call card `.callc` left 690,
   right 90, top 92, bottom 70; flex column centred.
   - `.ring` 270 × 270 containing the 190 px avatar (ring `0 0 0 4px rgba(255,255,255,.85), 0 24px
     50px -10px rgba(0,0,0,.6)`); `::before`/`::after` 1.5 px `rgba(255,255,255,.35)` circles,
     animation `ring` 2.6 s ease-out infinite (2nd delayed 1.3 s): scale .72 / opacity .9 →
     scale 1.12 / opacity 0.
   - `.nm` member name serif 30 px weight 600 margin-top 16. `.st` 14 px `.16em` opacity .8.
   - Buttons margin-top 26, gap 72, each 72 × 72 circle: decline (✕, danger) left, answer (☎,
     success) right with `pulse` 1.8 s (box-shadow spread 0 → 18 px, fading). Answer toggles play
     / pause (`Phone` ↔ `Pause` icon); decline stops and resets.
   - `.hint` 13 px opacity .75 under the buttons.
2. **Typography.** Eyebrow colour sky200 (on dark). `.big` serif 300 **170 px** `letter-spacing
   -.03em` margin `18px 0 14px -6px`; `small` 「分鐘」 30 px opacity .8. `.h` **34 px**. `.sub`
   `rgba(255,255,255,.78)`.
3. **Strings.**
   | Key | zh-TW | Condition |
   |---|---|---|
   | `recap.voice.eyebrow` | `第二章 ・ 聲音` | |
   | `recap.voice.minutes` | `{{minutes}}` + small `分鐘` (`recap.voice.minutesUnit`) | |
   | `recap.voice.title` | `這一年，她打給你 {{count}} 次。` | |
   | `recap.voice.night` | `其中 {{count}} 次，是在晚上 10 點以後。` | `night_count ≥ 3` (backend sends 0 otherwise) |
   | `recap.voice.longest` | `最長的一通：{{date}}，{{duration}}。` | always |
   | `recap.voice.status` | `來電 ・ {{date}} {{time}} ・ {{duration}}` | call card |
   | `recap.voice.hintStar` | `按綠色的鍵，再接一次你收藏的那一通` | `pick.why == "star"` |
   | `recap.voice.hintLongest` | `按綠色的鍵，再接一次最長的那一通` | `why == "longest"` |
   | `recap.voice.answer` / `.pause` / `.decline` | aria labels: `接聽` / `暫停` / `掛斷` (new wording) | |
   The preview-only line 「（這個預覽頁真的會播放）」 is **dropped**.
4. **Data.** `count`, `minutes`, `night_count`, `longest{date, seconds}`, `pick{message{id,
   member_path, media_url, date, seconds}, why}`. **Gaps.** `pick.message.date` is a day only —
   no time of day for `.st`. Recommend: backend adds `pick.message.time` ("H:MM" JST, like
   `first_words.time`); until then use `recap.voice.statusNoTime` `來電 ・ {{date}} ・ {{duration}}`.
   Avatar: `member.avatar_url` (null → `Avatar` initial at 190 px — needs a `recap` size or
   `className` size override; `AvatarSize` has no 190).
5. **States / motion.** Spec §3: 8 s **unless** the fan presses answer, then the slide waits for
   the audio (`waitsForMedia`) and advances on `onMediaEnd`. Reuse `S06Voice` mechanics:
   `createAudioElement`, `useVoicePlayback` claim/release (new key `recap|voice`), `logRecapPlay`
   `voice_start` / `voice_clip` / `voice_end` (`preempted`) / `voice_error`; buttons are
   `pointer-events-auto` above the zones, disabled while the player is paused; pressing answer
   pauses the auto-advance timer. No media URL → answer disabled with `disabledReason`, slide
   plays its 8 s. Rings and pulse stop under reduced motion and when paused (`playState`).
6. **Thin data.** Shown only with ≥ 5 voice and ≥ 300 s. `night_count` 0 → line omitted.
7. **As built (R2 Task 10).**
   - **Selectors** (`recapCopy.ts`): `voiceTitleCopy` (served `count`), `voiceNightCopy` (only for a
     served whole number above 0; the backend sends null below 3, never 0), `voiceLongestCopy`,
     `voiceStatusCopy` (`status` / `statusNoTime` / `statusNoDuration` / `statusDateOnly`: the time
     only when served as `HH:MM`, the length only above 0), `voiceHintCopy(why, state)`,
     `voiceDuration(seconds, t, 'long' | 'short')` (seconds alone under a minute, then minutes and
     seconds, then hours; a zero unit left out; plain numbers in every language, never a timer's
     padding: `1 分 5 秒`, `2時間2分5秒`; English counted "1 minute 5 seconds", short "1 min 5 sec"
     in the status), `voiceMediaUrl`, `voiceFallbacks` (`data_fallback` codes `no_media`,
     `bad_night`, `night_mismatch`, `no_time`, `no_seconds`, `bad_why`, `bad_minutes` above a year's
     527,040) and `voiceMinutesSize` (fit-based like `starsTotalSize`: the largest of 170 / 132 / 84
     at which the grouped minutes, a 14 px gap and the UI language's unit at 30 stay in the 520 px
     column; with 分鐘 170 to "9,999", 132 to "99,999", 84 above; with "minutes" 170 to "999", 132
     to "9,999", 84 above. A year holds at most 527,040 minutes (a leap year's; 2026 holds 525,600,
     the top variant `v-voice-minutes-525600`), which 84 fits in every language,
     so the old 72 / 60 steps were dropped; 84 is also the fall-back for anything larger).
   - **Left column** left 72, top 118, width 520: the eyebrow; the minutes numeral serif light
     `text-recap-on-dark` with its unit at 30 in `text-recap-on-dark-strong`, a space between them
     (`-ml-1.5 mt-4 mb-3.5`; 18 snapped to 16); the title at 34 in two clauses (`<c>`, through
     `Trans`); the night line and the longest line as `SlideSub` (18).
   - **Night line.** The backend counts 22:00–03:59, so the line names that span through
     `{{from}}` / `{{to}}` (`VOICE_NIGHT_FROM` 10, `VOICE_NIGHT_TO` 4): 「其中 {{count}} 次，在晚上
     {{from}} 點到凌晨 {{to}} 點之間。」, not 「…晚上 10 點以後」 (a literal number, and it read as
     an open end). When every call came at night (`night_count === count`) the line says so
     instead (`nightAll`): 「每一通，都在晚上 {{from}} 點到凌晨 {{to}} 點之間。」 / "Every one of
     them came between…".
   - **Call card** left 690, right 90, top 92, bottom 70, centred: a 270 px ring box with two
     `border-2 border-recap-on-dark-mid` rings (`animate-recap-ring`, the second 1.3 s later, held by
     Pause; at rest, scaled .9 / 1.05, under reduced motion and with no audio; none once
     answered); the 190 px `Avatar` (`shadow-recap-ring`, the initial when no avatar is served or it
     fails); her name serif 30 semibold `lang="ja"`; the status sans 15 `tracking-stage-meta`; a 4 px
     quiet bar (216 px, the audio's `timeupdate` over `pick.seconds`) whose room is kept when hidden;
     the buttons 72 × 72 in a 216 px row (decline `bg-status-danger` `PhoneOff`, answer
     `bg-status-success` `Phone` / `Pause` / `Play`, with `animate-recap-pulse` while ringing), the
     design system's focus ring and its hover / pressed states (`hover:brightness-106`
     `hover:-translate-y-px`, `active:scale-97 active:brightness-94`; no lift or shrink under reduced
     motion), `pointer-events-auto`; the hint sans 14. Status (14 → 15) and hint (13 → 14) went up a
     step after the review so they stay readable at 960 × 640; the longest en / ja strings still fit
     on one line. Status, name and hint are full white: they sit on the glow.
   - **Labels.** Answer: 接聽 / 暫停 / 繼續 by state. The left button is 拒接 / "Decline" until the
     call was answered, then 掛斷 / "Hang up".

     > **Note (2026-12-20, 0.5.1):** before the call is answered the left button reads 稍後 /
     > "Not now" (`recap.voice.reject`, the same word as the chat's incoming call); 掛斷 /
     > "Hang up" after answering is unchanged.

   - **Blocked buttons** follow the design system's disabled rule (`IconButton`'s `disabledReason`
     contract, reproduced for the 72 px round buttons): `aria-disabled`, still focusable, presses
     ignored, kept colour at 40 %, the reason as `aria-describedby` and `title`. The reason is the
     hint already on screen when the call is over or cannot play (no audio, failed), and its own
     sentence (`reasonPaused`, 「回顧暫停中。」) while the recap is paused. The player takes Space on
     an `aria-disabled` button, so Space still resumes the recap from a blocked call button.
   - **Still.** `still` is a motion flag only. The player sets it on a slide reached by a step taken
     while paused and keeps it after the resume, so it never blocks a press, the Tab order or a
     reason: the buttons follow the rules above with or without it. The rings and the answer pulse
     are a looping ambience and follow the player's pause and reduced motion, not `still`. (A first
     fix made the buttons inert under `still`; that left the call unanswerable for a whole visit
     after a paused step, and was withdrawn.) The only inert case is the gallery's dev-only
     `&call=` shot, a frozen picture: no press, `tabIndex` −1, not a pointer target.
   - **Hint.** Names the action, never the colour: 「按接聽鍵，再接一次你收藏的那一通」 /
     「…最長的那一通」 (an unknown `why` reads 「…這一通」); en puts the call first so "once more"
     cannot attach to "starred": "The call you starred. Press answer to hear it again."; then
     通話中 / 已暫停 / 通話結束; no audio or a failure: 「這一通現在無法播放。」.
   - **Variants** (`v-voice-*`) all tell one consistent story: the calls can make the minutes, the
     minutes hold the longest call, the night calls are among the calls, a `longest` pick is the
     longest call; a test checks this over every voice variant and fixture case (with the
     backend's half-up rounding).
   - **The call.** Answer: `onHoldForMedia()`, then `createAudioElement()` with `pick.media_url`,
     played in the press, claimed as `recap|voice`. One `onMediaEnd` per visit, whatever ends it: the
     audio's end, decline, a load or play error (after `FAILED_LINGER_MS` 3 s, so the reason can be
     read; decline ends it at once), another Memories voice taking the claim. Decline unanswered moves
     on too. Leaving the slide stops the audio and releases the claim without calling the player.
     The player's Pause pauses the audio and blocks the buttons; the reader's pause holds the
     call, and a call the reader paused stays paused through the player's Pause and resume. No
     media URL: answer blocked, the slide plays its 8 s.
   - **Gallery.** `&call=playing|paused|ended|failed` (dev only) draws those states without sound.

### B.9 letter (`f8`, `.letter`)
**Mode `letter`.**
1. **Composition.** Bg tan `linear-gradient(135deg, #f3e7d3, #ead9bf)` (→ `bg-recap-letter`,
   global — it is paper, like `memories.sepia`). `.l` left 60, top 96, width 300. Polaroid `.pol`
   left 78, bottom 54, width 190, padding `9px 9px 34px`, paper, `rotate(-4deg)`, polaroid shadow
   `0 1px 2px rgba(0,0,0,.08), 0 14px 26px -10px rgba(0,0,0,.35)`; img aspect `1 / 1.05`; caption
   11 px ink3. Sheet `.sheet` left 372, right 48, top 58, bottom 36; paper, radius 4, padding
   `36px 44px 24px`, shadow `0 1px 2px rgba(0,0,0,.08), 0 26px 44px -20px rgba(80,56,24,.5)`;
   2 columns, `column-gap 48`, `column-rule 1px` paperLine; `font-reading`, lh 1.8, colour
   `#33302b`, `white-space: pre-wrap`. `.single` (one column): left 520, right 170. `.bal`:
   `column-fill: balance`. Highlights `mark`: `linear-gradient(transparent 58%, #ffe08a 58% 94%,
   transparent 94%)` (→ `bg-recap-highlight`, uses `memories.note`-like yellow) + weight 600. ★ on
   sheet (favourited): top 14, right 20, 20 px star colour.
2. **Typography / fitting (port exactly).**
   ```
   estLines(fs, width): cpl = max(8, floor(width / fs))
       Σ over text.split("\n"): line empty ? 1 : ceil(dlen(line) / cpl)
   rows(fs) = floor(640 / (fs × 1.8))
   single column: first fs in [16.5, 15.5, 14.5] with estLines(fs, 500) ≤ rows(fs) − 1
   else two balanced columns: first fs in [15.5, 14.5, 14, 13.2, 12.6, 12]
        with estLines(fs, 360) ≤ 2 × rows(fs) − 3; none → 12
   ```
   Measure on the nickname-substituted text. Sizes → `text-recap-letter-1..9` tokens (§D.2).
   `.date` serif 300 **60 px** lh 1.1 ink; `.h` **25 px** lh 1.6; `.sub` 15.5 px.
3. **Strings.**
   | Key | zh-TW | Condition |
   |---|---|---|
   | `recap.letter.eyebrow` | `第三章 ・ 真心話` | both modes (colour `#8a6a3c` → sepia token) |
   | `recap.letter.title` | `那一天，她寫了\n一封 {{chars}} 個字的信。` | letter |
   | `recap.letter.starred` | `你為這封信點了 ★。` | `favorited` |
   | `recap.letter.polaroid` | `{{year}} ・ {{month}} 月` | photo present |
   | `recap.letter.notesTitle` | `她不寫長信。\n但這幾句，\n是對你說的。` | notes |
4. **Data.** `{mode:'letter', text, date, chars, highlights[[start,end]], favorited, photo|null}`.
   **Gaps.**
   - `highlights` offsets are **Python code-point offsets into the shortened text before nickname
     substitution**. JS strings are UTF-16: split with `Array.from(text)`, cut at code-point
     indices, then substitute `%%%` inside each piece. Recommend keeping code points (documented) —
     no backend change.
   - Polaroid caption month: from `photo.date` (not the letter date; the photo can be from another
     month).
   - `chars` = backend count (raw); show substitution-aware count (see year_map gap).
   - （中略） is already inserted by the backend; render it as ink3, not highlighted.
5. **States / motion.** Spec §3: **14 s**. Sheet fades up, highlights draw left → right after 1 s
   (background-size animation), polaroid drops last. Reduced motion: final.
6. **Thin data.** `photo` null → no polaroid; the `.l` column keeps its place.

**Mode `notes`.** `.notes` left 392, right 56, top 96, bottom 60; flex column centred, gap 26.
`.note` paper, padding `26px 34px`, shadow `0 1px 2px rgba(0,0,0,.08), 0 18px 30px -16px
rgba(80,56,24,.5)`, `font-reading` 25 px weight 600 lh 1.6, `max-width 640`; odd `align-self:
start; rotate(-1.2deg)`, even `align-self: end; rotate(1deg)`. `time` sans 12 px `.14em` ink3
margin-bottom 6, `md(date)`. `.h` margin-top 22. Data `{mode:'notes', notes[{text, date}]}` (2–3).
Duration: default 8 s (spec gives 14 s to `letter` as a key — recommend 14 s for the letter mode
only, 8 s for notes; §E).

7. **As built (R2 Task 11).**
   - **Offsets.** `highlights` are **UTF-16 code units** into the served text before the nickname
     is substituted (`recap_slides_base.utf16_spans`), not code points as §4 above says; the
     contract fixture `shift_resubscribed` (an emoji outside the BMP before the mark) reads right
     only in UTF-16. `kit/letterPieces.ts` cuts the text into her words, her marked words and the
     backend's （中略）; a range that is not whole numbers in bounds, empty, reversed, inside a
     grapheme cluster (`Intl.Segmenter`: a surrogate pair, VS16, a skin tone, a ZWJ sequence) or a
     placeholder, over （中略） or overlapping an earlier one is dropped and
     logged (`data_fallback` `bad_highlight` / `highlight_split` / `highlight_elided` /
     `highlight_overlap`), the text drawn whole.
   - **Strings** (owner rule: only what the backend guarantees). The letter is the best-scored long
     message, not the longest: nothing says "longest". `真心話` interprets, so the eyebrow is
     `第三章 ・ 一封信` (letter) / `第三章 ・ 短短幾句` (notes), in `text-recap-letter-sepia`
     (`#735730`, 4.84 : 1 on the paper's darkest tone `#ead9bf`; the reference's `#8a6a3c` is
     3.6 : 1). `她不寫長信` is not guaranteed (notes mode also follows when long
     messages scored under the bar or were lists / Q&A), so the notes title is
     `<c>這幾句短短的話，</c><c>是對你說的。</c>` (every note, outside quotes, holds the fan's name
     slot or a kana second-person word, `ADDR_YOU_PLAIN`; a bare 君 alone does not make a note), at 30; the notes are drawn in date order, earliest first (served in score order; nothing
     ranks them). The letter title is `<c>那一天，她寫了</c><c>一封 {{count}} 個字
     的信。</c>` with the served `chars` (the whole letter, nickname and spaces not counted);
     `titlePlain` without a number when `chars` is not a whole number above 0 (`bad_chars`).
     The date is a large numeral with small units (`recap.letter.date`, `<small>`), the polaroid
     caption the photo's own month (`recap.letter.polaroid`). （中略） is muted, never marked, and
     read as `recap.letter.elided`.
   - **Layout.** Sizes are the `fitLetter` ladder (`text-stage-16/15/14` one column, `15/14/13` two
     columns); a letter past two columns at 13 **scrolls** in one column at 14. Two columns hold
     `2 × rows − 4` estimated lines, not §2's `− 3`: a block keeps two lines on either side of the
     column break, so balanced columns can stand a line taller than an even split. Her empty lines
     (a line of only spaces, tabs or U+3000 is empty) are collapsed on lines, after the text is
     cut, never in the served string (`chars` and the highlights' offsets are untouched): the
     empty lines at the very start and the very end are neither counted nor drawn, and a run of
     two or more is drawn as one empty line (a real letter had eighteen in a row before its last
     line). One helper (`collapseBlankRuns`) serves both the drawn lines (`letterLines`) and the
     estimate (`fitLetter`), so the estimate counts what is drawn; the measured safety net reads
     the drawn sheet. Gallery: `v-letter-blank-runs`. After layout (and again once the fonts have
     loaded) a fitted letter measured taller than its paper takes the next outcome of the ladder,
     down to the scrolling letter, and logs `data_fallback` `fit_overflow` once; nothing is cut. A fitted sheet is its
     text's size (equal padding, at least 160 high) centred vertically in the sheet's area (top 58
     to bottom 36); a scrolling one takes the whole area with a chevron while more follows. Each
     served line (between two `\n`) is its own block (`letterLines`), `orphans: 2; widows: 2`
     `text-pretty` and `line-break: strict` (no line starts with a small kana, ー or closing
     punctuation; the notes too), so a column break never leaves one visual line of her line on either side;
     an empty served line is a block of one line's height. A highlight over a line break is one
     mark per line, also over a collapsed run. The highlight is `bg-recap-mark` drawn with `box-decoration-clone` so each
     visual line gets its band; a mark directly after another stands 2 px apart (a spacer before it, so a
     wrapped mark is not indented on its next line); the nickname
     never splits.
   - **Scrolling letter** (the second focus exception): `role="region"` named
     `recap.letter.scrollLabel`, `tabIndex 0`, `pointer-events-auto`, visible focus ring. The wheel
     scrolls it under the pointer; ↑ ↓ Page Up / Down Home End and Space scroll it when focused —
     the player leaves Space to an element inside `[data-recap-scroll]` as it does to a button.
     ← / → still step (they do not scroll a column). It never scrolls by itself. The reader's
     first scroll of a visit (wheel, key or drag; not focus or hover) calls `onHoldForMedia`: the
     slide's timer stops and it stays until the reader steps on (→ / ←, the step zones); `still`
     never gates it.
   - **Motion.** Sheet `animate-reveal`; marks `animate-recap-mark` (new keyframe, background-size
     0 → 100 %, 900 ms standard ease) from 1 s, 400 ms apart; polaroid `animate-fan-in` at 2.2 s on
     an inner box (tilt on the outer). Notes reveal 160 ms apart. Paused holds them; still and
     reduced motion draw the final state; the gallery's `&at` holds them at that time
     (`useSlideClockAt`). Duration 14 s letter, 8 s notes (`letterDurationMs`).

### B.10 stars (`f9`, `.favs.warm`)
1. **Composition.** `.l` left 72, top 118, width 420. `.fgrid` left 520, right 56, top 70, bottom
   56; 3 columns, rows `1fr`, gap 16. Tile: paper, padding 8, shadow `0 1px 2px rgba(0,0,0,.08),
   0 16px 28px -14px rgba(41,51,69,.5)`; odd `rotate(-1.4deg)`, even `rotate(1.2deg)`; ★ top 10,
   right 14, 18 px. Photo fills the tile (`object-fit cover`, `50% 25%`). Text tile `.txt`: padding
   `18px 20px`, `font-reading` 15.5 px lh 1.7 `pre-wrap`, clipped.
2. **Typography.** `.big` serif 300 **170 px** sky700 + `small` ★ 64 px star colour; `.h` **32 px**.
3. **Strings.**
   | Key | zh-TW |
   |---|---|
   | `recap.stars.eyebrow` | `第三章 ・ 你的 ★` |
   | `recap.stars.title` | `這一年，你留下了\n{{count}} 個瞬間。` |
   | `recap.stars.kind.picture` / `.video` / `.voice` / `.text` | `照片 {{count}}` / `影片 {{count}}` / `語音 {{count}}` / `文字 {{count}}` |
   | `recap.stars.kindJoin` | ` ・ ` |
   Kinds in that order, only those in `by_type`.
4. **Data.** `total`, `by_type{picture, video, voice, text}`, `photos[Photo]`, `texts[{text, date}]`
   (tiles = photos then texts, ≤ 6). **Gaps.** none.
5. **States / motion.** 8 s; tiles fall in like the existing `star-fall` stagger.
6. **Thin data.** ≥ 3 tiles: 3 → one row (rows `1fr` → one tall row; cap tile height with
   `aspect-[4/5]` and centre vertically, else a 3-tile row becomes 674 px tall). 4–5 → 2 rows with
   gaps at the end.
7. **As built (R2 Task 9).**
   - **Selectors** (`recapCopy.ts`): `starKinds` (the kinds served above 0 in the order picture, video,
     voice, text; an unknown key served above 0 is left out and logs `data_fallback` / `unknown_type`,
     one served as 0 is skipped quietly; a missing `by_type` draws no kinds line and logs `no_kinds`),
     `starsFallbacks` (also `kinds_mismatch` when the kinds do not add up to `total` or `total` is below
     the tiles served; the slide still draws what is served), `starKindCopy`, `starsTitleCopy` (the
     served `total`), `starTiles` (photos then texts as served, at most six, `MAX_STAR_TILES`; more log
     `bad_tiles`), `starsTotalSize` (fit-based: the largest of 170, 132, 84, 72, 60 at which the grouped
     total, at `TOTAL_DIGIT_EM` .55 em a digit and `TOTAL_SEPARATOR_EM` .3 em a separator, plus the 12 px
     gap and 64 px ★, stays inside the 420 px column: 170 to "999", 132 to "9,999", 84 to "999,999",
     72 to "9,999,999"; review I1 found 132 overflowing from 10,000) and `starTextStep` (below).
   - **Left column** left 72, top 118, width 420: the eyebrow with the ★ as a `<star>` tag (the `Star`
     icon in `text-semantic-star`, never the accent the eyebrow is set in); the total grouped
     (`formatCount`), serif light `text-accent-strong`, with a filled `Star` 64 px; the title at 30
     (32 snapped) `mt-5`; the kinds at sans 15 `text-secondary`, each its lucide icon (`Image`, `Video`,
     `Mic`, `MessageSquare`; §D.3 names none for them) and `recap.stars.kind.*` with the count as a
     parameter (English pluralises the word). There is no `recap.stars.kindJoin`: each kind leads
     with its icon and a `gap-x-4` parts them (a joining dot dangled at the English wrap).
   - **Tiles.** Four to six: two rows of 224 × 329, each row centred (owner decision D1, replacing
     "gaps at the end" above): 4 = 2 + 2, 5 = 3 + 2, 6 = 3 + 3, in left 520, right 56, top 70,
     bottom 56: one centred `ol` per entry of `rowsOf`, stacked and centred, so the rows drawn are
     the rows tested. One to three: one row
     centred both ways, each tile 224 × 280 (4 : 5). Tile `bg-memories-paper shadow-recap-print`;
     photo tiles `p-2` with `StagePhoto` (the default crop) on `bg-memories-washi`; text tiles
     `px-4 pt-8 pb-4`, her line `HerText` `leading-relaxed` `text-pretty`, vertically centred,
     phrase-broken. Its size is `starTextStep` (owner decision D2, then the re-review): the largest of
     22 / 18 / 16 / 15 at which every served line, by `dlen` after the nickname, sits whole on one
     line (`floor(192 / size) − 1` ems: 7, 9, 11) and the lines fit the clamp; else 15. With phrase
     breaking a phrase wider than the line is cut anywhere, so a larger size never wraps a served line
     (「あしたもがんばろうね☀️」, 11 ems, is whole at 16). The clamp per size is what the row tile's text
     room (232 px) holds at 1.625: 6 at 22, 7 at 18, 8 at 16, 9 at 15 (`line-clamp-7` … `-9` are
     theme steps). The ★ sits
     top-right on a small paper disc (`rounded-pill bg-memories-paper p-1 shadow-recap-print`) so it
     reads over a photo. Tilts on the outer `li` (odd `-rotate-[1.4deg]`, even `rotate-[1.2deg]`);
     `animate-fan-in` on the inner box, 300 ms + 80 ms apart (there is no `star-fall` utility),
     held by Pause, none when still or reduced. Tiles show no dates.
   - **Strings.** zh-TW as above, the eyebrow `第三章 ・ 你的 <star></star>`; that ★ is `role="img"`
     named by `recap.stars.starLabel` (收藏 / お気に入り / stars), the others are `aria-hidden`. The title speaks of what
     the reader kept (the ★ are theirs) and the count is the served total, so the six tiles are never
     said to be all of them; nothing ranks them.

### B.11 sentence (`f10`, `.one.dark`)
1. **Composition — landscape hero** (`is_land(photo)`).
   - bg `#111` (→ `bg-recap-black`), `img` fills 1280 × 800, `object-position
     objpos(hero, 1280, 800, flip ? .66 : .34, .42)` (R2: `50% 25%`).
   - `::after` scrim: `linear-gradient(90deg, transparent 38%, rgba(10,20,40,.62) 78%,
     rgba(10,20,40,.78) 100%), linear-gradient(0deg, rgba(10,20,40,.5), transparent 30%)`.
   - Vertical text `.v`: z 2, right 84, top 84, height 650, `writing-mode: vertical-rl`,
     `font-reading` 600, white, lh 1.9, `letter-spacing .08em`, text-shadow `0 2px 18px
     rgba(0,0,0,.45)`.
   - Meta `.meta` left 56, bottom 44: `b` member name serif 600 26 px; `span` 14 px `.2em`
     opacity .85 (date) — or `.times` 15 px in phrase mode.
   - Chips `.act` left 56, top 56, flex gap 10: 13.5 px white, padding `9px 18px`, pill, border
     `rgba(255,255,255,.55)`, `backdrop-filter: blur(6px)`, bg `rgba(255,255,255,.12)`; the ★
     chip text `#ffe08a`.
   - `flip` (face on the right → text left): text at left 84, scrim mirrored (270deg), meta and
     chips at right 56. **R2: never flips.**
   - As built (R3b): `sentenceLayout` (`kit/textSide.ts`) decides; a portrait hero and a hero
     without a face box or a size keep the text right; scrims mirrored with `-scale-x-100`; meta
     right-aligned at right 56; the block is never wider than the rule's zone less the inset
     (`verticalSize`, §B.11.2). The player's Pause and Close sit on a `bg-recap-badge` pill on
     dark slides (§C), since no scrim backs them with the text on the left.
   **Portrait hero:** `img.bg` the same photo full-bleed, `blur(40px) brightness(.62) saturate(1.2)`,
   `scale(1.3)`; `img.fg` left 0, 600 × 800, `objpos(600, 800, .5, .4)`, mask
   `linear-gradient(90deg, #000 78%, transparent)`; `::after` `linear-gradient(0deg,
   rgba(10,20,40,.45), transparent 30%)`; text as landscape (right side); chips at **right 56,
   bottom 40** (screenshot: top-left in landscape, bottom-right in portrait).
2. **Typography — `vsplit` (port exactly; `recap/slides/vsplit.ts`).**
   ```
   normalise: collapse whitespace runs to one space; trim (the placeholder keeps its form)
   tokens: "%%%" or "％％％" as one token, else single code points (Array.from)
   tokW(t): placeholder → dlen of the drawn name (the nickname, or 『＊＊＊』 when blank)
            U+FE0F, U+200D, U+1F3FB..1F3FF, U+20E3, U+E0020..E007F → 0;
            regional indicator → .5; ASCII → .55; else 1
   total = Σ tokW; ncols = total ≤ 9 ? 1 : ≤ 20 ? 2 : ≤ 34 ? 3 : ≤ 50 ? 4 : 5
   target = total / ncols; cum[i] = Σ tokW(tok[0..i-1])
   NO_BREAK_BEFORE = 、。！？!?」』）)]〜~ー…‥っゃゅょぁぃぅぇぉッャュョァィゥェォ♡♥☆★♪・.,，  + U+FE0F, U+200D
   ok(i): false if tok[i] ∈ NO_BREAK_BEFORE or skin tone, U+20E3 or a tag character
          false if tok[i−1] == U+200D or tok[i−1] ∈ 「『（([
          false if tok[i] is a regional indicator after an odd number of them (flags pair from
                the start of the run)
          false if tok[i−1], tok[i] both ASCII, neither " ", neither a placeholder
   STRONG = 、。！？!?   PARTICLES = はがをにでともへてしや
   last = 0; for k in 1..ncols−1:
       want = k × target
       best = argmax over i > last, ok(i), dev = |cum[i] − want| / target ≤ .45
              of q = (3.5 if tok[i−1] ∈ STRONG else 1.6 if ∈ PARTICLES else 0) − 4·dev
       if none: best = first i > last with ok(i) and cum[i] ≥ want; if none → skip this cut
       if best ≤ last → skip; cut at best; last = best
   lines = pieces joined, trimmed, empties dropped; widest = max dlen(line)
   fontSize = max(24, min(46, floor(640 / (widest × 1.09)), floor(540 / (ncols × 1.85))))
   ```
   As built (R3b): `verticalSize` also caps the block at the side rule's zone,
   `floor((TEXT_SIDES.left.zone[1] × STAGE_W − SENTENCE_INSET) / (ncols × 1.9))` (376.8 px: five
   columns at 38 at most), so the text stays where `kit/textSide.ts` measured it on either side.
   `tcy`: in vertical text wrap 1–2 digit numbers not adjacent to alphanumerics
   (`(?<![0-9A-Za-z])([0-9]{1,2})(?![0-9A-Za-z])`) in a span with `[text-combine-upright:all]`.
   Each line is a block; `%%%` renders as `.nick` (left border variant). Font size → one of the
   `text-recap-vert-*` tokens (24…46 every 2 px, rounded down) or an inline `fontSize` (§D.4).
   **As built (R2 Task 12 review).** The block above is the reference as first ported; it cut
   inside words (「今日もおつか / れさま」, 「ありがと / う♡」) because a particle scored inside a
   hiragana run. `kit/vsplit.ts` keeps its tokens, widths, column count, kinsoku and font-size
   formula, and changes how a cut is allowed and scored:
   - *Not allowed* (on top of `ok(i)`): before ん or を (with the small kana and closing marks);
     inside a listed word — `KEEP_TOGETHER` (42 independent kana words, e.g. おつかれさま, そば,
     やっぱり, こうして, こうやって) or `ATTACHED` (15 words that lean on the word before: くれ,
     くださ, だけど, けど, こと, よう, おかげ, から, ので, です, ます, でした, ました, たい, ない),
     longest match first over both, left to right (`きみ` only where the pronoun ends, the
     backend's `_YOU_END`: before はがをにのもへとでや, って / たち / だけ / … / なの, a non-word
     character or the end, so 好きみたい / 続きみたい hold none; follow-up 2); before an `ATTACHED` word unless a pause comes
     before it; between an honorific お / ご and a kanji right after it (whatever comes before), or
     after an お / ご that begins a word (at the start, or after a kanji, katakana, a pause or a
     counted particle); before a particle that leans on the word before a run of emoji — の
     always, はがをにでともへや when no hiragana follows it — so 「…で🇯🇵 / の夏を…」 cannot
     happen, while 「…ね😊 / でも…」 still cuts after the emoji (follow-up).
   - *A word the rules can see ends* before token i when token i−1 is a kanji, a katakana or the
     nickname, or a listed word ends there.
   - *Reasons*: a pause, 3.5 — after 、。！？!?, after her own space (dropped at the column edge),
     after a run of emoji or ♡ ♥ ☆ ★ ♪ (the mark stays above) unless a leaning particle follows, or after the へ of a sentence that
     opens with the nickname (+ さん / ちゃん / くん) + へ (an address) when what follows へ is not
     の or a particle (`%%%への…`, `%%%へも…` are no address; follow-up 2); a word start, 2 — a kanji or
     katakana after hiragana, the start of a `KEEP_TOGETHER` word, or the nickname after a
     hiragana; a particle, 1.6 — を anywhere, はがにでともへや only right after a word the rules
     can see (し and て left the set: after a kanji they are a verb's kana, 話し, 応援して).
   - *Costs* of a cut with no reason: −3 (`glue`) before a hiragana that follows a word the rules
     can see, or that follows a kanji's single kana which is not a particle (話し|たい); else −1.5
     between two hiragana.
   - *Balance*: dev is the worse of |cum[i] − want| and |cum[i] − cum[last] − target|, over
     target (so a cut near its point that leaves the column before it long loses); a cut with a
     reason (a pause or another) may stray .6, a cut without one .45; q = score − 4·dev. *A far
     pause is a fallback* (follow-up): only when the best cut within that reach has no reason, or
     there is none, is the boundary looked at again with a pause allowed to stray .85. The
     first-allowed-cut fallback is unchanged.
   - *No stub column* (follow-up): when a column comes out narrower than .45 of the even width
     (and there is more than one), the sentence is laid out again with one column fewer, and that
     layout is taken when its ladder size is not smaller. *One column fewer over a reasonless
     cut* (follow-up 2): when the layout has a plain or last-resort cut (and no stub), one
     column fewer is tried as well, and taken when its size is not smaller and it has fewer
     reasonless cuts, and no stub of its own (follow-up 3).
   - *A trailing emoji run starts no column* (follow-up 2): no cut right before a pictograph or a
     regional indicator unless what precedes it (past joiners and modifiers) is itself emoji, a
     pause mark (、。！？!?) or a space; a cut inside a long emoji run stays allowed.
   - *A two-kana particle is one particle* (follow-up 3): への, との, での, では, にも, には
     (とも, とは, へも, へは are left out: ともだち, と + はなす). After a particle the rules are
     sure of, its second kana starts no column and the cut after it has the particle reason
     (1.6), unless a listed word starts there (`KEEP_TOGETHER` gains はじめて, もらって, もらった)
     or the next kana only continues a word (a small kana, ん, ー: にもっと, とのんびり). Known
     limits: after に, an unlisted kana word that begins with も or は is read as にも / には
     (`%%%にもみじを…` keeps `にも` together), and after へ, と or で an unlisted kana word that
     begins with の is read as への / との / での (`%%%とのりものに…` is cut after `との`). The rule
     stays because the particle is far the commoner reading after the nickname, and each
     alternative tried (no reason after the pair, or の left out of the pairs) strands の at the
     top of a column or cuts another word in the commoner sentences.
   A rule cannot see every word: a hiragana word missing from the lists, or a kanji compound, can
   still be cut. Both lists grow only from cases seen on real sentences (the final round's four of
   seventeen real sentences cut inside a word; checked at four nickname widths), a word at a time,
   never as a dictionary. With the far pause a fallback, the fixture's sentence is again
   `ゆき、いつも / 見つけてくれてありがとう🌟` at 42 (the final round had `ゆき、 / …` at 34).
3. **Strings.**
   | Key | zh-TW | Condition |
   |---|---|---|
   | `recap.sentence.date` | `{{year}} . {{mm}} . {{dd}}` (two-digit month/day) | mode `sentence` with date |
   | `recap.sentence.times` | `這一年，她對你說了 {{count}} 次` | phrase mode (`phrase_count`) |
   | `recap.sentence.starred` | `你收藏的一句` (★ icon) | `sentence.favorited` and not phrase mode |
   | `recap.sentence.another` | `換一句` (`RotateCw` icon) | always |
   | `recap.sentence.anotherPhoto` | `換一張照片` | always |
4. **Data.** `mode` (`sentence|phrase`), `sentence{text, date|null, message_id|null,
   member_path|null, favorited}`, `phrase_count?`, `photo` (hero), `chosen_by_fan`; `member.name`.
   **Gaps.** Chips are actions of the picker (R4, spec §8.3). Recommend: R2 renders the starred
   chip as a static label and the two action chips **hidden** (or disabled with a
   `disabledReason`) until R4 wires the pickers — owner decision (§E). `photo` w/h null → treat as
   landscape.
5. **States / motion.** 8 s. Photo slow push-in (scale 1.04 → 1 over the slide, `landing` ease),
   columns reveal right → left (column-wise fade, 250 ms each). Paused / still / reduced: final.
   Chips need `pointer-events-auto` and must sit above the zone buttons (z 30 layer, §C.2).
6. **Thin data.** Shown only with a sentence and a hero photo. One-column text (≤ 9 widths) at 46 px.
7. **As built (R2 Task 12).**
   - **Strings** (owner rule: only what the backend guarantees). `phrase_count` is how many of her
     sentences of the year (Q&A messages and lines inside multi-line quotes not read) have the
     phrase's key (`recap_text._read_message`, `_phrases`): a count of times she wrote it, not of
     lines to the fan, so `這一年，她對你說了 {{count}} 次` became `recap.sentence.times`
     `這一年，這句話她寫了 {{count, number}} 次` (English plural `_other`); a count that is not a
     whole number above 0 draws `recap.sentence.timesPlain` `這一年，她一再寫下的一句話` (a phrase
     is said at least five times, `PHRASE_MIN_COUNT`) and logs `data_fallback` `bad_count`.
     `favorited` is the ★ of the line's message (`Line.favorited`), so `你收藏的一句` became
     `recap.sentence.starred` `出自你收藏的訊息`, its ★ a decorative `Star` in
     `text-semantic-star` (`aria-hidden`: the label carries the word; there is no `starLabel`);
     sentence mode only. English count line: "She wrote this line {{count, number}} times this year". `recap.sentence.date` is the reference's
     stamp `{{year}} . {{mm}} . {{dd}}` in zh-TW / zh-CN / yue / ja and the written date in English
     (`August 25, 2026`); a date that does not parse is left out (`bad_date`). No eyebrow, no
     `another` / `anotherPhoto` keys or chips (R4), nothing about `chosen_by_fan`.
   - **Layout.** `SlideFrame` `black`. Landscape (or unknown size): `StagePhoto` full-bleed
     (`objpos(1280, 800, .34, .42)`). Portrait: the photo 600 × 800 at the left with
     `mask-recap-fade`, over a plain decorative copy full-bleed (`blur-recap-hero brightness-75
     scale-125`; Tailwind steps, the reference's .62 / saturate 1.2 are not on a scale) that hides
     itself when the photo fails, so a failed photo leaves the ground, the `StagePhoto` mark and every
     line of text, logged once. Her sentence: `vsplit` + `HerVertical` as built, `font-semibold
     text-recap-on-dark text-shadow-recap`, right 84, top 84, `max-h-[650px] break-words` (a
     sentence the backend serves, up to 120 code points, can hold a column taller than the block: a
     long run `vsplit` never cuts, such as thirty `ー` or a row of letters. The block wraps it into one
     more column, a run with no break point is broken at the block's edge (`break-words`), and
     `sentenceBlock` logs `long_sentence`; the extra column can stand outside the scrim, a known
     limit. Gallery: `v-sentence-prolonged`, `v-sentence-latin`). The meta
     at left 56, bottom 44, 320 wide (`SENTENCE_SCRIM.metaWidth`, the box the corner is known to
     cover; each line truncates with an ellipsis past it): the ★ label (sans 15, meta tracking), the
     name (serif 25 semibold), then the date (sans 15) or the count line (serif 15), all white.
   - **Scrims** (the reference's left white text near 2 : 1 on a bright photo; eased after review,
     since a plateau meeting a ramp drew bands). Two, the same in both layouts, each an eased curve
     written as many stops in `tokens/recap.ts` (`SENTENCE_SCRIM`, computed per text line in
     `recapTokens.test.ts`): the column scrim (`sentenceColumnScrim`, inline) on a box from 320 px
     left of the text to the stage's right edge, one C¹ curve from 0 to navy .6 at the text's left
     edge (4.83 : 1 on a pure white photo) and on to .7 at the stage's edge; the corner
     (`bg-recap-scrim-corner`), an ellipse 1000 × 440 from the bottom-left, .7 easing out as
     `(1 − r⁴)²`, so the label, name and date or count line keep 4.9 / 5.5 / 6.0 : 1 over their whole
     boxes. No band at the top: the first build's `bg-recap-scrim-top` (navy .46 → 0 over 120 px)
     gave 3.09 : 1 only at y = 0, less at the bar's height, and was removed; a dark slide's progress
     segments carry their own 1 px navy edge instead (`shadow-recap-segment-edge`, 4.08 : 1 for a
     white segment on a white photo).
   - **Motion.** `animate-recap-push` (scale 1.04 → 1, 8 s = `DEFAULT_SLIDE_MS`, on an inner box);
     each column `animate-reveal` from 400 ms, 250 ms apart, first (rightmost) first, through
     `HerVertical`'s `line` hook; the meta 300 ms after the last column. `heldAt` (`style.ts`) holds
     them on Pause and at the gallery's `&at`; `still` and reduced motion draw no animation.
   - **Thin data.** One column needs width ≤ 9 with at least ten kept characters (`_sentences`), so it
     happens only with a nickname shorter than its placeholder, or Latin letters.


---

## C. Stage and player

### C.1 What the prototype cover does
Static page per slide; the cover's ▶ is a link to the next frame. The video (if any) plays muted
on loop; there is no timer and no progress bar on the cover. Each other frame draws `segs()` with
12 segments. Nothing auto-advances in the prototype.

### C.2 Delta: `RecapPlayer.tsx` / `slideRegistry.ts` → spec §3
| Where (today) | Today | Change |
|---|---|---|
| `RecapPlayer.tsx` l.12 | `AUTO_ADVANCE_MS = 7000` | remove; `durationFor(key, data) → ms` from the registry (default 8000) |
| l.199–215 timer, l.212 `setPausedAt`, l.254 `remaining` | use `AUTO_ADVANCE_MS` | use the current slide's duration |
| l.115 filter, l.141–143 skip logs | v1 keys | v7 keys; `not_built` stays for unknown keys |
| l.161 `go`, l.222–237 keys | any slide | on index 0 (`cover`) no timer; Space / → / ▶ button = `go(1)`; ← no-op |
| l.259–260 wrapper `p-6` | | keep `Atmosphere`; stage centred |
| l.268 stage | `aspect-[9/16] h-full max-w-full rounded-xl bg-aurora shadow-sheet` | 16:10 fit box (C.3) |
| l.273–289 slide layer `pointer-events-none absolute inset-0 z-20` | | inside the scaled 1280 × 800 layer; interactive children opt in with `pointer-events-auto` |
| l.290–301 zones `top-12 z-10 w-1/3 / w-2/3` | | unchanged; hidden on the cover (cover has only ▶). As built (final round): the focus ring is a `z-30` `pointer-events-none` sibling (named `peer`), above the opaque slide layer; a mouse-down never focuses a zone and blurs a zone Tab focused before, so Space after a click pauses |
| l.302–331 progress + IconButtons `z-30`; `Segment` l.50–75 | segment per slide | segments for `slides.slice(1)`; hidden on cover; restyle to A.5 (3 px track, 6 gap, `top 22`, inset 40, white variant on dark slides) — the bar becomes part of the scaled layer or keeps its own layer with the same geometry ×scale. As built (R3b): on a dark slide (or where a paper slide's dark span, `darkSpan`, covers their centre) Pause and Close share one `rounded-pill bg-recap-badge` pill (`recap-controls`), so they read on a white photo whichever side the sentence takes |
| `slideRegistry.ts` `SlideEntry` l.18–23 | `{component, waitsForMedia?}` | add `durationMs: number \| ((data) => number)`, `dark?: boolean` (segment colour), `gate?: true` (cover). As built (wave fix round): `dark` may be a function of the data, and `darkSpan?: [from, to]` marks the share of the width whose top band is dark on a paper slide (her_day's night side); `slideDarkSpan` gives `[0, 1]` for a dark slide, the span, or `null`, and the player tones each segment and the Pause / Close group by it (`data-tone` `light` / `mixed` / `dark`) |
| `SLIDE_REGISTRY` l.40–54 | `s01…s13` | `cover, first_words, her_day, year_map, months, you, reminders, for_you, voice (waitsForMedia), letter, stars, sentence` |
| `SlideProps` (`common.tsx`) | `data, fallback, recap, nickname, reducedMotion, paused, onMediaEnd` | add `still: boolean` (stepped to manually → months grid), `onStart?: () => void` for the cover ▶, `group`/`serviceId` for the eyebrow |
| voice | `s06` waitsForMedia always | waits only after the answer press: the slide calls a new `onHoldForMedia()`; until then the 8 s timer runs |

Durations: default 8000; `letter` 14000 (mode letter); `months` `1500 × cells + 2000`; voice 8000
then media; `cover` ∞ (gate). Opening slides (`o1_stars`, `o2_titles`) keep content, re-laid in a
centred column in the new stage (R5 per spec §14 — R2 only must not break them).

**Tests that pin today's behaviour (`RecapPlayer.test.tsx`)** — all need rewriting:
l.77 auto-advances after 7 s (asserts `AUTO_ADVANCE_MS === 7000` at l.80); l.87 pause/resume;
l.102 still frame; l.122 centres the stage (9:16 class); l.130 stops on the last slide
(`AUTO_ADVANCE_MS × 10`); l.146–197 restart, l.166 transition duration = `AUTO_ADVANCE_MS`;
l.293 / 321 / 342 media; l.361 skip; l.384 / 395 reduced motion; l.413 `%%%`; l.422 null guard;
l.426 / 448 v1 voice; l.474 focus; l.488 click-through. New tests: cover gate (no timer, ▶ /
Space / → start), per-slide durations, segment count = slides − 1, months still state on manual
step, voice holds only after answer.

### C.3 Scaling approach
Options:
- **(a) Fixed 1280 × 800 layer + `transform: scale(s)`** — a `useStageScale` hook with
  `ResizeObserver` on the fit box computes `s = min(W/1280, H/800)` and writes `--recap-scale`
  inline (no colour → guard-clean); the layer is `absolute left-1/2 top-1/2 w-[1280px]
  h-[800px] origin-center` with `transform: translate(-50%,-50%) scale(var(--recap-scale))`.
- **(b) Container-query units** — stage is `container-type: size`; every size is
  `calc(N / 1280 * 100cqw)`; precedent: `recap-star-grid` plugin utilities.
- **(c) Root font-size scaling** — stage sets `font-size: calc(100cqw / 80)`, all sizes in `em`/`rem`-like units.

| Criterion | (a) scale | (b) cq units | (c) em |
|---|---|---|---|
| Uniform composition | exact (one transform) | exact if every value uses cq | exact if every value is em; borders / shadows / blur often forgotten |
| Sharpness 100/125/150 % | Chromium rasterises scaled text at final size (no bitmap scaling for 2D transforms without `will-change`); avoid `will-change: transform` on the layer; 1 px hairlines may become 0.8 px (antialiased) | native layout, crisp | crisp |
| Hit-testing / focus rings | transforms are respected by hit-testing; focus rings scale with the content (ring 2 px × s) — acceptable; zones stay outside the layer | native | native |
| Design guard | `w-[1280px]`, `left-[72px]`, `rotate-[-2deg]` allowed (width/position/transform); font sizes via tokens | every size is `[calc(...)]` → `text-[`, `p-[`, `gap-[`, `rounded-[`, `shadow-[` all **rejected**; needs dozens of plugin utilities | same problem for paddings/radii |
| jsdom | ResizeObserver absent → hook defaults `s = 1` (pattern in `useAnchorRect.ts` l.25) — layouts testable with literal px | cq units unsupported but irrelevant | fine |
| `Atmosphere` | untouched (outside the layer) | untouched | untouched |
| Code style | write prototype px directly | every value wrapped | every value converted |

**Recommendation: (a).** Slide code expresses sizes in **design px**: positions/sizes as Tailwind
arbitrary position/size utilities (`left-[72px] top-[118px] w-[500px]`) — allowed by the guard;
type sizes, radii, shadows, paddings and gaps via named `recap-*` tokens or the default spacing
scale (snap prototype paddings to the nearest 2 px step available: e.g. `30px 38px` → `py-7.5`
is not default → use `px-9 py-7` / token `p-recap-bubble`). Keep the progress bar and controls
**outside** the scaled layer (so 3 px segments stay ≥ 2 px and buttons keep the app's hit sizes),
positioned with the same geometry multiplied by `--recap-scale` (`top: calc(22px * var(--recap-scale))`
inline). Legibility check: minimum window 960 × 640 → pane ≈ 700 × 500 after rail and padding →
s ≈ 0.55–0.6: letter 12 px → ~7 px (illegible), meta 11 px → 6 px. See §E-2.

---

## D. Design-system fit

### D.1 How tokens reach Tailwind, and what pins them
`design/tokens/*.ts` → `cssVars.ts` (`staticTokenVars` / `groupTokenVars`, `--ds-*`) →
`applyTokens.ts` → `tailwind.config.js` `theme.extend` (fontSize keys map to
`--ds-font-{name}-size` / `-leading`) → `utils/classnames.ts` `TW_MERGE_CLASS_GROUPS` (else
`cn()` merges wrongly) → `DesignPage` preview → `docs/design/DESIGN_SYSTEM.md`. Tests that pin:
`tailwindTokens.test.ts` (`expected` entry → var list ~l.60–115; animations l.148–157 must use
`var(--ds-ease-standard)`), `memoriesTokens.test.ts`, `memoriesFunTokens.test.ts` (each fun
utility documented in DESIGN_SYSTEM.md), `classnames.registry.test.ts`, `DesignPage.test.tsx`,
`rATokens` / `rBTokens` / `d2*` tests. New tokens need entries in all of these.

### D.2 Value → token map
New file **`frontend/src/design/tokens/recap.ts`** (`--ds-recap-*`); group-scoped values added to
`groupTokenVars` in `cssVars.ts`.
| Prototype value | Existing token | New token (name = value) |
|---|---|---|
| paper `#fffdf8`, paperLine | `memories.paper`, `memories.paperLine` | — |
| ink / ink2 / ink3 | (`text-primary/secondary/muted` are greyer) | `recap.ink #293345`, `recap.ink2 #4d5e7d`, `recap.ink3 #8296b9` → `text-recap-ink{,-2,-3}` |
| sky700 (eyebrow, numerals, active pill) | `text-accent-strong` / `bg-accent-strong` | — |
| sky500 (current segment) | `bg-accent` | — |
| sky200 (dark eyebrow) | `text-accent-border` | — |
| sky100 (warm wash, noph tile) | `accent-subtle` is step 50 | group var `--ds-recap-tint` = scale[100] |
| sky300 (ask border) | — | `--ds-recap-heat-2` (reuse) |
| heat l1–l4 = 200/300/500/700 | — | `--ds-recap-heat-1..4` = scale[200,300,500,700] → `bg-recap-heat-1..4` |
| ★ `#f5b301` | `text-semantic-star` `#facc15` | — (accept the token colour) |
| highlight `#ffe08a` | `memories.note #fbefc4` (too pale) | `recap.highlight #ffe08a` → `bg-recap-highlight` (gradient band) |
| letter text `#33302b`, eyebrow `#8a6a3c` | `memories.sepia` | `recap.letterInk #33302b`, use sepia for eyebrow if close, else `recap.letterEyebrow #8a6a3c` |
| warm bg | — | `backgroundImage.recap-warm` (uses `--ds-recap-tint` + `recap.peach #fff0dc` + paper) |
| you bg | — | `backgroundImage.recap-you` (`recap.blush #ffeef4`) |
| day sky | — | `backgroundImage.recap-day` (global stops, A–B.2) |
| voice night | `memories.night` (`#141b33`) | `backgroundImage.recap-night` (group glow `color-mix(var(--ds-accent) 60%)` + `#18203c → #0b1022`) |
| letter tan | — | `backgroundImage.recap-letter` |
| sentence scrims, months scrim | — | `backgroundImage.recap-scrim-corner`, `recap-scrim-top` |
| cell hatch | — | `backgroundImage.recap-hatch` |
| `#111` sentence bg | — | `recap.black #111111` |
| white overlays on dark (.55 bars, chips .12/.55, segments .28/.75) | `overlay.glass .2`, `frostBorder .4` | `recap.onDark{Faint .12, Soft .28, Mid .55, Strong .75}` |
| cell borders `#c9d3e4`, `#c5d0e3`, `#d3dbe8` | `border-strong` | `recap.cellLine #c9d3e4` (reuse for all three) |
| decline / answer | `status.danger.solid #b44543`, `status.success.solid #2e805a` | — (`bg-status-danger-solid` etc.) |
| radius 22 stage | `rounded-xl` 24 | — |
| radius 30/30/30/8 bubble | — | `borderRadius.recap-bubble` `30px 30px 30px 8px` |
| radius 20/20/20/6 ask | — | `borderRadius.recap-ask` |
| radius 20 card, 18 grid, 16 say, 14 pin | `lg` 16, `xl` 24 | `borderRadius.recap-card 20px` (cards 20 and grid 18); 16 → `lg`; 14 → `md` 12 (2 px snap) |
| radius 10/10/4/4 bar | — | `borderRadius.recap-bar` |
| radius 8 / 6 / 4 / 3 | `sm` 8, `xs` 4 | 6 → `xs`/`sm` snap; 3 → `xs` |
| shadows: bubble, say, card, gift, tile, sheet, note, months, pol, avatar ring, mark | `memories-polaroid` (pol, close) | `boxShadow.recap-bubble`, `-say`, `-card`, `-gift`, `-tile`, `-sheet`, `-note`, `-thumb`, `-mark`, `-avatar`, `-pin` (ring) ; `-ask` group-tinted via `color-mix(var(--ds-accent-strong) 45%)` |
| text-shadow (months numeral, vertical text) | none outside `callScreen.css` | `recap.textShadow` used through a plugin utility `.text-shadow-recap` (in config, values via var) |
| blur 40 / 6 | `blur-placeholder` 12, `backdrop-blur-frost` 20 | `blur.recap-hero 40px`, `backdropBlur.recap-chip 6px` |
| type: year 132, big 170, date 84 / 60, headlines 46 / 42 / 38 / 35 / 34 / 32 / 30 / 25, sub 18 / 17 / 16.5 / 15.5, label 15 / 14 / 13.5 / 13 / 12.5 / 12 / 11.5 / 11, card numeral 30 / 26 | display 32 etc. | `fontSize.recap-*`: `year 132/1`, `mega 170/1`, `date-l 84/1.05`, `date-m 60/1.1`, `h-xl 46`, `h-l 42`, `h-m 38`, `h-35`, `h-s 34`, `h-xs 32`, `h-2xs 30`, `h-letter 25`, `sub 18`, `sub-s 16.5`, `sub-xs 15.5`, `meta 13.5`, `meta-s 12.5`, `meta-xs 11.5` — reuse `caption` 11, `small` 13, `body` 14 where equal |
| fitted steps: bubble 46/37/29/23; reminder 25/22/19; call 40–78; vertical 24–46; letter 16.5/15.5/14.5/14/13.2/12.6/12 | — | `fontSize.recap-fit-1..4`, `recap-care-1..3`, `recap-letter-1..7`; call and vertical: continuous → inline `fontSize` style (§D.4) |
| letter-spacing .32em / .16em / .14em / .1em / −.02em / −.03em | — | `letterSpacing.recap-eyebrow .32em`, `recap-meta .14em`, `recap-tight -.02em` (snap .16/.12/.1 to .14, −.03 to −.02) |
| line-heights inside fontSize tokens | | carry in the fontSize tuple |
| animations ring 2.6 s, pulse 1.8 s, bar grow, months crossfade | `star-fall`, `fan-in`, `petal-fall` precedent | `animation.recap-ring`, `recap-pulse`, `recap-grow`, `recap-fade` — all `var(--ds-ease-standard)` (test l.148–157) except ring (ease-out → add `--ds-ease-out` or accept standard) |

### D.3 Icons (lucide-react 0.292.0 — names verified in `node_modules`)
| Reminder topic | Icon | Ask topic | Icon |
|---|---|---|---|
| umbrella | `Umbrella` | eat | `Utensils` |
| water | `GlassWater` (or `Droplet`) | doing | `Activity` (alt `Footprints`) |
| warm | `ThermometerSnowflake` (alt `Snowflake`) | sleep | `BedDouble` |
| monday | `CalendarDays` | like | `ThumbsUp` (not `Heart`: heart = oshi pink, semantic) |
| easy | `Coffee` | watch | `Tv` (alt `Headphones`) |
| sleep | `Moon` | day | `Sun` |
| health | `HeartPulse` (alt `Leaf`) | | |
| side | `HeartHandshake` (`Handshake` does **not** exist in 0.292.0) | | |
Others: ▶ `Play`, ❚❚ `Pause`, ✕ decline `PhoneOff`, answer `Phone`, ★ `Star` (filled,
`text-semantic-star`), ↻ `RotateCw`, change photo `ImagePlus`/`Images`, arrow `ArrowRight`,
broken image `ImageOff`. Stroke 1.75, size from the text size.

### D.4 Guard: what would be rejected, and the compliant form
| Prototype habit | Ratchet | Compliant |
|---|---|---|
| any `#hex` / `rgba()` in TSX (inline gradients, shadows, `RULED`-style inline gradients) | style | token utilities (§D.2); inline styles may carry only non-colour values |
| `rounded-[30px_30px_30px_8px]`, `shadow-[…]`, `text-[46px]`, `p-[30px_38px]`, `gap-[15px]`, `mt-[22px]` | style | named tokens; spacing snapped to the default scale (`mt-5.5`? not default → `mt-5`/`mt-6`, ≤ 2 px drift) |
| `rounded-2xl/3xl` | style | `rounded-xl` / tokens |
| `bg-white/55`, `text-white`, `bg-black` | drift | `bg-recap-on-dark-mid`, `text-text-inverse` (existing `inverse`), `bg-recap-black` |
| `text-xs…9xl` | drift | `text-caption/small/…`, `text-recap-*` |
| `leading-[1.9]`, `tracking-[.32em]`, `duration-[2600ms]`, `blur-[40px]`, `bg-[linear-gradient…]`, `border-[#…]`, `from-[…]` | drift | tokens (fontSize tuple carries leading; `tracking-recap-*`; `animate-recap-*`; `blur-recap-hero`; `bg-recap-*`) |
| `z-40`, `z-50`, `z-[5]` | drift | `z-10/20/30` only; inside the layer use DOM order |
| raw `animate-spin`, `t('common.loading')` | loading | `Spinner` / `Skeleton` / `StatusBlock` |
| text-shadow CSS | drift (CSS colour literal) | token plugin utility with var value |
Allowed as-is: arbitrary `w-[…] h-[…] left/top/right/bottom/inset-[…]`, `aspect-[…]`,
`rotate-[…] translate-[…]`, arbitrary properties (`[writing-mode:vertical-rl]`,
`[text-combine-upright:all]`, `[column-fill:balance]`; the portrait mask
`linear-gradient(90deg, #000 78%, transparent)` contains a colour literal → token
`maskImage`-style plugin utility `mask-recap-fade` with the value in the config via a var), inline `style={{ fontSize }}` for the two continuous fits (call,
vertical) — the guard only reads class strings; document as a deliberate exception, or quantise to
2 px tokens (`recap-vert-24…46`, `recap-call-40…78` = 12 + 20 tokens; recommend inline + comment).
Baselines contain no recap files: **new recap files must have 0 hits in all three ratchets**.

### D.5 Primitives to reuse; dead 1.0 files
Reuse: `Atmosphere`, `IconButton` (variants `accent`, floating circle) for ▶ / answer / decline,
`Button variant="primary"` for 開始回顧, `Avatar` (needs a size override for 54 / 190 px),
`Pill` for topic pills and sentence chips (check it allows a dark-glass variant; else a recap
`Chip`), `MemoryThumb` (`message {type, media_url}`, `large`, `loading`), `Skeleton`,
`useReducedMotion`, `useVoicePlayback`, `createAudioElement`, `ClipSequencer`, `logRecapPlay`,
`nicknameMask` (`NICKNAME_MASK '『＊＊＊』'`), `replaceNickname` / `withNickname`, `jst.ts` helpers,
`typeRoles` (`QUOTE_CLASS`, `Narration`), `style.ts` (`reveal`, `playState`, `heldReveal`),
`STILL_CLASS`.
Dead after R2: `slides/S01First … S13Oyasumi.tsx` and their tests, `StarDial.tsx` (unless the
poster still uses it — `PosterView.tsx` imports it; poster is R4, keep until then), `common.tsx`
`MessageBody`, `recapCopy.ts` `s01Copy … s13Copy`, `letterExcerpt`, `LETTER_EXCERPT_CHARS`
(`PosterView` and `share/shareModel.ts` still import `s03Copy`, `s04Copy`, `s09StubCopy`,
`formatSecondsOfDay` — leave those until R4), v1 fixtures in `recap/__fixtures__/payload.ts`,
i18n `recap.s01…s13` in all five locales (spec §12), `memoriesLog` voice key `recap|s06`.

---

## E. Open questions (with recommendation)

1. **Voice call time of day.** `pick.message` has a date but no time; the card shows one.
   → Backend adds `pick.message.time` ("H:MM" JST) in R2's contract; fallback string without time.
2. **Scale and legibility at the minimum window.** At s ≈ 0.55 the letter's 12 px floor renders at
   ~7 px and meta at ~6 px. → Clamp: below s = 0.75 let the stage overflow? No — recommend a
   minimum stage of 960 × 600 (s = 0.75) with the pane scrolling, plus raising the letter floor to
   13.2 (drop 12.6 / 12 steps; backend elides harder). Owner to confirm on a real Windows build at
   100 / 125 / 150 %.
3. **Group colour vs restraint.** The previews use the full group scale for heat cells, washes,
   numerals, eyebrows, the ask border and the voice glow. DESIGN_SYSTEM.md limits group colour to
   identity, state and the primary action. → Treat heat cells as data state (allowed), eyebrows /
   numerals as identity (`accent-strong`), and keep washes via one `--ds-recap-tint`; get an
   explicit owner nod since this widens R-e's restraint.
4. **Highlight offsets.** Code points, pre-substitution. → Keep; frontend converts with
   `Array.from` (documented in the contract test).
5. **Letter character count.** Backend `chars` counts `%%%` as 3; 1.0 shows the substituted count.
   → Frontend `letterCharCount` for both letter and year_map pin.
6. **Sentence chips before R4.** → Render ★ label only; hide 換一句 / 換一張照片 until R4.
7. **Reminders with 3 cards.** → Third card spans two columns (prototype leaves a hole).
8. **Notes duration.** Spec says `letter` 14 s. → 14 s only in letter mode; notes 8 s.
9. **Only-name bubble identification.** → Backend tags it `kind: "only_name"`.
10. **months playing state** has no approved visual. → The single-month layout in B.4; show to the
    owner as a quick preview before building (spec allows dropping it if the schedule slips).
11. **Cover with no photo / ★ text alignment.** → Tinted panel, no grid collapse.
12. **Ink colours.** Prototype ink is bluer than `text-primary`. → Add `recap.ink*` tokens rather
    than shift the app neutrals.
13. **`ring` easing.** ease-out vs the test's `--ds-ease-standard` requirement. → Use standard;
    the visual difference on a fading ring is negligible.
