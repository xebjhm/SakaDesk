# Memories paper uplift (R7) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give every Memories page the look of the home redesign the owner liked. Pages sit on warm paper with a soft group wash at the upper right. Each page has one header: a round Back button, the "{group} ・ MEMORIES" eyebrow, a serif title of about 40 px, a quiet subtitle and a right slot. Key numbers are drawn as serif figures in the accent. In the recap season the home gets a hero: the year, the personal title line, a fan of photos, "Start the recap" and "My year". The memoir gets a member hero with "together for {n} days", text tabs and "days to go" on locked anniversary cards. The calendar gets a month figure, a quiet line and paper cells. The album gets month headings with counts, and its filters move into the header. The other pages (Favourites, Radio with a night header, On This Day, Day, gacha, the recap member list) get the same header and paper.

**Architecture:** Frontend only, apart from one value added to a backend test fixture. There is no backend code change, no payload change and no new route. The recap route gains one optional field (`personal`), and the log list `RECAP_PERSONAL_SURFACES` gains one code (`home`), mirrored in `backend/tests/fixtures/memories_log_codes.json`. `RULES_VERSION` and `PAYLOAD_VERSION` are not touched. The new tokens go into `D/tokens/memories.ts`: Memories type sizes, the eyebrow tracking, and a group-scoped wash. The recap points at the Memories eyebrow tracking and builds its warm ground from the Memories wash. Shared pieces live in `frontend/src/features/memories/shared/`, with `Figure` in `D/primitives/`. The hero's photo fan reads the album's cached, pre-warmed months list (`fetchAlbumMonths`, kind `all`) only in the recap season. The hero's personal title comes from Plan A through one hook, `H/usePersonalOffer.ts`, and "My year" opens Plan A's poster directly. High Contrast hides the wash and keeps every tile border.

**Tech Stack:** React 18 + TypeScript, Vite, Tailwind with design tokens (`frontend/src/design/`), i18next (five locales), vitest + Testing Library + msw.

## Global Constraints

Standing rules (copied from the R5 plan, updated for this wave):

- `uv` only (`uv run pytest`, never pip or bare python). Commit with `uv run git commit`, following Conventional Commits per `docs/DOC_FORMATS.md` (subject ≤ 72 chars, body wrapped at 72). Stage files by name.
- Run the backend suite without a path argument (`uv run pytest -q -p no:cacheprovider`). Run the frontend's whole vitest suite once before any commit that touches tokens, locales or shared primitives.
- UI uses only the tokens and primitives of `D/`, and `D/guard.test.ts` must pass. Read `docs/design/DESIGN_SYSTEM.md` before touching UI. The group colour is only for identity, state, the key figure and the one primary action. ★ and the oshi heart keep their semantic colours.
- Every user-facing string is a key in all five locales (parity test). Logs carry ids, codes, counts and durations only; never text, names or paths. All file I/O uses `encoding="utf-8"` and `pathlib.Path`.
- Tests and fixtures use invented text and names only: no real message, member name or nickname.
- WSL filesystem safety (MANDATORY): never run `find /` or any recursive search / scan starting at `/`
  or anywhere under `/mnt/c` (or any `/mnt/<drive>`) — this covers `find`, `bfs`, `grep -r`, `rg`, `fd`,
  `du`, `ls -R`, `tree` and `**` globs. Locate Python packages with `uv pip show -f <pkg>` or
  `uv run python -c "import pkg, os; print(os.path.dirname(pkg.__file__))"` or the project `.venv`.
  Limit any `find` to the project directory or `~` with `-xdev`, wrapped in `timeout`. Read single known
  files on `/mnt/c` by exact path only.

Working rules for this wave:

- **Where.** Work in the worktree `/home/xtorker/repos/Project-Saka/SakaDesk-recap2`, branch `feat/recap-posters`. The R7 base is the head recorded in Task 1 Step 1, after Plans A and B; write it to `.superpowers/sdd/progress.md`. Start every shell command with `cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2`. Nothing is pushed: no task pushes, opens a PR or releases. Never use `git stash`.
- **Order.** This plan runs after the poster wave: Plan A (personal poster) and Plan B (poster styles, `docs/superpowers/plans/2026-12-18-recap-3b-poster-styles.md`) must be fully executed first. Task 1 Step 1 checks this.
- **Commands.**
  - Frontend, from `frontend/`: `npx vitest run <paths>` while working, then `npx tsc --noEmit`, `npm run lint`, `npx vitest run` and `npm run build`. Return to the worktree root afterwards.
  - Backend: no task changes backend code. The final verification task still runs `uv run pytest -q -p no:cacheprovider` once.
- **Commits.** One commit per task unless the task says otherwise. Commit from the root with `uv run git commit -F - <<'EOF' … EOF`. The commit blocks below stop before the attribution trailer. After a blank line, add the trailer your own session's instructions give; this branch's history uses `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- **No rule module.** This wave opens no file in `RULE_MODULES` (`T/test_memories_recap_rules_version.py`) and no recap payload builder. A task that finds it must, stops and reports.
- **Design guard.** New and changed files have zero hits in `D/guard.test.ts`:
  - no hex / `rgb()` / `hsl()` outside token files;
  - no arbitrary `text-[…]`, `rounded-[…]`, `shadow-[…]`, `p-[…]`, `m-[…]` or `gap-[…]`;
  - no named palette classes and no `z-40` / `z-50`;
  - no Tailwind default font size (`text-sm`, `text-4xl` …): the Memories sizes are the new `text-memories-*` utilities.
  - Arbitrary width and height values are allowed. An inline `style` may carry geometry, never a colour.
- **Forced colours.** Every High Contrast rule lives in the single `@media (forced-colors: active)` block of `frontend/src/index.css`, uses system colours only and is listed in `D/forcedColors.test.ts`. The count of `forced-color-adjust: none` stays 2.
- **Strings** go to the five locale files (`L/{en,ja,zh-TW,zh-CN,yue}.json`) and to the key list of their test in the same commit. The new keys live under `memories.paper.*`; their test is the new `frontend/src/i18n/memoriesPaper.test.ts`. zh-TW is the reference.
  - Japanese never calls the member 彼女 and uses です / ます in sentences.
  - Cantonese is written Cantonese.
  - No exclamation marks.
  - Her names and words are `lang="ja"` and never translated.
  - The full table is in "Copy" below.
- **Invented data only.** Tests, fixtures and examples use the invented names `空野 ひかり`, `海辺 しずく`, `月丘 みのり`, `雲井 つばさ`, `森川 つむぎ` and the nickname `ゆき`, with invented text. Some older fixtures (`H/__fixtures__.ts`, `memoir/__fixtures__.ts`, `__fixtures__/memories.ts`) hold a real name. Existing tests may keep calling those fixtures, but never copy a name or text out of them into new code, new tests or docs. New tests pass `name: '空野 ひかり'` and similar as overrides.
- **Zero drift.** The spec, `DESIGN_SYSTEM.md`, module docstrings and code comments change in the same commit as what they describe.
- **Re-read first.** The poster wave edits several files this plan edits too: the locales, `R/RecapEntry.tsx`, `CHANGELOG.md`, `DESIGN_SYSTEM.md` and the design page. This plan names symbols, never line numbers. Re-read every file before editing it. If a symbol named here is gone, stop and report `NEEDS_CONTEXT` with the `grep` that shows it.
- **Editing.** Edit files with your Edit / Write tools, or with `uv run python` for a script. Never use bare `python3`, `python`, `pytest` or `pip`.

**Sources:**
- Spec: `docs/superpowers/specs/2026-12-18-memories-paper-uplift-design.md` (all of it).
- Decisions: `.superpowers/sdd/r7-decisions.md` (binding).
- Mock-ups: `.superpowers/sdd/r7-mock/home.html` and `pages.html` (zh-TW reference copy and proportions).
- Poster wave seams: `.superpowers/sdd/r6-decisions.md` §2–§5, `docs/superpowers/specs/2026-12-18-recap-posters-personal-design.md` §4–§6, Plan A's notes file when it exists.
- Plan notes for this plan: `.superpowers/sdd/r7-plan-notes.md` (where the code differs from the spec, open questions, assumptions about Plans A and B).
- House rules: `docs/DOC_FORMATS.md`, `docs/design/DESIGN_SYSTEM.md`, the worktree's `CLAUDE.md`.

Path shorthands:

| Shorthand | Path |
|---|---|
| `R/` | `frontend/src/features/memories/recap/` |
| `D/` | `frontend/src/design/` |
| `M/` | `backend/services/memories/` |
| `T/` | `backend/tests/` |
| `H/` | `frontend/src/features/memories/home/` |
| `L/` | `frontend/src/i18n/locales/` |
| `S/` | `frontend/src/features/memories/shared/` (new in this plan) |
| `F/` | `frontend/src/features/memories/` (new in this plan) |

## State the plan was drafted against

- `feat/recap-posters` at `f9bc1213` (2026-12-18). The only untracked file was `docs/superpowers/plans/2026-12-18-recap-3b-poster-styles.md`.
- Plan A (`docs/superpowers/plans/2026-12-18-recap-3a-personal-poster.md`, notes `.superpowers/sdd/r6-plan-a-notes.md`) is written. The hero reads its exports by their real names: `fetchPersonal` (a `PollResult<RecapPersonal>`), `personalTitle(t, serviceId, people, single)` (`Part[][]`), `PersonalSurface` and `RECAP_PERSONAL_SURFACES`. Plan A opens the poster from local state in `RecapEntry` (`personalOpen`); Task 2 adds the home's direct way in.
- Facts this plan relies on:
  - `S/PageHeader.tsx` (`{title, onBack, right?}`) is used by eight pages: album, favorites, radio, On This Day, Day, memoir, calendar and gacha.
  - `S/MemberPane.tsx` puts the trailing detail on its own line under the name (decision N2).
  - `F/MemoriesHome.tsx`'s grid is `grid-cols-2 md:grid-cols-3`, so it shows three columns at the 960 px minimum window.
  - `M/cards.py` `_anniversary_cards` gives an unearned `anniv.*` card `progress = (day_no, target)` in days.
  - `M/album.py` `album_months` is cached, and `warm_album` pre-warms the `kind="all"` scope after a sync.
- So: run `git log --oneline -5` first. The head must contain Plan A's and Plan B's last commits. Every task re-reads the files it edits.

### Controller amendments (applied 2026-12-18)

- Q2: "My year" opens the personal poster directly: route `{ page: 'recap', year, personal: true }`, `RecapEntry` `openPersonal`, surface `home` in `RECAP_PERSONAL_SURFACES` and the log fixture, Back returns home (Task 2 Steps 1 and 5). The adapter fallback is gone.
- B1: `usePersonalOffer` uses Plan A's real `fetchPersonal` (`PollResult`) and `personalTitle` (`Part[][]`). The hero draws only the title's last row; the people line is `recapPeople` or the single name in `lang="ja"`. Every non-offered outcome is logged, and `go` is read through a ref (S13).
- B2: the new utilities are registered in `TW_MERGE_CLASS_GROUPS`, with a `cn()` test (Task 1 Step 4).
- B3: the calendar's quiet line gets its count from `MonthGrid` (`onPhotoDays`) and sits at the right of the month row. `today` is computed in `MonthGrid` (Task 4 Step 3).
- S1: a today row (`memories-hub-today`, On This Day 5/9 beside the countdown 4/9 at lg). The countdown shows a figure, the occasion and the date.
- S2: every entry card has a figure (`Figure` gains `tone`: accent, night, ink) and is left-aligned. Out of season, the recap card's figure is the year.
- S3: the hero is a `PaperTile`. S4 / ruling (a)8: the cork card wears the board's washi strip (`bg-memories-washi`), with no new token. S5: On This Day has a bordered, turned stamp at the top right.
- S6: the memoir photo is about 112 × 144 in a `PhotoCard`, and the figures are `sm`. "Days to go" is a quiet line (`card-days-to-go`), not a figure.
- S7: `SectionHeading` gains `id` and `captionTestId`. S8: new key `memories.paper.memoirViews` labels the text tabs. S9: `PaperGround` forwards its ref and every div prop.
- S10: memoir tests build `{ ...headerPayload(chips), name }`. S11: the home's season tests render directly; the countdown text check becomes `toHaveAccessibleName`.
- S12: `PolaroidCover.tsx`, `recapTokens.test.ts` and `GachaPage.test.tsx` are added to their tasks.
- S14: the base is the post-poster head. Task 6 expects only `backend/tests/fixtures/memories_log_codes.json` in the backend diff.
- S15: no new `RecapEntry` focus test; the existing focus tests move to `level: 1`. S16: new key `recapPeopleAll`, used for a finished year.
- Minors:
  - card order as in the mock (gacha last);
  - calendar month 84 px, album month 64 px;
  - On This Day words `line-clamp-2`;
  - en "photos" in `albumSubtitle`;
  - softer ja `recapPeople`, a gentler `countdownAnniversary` in five locales, yue `descCalendar`, spacing around the name;
  - the hero fallback line is `recap.entry.heading`;
  - CHANGELOG under `### Changed`;
  - test ids and captions named;
  - 960 × 640 checks for the memoir timeline, radio, On This Day and favourites;
  - fan photos `h-40 w-32`.

## File map

| File | Task | What |
|---|---|---|
| `D/tokens/memories.ts` | 1 | `memories.type`, `memories.tracking.eyebrow`, `memoriesGroupVars` (the wash) |
| `D/tokens/recap.ts` | 1 | `recap.tracking.eyebrow` reads the Memories value; `--ds-recap-warm` starts with the Memories wash |
| `D/tokens/index.ts`, `D/cssVars.ts`, `frontend/tailwind.config.js` | 1 | export, write and map the new variables |
| `D/memoriesTokens.test.ts`, `D/paperContrast.test.ts` (new) | 1 | tokens, utilities, contrast on paper and on the wash |
| `D/primitives/Figure.tsx` (+ test), `D/primitives/index.ts` | 1 | the serif figure |
| `S/PageHeader.tsx` (+ new test) | 1 | eyebrow, round Back, 40 px `h1`, subtitle, right slot, children, `tone` |
| `S/PaperGround.tsx`, `S/SectionHeading.tsx`, `S/MonthHeading.tsx`, `S/PaperTile.tsx`, `S/PhotoCard.tsx`, `S/TextTabs.tsx` (+ one test file `S/paper.test.tsx`) | 1 | shared pieces |
| `S/MemberPane.tsx` (+ test) | 1 | `variant="rail"` |
| `frontend/src/core/calendar/MonthNav.tsx` | 1 | `MonthTitleButton` `children` |
| `frontend/src/index.css`, `D/forcedColors.test.ts` | 1 | `[data-memories-wash]` hidden in High Contrast |
| `S/PaperPreview.tsx`, `D/DesignPage.tsx` (+ test) | 1 | design page section |
| 8 page files using `PageHeader` | 1 | pass `service` (one prop each) |
| `frontend/src/i18n/memoriesPaper.test.ts` (new), `L/*.json` | 1–4 | `memories.paper.*` |
| `F/MemoriesHome.tsx`, `H/RecapHero.tsx`, `H/useRecapFan.ts`, `H/usePersonalOffer.ts`, `H/OnThisDayCard.tsx`, `H/CountdownCard.tsx`, `H/HubEntryCard.tsx`, `H/hubCards.ts`, `H/HubSlots.tsx`, `H/RecapHubCard.tsx` | 2 | home |
| `F/MemoriesFeature.tsx`, `R/RecapEntry.tsx`, `F/memoriesLog.ts`, `backend/tests/fixtures/memories_log_codes.json` | 2 | "My year" opens the personal poster directly (surface `home`) |
| `frontend/src/utils/classnames.ts` (+ test), `D/recapTokens.test.ts` | 1 | merge groups for the new utilities; the warm-ground pin |
| `F/memoir/MemoirPage.tsx`, `MemoirHeader.tsx`, `Binder.tsx`, `CardTile.tsx`, `binderModel.ts` | 3 | memoir |
| `F/calendar/CalendarAlbumPage.tsx`, `DayCell.tsx`; `F/album/AlbumPage.tsx`, `MonthSection.tsx`, `PolaroidCover.tsx` | 4 | calendar, album |
| `F/favorites/FavoritesPage.tsx`, `F/radio/RadioPage.tsx`, `F/onThisDay/OnThisDayPage.tsx`, `F/calendar/DayPage.tsx`, `F/gacha/GachaPage.tsx`, `R/RecapEntry.tsx` | 5 | other pages |
| `docs/design/DESIGN_SYSTEM.md`, `CHANGELOG.md`, the spec | 1, 5 | docs |

## Copy

zh-TW is the reference. "·" in en and "・" elsewhere are part of the value. `_other` rows are en only (en plural), as the house rule requires.

**New keys (all under `memories.paper.`):**

| Key | en | ja | zh-TW | zh-CN | yue |
|---|---|---|---|---|---|
| `eyebrow` | `{{group}} · MEMORIES` | `{{group}} ・ MEMORIES` | `{{group}} ・ MEMORIES` | `{{group}} ・ MEMORIES` | `{{group}} ・ MEMORIES` |
| `dot` | `·` | `・` | `・` | `・` | `・` |
| `railProgress` | `{{earned, number}} / {{total, number}}` | same | same | same | same |
| `monthHeading` | `{{monthName}} {{year}}` | `{{month}}月 {{year}}` | `{{month}} 月 {{year}}` | `{{month}} 月 {{year}}` | `{{month}} 月 {{year}}` |
| `recapEyebrow` | `Year recap · until January 31` | `一年の振り返り ・ 1月31日まで` | `年度回顧 ・ 到 1 月 31 日` | `年度回顾 ・ 到 1 月 31 日` | `年度回顧 ・ 到 1 月 31 號` |
| `recapPeople` / `_other` | `with {{count, number}} person · so far` / `with {{count, number}} people · so far` | `{{count, number}} 人と ・ いまのところ` | `和 {{count, number}} 個人 ・ 到目前為止` | `和 {{count, number}} 个人 ・ 到目前为止` | `同 {{count, number}} 個人 ・ 到而家為止` |
| `recapPeopleAll` / `_other` | `with {{count, number}} person` / `with {{count, number}} people` | `{{count, number}} 人と` | `和 {{count, number}} 個人` | `和 {{count, number}} 个人` | `同 {{count, number}} 個人` |
| `recapStart` | `Start the recap` | `振り返りをはじめる` | `開始回顧` | `开始回顾` | `開始回顧` |
| `myYear` | `My year` | `わたしの一年` | `我的年表` | `我的年表` | `我嘅年表` |
| `stampYearsAgo` / `_other` | `{{count, number}} year ago` / `{{count, number}} years ago` | `{{count, number}} 年前` | `{{count, number}} 年前` | `{{count, number}} 年前` | `{{count, number}} 年前` |
| `openDay` | `Open this day` | `この日をひらく` | `打開這一天` | `打开这一天` | `打開呢一日` |
| `countdownDays` / `_other` | `{{count, number}} day` / `{{count, number}} days` | `{{count, number}} 日` | `{{count, number}} 天` | `{{count, number}} 天` | `{{count, number}} 日` |
| `countdownBirthday` | `{{name}}'s birthday` | `{{name}}のお誕生日` | `{{name}} 的生日` | `{{name}} 的生日` | `{{name}} 嘅生日` |
| `countdownAnniversary` | `Your anniversary with {{name}}` | `{{name}}との記念日` | `和 {{name}} 的紀念日` | `和 {{name}} 的纪念日` | `同 {{name}} 嘅紀念日` |
| `descAlbum` | `Leaf through their photos month by month` | `月ごとに写真をめくれます` | `按月份翻看她們的照片` | `按月份翻看她们的照片` | `按月份睇佢哋嘅相` |
| `descMemoir` | `A binder and a timeline for each person` | `ひとりずつの生写真帳とタイムライン` | `每個人一本卡冊與時光軸` | `每个人一本卡册与时光轴` | `每個人一本卡冊同時光軸` |
| `descFavorites` | `Your keepsakes, pinned to the cork board` | `コルクボードに留めた宝物` | `釘在軟木板上的收藏` | `钉在软木板上的收藏` | `釘喺水松板上面嘅收藏` |
| `descRadio` | `A late-night station, with a sleep timer` | `深夜の放送局、おやすみタイマーつき` | `深夜放送局，附睡眠定時` | `深夜放送局，附睡眠定时` | `深夜電台，有瞓覺定時` |
| `descCalendar` | `Open any day` | `どの日でもひらけます` | `打開任何一天` | `打开任何一天` | `邊一日都打得開` |
| `descGacha` | `Draw three memories a day` | `毎日三枚、思い出を引けます` | `每天抽三張回憶` | `每天抽三张回忆` | `每日抽三張回憶` |
| `albumSubtitle` / `_other` | `{{count, number}} photo · leaf through them month by month` / `{{count, number}} photos · leaf through them month by month` | `{{count, number}} 枚 ・ 月ごとにめくれます` | `{{count, number}} 張 ・ 按月份翻看她們的照片` | `{{count, number}} 张 ・ 按月份翻看她们的照片` | `{{count, number}} 張 ・ 按月份睇佢哋嘅相` |
| `memoirViews` | `Binder and timeline` | `生写真帳とタイムライン` | `卡冊與時光軸` | `卡册与时光轴` | `卡冊同時光軸` |
| `memoirSubtitle` / `_other` | `{{count, number}} person · a binder and a timeline for each` / `{{count, number}} people · a binder and a timeline for each` | `{{count, number}} 人 ・ ひとりずつの生写真帳とタイムライン` | `{{count, number}} 位 ・ 每個人一本卡冊與時光軸` | `{{count, number}} 位 ・ 每个人一本卡册与时光轴` | `{{count, number}} 位 ・ 每個人一本卡冊同時光軸` |
| `togetherDays` / `_other` | `together for {{count, number}} day` / `together for {{count, number}} days` | `一緒に歩いて {{count, number}} 日` | `一起走了 {{count, number}} 天` | `一起走了 {{count, number}} 天` | `一齊行咗 {{count, number}} 日` |
| `daysToGo` / `_other` | `{{count, number}} day to go` / `{{count, number}} days to go` | `あと {{count, number}} 日` | `還有 {{count, number}} 天` | `还有 {{count, number}} 天` | `仲有 {{count, number}} 日` |
| `calendarLine` / `_other` | `{{count, number}} day with photos this month` / `{{count, number}} days with photos this month` | `今月は {{count, number}} 日、写真が残っています` | `這個月有 {{count, number}} 天留下了照片` | `这个月有 {{count, number}} 天留下了照片` | `呢個月有 {{count, number}} 日留低咗相` |
| `calendarToday` | `today {{date}}` | `今日 {{date}}` | `今天 {{date}}` | `今天 {{date}}` | `今日 {{date}}` |

**Design page key (new):** `designPage.memoriesPaper`: en `Memories paper`, ja `思い出の紙面`, zh-TW `回憶紙面`, zh-CN `回忆纸面`, yue `回憶紙面`.

**Removed:** `memories.memoir.chipDays` in all five locales (en `Day {{days, number}} of membership`, ja `購読 {{days, number}} 日`, zh-TW `訂閱 {{days, number}} 天`, zh-CN `订阅 {{days, number}} 天`, yue `訂閱 {{days, number}} 日`). It is replaced by `memories.paper.togetherDays`, which uses the same number (`chips.subscription_days`). Its entries in `MEMORIES_CORE_KEYS` and the ja reference line in `frontend/src/i18n/memoriesCore.test.ts` go in the same commit (Task 3).

**Changed:** none. Every other string reuses an existing key:
- `memories.home.countAlbum`: the album month count and the album card's figure (en "photos", the same word as `albumSubtitle`).
- `memories.memoir.progress`: the memoir hero's binder figure.
- `memories.memoir.chipNames` and the voice keys: the memoir facts line.
- `memories.day24.tab`: the facts line link.
- `recap.entry.heading` (the slope line): the hero line when no personal title is offered.
- `recap.entry.year` / `recap.entry.partial`: the out-of-season recap card's figure phrase.
- `memories.home.birthdayIn` / `anniversaryIn`: the countdown's accessible name (the anniversary sentence keeps its 購読 / 會員 wording; only the drawn line is softened).
- `memories.home.countFavorites`, `countMembers`, `countVoices`, `countDays`: the entry cards' figure phrases.
- `memories.home.comingSoon`: the parked gacha.
- `memories.radio.onAir`: the night card's tag.

---

## Task 1: Tokens, PageHeader and the shared paper pieces

**Files:**
- Modify: `D/tokens/memories.ts`, `D/tokens/recap.ts`, `D/tokens/index.ts`, `D/cssVars.ts`, `frontend/tailwind.config.js`
- Modify: `frontend/src/utils/classnames.ts` (`TW_MERGE_CLASS_GROUPS`), `frontend/src/utils/classnames.test.ts`, `D/recapTokens.test.ts` (the `--ds-recap-warm` pin)
- Modify: `D/memoriesTokens.test.ts`; Create: `D/paperContrast.test.ts`
- Create: `D/primitives/Figure.tsx`, `D/primitives/Figure.test.tsx`; Modify: `D/primitives/index.ts`
- Modify: `S/PageHeader.tsx`; Create: `S/PageHeader.test.tsx`
- Create: `S/PaperGround.tsx`, `S/SectionHeading.tsx`, `S/MonthHeading.tsx`, `S/PaperTile.tsx`, `S/PhotoCard.tsx`, `S/TextTabs.tsx`, `S/paper.test.tsx`
- Modify: `S/MemberPane.tsx`, `S/MemberPane.test.tsx`
- Modify: `frontend/src/core/calendar/MonthNav.tsx`
- Modify: `frontend/src/index.css`, `D/forcedColors.test.ts`
- Create: `S/PaperPreview.tsx`; Modify: `D/DesignPage.tsx`, `D/DesignPage.test.tsx`, `frontend/src/i18n/designSystem.test.ts`
- Create: `frontend/src/i18n/memoriesPaper.test.ts`; Modify: `L/*.json` (`memories.paper.eyebrow`, `dot`, `railProgress`, `monthHeading`, `designPage.memoriesPaper`)
- Modify (one prop each): `F/album/AlbumPage.tsx`, `F/favorites/FavoritesPage.tsx`, `F/radio/RadioPage.tsx`, `F/onThisDay/OnThisDayPage.tsx`, `F/calendar/DayPage.tsx`, `F/memoir/MemoirPage.tsx`, `F/calendar/CalendarAlbumPage.tsx`, `F/gacha/GachaPage.tsx`
- Modify: `docs/design/DESIGN_SYSTEM.md` ("Memories keepsake surfaces": a new "Memories paper" subsection; "Recap stage": the eyebrow tracking source; "High Contrast": the wash rule)

**Interfaces:**
- Consumes:
  - `getServiceDisplayName(service: string): string` (`frontend/src/data/services.ts`)
  - `groupTokens`, `groupAccent`, `color` (`D/tokens`)
  - `contrastRatio` (`D/contrast.ts`)
  - `IconButton` (`D/primitives`)
  - `dateTimeFormat` (`frontend/src/utils/intlCache.ts`)
  - `cn` (`frontend/src/utils/classnames`)
- Produces:
  - `memories.type: Record<'pageTitle' | 'homeTitle' | 'figureXl' | 'figureLg' | 'figureMd' | 'figureSm' | 'eyebrow', { size: string; leading: string }>`
  - `memories.tracking: { eyebrow: string }`
  - `memoriesGroupVars(): Record<string, string>` (writes `--ds-mem-wash`)
  - Tailwind utilities:
    - `text-memories-page-title`, `text-memories-home-title`, `text-memories-figure-xl|lg|md|sm`, `text-memories-eyebrow`
    - `tracking-memories-eyebrow`
    - `bg-memories-wash`
  - `Figure: React.FC<{ value: number; phrase: string; size: 'xl' | 'lg' | 'md' | 'sm'; grouping?: boolean; tone?: 'accent' | 'night' | 'ink'; className?: string }>`
  - `PageHeader: React.FC<{ service: string; title: React.ReactNode; onBack?: () => void; subtitle?: React.ReactNode; right?: React.ReactNode; tone?: 'paper' | 'night'; children?: React.ReactNode }>` (Task 2 adds `titleSize?: 'page' | 'home'`)
  - `PaperGround`: `React.forwardRef<HTMLDivElement, { tone?: 'paper' | 'night' } & React.HTMLAttributes<HTMLDivElement> & { 'data-testid'?: string; 'data-service'?: string }>` (takes `ref`, `onKeyDown` and every other div prop of the roots it replaces)
  - `SectionHeading: React.FC<{ title: React.ReactNode; caption?: React.ReactNode; level?: 2 | 3; lang?: string; id?: string; captionTestId?: string }>`
  - `MonthHeading: React.FC<{ month: string; count?: number | null; size?: 'lg' | 'md'; as?: 'h2' | 'span' }>`, and `monthHeadingPhrase(t, month: string, language: string): string`
  - `PaperTile: React.FC<{ locked?: boolean; className?: string; children: React.ReactNode } & React.HTMLAttributes<HTMLDivElement>>`
  - `PhotoCard: React.FC<{ index?: number; className?: string; children: React.ReactNode }>`, `PHOTO_TILTS: readonly string[]`
  - `TextTabs: React.FC<{ label: string; tabs: readonly { id: string; label: string }[]; selected: string | null; onSelect: (id: string) => void }>`
  - `MemberPane` gains a `variant?: 'stack' | 'rail'` prop (default `'stack'`)
  - `MonthTitleButton` gains a `children?: React.ReactNode` prop

### Steps

- [ ] **Step 1: Check the poster wave landed.**

```bash
cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2 && git log --oneline -12 && git status --short
ls frontend/src/features/memories/recap/personal/ frontend/src/features/memories/recap/poster/
```

Expected: Plan A's commits are in the log (its last commit subject names the personal poster), and `R/personal/` holds `api.ts`, `personalCopy.ts` and `PersonalPosterPage.tsx`. If `R/personal/` is missing, stop and report `NEEDS_CONTEXT`. Record the head (`git rev-parse --short HEAD`) as the R7 base in `.superpowers/sdd/progress.md`; Task 6 diffs against it.

- [ ] **Step 2: Write the failing token tests.** Append to `D/memoriesTokens.test.ts`, inside the `memories keepsake tokens` describe:

```ts
    it('sizes the paper type: a 40 px page title, a 54 px home title and four figures', () => {
        expect(memories.type.pageTitle.size).toBe('40px');
        expect(memories.type.homeTitle.size).toBe('54px');
        expect([memories.type.figureXl, memories.type.figureLg, memories.type.figureMd, memories.type.figureSm].map((s) => s.size))
            .toEqual(['112px', '84px', '64px', '40px']);
        expect(memories.type.eyebrow.size).toBe('12px');
        const v = staticTokenVars();
        for (const [step, t] of Object.entries(memories.type)) {
            const name = step.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
            expect(v[`--ds-mem-font-${name}-size`]).toBe(t.size);
            expect(v[`--ds-mem-font-${name}-leading`]).toBe(t.leading);
        }
    });

    it('letter-spaces the eyebrow once, and the recap reads the same value', () => {
        expect(memories.tracking.eyebrow).toBe('0.32em');
        expect(recap.tracking.eyebrow).toBe(memories.tracking.eyebrow);
        expect(staticTokenVars()['--ds-mem-tracking-eyebrow']).toBe('0.32em');
    });

    it('builds the wash from the group tint at the upper right, and the recap warm ground starts with it', () => {
        const wash = memoriesGroupVars()['--ds-mem-wash'];
        expect(wash).toBe('radial-gradient(900px 600px at 100% 0%, var(--ds-recap-tint), transparent 60%)');
        const g = groupTokenVars('hinatazaka');
        expect(g['--ds-mem-wash']).toBe(wash);
        expect(g['--ds-recap-warm'].startsWith('var(--ds-mem-wash), ')).toBe(true);
    });
```

Update that file's imports to `import { aurora, color, memories, memoriesGroupVars, recap } from './tokens';` and `import { groupTokenVars, staticTokenVars } from './cssVars';`. Append to its `it.each` table in `memories keepsake utilities`:

```ts
        ['backgroundImage', 'memories-wash', '--ds-mem-wash'],
```

Add a second `describe` for the font sizes and tracking (the `section` helper stops at the first `}`, so these use `toContain` on the whole config):

```ts
describe('memories paper type utilities (tailwind.config.js)', () => {
    const config = readFileSync(resolve(__dirname, '../../tailwind.config.js'), 'utf-8');
    it.each([
        ['memories-page-title', 'page-title'], ['memories-home-title', 'home-title'],
        ['memories-figure-xl', 'figure-xl'], ['memories-figure-lg', 'figure-lg'],
        ['memories-figure-md', 'figure-md'], ['memories-figure-sm', 'figure-sm'],
        ['memories-eyebrow', 'eyebrow'],
    ])('fontSize has %s', (key, name) => {
        expect(config).toContain(`'${key}': ['var(--ds-mem-font-${name}-size)', { lineHeight: 'var(--ds-mem-font-${name}-leading)' }]`);
    });
    it('letterSpacing has memories-eyebrow', () => {
        expect(config).toContain(`'memories-eyebrow': 'var(--ds-mem-tracking-eyebrow)'`);
    });
});
```

Create `D/paperContrast.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { contrastRatio } from './contrast';
import { color, groupAccent, groupTokens, memories, GROUP_IDS } from './tokens';

// DESIGN_SYSTEM "Memories paper": AA on the paper and on the wash's strongest point (the group's
// step-100 tint at the upper right corner).
describe('memories paper contrast', () => {
    it.each(['primary', 'secondary', 'muted'] as const)('text-%s on paper is at least 4.5:1', (role) => {
        expect(contrastRatio(color.text[role], memories.paper)!).toBeGreaterThanOrEqual(4.5);
    });

    it.each(GROUP_IDS)('%s: text-secondary on the full wash tint is at least 4.5:1', (id) => {
        expect(contrastRatio(color.text.secondary, groupTokens[id].scale[100])!).toBeGreaterThanOrEqual(4.5);
    });

    it.each(GROUP_IDS)('%s: the accent-strong eyebrow on paper is at least 4.5:1', (id) => {
        expect(contrastRatio(groupAccent(id).strong, memories.paper)!).toBeGreaterThanOrEqual(4.5);
    });

    it.each(GROUP_IDS)('%s: an accent-strong figure (large text) on the full wash tint is at least 3:1', (id) => {
        expect(contrastRatio(groupAccent(id).strong, groupTokens[id].scale[100])!).toBeGreaterThanOrEqual(3);
    });
});
```

Notes for the implementer: `text-muted` measures about 4.1:1 on the full tint, so it is never used over the wash's upper right corner. Hinatazaka's `accent-strong` measures 4.10:1 on its tint, so small accent text (the eyebrow) stays at the left edge, where the wash is transparent. The doc subsection written in Step 16 says both.

- [ ] **Step 3: Run them and see them fail.**

```bash
cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2/frontend && npx vitest run src/design/memoriesTokens.test.ts src/design/paperContrast.test.ts; cd ..
```

Expected: FAIL. `memories.type` and `memoriesGroupVars` are undefined, and the config lacks the keys. The contrast tests pass already: they pin today's values.

- [ ] **Step 4: Add the tokens.** In `D/tokens/memories.ts`, add to the `memories` object, after `note`:

```ts
    /**
     * The paper pages' type (DESIGN_SYSTEM "Memories paper"): fixed px like the app's own ladder
     * (the interface zoom scales them). `pageTitle` is every page's one `h1`, `homeTitle` the home's;
     * the four figures are the serif numerals of `Figure` (xl the recap hero's year, lg the
     * calendar's month, md the album's month headings and the countdown, sm a card's count, the
     * memoir's together and binder figures);
     * `eyebrow` the letter-spaced "{group} ・ MEMORIES" line.
     */
    type: {
        pageTitle: { size: '40px', leading: '1.1' },
        homeTitle: { size: '54px', leading: '1.05' },
        figureXl: { size: '112px', leading: '0.9' },
        figureLg: { size: '84px', leading: '0.9' },
        figureMd: { size: '64px', leading: '0.95' },
        figureSm: { size: '40px', leading: '1' },
        eyebrow: { size: '12px', leading: '1.4' },
    },
    /** The eyebrow's letter spacing; the recap stage's eyebrow reads the same value. */
    tracking: { eyebrow: '0.32em' },
```

Below the object, add:

```ts
/**
 * Group-scoped Memories variables (written with the group vars, `groupTokenVars`): the paper
 * pages' wash, the group's step-100 tint at the upper right fading to the paper. It reads
 * `--ds-recap-tint`, which `recapGroupVars` writes from the same scale. High Contrast hides the
 * wash element (`[data-memories-wash]`).
 */
export function memoriesGroupVars(): Record<string, string> {
    return { '--ds-mem-wash': 'radial-gradient(900px 600px at 100% 0%, var(--ds-recap-tint), transparent 60%)' };
}
```

In `D/tokens/recap.ts`:
- Import `memories` from `./memories`.
- Change `tracking.eyebrow: '0.32em'` to `eyebrow: memories.tracking.eyebrow`, with a comment saying the Memories eyebrow owns the value.
- In `recapGroupVars`, change `'--ds-recap-warm'` to:

```ts
        '--ds-recap-warm': 'var(--ds-mem-wash), '
            + `radial-gradient(700px 500px at 0% 100%, ${recap.peach}, transparent 60%), ${flat(PAPER)}`,
```

First check that `memories.ts` does not import `recap.ts`, so there is no import cycle: `grep -n "from './recap'" frontend/src/design/tokens/memories.ts` must print nothing.

In `D/tokens/index.ts`, change the memories export line to `export { memories, memoriesGroupVars } from './memories';`.

In `D/cssVars.ts`:
- Import `memoriesGroupVars`.
- In `staticTokenVars`, after the `--ds-mem-note` line, add:

```ts
    for (const [step, t] of Object.entries(memories.type)) {
        vars[`--ds-mem-font-${kebab(step)}-size`] = t.size;
        vars[`--ds-mem-font-${kebab(step)}-leading`] = t.leading;
    }
    vars['--ds-mem-tracking-eyebrow'] = memories.tracking.eyebrow;
```

- In `groupTokenVars`, after `...recapGroupVars(groupTokens[groupId].scale),`, add `...memoriesGroupVars(),`.
- Check whether the brand scope (`brandScopeStyle` or the default path) also writes `recapGroupVars`; if it does, add `memoriesGroupVars()` beside it the same way: `grep -n "recapGroupVars" frontend/src/design/*.ts`.

In `frontend/tailwind.config.js`, add the following entries:
- in `fontSize`, after `display`:

```js
                // Memories paper pages (tokens/memories.ts `type`): fixed px, the interface zoom scales them.
                'memories-page-title': ['var(--ds-mem-font-page-title-size)', { lineHeight: 'var(--ds-mem-font-page-title-leading)' }],
                'memories-home-title': ['var(--ds-mem-font-home-title-size)', { lineHeight: 'var(--ds-mem-font-home-title-leading)' }],
                'memories-figure-xl': ['var(--ds-mem-font-figure-xl-size)', { lineHeight: 'var(--ds-mem-font-figure-xl-leading)' }],
                'memories-figure-lg': ['var(--ds-mem-font-figure-lg-size)', { lineHeight: 'var(--ds-mem-font-figure-lg-leading)' }],
                'memories-figure-md': ['var(--ds-mem-font-figure-md-size)', { lineHeight: 'var(--ds-mem-font-figure-md-leading)' }],
                'memories-figure-sm': ['var(--ds-mem-font-figure-sm-size)', { lineHeight: 'var(--ds-mem-font-figure-sm-leading)' }],
                'memories-eyebrow': ['var(--ds-mem-font-eyebrow-size)', { lineHeight: 'var(--ds-mem-font-eyebrow-leading)' }],
```

- in `letterSpacing`: `'memories-eyebrow': 'var(--ds-mem-tracking-eyebrow)',`
- in `backgroundImage`, after `'memories-cork'`: `'memories-wash': 'var(--ds-mem-wash)',`

In `frontend/src/utils/classnames.ts` `TW_MERGE_CLASS_GROUPS` (without this, `cn()` treats a token text size and a token text colour as the same group and drops one):
- append `'memories-page-title', 'memories-home-title', 'memories-figure-xl', 'memories-figure-lg', 'memories-figure-md', 'memories-figure-sm', 'memories-eyebrow'` to `'font-size'`;
- append `'memories-wash'` to `'bg-image'`;
- append `'memories-eyebrow'` to `tracking`.

Add one case to `frontend/src/utils/classnames.test.ts`:

```ts
    it('keeps a token colour beside a Memories paper size', () => {
        expect(cn('text-accent-strong', 'text-memories-figure-lg')).toBe('text-accent-strong text-memories-figure-lg');
        expect(cn('text-memories-page-title', 'text-primary')).toBe('text-memories-page-title text-primary');
    });
```

- [ ] **Step 5: Run the token tests and the token-coverage tests.**

```bash
cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2/frontend && npx vitest run src/design/memoriesTokens.test.ts src/design/paperContrast.test.ts src/design/tailwindTokens.test.ts src/design/recapTokens.test.ts src/design/tokens.test.ts src/utils/classnames.registry.test.ts src/utils/classnames.test.ts; cd ..
```

Expected: PASS once `D/recapTokens.test.ts` is updated: it pins the old `--ds-recap-warm` string (search `--ds-recap-warm` in it). Change that expectation to the new string, which starts with `var(--ds-mem-wash), `. `tailwindTokens.test.ts` checks that every `var(--ds-…)` in the config is written, and `classnames.registry.test.ts` checks the merge groups against the config.

- [ ] **Step 6: Write the failing `Figure` test.** Create `D/primitives/Figure.test.tsx`:

```tsx
import { describe, it, expect, beforeAll } from 'vitest';
import { render, screen } from '@testing-library/react';
import i18n from '../../i18n';
import { Figure } from './Figure';

beforeAll(async () => { await i18n.changeLanguage('zh-TW'); });

describe('Figure', () => {
    it('draws the number large in the accent and the rest of the phrase small, read as one phrase', () => {
        render(<Figure value={1707} phrase="她叫了你 1,707 次" size="lg" />);
        const figure = screen.getByTestId('figure');
        expect(figure).toHaveTextContent('她叫了你 1,707 次');
        const visual = figure.querySelector('[aria-hidden="true"]')!;
        const numeral = visual.querySelector('[data-figure-numeral]')!;
        expect(numeral).toHaveTextContent('1,707');
        expect(numeral).toHaveClass('font-display', 'text-memories-figure-lg', 'text-accent-strong');
        expect(visual.textContent).toBe('她叫了你 1,707 次');
        // Screen readers get the phrase once.
        expect(figure.querySelector('.sr-only')).toHaveTextContent('她叫了你 1,707 次');
    });

    it('never matches the number inside a longer one', () => {
        render(<Figure value={2} phrase="February 2026" size="md" />);
        const figure = screen.getByTestId('figure');
        expect(figure.querySelector('[data-figure-numeral]')).toBeNull();
        // No split: the phrase is drawn once, visible, in the figure face.
        expect(figure).toHaveTextContent('February 2026');
        expect(figure.querySelector('.sr-only')).toBeNull();
        expect(figure.firstElementChild).toHaveClass('font-display', 'text-memories-figure-md');
    });

    it('drops the grouping for a year', () => {
        render(<Figure value={2026} phrase="2026" size="xl" grouping={false} />);
        expect(screen.getByTestId('figure').querySelector('[data-figure-numeral]')).toHaveTextContent('2026');
    });

    it('takes the night ink or plain ink instead of the accent', () => {
        render(<><Figure value={539} phrase="539 則語音" size="sm" tone="night" /><Figure value={79} phrase="79 則" size="sm" tone="ink" /></>);
        const [night, ink] = screen.getAllByTestId('figure').map((f) => f.querySelector('[data-figure-numeral]')!);
        expect(night).toHaveClass('text-memories-night-ink');
        expect(night).not.toHaveClass('text-accent-strong');
        expect(ink).toHaveClass('text-primary');
    });

    it('formats with the language separators (ja: 1,204)', async () => {
        await i18n.changeLanguage('ja');
        render(<Figure value={1204} phrase="あと 1,204 日" size="sm" />);
        expect(screen.getByTestId('figure').querySelector('[data-figure-numeral]')).toHaveTextContent('1,204');
        await i18n.changeLanguage('zh-TW');
    });
});
```

- [ ] **Step 7: Run it and see it fail.**

```bash
cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2/frontend && npx vitest run src/design/primitives/Figure.test.tsx; cd ..
```

Expected: FAIL, because `./Figure` cannot be resolved.

- [ ] **Step 8: Write `Figure`.** Create `D/primitives/Figure.tsx`:

```tsx
import React from 'react';
import { useTranslation } from '../../i18n';
import { cn } from '../../utils/classnames';

export type FigureSize = 'xl' | 'lg' | 'md' | 'sm';

/** The numeral's ink: the accent (default), the radio night's ink, or plain ink on the cork. */
const TONE = { accent: 'text-accent-strong', night: 'text-memories-night-ink', ink: 'text-primary' } as const;

const NUMERAL: Record<FigureSize, string> = {
    xl: 'text-memories-figure-xl',
    lg: 'text-memories-figure-lg',
    md: 'text-memories-figure-md',
    sm: 'text-memories-figure-sm',
};

interface FigureProps {
    /** The number the phrase carries (formatted by the phrase's own `{{…, number}}`). */
    value: number;
    /** The whole localised phrase, as `t()` returns it ("一起走了 376 天"). */
    phrase: string;
    size: FigureSize;
    /** Thousands separators (default true); false for a year. */
    grouping?: boolean;
    /** The numeral's ink (default `accent`); `night` on the radio night, `ink` on the cork. */
    tone?: keyof typeof TONE;
    className?: string;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * A key number as a serif figure (DESIGN_SYSTEM "Memories paper"): the number in the accent at a
 * Memories figure size, the rest of the localised phrase small and muted beside it. The phrase is
 * read once (an sr-only copy; the drawn parts are hidden from screen readers). The number is found
 * in the phrase as the language formats it, never inside a longer number; when it is not there
 * (an English month name), the phrase is drawn once in the figure face, with no split.
 */
export const Figure: React.FC<FigureProps> = ({ value, phrase, size, grouping = true, tone = 'accent', className }) => {
    const { i18n } = useTranslation();
    const formatted = new Intl.NumberFormat(i18n.language, { useGrouping: grouping }).format(value);
    const match = new RegExp(`(?<![\\d.,])${escape(formatted)}(?![\\d.,])`).exec(phrase);
    if (!match) {
        return (
            <span data-testid="figure" className={cn('inline-flex', className)}>
                <span className={cn('font-display', TONE[tone], NUMERAL[size])}>{phrase}</span>
            </span>
        );
    }
    // Untrimmed: the phrase's own spaces stay (the drawn text equals the phrase; `whitespace-pre` keeps them).
    const before = phrase.slice(0, match.index);
    const after = phrase.slice(match.index + formatted.length);
    return (
        <span data-testid="figure" className={cn('inline-flex', className)}>
            <span className="sr-only">{phrase}</span>
            <span aria-hidden="true" className="inline-flex items-baseline whitespace-pre">
                {before && <span className="text-small text-secondary">{before}</span>}
                <span data-figure-numeral="" className={cn('font-display tabular-nums', TONE[tone], NUMERAL[size])}>{formatted}</span>
                {after && <span className="text-small text-secondary">{after}</span>}
            </span>
        </span>
    );
};
```

Export from `D/primitives/index.ts`: `export { Figure, type FigureSize } from './Figure';`.

- [ ] **Step 9: Run it and see it pass.**

```bash
cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2/frontend && npx vitest run src/design/primitives/Figure.test.tsx; cd ..
```

Expected: PASS (5 tests).

- [ ] **Step 10: Write the failing tests for `PageHeader` and the shared pieces.** Create `S/PageHeader.test.tsx`:

```tsx
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '../../../i18n';
import { PageHeader } from './PageHeader';

beforeAll(async () => { await i18n.changeLanguage('zh-TW'); });

describe('PageHeader', () => {
    it('is the page’s one h1 (focusable for route changes) under the group eyebrow, which is not a heading', () => {
        render(<PageHeader service="hinatazaka46" title="相簿" onBack={vi.fn()} />);
        const h1 = screen.getByRole('heading', { level: 1, name: '相簿' });
        expect(h1).toHaveAttribute('tabindex', '-1');
        expect(h1).toHaveClass('font-display', 'text-memories-page-title');
        expect(screen.getAllByRole('heading')).toHaveLength(1);
        const eyebrow = screen.getByTestId('memories-eyebrow');
        expect(eyebrow.tagName).toBe('P');
        expect(eyebrow).toHaveTextContent('日向坂46 ・ MEMORIES');
        expect(eyebrow).toHaveClass('tracking-memories-eyebrow', 'text-accent-strong');
    });

    it('has a round Back button that calls onBack, and none when onBack is left out', async () => {
        const onBack = vi.fn();
        const { rerender } = render(<PageHeader service="hinatazaka46" title="相簿" onBack={onBack} />);
        const back = screen.getByRole('button', { name: '返回' });
        expect(back).toHaveClass('rounded-full');
        await userEvent.click(back);
        expect(onBack).toHaveBeenCalledOnce();
        rerender(<PageHeader service="hinatazaka46" title="回憶" />);
        expect(screen.queryByRole('button', { name: '返回' })).toBeNull();
    });

    it('puts the subtitle beside the title, the right slot at the end and children under the title row', () => {
        render(
            <PageHeader service="hinatazaka46" title="月曆" subtitle="打開任何一天" right={<button type="button">全員</button>}>
                <p data-testid="extra">line</p>
            </PageHeader>,
        );
        expect(screen.getByText('打開任何一天')).toHaveClass('text-secondary');
        expect(screen.getByRole('button', { name: '全員' })).toBeInTheDocument();
        expect(screen.getByTestId('extra')).toBeInTheDocument();
    });

    it('the night tone draws on the radio night with its ink', () => {
        render(<PageHeader service="hinatazaka46" title="語音電台" tone="night" onBack={vi.fn()} />);
        expect(screen.getByTestId('memories-page-header')).toHaveClass('bg-memories-night', 'text-memories-night-ink');
        expect(screen.getByRole('heading', { level: 1 })).toHaveClass('text-memories-night-ink');
        expect(screen.getByTestId('memories-eyebrow')).toHaveClass('text-memories-night-ink');
    });
});
```

Create `S/paper.test.tsx`:

```tsx
import React from 'react';
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '../../../i18n';
import { MonthHeading } from './MonthHeading';
import { PaperGround } from './PaperGround';
import { PaperTile } from './PaperTile';
import { PHOTO_TILTS, PhotoCard } from './PhotoCard';
import { SectionHeading } from './SectionHeading';
import { TextTabs } from './TextTabs';

beforeAll(async () => { await i18n.changeLanguage('zh-TW'); });

describe('PaperGround', () => {
    it('lays the paper with an aria-hidden wash; the night tone has no wash', () => {
        const { rerender } = render(<PaperGround data-testid="page"><p>x</p></PaperGround>);
        const page = screen.getByTestId('page');
        expect(page).toHaveAttribute('data-memories-paper');
        expect(page).toHaveClass('bg-memories-paper');
        const wash = page.querySelector('[data-memories-wash]')!;
        expect(wash).toHaveAttribute('aria-hidden', 'true');
        expect(wash).toHaveClass('bg-memories-wash', 'pointer-events-none');
        rerender(<PaperGround data-testid="page" tone="night"><p>x</p></PaperGround>);
        expect(screen.getByTestId('page').querySelector('[data-memories-wash]')).toBeNull();
        expect(screen.getByTestId('page')).toHaveClass('bg-memories-night');
    });

    it('forwards its ref and div props (a page root with a key handler)', () => {
        const ref = React.createRef<HTMLDivElement>();
        const onKeyDown = vi.fn();
        render(<PaperGround ref={ref} data-testid="page" onKeyDown={onKeyDown}><p>x</p></PaperGround>);
        expect(ref.current).toBe(screen.getByTestId('page'));
        fireEvent.keyDown(screen.getByTestId('page'), { key: 'Escape' });
        expect(onKeyDown).toHaveBeenCalled();
    });
});

describe('SectionHeading', () => {
    it('is a serif heading at the given level with a small caption and a hairline rule', () => {
        render(<SectionHeading title="初めて" caption="第一次收到的" level={3} lang="ja" />);
        const h = screen.getByRole('heading', { level: 3, name: '初めて' });
        expect(h).toHaveClass('font-display');
        expect(h).toHaveAttribute('lang', 'ja');
        expect(screen.getByText('第一次收到的')).toHaveClass('text-small', 'text-secondary');
        expect(screen.getByTestId('section-rule')).toHaveClass('border-memories-paper');
    });

    it('carries the heading id and the caption test id it is given', () => {
        render(<SectionHeading title="初めて" caption="第一次收到的" level={3} id="binder-shelf-first" captionTestId="binder-shelf-subtitle" />);
        expect(screen.getByRole('heading', { level: 3 })).toHaveAttribute('id', 'binder-shelf-first');
        expect(screen.getByTestId('binder-shelf-subtitle')).toHaveTextContent('第一次收到的');
    });

    it('defaults to h2', () => {
        render(<SectionHeading title="記念日" />);
        expect(screen.getByRole('heading', { level: 2, name: '記念日' })).toBeInTheDocument();
    });
});

describe('MonthHeading', () => {
    it('is an h2 named by the month phrase, the month a figure, the count beside it (not in the name)', () => {
        render(<MonthHeading month="2026-11" count={412} />);
        const h = screen.getByRole('heading', { level: 2, name: '11 月 2026' });
        expect(h.querySelector('[data-figure-numeral]')).toHaveTextContent('11');
        expect(screen.getByTestId('month-heading-count')).toHaveTextContent('412 張');
        expect(h).not.toContainElement(screen.getByTestId('month-heading-count'));
    });

    it('draws an English month name once, in the figure face', async () => {
        await i18n.changeLanguage('en');
        render(<MonthHeading month="2026-10" />);
        expect(screen.getByRole('heading', { level: 2, name: 'October 2026' })).toBeInTheDocument();
        expect(screen.getAllByText('October 2026')).toHaveLength(1);
        expect(screen.queryByTestId('month-heading-count')).toBeNull();
        await i18n.changeLanguage('zh-TW');
    });

    it('never shows a zero count', () => {
        render(<MonthHeading month="2026-11" count={0} />);
        expect(screen.queryByTestId('month-heading-count')).toBeNull();
    });

    it('as="span" draws the same face without a heading (inside the calendar title button)', () => {
        render(<MonthHeading month="2026-11" as="span" />);
        expect(screen.queryByRole('heading')).toBeNull();
        expect(screen.getByTestId('figure')).toHaveTextContent('11 月 2026');
    });
});

describe('PaperTile and PhotoCard', () => {
    it('a tile is white with a hairline and no shadow; a locked tile is dashed and transparent', () => {
        const { rerender } = render(<PaperTile data-testid="t">x</PaperTile>);
        expect(screen.getByTestId('t')).toHaveClass('bg-card', 'border', 'border-memories-paper', 'rounded-card');
        expect(screen.getByTestId('t').className).not.toMatch(/shadow-/);
        rerender(<PaperTile data-testid="t" locked>x</PaperTile>);
        expect(screen.getByTestId('t')).toHaveClass('border-dashed', 'border-memories-silhouette', 'bg-transparent');
        expect(screen.getByTestId('t')).not.toHaveClass('bg-card');
    });

    it('a photo card has a paper border, the polaroid shadow and a fixed tilt by index', () => {
        render(<><PhotoCard index={0}>a</PhotoCard><PhotoCard index={6}>b</PhotoCard></>);
        const [a, b] = screen.getAllByTestId('photo-card');
        expect(a).toHaveClass('bg-memories-paper', 'shadow-memories-polaroid', PHOTO_TILTS[0]);
        expect(b).toHaveClass(PHOTO_TILTS[6 % PHOTO_TILTS.length]);
    });
});

describe('TextTabs', () => {
    it('is a labelled group of serif text buttons; the selected one is pressed and underlined in the accent', async () => {
        const onSelect = vi.fn();
        render(<TextTabs label="切換" tabs={[{ id: 'binder', label: '卡冊' }, { id: 'timeline', label: '時光軸' }]} selected="binder" onSelect={onSelect} />);
        expect(screen.getByRole('group', { name: '切換' })).toBeInTheDocument();
        const binder = screen.getByRole('button', { name: '卡冊' });
        expect(binder).toHaveAttribute('aria-pressed', 'true');
        expect(binder).toHaveClass('font-display', 'border-accent');
        expect(screen.getByRole('button', { name: '時光軸' })).toHaveAttribute('aria-pressed', 'false');
        await userEvent.click(screen.getByRole('button', { name: '時光軸' }));
        expect(onSelect).toHaveBeenCalledWith('timeline');
    });

    it('selected null presses none (the names and day24 views)', () => {
        render(<TextTabs label="切換" tabs={[{ id: 'binder', label: '卡冊' }]} selected={null} onSelect={vi.fn()} />);
        expect(screen.getByRole('button', { name: '卡冊' })).toHaveAttribute('aria-pressed', 'false');
    });
});
```

Append to `S/MemberPane.test.tsx`:

```tsx
    it('the rail variant puts the count at the right edge and marks the selected row with an accent bar on a white tile', () => {
        render(
            <MemberPane
                variant="rail"
                items={[
                    { key: 'a', name: '空野 ひかり', oshi: true, trailing: '35 / 43' },
                    { key: 'b', name: '海辺 しずく', trailing: '12 / 43' },
                ]}
                selectedKey="a"
                onSelect={vi.fn()}
            />,
        );
        const row = screen.getByRole('button', { name: /空野 ひかり/ });
        expect(row).toHaveAttribute('aria-current', 'true');
        expect(row).toHaveClass('bg-card');
        expect(row.querySelector('[data-rail-bar]')).toHaveClass('bg-accent');
        const trailing = within(row).getByText('35 / 43');
        expect(trailing).toHaveClass('ml-auto', 'tabular-nums');
        // The oshi heart keeps its semantic pink.
        expect(row.querySelector('.fill-semantic-oshi')).not.toBeNull();
    });
```

Add `within` to that file's Testing Library import if it is missing. The existing N2 tests stay as they are: they render the default `stack` variant.

- [ ] **Step 11: Run them and see them fail.**

```bash
cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2/frontend && npx vitest run src/features/memories/shared/PageHeader.test.tsx src/features/memories/shared/paper.test.tsx src/features/memories/shared/MemberPane.test.tsx; cd ..
```

Expected: FAIL. The modules cannot be resolved, there is no eyebrow, and MemberPane has no `variant`.

- [ ] **Step 12: Add the shared-piece strings and the key test.** Add to the five locales:
- the `memories.paper` object with `eyebrow`, `dot`, `railProgress` and `monthHeading` (values from "Copy");
- `designPage.memoriesPaper`.

Add `designPage.memoriesPaper` to `DESIGN_PAGE_KEYS` in `frontend/src/i18n/designSystem.test.ts`. Create `frontend/src/i18n/memoriesPaper.test.ts`; later tasks append to its key list:

```ts
import { describe, it, expect } from 'vitest';
import en from './locales/en.json';
import ja from './locales/ja.json';
import zhTW from './locales/zh-TW.json';
import zhCN from './locales/zh-CN.json';
import yue from './locales/yue.json';

type Tree = Record<string, unknown>;
const LOCALES: Record<string, Tree> = { en, ja, 'zh-TW': zhTW, 'zh-CN': zhCN, yue };
const lookup = (tree: Tree, key: string): unknown => key.split('.').reduce<unknown>((node, part) => (node as Tree | undefined)?.[part], tree);
const params = (s: string) => Array.from(s.matchAll(/\{\{\s*(\w+)/g), (m) => m[1]).sort();

/** The paper uplift's strings (plan "Copy"). Tasks 2–4 append their keys here. */
export const MEMORIES_PAPER_KEYS = [
    'memories.paper.eyebrow', 'memories.paper.dot', 'memories.paper.railProgress', 'memories.paper.monthHeading',
] as const;
/** Keys with an English `_other` plural. */
export const MEMORIES_PAPER_EN_PLURALS: readonly string[] = [];

describe('memories paper copy', () => {
    it.each(Object.keys(LOCALES))('%s has every key as a non-empty string', (lang) => {
        for (const key of MEMORIES_PAPER_KEYS) {
            const value = lookup(LOCALES[lang], key);
            expect(typeof value === 'string' && value.length > 0, `${lang} ${key}`).toBe(true);
        }
    });

    it('English plurals have their _other form with the same parameters', () => {
        for (const key of MEMORIES_PAPER_EN_PLURALS) {
            const other = lookup(en, `${key}_other`);
            expect(typeof other, key).toBe('string');
            expect(params(other as string)).toEqual(params(lookup(en, key) as string));
        }
    });

    it('every locale uses the parameters of zh-TW (en may add monthName)', () => {
        for (const key of MEMORIES_PAPER_KEYS) {
            const ref = params(lookup(zhTW, key) as string);
            for (const lang of ['ja', 'zh-CN', 'yue']) expect(params(lookup(LOCALES[lang], key) as string), `${lang} ${key}`).toEqual(ref);
        }
    });

    it('no exclamation mark anywhere, and ja never says 彼女', () => {
        for (const [lang, tree] of Object.entries(LOCALES)) {
            for (const key of MEMORIES_PAPER_KEYS) {
                const value = String(lookup(tree, key));
                expect(value, `${lang} ${key}`).not.toMatch(/[!！]/);
                if (lang === 'ja') expect(value, key).not.toContain('彼女');
            }
        }
    });

    it('pins the ja reference strings', () => {
        expect(lookup(ja, 'memories.paper.eyebrow')).toBe('{{group}} ・ MEMORIES');
        expect(lookup(ja, 'memories.paper.monthHeading')).toBe('{{month}}月 {{year}}');
    });
});
```

- [ ] **Step 13: Write the shared pieces.** Rewrite `S/PageHeader.tsx`:

```tsx
import React from 'react';
import { ArrowLeft } from 'lucide-react';
import { IconButton } from '../../../design/primitives';
import { getServiceDisplayName } from '../../../data/services';
import { useTranslation } from '../../../i18n';
import { cn } from '../../../utils/classnames';

interface PageHeaderProps {
    /** The page's service: the eyebrow names its group. */
    service: string;
    title: React.ReactNode;
    /** Back to the previous page; the home leaves it out (no Back). */
    onBack?: () => void;
    /** A quiet line beside the title ("打開任何一天"). */
    subtitle?: React.ReactNode;
    /** Right-hand controls (filters, a member picker, date navigation). Never a bare count (spec 1.1). */
    right?: React.ReactNode;
    /** `night`: the radio's night band and its ink (no wash). */
    tone?: 'paper' | 'night';
    /** A line under the title row (the home's same-time line and gathering line, the calendar's quiet line). */
    children?: React.ReactNode;
}

/**
 * A Memories page header (DESIGN_SYSTEM "Memories paper"): a round hairline Back, the
 * letter-spaced "{group} ・ MEMORIES" eyebrow (a paragraph, not a heading), the serif page title
 * (the page's only `h1`, `tabIndex=-1` so a route change can focus it), an optional subtitle beside
 * it and a right slot. About 96 px tall. The eyebrow stays at the left edge, where the wash is
 * transparent (small accent text never sits on the wash's tint).
 */
export const PageHeader: React.FC<PageHeaderProps> = ({ service, title, onBack, subtitle, right, tone = 'paper', children }) => {
    const { t } = useTranslation();
    const night = tone === 'night';
    return (
        <header
            data-testid="memories-page-header"
            className={cn('relative flex shrink-0 items-center gap-4 px-6 pb-3 pt-4', night && 'bg-memories-night text-memories-night-ink')}
        >
            {onBack && (
                <IconButton
                    aria-label={t('memories.common.back')}
                    icon={<ArrowLeft className="h-5 w-5" />}
                    variant="secondary"
                    shape="circle"
                    onClick={onBack}
                />
            )}
            <div className="flex min-w-0 flex-1 flex-col gap-1">
                <p
                    data-testid="memories-eyebrow"
                    className={cn('text-memories-eyebrow font-semibold uppercase tracking-memories-eyebrow', night ? 'text-memories-night-ink' : 'text-accent-strong')}
                >
                    {t('memories.paper.eyebrow', { group: getServiceDisplayName(service) })}
                </p>
                <div className="flex min-w-0 items-baseline gap-4">
                    <h1
                        tabIndex={-1}
                        className={cn('min-w-0 truncate font-display text-memories-page-title focus:outline-none', night ? 'text-memories-night-ink' : 'text-primary')}
                    >
                        {title}
                    </h1>
                    {subtitle && <p className={cn('min-w-0 truncate text-small', night ? 'text-memories-night-ink' : 'text-secondary')}>{subtitle}</p>}
                </div>
                {children}
            </div>
            {right && <div className="flex shrink-0 items-center gap-2">{right}</div>}
        </header>
    );
};
```

Create `S/PaperGround.tsx`:

```tsx
import React from 'react';
import { cn } from '../../../utils/classnames';

type PaperGroundProps = { tone?: 'paper' | 'night' } & React.HTMLAttributes<HTMLDivElement> & { 'data-testid'?: string; 'data-service'?: string };

/**
 * A Memories page's ground (DESIGN_SYSTEM "Memories paper"): the warm paper with the group wash at
 * the upper right (an aria-hidden layer under the content; High Contrast hides it through
 * `[data-memories-wash]`). The night tone (the radio) is the night surface with no wash. The page's
 * own flex layout goes in `className`; every other div prop (`ref`, `onKeyDown`) passes through.
 */
export const PaperGround = React.forwardRef<HTMLDivElement, PaperGroundProps>(({ tone = 'paper', className, children, ...rest }, ref) => (
    <div
        ref={ref}
        {...rest}
        data-memories-paper=""
        className={cn('relative isolate', tone === 'night' ? 'bg-memories-night text-memories-night-ink' : 'bg-memories-paper', className)}
    >
        {tone === 'paper' && <div aria-hidden="true" data-memories-wash="" className="pointer-events-none absolute inset-0 -z-10 bg-memories-wash" />}
        {children}
    </div>
));
PaperGround.displayName = 'PaperGround';
```

Create `S/SectionHeading.tsx`:

```tsx
import React from 'react';

interface SectionHeadingProps {
    title: React.ReactNode;
    caption?: React.ReactNode;
    /** 2 by default; 3 under a page whose h2 is a person's name (the memoir's shelves). */
    level?: 2 | 3;
    /** `ja` for a title in her language (the binder's shelf names). */
    lang?: string;
    /** The heading's id (a section's `aria-labelledby`, e.g. `binder-shelf-<key>`). */
    id?: string;
    /** The caption's test id (the binder keeps `binder-shelf-subtitle`). */
    captionTestId?: string;
}

/** A serif section title with a small caption and a hairline rule after it (DESIGN_SYSTEM "Memories paper"). */
export const SectionHeading: React.FC<SectionHeadingProps> = ({ title, caption, level = 2, lang, id, captionTestId }) => {
    const Tag = level === 2 ? 'h2' : 'h3';
    return (
        <div className="flex items-baseline gap-3">
            <Tag id={id} lang={lang} className="shrink-0 font-display text-heading text-primary">{title}</Tag>
            {caption && <p data-testid={captionTestId} className="shrink-0 text-small text-secondary">{caption}</p>}
            <span aria-hidden="true" data-testid="section-rule" className="min-w-4 flex-1 self-center border-t border-memories-paper" />
        </div>
    );
};
```

Create `S/MonthHeading.tsx`:

```tsx
import React from 'react';
import { Figure } from '../../../design/primitives';
import { useTranslation } from '../../../i18n';
import { dateTimeFormat } from '../../../utils/intlCache';

type T = (key: string, opts?: Record<string, unknown>) => string;

/** The month heading's phrase ("11 月 2026", "November 2026") for `YYYY-MM`. */
export function monthHeadingPhrase(t: T, month: string, language: string): string {
    const [year, m] = month.split('-').map(Number);
    const monthName = dateTimeFormat(language, { month: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(year, m - 1, 1)));
    return t('memories.paper.monthHeading', { month: m, monthName, year });
}

interface MonthHeadingProps {
    /** `YYYY-MM`. */
    month: string;
    /** The month's item count beside the heading (`memories.home.countAlbum`); nothing for null or 0. */
    count?: number | null;
    size?: 'lg' | 'md';
    /** `span` inside another control (the calendar's title button); `h2` by default. */
    as?: 'h2' | 'span';
}

/**
 * A month as a serif figure, then 月 and the muted year, an optional count and a hairline rule
 * (DESIGN_SYSTEM "Memories paper"). The heading's name is the plain month phrase; the count sits
 * beside it, outside the heading.
 */
export const MonthHeading: React.FC<MonthHeadingProps> = ({ month, count, size = 'lg', as = 'h2' }) => {
    const { t, i18n } = useTranslation();
    const phrase = monthHeadingPhrase(t, month, i18n.language);
    const figure = <Figure value={Number(month.slice(5))} phrase={phrase} size={size} grouping={false} />;
    if (as === 'span') return figure;
    return (
        <div className="flex items-baseline gap-3">
            <h2 className="shrink-0">{figure}</h2>
            {count ? (
                <span data-testid="month-heading-count" className="shrink-0 text-small tabular-nums text-secondary">
                    {t('memories.home.countAlbum', { count })}
                </span>
            ) : null}
            <span aria-hidden="true" className="min-w-4 flex-1 self-center border-t border-memories-paper" />
        </div>
    );
};
```

Create `S/PaperTile.tsx`:

```tsx
import React from 'react';
import { cn } from '../../../utils/classnames';

type PaperTileProps = { locked?: boolean } & React.HTMLAttributes<HTMLDivElement>;

/**
 * A tile on the paper (DESIGN_SYSTEM "Memories paper"): white, a hairline, the card radius, no
 * shadow. A locked or parked tile is dashed and transparent (its border is kept in High Contrast).
 */
export const PaperTile = React.forwardRef<HTMLDivElement, PaperTileProps>(({ locked = false, className, ...rest }, ref) => (
    <div
        ref={ref}
        className={cn('rounded-card border', locked ? 'border-dashed border-memories-silhouette bg-transparent' : 'border-memories-paper bg-card', className)}
        {...rest}
    />
));
PaperTile.displayName = 'PaperTile';
```

Create `S/PhotoCard.tsx`:

```tsx
import React from 'react';
import { cn } from '../../../utils/classnames';

/** The fixed tilts a photo card takes by index (no motion; the same photo always leans the same way). */
export const PHOTO_TILTS = ['-rotate-3', 'rotate-2', '-rotate-1', 'rotate-3', '-rotate-2', 'rotate-1'] as const;

interface PhotoCardProps {
    index?: number;
    className?: string;
    children: React.ReactNode;
}

/** A photo laid on the paper: a paper border, the polaroid shadow and a fixed tilt by index. */
export const PhotoCard: React.FC<PhotoCardProps> = ({ index = 0, className, children }) => (
    <span
        data-testid="photo-card"
        className={cn('inline-block rounded-sm bg-memories-paper p-2 shadow-memories-polaroid', PHOTO_TILTS[index % PHOTO_TILTS.length], className)}
    >
        {children}
    </span>
);
```

Create `S/TextTabs.tsx`:

```tsx
import React from 'react';
import { cn } from '../../../utils/classnames';

interface TextTabsProps {
    /** The group's accessible name. */
    label: string;
    tabs: readonly { id: string; label: string }[];
    /** The pressed tab; null presses none. */
    selected: string | null;
    onSelect: (id: string) => void;
}

/**
 * Serif text tabs (DESIGN_SYSTEM "Memories paper"): toggle buttons (`aria-pressed`) in a labelled
 * group, the pressed one underlined in the accent (state). High Contrast marks `[aria-pressed="true"]`.
 */
export const TextTabs: React.FC<TextTabsProps> = ({ label, tabs, selected, onSelect }) => (
    <div role="group" aria-label={label} className="flex items-end gap-6 border-b border-memories-paper">
        {tabs.map((tab) => {
            const on = tab.id === selected;
            return (
                <button
                    key={tab.id}
                    type="button"
                    aria-pressed={on}
                    onClick={() => onSelect(tab.id)}
                    className={cn(
                        '-mb-px border-b-2 pb-2 font-display text-title transition-colors duration-fast ease-standard',
                        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
                        on ? 'border-accent text-primary' : 'border-transparent text-secondary hover:text-primary',
                    )}
                >
                    {tab.label}
                </button>
            );
        })}
    </div>
);
```

In `S/MemberPane.tsx`:
1. Add `variant?: 'stack' | 'rail'` to the props, defaulting to `'stack'`, with a doc line: "`rail`: the paper pages' rail (memoir, album): the selected row a white tile with an accent bar, the trailing count at the right edge on the name's line. `stack` keeps the trailing detail under the name (N2)."
2. In the row renderer, when `variant === 'rail'`:
   - The row button keeps `aria-current="true"` when selected.
   - The selected row's classes are `relative bg-card font-semibold text-primary`, with `hover:bg-sunken` on the others.
   - The selected row gets a first child `<span aria-hidden="true" data-rail-bar="" className="absolute inset-y-2 left-0 w-1 rounded-pill bg-accent" />`.
   - The name line becomes `flex min-w-0 items-center gap-1` (name with `truncate`, then the heart).
   - The trailing value is a `span` with `ml-auto shrink-0 text-small tabular-nums text-secondary`, inside the same flex row as the name.
3. The all row follows the same rule.

Read the file's row renderer first and keep its existing loading and error branches as they are.

In `frontend/src/core/calendar/MonthNav.tsx`, give `MonthTitleButton` an optional `children?: React.ReactNode` (doc: "A drawn face for the title (the Memories month figure); `title` is then the screen-reader text"). Render `children ? <><span className="sr-only">{title}</span><span aria-hidden="true">{children}</span></> : <span>{title}</span>` in place of `<span>{title}</span>`.

The calendar passes `children={<MonthHeading month={…} as="span" size="lg" />}`. That `Figure` carries its own sr-only phrase, but it sits inside the button's `aria-hidden` wrapper, so screen readers read only `title`, once.

- [ ] **Step 14: Pass `service` to every PageHeader.** In each of the eight pages listed under **Files**, add `service={service}` to its `<PageHeader …>`. Each of those components already has a `service` prop in scope; check with `grep -n "PageHeader" <file>`. Nothing else in those files changes in this task.

- [ ] **Step 15: High Contrast and the design page.** In `frontend/src/index.css`, inside the forced-colours block after the last rule, add:

```css
  /* The Memories wash is decoration: the system background shows instead (tile borders are kept,
     they are system colours already). */
  [data-memories-wash] {
    display: none;
  }
```

Add `'[data-memories-wash]',` to the `it.each` selector list of `D/forcedColors.test.ts`. Also add one test in that file:

```ts
    it('hides the Memories wash', () => {
        expect(ruleFor('[data-memories-wash]')).toMatch(/display:\s*none/);
    });
```

Create `S/PaperPreview.tsx`, a dev-only preview with invented data. It renders inside a `PaperGround` with `className="flex flex-col gap-4 rounded-card p-4"`:
- a `PageHeader service="hinatazaka46" title={t('memories.album.title')} onBack={() => {}}`;
- a `SectionHeading`;
- a `MonthHeading month="2026-11" count={412}`;
- three `Figure`s, one per size `lg`, `md` and `sm`, each with `phrase={t('memories.home.countAlbum', { count: 14227 })}` and `value={14227}`, plus one `tone="night"` on a `bg-memories-night` swatch;
- a `PaperTile` and a locked `PaperTile`;
- two `PhotoCard`s around a `Skeleton shape="block" className="h-24 w-20"`;
- `TextTabs` with `memories.memoir.tabBinder` and `tabTimeline`;
- a `MemberPane variant="rail"` with the rows `空野 ひかり` (oshi, `35 / 43`) and `海辺 しずく` (`12 / 43`), with `selectedKey` the first.

In `D/DesignPage.tsx`, import it and add `<Section title={t('designPage.memoriesPaper')}><PaperPreview /></Section>` right after the postcards section. The preview's `PageHeader` adds a second `h1` on the dev-only design page; that page already has its own `h1`, and the plan notes accept this. Add `designPage.memoriesPaper`'s en value `Memories paper` to the section list asserted by `D/DesignPage.test.tsx` (read the test for the list's shape first).

- [ ] **Step 16: Document.** In `docs/design/DESIGN_SYSTEM.md`, under "Memories keepsake surfaces", add a subsection "Memories paper" that covers:
- The ground: `PaperGround`, `bg-memories-paper` plus the `bg-memories-wash` layer (`--ds-mem-wash`, group-scoped). The radio's night tone has no wash.
- The header: `PageHeader`'s anatomy and its approximately 96 px height. It is the page's only `h1`, focusable with `tabIndex=-1`. The eyebrow is a `p`.
- The type: `text-memories-page-title` / `-home-title` / `-figure-xl|lg|md|sm` / `-eyebrow`, and `tracking-memories-eyebrow`, with a size table.
- `Figure`: it reads as one phrase, and when there is no split it draws the phrase once.
- `SectionHeading`, `MonthHeading`, `PaperTile` (locked = dashed), `PhotoCard` (`PHOTO_TILTS`), `TextTabs` and `MemberPane variant="rail"`.
- Contrast: AA on paper. On the wash, only `text-primary` / `text-secondary` for small text; never `text-muted` at the upper right; small accent text only at the left edge. Accent-strong figures pass 3:1 on the full tint (pinned by `D/paperContrast.test.ts`).
- Reflow: at the 960 px window `lg:` is off. Grids drop to two columns, and the decorative right blocks (the hero fan, the memoir hero's right block) are `hidden lg:flex`.

Under "Recap stage", say that `recap.tracking.eyebrow` reads `memories.tracking.eyebrow` and that `--ds-recap-warm` starts with `var(--ds-mem-wash)`. Under "High Contrast (forced colours)", add the `[data-memories-wash]` rule. Add the utilities to that section's utility table.

- [ ] **Step 17: Run the task's tests, then the gates.**

```bash
cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2/frontend && npx vitest run src/design src/utils src/features/memories/shared src/i18n src/core/calendar && npx tsc --noEmit && npm run lint && npx vitest run; cd ..
```

Expected: all PASS. Existing page tests still find their `h1` by name, because the title text is unchanged and the eyebrow is a `p`. If a page test counted buttons (the Back button is now `variant="secondary"`), only the class changed, not the role or name. A test that queried `getAllByRole('heading')` and counted them would now see the same count, because the eyebrow is not a heading. If any existing test fails, read it, fix the expectation only where the old structure is asserted, and list it in the commit body.

- [ ] **Step 18: Commit.**

```bash
cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2 && git add frontend/src/design/tokens/memories.ts frontend/src/design/tokens/recap.ts frontend/src/design/tokens/index.ts frontend/src/design/cssVars.ts frontend/tailwind.config.js \
  frontend/src/utils/classnames.ts frontend/src/utils/classnames.test.ts frontend/src/design/recapTokens.test.ts \
  frontend/src/design/memoriesTokens.test.ts frontend/src/design/paperContrast.test.ts frontend/src/design/primitives/Figure.tsx frontend/src/design/primitives/Figure.test.tsx frontend/src/design/primitives/index.ts \
  frontend/src/features/memories/shared/PageHeader.tsx frontend/src/features/memories/shared/PageHeader.test.tsx frontend/src/features/memories/shared/PaperGround.tsx frontend/src/features/memories/shared/SectionHeading.tsx \
  frontend/src/features/memories/shared/MonthHeading.tsx frontend/src/features/memories/shared/PaperTile.tsx frontend/src/features/memories/shared/PhotoCard.tsx frontend/src/features/memories/shared/TextTabs.tsx \
  frontend/src/features/memories/shared/paper.test.tsx frontend/src/features/memories/shared/MemberPane.tsx frontend/src/features/memories/shared/MemberPane.test.tsx frontend/src/features/memories/shared/PaperPreview.tsx \
  frontend/src/core/calendar/MonthNav.tsx frontend/src/index.css frontend/src/design/forcedColors.test.ts frontend/src/design/DesignPage.tsx frontend/src/design/DesignPage.test.tsx \
  frontend/src/i18n/designSystem.test.ts frontend/src/i18n/memoriesPaper.test.ts frontend/src/i18n/locales/en.json frontend/src/i18n/locales/ja.json frontend/src/i18n/locales/zh-TW.json frontend/src/i18n/locales/zh-CN.json frontend/src/i18n/locales/yue.json \
  frontend/src/features/memories/album/AlbumPage.tsx frontend/src/features/memories/favorites/FavoritesPage.tsx frontend/src/features/memories/radio/RadioPage.tsx frontend/src/features/memories/onThisDay/OnThisDayPage.tsx \
  frontend/src/features/memories/calendar/DayPage.tsx frontend/src/features/memories/memoir/MemoirPage.tsx frontend/src/features/memories/calendar/CalendarAlbumPage.tsx frontend/src/features/memories/gacha/GachaPage.tsx \
  docs/design/DESIGN_SYSTEM.md
uv run git commit -F - <<'EOF'
feat(memories): add the paper tokens, page header and shared pieces

Every Memories page header now carries the group eyebrow, a round
Back button and a 40 px serif title that is the page's only h1. New
Memories type sizes, the eyebrow tracking and a group-scoped wash
are tokens; the recap reads the same eyebrow tracking and builds its
warm ground from the wash. Figure, SectionHeading, MonthHeading,
PaperTile, PhotoCard, TextTabs and a rail variant of MemberPane are
shared pieces with tests and a section on the design page. High
Contrast hides the wash.
EOF
```

Name `recapTokens.test.ts`'s changed `--ds-recap-warm` pin in the body, and any other existing expectation Step 17 changed.

---

## Task 2: The home

The approved mock-up `.superpowers/sdd/r7-mock/home.html` is binding. The home has these parts, top to bottom:
1. **The header:** the eyebrow, the 54 px title, and the same-time line under it.
2. **The hero (in season):** a white tile with:
   - the eyebrow, the year figure, the title line and the quiet people line;
   - the primary "Start the recap" button and the "My year ›" link;
   - the photo fan at the right.
3. **The today row:** the On This Day card, with its stamp and photo, beside the countdown card, which shows the figure, the occasion line and the date line.
4. **The grid of entry cards.** Each card has an icon and serif title on one row, a figure and a one-line description. The cards are:
   - favourites: cork with the washi strip;
   - radio: night with ON AIR;
   - gacha: dashed and parked, with its corner label.

**Files:**
- Modify:
  - `F/MemoriesHome.tsx`
  - `F/MemoriesFeature.tsx` (the recap route gains `personal?: true`; the recap branch passes `openPersonal`)
  - `F/MemoriesFeature.test.tsx`
- Create:
  - `H/RecapHero.tsx`, `H/RecapHero.test.tsx`
  - `H/useRecapFan.ts`, `H/useRecapFan.test.ts`
  - `H/usePersonalOffer.ts`, `H/usePersonalOffer.test.tsx`
  - `H/HubEntryCard.test.tsx`
- Modify:
  - `H/OnThisDayCard.tsx`, `H/OnThisDayCard.test.tsx`
  - `H/CountdownCard.tsx`, `H/CountdownCard.test.tsx`
  - `H/HubEntryCard.tsx`, `H/hubCards.ts`, `H/hubCards.test.ts`
  - `H/HubSlots.tsx`, `H/HubSlots.test.tsx`
  - `H/RecapHubCard.tsx`
  - `F/MemoriesHome.test.tsx`
- Modify (the personal poster opened from the home; this task owns these edits):
  - `R/RecapEntry.tsx`, `R/RecapEntry.test.tsx`
  - `R/personal/PersonalPosterPage.tsx` (only the `PersonalSurface` doc line, if it lists the surfaces)
  - `F/memoriesLog.ts`, `F/memoriesLog.test.ts` (only if it pins the surface list)
  - `backend/tests/fixtures/memories_log_codes.json`
- Modify:
  - `L/*.json`: `recapEyebrow`, `recapPeople`, `recapPeopleAll`, `recapStart`, `myYear`, `stampYearsAgo`, `openDay`, `countdownDays`, `countdownBirthday`, `countdownAnniversary` and the `desc*` keys
  - `frontend/src/i18n/memoriesPaper.test.ts`

**Interfaces:**
- Consumes:
  - From Task 1: `PageHeader` (`titleSize`), `PaperGround`, `PaperTile`, `PhotoCard`, `Figure` (`tone`).
  - Album months: `fetchAlbumMonths(service, { kind: 'all' }, signal): Promise<AlbumMonthsPayload>`.
  - Shared: `useMemoriesQuery`, `MemoryThumb`, `RecapCardState`, `dateTimeFormat`.
  - From Plan A (names fixed, see Step 1):
    - `fetchPersonal(service: string, year: number, signal?: AbortSignal): Promise<PollResult<RecapPersonal>>` in `R/personal/api.ts`;
    - `personalTitle(t: Tr, serviceId: string, people: number, single: PersonalMember | null): Part[][]` and `interface Part { text: string; name?: true }` in `R/personal/personalCopy.ts`;
    - `PersonalSurface` in `R/personal/PersonalPosterPage.tsx` (an alias of `RecapPersonalSurface`);
    - `RECAP_PERSONAL_SURFACES`, `outcomeOf` and `logRecapLoad` in `F/memoriesLog.ts` and `R/RecapEntry.tsx` (read where `outcomeOf` lives before you import it).
- Produces:
  - The `MemoriesRoute` recap member becomes `{ page: 'recap'; year: number; memberPath?: string; personal?: true }`.
  - `RecapEntry` gains the prop `openPersonal?: boolean`.
  - `RECAP_PERSONAL_SURFACES = ['list', 'opening', 'home']`.
  - The hook:

    ```ts
    usePersonalOffer(service: string, year: number | null, go: (r: MemoriesRoute) => void): {
        offered: boolean; title: Part[][] | null; people: number | null; open: (() => void) | null;
    }
    ```
  - `pickFanMonths(months: readonly AlbumMonthSummary[], year: number, max?: number): AlbumMonthSummary[]`
  - `useRecapFan(service: string, year: number | null): AlbumMonthSummary[]`
  - `RecapHero: React.FC<{ service: string; recap: Extract<RecapCardState, { kind: 'open' }>; onOpenRecap: (year: number) => void; go: (r: MemoriesRoute) => void }>`
  - `HubCardDef` gains `descKey?: string` and `surface?: 'cork' | 'night'`.
  - `HubCardFace` gains `line?: HubCardLine`, `desc?: React.ReactNode` and `surface?: 'cork' | 'night'`, and loses `sub`.

### Steps

- [ ] **Step 1: Confirm Plan A's seam (the names are fixed; do not reconcile).**

```bash
cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2 && grep -n "export function fetchPersonal\|export function personalTitle\|export interface Part\|export type PersonalSurface\|RECAP_PERSONAL_SURFACES\|export function outcomeOf\|function outcomeOf\|personalOpen\|setPersonalOpen\|openingSeen" \
  frontend/src/features/memories/recap/personal/api.ts frontend/src/features/memories/recap/personal/personalCopy.ts frontend/src/features/memories/recap/personal/PersonalPosterPage.tsx \
  frontend/src/features/memories/memoriesLog.ts frontend/src/features/memories/recap/RecapEntry.tsx
```

Expected: every name above is printed. If any is missing, stop and report `NEEDS_CONTEXT` with the output. Plan A opens the poster from local state in `RecapEntry` (`personalOpen`). Per the controller's ruling, the home's "My year" opens the poster **directly**: there is no fallback to the recap list.

- [ ] **Step 2: Write the failing tests.**

**`H/useRecapFan.test.ts`:**

```ts
import { describe, it, expect } from 'vitest';
import { memoryMessage } from '../__fixtures__/memories';
import type { AlbumMonthSummary } from '../types';
import { pickFanMonths } from './useRecapFan';

const month = (m: string, type: 'picture' | 'video' = 'picture'): AlbumMonthSummary => ({
    month: m,
    count: 10,
    cover: memoryMessage({ id: Number(m.replace('-', '')), type, media_url: `/api/content/media/x/${m}.jpg` }),
    cover_rule: 'score',
    cover_color: null,
    has_favorites: false,
});

describe('pickFanMonths', () => {
    it('keeps picture covers of the recap year only, oldest first', () => {
        const months = [month('2027-01'), month('2026-12'), month('2026-07', 'video'), month('2026-03'), month('2025-12')];
        expect(pickFanMonths(months, 2026).map((m) => m.month)).toEqual(['2026-03', '2026-12']);
    });

    it('spreads five across a longer year, always the first and the last month', () => {
        const months = ['12', '11', '10', '09', '08', '07', '06', '05', '04', '03', '02', '01'].map((m) => month(`2026-${m}`));
        expect(pickFanMonths(months, 2026).map((m) => m.month)).toEqual(['2026-01', '2026-03', '2026-06', '2026-09', '2026-12']);
    });

    it('is empty without pictures', () => {
        expect(pickFanMonths([month('2026-05', 'video')], 2026)).toEqual([]);
    });
});
```

`memoryMessage` is only a factory for the message shape. None of its default values is asserted. If `cover_rule: 'score'` is not an `AlbumCoverRule`, use the first value of that union.

**`H/usePersonalOffer.test.tsx`:**

```tsx
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';

vi.mock('../../../utils/clientLog', () => ({ clientLog: vi.fn() }));
vi.mock('../recap/personal/api', () => ({ fetchPersonal: vi.fn() }));
vi.mock('../recap/personal/personalCopy', () => ({
    personalTitle: vi.fn(() => [[{ text: '和 5 個人，' }], [{ text: '走在同一條坡道上的一年' }]]),
}));
import { clientLog } from '../../../utils/clientLog';
import { fetchPersonal } from '../recap/personal/api';
import { usePersonalOffer } from './usePersonalOffer';

const ok = (over: Record<string, unknown> = {}) => ({
    status: 'ok', data: { year: 2026, offered: true, people: 5, single: null, entries: [], ...over },
}) as never;

const go = vi.fn();
beforeEach(() => { go.mockReset(); vi.mocked(fetchPersonal).mockReset(); vi.mocked(clientLog).mockClear(); });

describe('usePersonalOffer', () => {
    it('offers the title rows, the people count and an opener when the year is offered', async () => {
        vi.mocked(fetchPersonal).mockResolvedValue(ok());
        const { result } = renderHook(() => usePersonalOffer('hinatazaka46', 2026, go));
        await waitFor(() => expect(result.current.offered).toBe(true));
        expect(result.current.title).toEqual([[{ text: '和 5 個人，' }], [{ text: '走在同一條坡道上的一年' }]]);
        expect(result.current.people).toBe(5);
        result.current.open!();
        expect(go).toHaveBeenCalledWith({ page: 'recap', year: 2026, personal: true });
    });

    it('offers nothing when the year is not offered, and logs why', async () => {
        vi.mocked(fetchPersonal).mockResolvedValue(ok({ offered: false }));
        const { result } = renderHook(() => usePersonalOffer('hinatazaka46', 2026, go));
        await waitFor(() => expect(clientLog).toHaveBeenCalledWith('recap_load', expect.objectContaining({ target: 'personal', outcome: 'empty' })));
        expect(result.current).toEqual({ offered: false, title: null, people: null, open: null });
    });

    it('offers nothing on a timeout or a rejection, and logs the outcome', async () => {
        vi.mocked(fetchPersonal).mockResolvedValue({ status: 'timeout' } as never);
        const { result } = renderHook(() => usePersonalOffer('hinatazaka46', 2026, go));
        await waitFor(() => expect(clientLog).toHaveBeenCalledWith('recap_load', expect.objectContaining({ target: 'personal', outcome: 'timeout' })));
        expect(result.current.offered).toBe(false);
    });

    it('asks nothing without a year, and does not ask again when only go changes', async () => {
        const { rerender } = renderHook(({ y, g }) => usePersonalOffer('hinatazaka46', y, g), { initialProps: { y: null as number | null, g: go } });
        expect(fetchPersonal).not.toHaveBeenCalled();
        vi.mocked(fetchPersonal).mockResolvedValue(ok());
        rerender({ y: 2026, g: go });
        await waitFor(() => expect(fetchPersonal).toHaveBeenCalledTimes(1));
        rerender({ y: 2026, g: vi.fn() });
        expect(fetchPersonal).toHaveBeenCalledTimes(1);
    });
});
```

Read Plan A's `PollResult` (`frontend/src/utils/pollJson.ts`) for the exact non-ok shapes. Read `logRecapLoad`'s field names in `memoriesLog.ts`, and use them in the `objectContaining` above.

**`H/RecapHero.test.tsx`:**

```tsx
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '../../../i18n';

vi.mock('./usePersonalOffer', () => ({ usePersonalOffer: vi.fn() }));
vi.mock('./useRecapFan', () => ({ useRecapFan: vi.fn(() => []) }));
import { usePersonalOffer } from './usePersonalOffer';
import { useRecapFan } from './useRecapFan';
import { RecapHero } from './RecapHero';

beforeAll(async () => { await i18n.changeLanguage('zh-TW'); });
beforeEach(() => {
    vi.mocked(usePersonalOffer).mockReturnValue({ offered: false, title: null, people: null, open: null });
    vi.mocked(useRecapFan).mockReturnValue([]);
});

const partial = { kind: 'open', year: 2026, partial: true } as const;
const whole = { kind: 'open', year: 2026, partial: false } as const;

describe('RecapHero', () => {
    it('is a paper tile with the eyebrow, the year as a figure and the primary Start button', async () => {
        const onOpenRecap = vi.fn();
        render(<RecapHero service="hinatazaka46" recap={partial} onOpenRecap={onOpenRecap} go={vi.fn()} />);
        const hero = screen.getByTestId('memories-recap-hero');
        expect(hero.querySelector('.bg-card.border-memories-paper')).not.toBeNull();
        expect(hero).toHaveTextContent('年度回顧 ・ 到 1 月 31 日');
        expect(hero.querySelector('[data-figure-numeral]')).toHaveTextContent('2026');
        await userEvent.click(screen.getByRole('button', { name: '開始回顧' }));
        expect(onOpenRecap).toHaveBeenCalledWith(2026);
    });

    it('without an offer shows the recap’s slope line, no people line and no My year link', () => {
        render(<RecapHero service="hinatazaka46" recap={partial} onOpenRecap={vi.fn()} go={vi.fn()} />);
        expect(screen.getByTestId('memories-recap-hero-line')).toHaveTextContent('走在同一條坡道上的一年');
        expect(screen.queryByTestId('memories-recap-hero-people')).toBeNull();
        expect(screen.queryByRole('button', { name: /我的年表/ })).toBeNull();
    });

    it('with an offer draws only the title’s last row as the line, the people line and the My year link', async () => {
        const openPersonal = vi.fn();
        vi.mocked(usePersonalOffer).mockReturnValue({
            offered: true, people: 5, open: openPersonal,
            title: [[{ text: '和 5 個人，' }], [{ text: '走在同一條坡道上的一年' }]],
        });
        render(<RecapHero service="hinatazaka46" recap={partial} onOpenRecap={vi.fn()} go={vi.fn()} />);
        expect(screen.getByTestId('memories-recap-hero-line')).toHaveTextContent(/^走在同一條坡道上的一年$/);
        expect(screen.getByTestId('memories-recap-hero-people')).toHaveTextContent('和 5 個人 ・ 到目前為止');
        await userEvent.click(screen.getByRole('button', { name: /我的年表/ }));
        expect(openPersonal).toHaveBeenCalledOnce();
    });

    it('a finished year drops "so far"', () => {
        vi.mocked(usePersonalOffer).mockReturnValue({ offered: true, people: 5, open: vi.fn(), title: [[{ text: '和 5 個人，' }], [{ text: '走在同一條坡道上的一年' }]] });
        render(<RecapHero service="hinatazaka46" recap={whole} onOpenRecap={vi.fn()} go={vi.fn()} />);
        expect(screen.getByTestId('memories-recap-hero-people')).toHaveTextContent(/^和 5 個人$/);
    });

    it('one person: the people line is her name from the title’s first row, in Japanese', () => {
        vi.mocked(usePersonalOffer).mockReturnValue({
            offered: true, people: 1, open: vi.fn(),
            title: [[{ text: '和 ' }, { text: '空野 ひかり', name: true }, { text: '，' }], [{ text: '走在同一條坡道上的一年' }]],
        });
        render(<RecapHero service="hinatazaka46" recap={partial} onOpenRecap={vi.fn()} go={vi.fn()} />);
        const people = screen.getByTestId('memories-recap-hero-people');
        expect(people).toHaveTextContent(/^和 空野 ひかり$/);
        expect(within(people).getByText('空野 ひかり')).toHaveAttribute('lang', 'ja');
    });

    it('fans the photos in a decorative block hidden below lg, tilted by index, labelled by month', () => {
        vi.mocked(useRecapFan).mockReturnValue([
            { month: '2026-03', cover: { id: 1 } }, { month: '2026-05', cover: { id: 2 } },
        ] as never);
        render(<RecapHero service="hinatazaka46" recap={partial} onOpenRecap={vi.fn()} go={vi.fn()} />);
        const fan = screen.getByTestId('memories-recap-fan');
        expect(fan).toHaveClass('hidden', 'lg:flex');
        expect(fan).toHaveAttribute('aria-hidden', 'true');
        expect(fan.querySelectorAll('[data-testid="photo-card"]')).toHaveLength(2);
        expect(fan).toHaveTextContent('3月');
    });

    it('has no fan block without photos', () => {
        render(<RecapHero service="hinatazaka46" recap={partial} onOpenRecap={vi.fn()} go={vi.fn()} />);
        expect(screen.queryByTestId('memories-recap-fan')).toBeNull();
    });
});
```

The fan's month label uses `dateTimeFormat(lang, { month: 'short', timeZone: 'UTC' })`, which gives zh-TW `3月`. `MemoryThumb` renders without network in tests, as `OnThisDayCard.test.tsx` shows.

**`H/HubEntryCard.test.tsx`** (new, en):

```tsx
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { render, screen } from '@testing-library/react';
import i18n from '../../../i18n';
import { HubEntryCard, HubParkedCard } from './HubEntryCard';
import { HUB_CARDS } from './hubCards';

beforeAll(async () => { await i18n.changeLanguage('en'); });
const card = (id: string) => HUB_CARDS.find((c) => c.id === id)!;

describe('hub entry cards', () => {
    it('lays out icon and title on one row, then the count as a figure, then the description', () => {
        render(<HubEntryCard card={card('album')} line={{ key: 'memories.home.countAlbum', count: 8412 }} onOpen={vi.fn()} />);
        const button = screen.getByTestId('memories-hub-card-album');
        expect(button.querySelector('[data-figure-numeral]')).toHaveTextContent('8,412');
        expect(button).toHaveTextContent('Leaf through their photos month by month');
        expect(button).toHaveClass('items-start');
    });

    it('the favourites card is cork with the board’s washi strip; its figure is in ink', () => {
        render(<HubEntryCard card={card('favorites')} line={{ key: 'memories.home.countFavorites', count: 79 }} onOpen={vi.fn()} />);
        const tile = screen.getByTestId('memories-hub-card-favorites').parentElement!;
        expect(tile).toHaveClass('bg-memories-cork');
        expect(screen.getByTestId('memories-hub-cork-washi')).toHaveClass('bg-memories-washi');
        expect(tile.querySelector('[data-figure-numeral]')).toHaveClass('text-primary');
    });

    it('the radio card is night with the ON AIR tag; its figure is in the night ink', () => {
        render(<HubEntryCard card={card('radio')} line={{ key: 'memories.home.countVoices', count: 539 }} onOpen={vi.fn()} />);
        const tile = screen.getByTestId('memories-hub-card-radio').parentElement!;
        expect(tile).toHaveClass('bg-memories-night', 'text-memories-night-ink');
        expect(tile).toHaveTextContent('ON AIR');
        expect(tile.querySelector('[data-figure-numeral]')).toHaveClass('text-memories-night-ink');
    });

    it('the parked gacha is a dashed tile with its corner label and no figure', () => {
        render(<HubParkedCard card={card('gacha')} />);
        const still = screen.getByTestId('memories-hub-card-gacha');
        expect(still.parentElement).toHaveClass('border-dashed');
        expect(screen.getByTestId('memories-hub-card-gacha-label')).toHaveTextContent('Coming soon');
        expect(still.querySelector('[data-figure-numeral]')).toBeNull();
        expect(still).toHaveTextContent('Draw three memories a day');
    });
});
```

**Append to `F/MemoriesHome.test.tsx`.** Read the file first. Its `renderHome(recap = OPEN)` takes only a recap state and never passes `recapFirst`, so the season cases render directly, as its existing season test does.

```tsx
    it('heads the board with the PageHeader: eyebrow, one h1, no Back, the same-time line inside', async () => {
        renderHome();
        expect(screen.getByRole('heading', { level: 1, name: 'Memories' })).toHaveClass('text-memories-home-title');
        expect(screen.getByTestId('memories-eyebrow')).toHaveTextContent('MEMORIES');
        expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
        expect(screen.getByTestId('memories-home')).toHaveAttribute('data-memories-paper');
    });

    it('in the season the hero replaces the recap card; the grid is two columns, three from lg, in the mock’s order', async () => {
        render(<MemoriesHome service="hinatazaka46" recap={{ kind: 'open', year: 2026, partial: false }} recapFirst onOpenRecap={vi.fn()} onRetry={vi.fn()} go={vi.fn()} />);
        expect(screen.getByTestId('memories-recap-hero')).toBeInTheDocument();
        expect(screen.queryByTestId('memories-recap-card')).toBeNull();
        const grid = screen.getByTestId('memories-hub-grid');
        expect(grid).toHaveClass('grid-cols-2', 'lg:grid-cols-3');
        expect(grid).not.toHaveClass('md:grid-cols-3');
        expect(Array.from(grid.querySelectorAll('[data-testid^="memories-hub-card-"]:not([data-testid$="-label"])'), (el) => el.getAttribute('data-testid')))
            .toEqual(['album', 'memoir', 'favorites', 'radio', 'calendar', 'gacha'].map((id) => `memories-hub-card-${id}`));
    });

    it('out of season the recap card stays in the grid after the favourites, with no hero', async () => {
        renderHome();
        expect(screen.queryByTestId('memories-recap-hero')).toBeNull();
        expect(within(screen.getByTestId('memories-hub-grid')).getByTestId('memories-recap-card')).toBeInTheDocument();
    });

    it('puts the On This Day card and the countdown side by side in the today row, above the grid', async () => {
        renderHome();
        const row = await screen.findByTestId('memories-hub-today');
        expect(row).toHaveClass('lg:grid-cols-9');
        expect(within(row).getByTestId('memories-hub-otd')).toBeInTheDocument();
        expect(within(row).getByTestId('memories-hub-countdown')).toBeInTheDocument();
        expect(within(screen.getByTestId('memories-hub-grid')).queryByTestId('memories-hub-countdown')).toBeNull();
    });
```

Add `vi.mock('./home/RecapHero', () => ({ RecapHero: () => <div data-testid="memories-recap-hero" /> }));` at the top of the file. The test ids in the order test come from `HubEntryCard` (the button) and `HubParkedCard` (the still). If the file's `ids()` helper already reads them, use it.

**Existing assertions in `F/MemoriesHome.test.tsx` that change:**
- **The gathering-line test:** `getByRole('heading', { level: 1 }).nextElementSibling` becomes `expect(screen.getByTestId('memories-page-header')).toContainElement(line);`.
- **The season tests:** the ones that read `ids()` order, `data-wide` and `col-span-full` on the recap card are replaced by the season test above. In the season the recap card is not in the grid, and `RecapHubCard`'s `wide` is removed.
- **The `HubSlots` mock:** it was asserted with `sameTime: null`. It now asserts `expect(vi.mocked(HubSlots).mock.lastCall?.[0]).not.toHaveProperty('sameTime')`. A new `vi.mock('./home/SameTimeLine', …)` asserts that the line receives `initial: null` and sits inside `memories-page-header`.
- **The countdown text:** the assertion at the countdown, `toHaveTextContent("12 days until …'s birthday")`, becomes `toHaveAccessibleName` with the same string.
- **The album card:** `getByRole('button', { name: /Album/ })` with `toHaveTextContent('8,412 photos')` still passes, because the figure's sr-only phrase holds the whole string.

**`H/hubCards.test.ts`:**
- Remove the `hubCardsInOrder` cases. Their replacement is the season test above.
- Update the order test to `['album', 'memoir', 'favorites', 'recap', 'radio', 'calendar', 'gacha']`.
- Add:

```ts
    it('every card but the recap names a description key; favourites is cork and the radio night', () => {
        for (const card of HUB_CARDS.filter((c) => c.action !== 'recap')) expect(card.descKey, card.id).toMatch(/^memories\.paper\.desc/);
        expect(HUB_CARDS.find((c) => c.id === 'favorites')!.surface).toBe('cork');
        expect(HUB_CARDS.find((c) => c.id === 'radio')!.surface).toBe('night');
    });
```

**Append to `H/OnThisDayCard.test.tsx`** (en; read it for `hubMoment`):

```tsx
    it('stamps the moment at the top right: how long ago over the serif month.day; says Open this day', () => {
        render(<OnThisDayCard moment={hubMoment({ rule: 'today', years_ago: 1, date: '2025-12-18', name: '空野 ひかり' })} go={vi.fn()} />);
        const stamp = screen.getByTestId('memories-hub-otd-stamp');
        expect(stamp).toHaveClass('border', 'rotate-2');
        expect(stamp).toHaveTextContent('1 year ago');
        expect(within(stamp).getByText('12.18')).toHaveClass('font-display');
        expect(screen.getByTestId('memories-hub-otd')).toHaveTextContent('Open this day');
        expect(screen.getByTestId('memories-hub-otd').closest('.bg-card')).not.toBeNull();
    });

    it('a first-message moment stamps its year instead', () => {
        render(<OnThisDayCard moment={hubMoment({ rule: 'first', years_ago: 3, date: '2023-04-02', name: '空野 ひかり' })} go={vi.fn()} />);
        expect(screen.getByTestId('memories-hub-otd-stamp')).toHaveTextContent('2023');
        expect(screen.getByTestId('memories-hub-otd-stamp')).toHaveTextContent('4.2');
    });
```

The existing assertion on "Open" (`memories.home.open`) becomes "Open this day". The existing photo assertions keep `memories-hub-otd-photo`.

**Append to `H/CountdownCard.test.tsx`** (en):

```tsx
    it('draws the days left as a figure, her occasion and the date under it, the whole sentence as its name', () => {
        render(<CountdownCard countdown={hubCountdown({ kind: 'birthday', days_left: 8, name: '月丘 みのり', date: '2026-12-26' })} go={vi.fn()} />);
        const button = screen.getByTestId('memories-hub-countdown');
        expect(button).toHaveAccessibleName("8 days until 月丘 みのり's birthday");
        expect(button.querySelector('[data-figure-numeral]')).toHaveTextContent('8');
        expect(button).toHaveTextContent("月丘 みのり's birthday");
        expect(screen.getByTestId('memories-hub-countdown-date')).toHaveTextContent('December 26');
    });

    it('today keeps the sentence without a figure', () => {
        render(<CountdownCard countdown={hubCountdown({ kind: 'birthday', days_left: 0, name: '月丘 みのり', date: '2026-12-18' })} go={vi.fn()} />);
        expect(screen.getByTestId('memories-hub-countdown').querySelector('[data-figure-numeral]')).toBeNull();
    });
```

Existing `CountdownCard` assertions that read the sentence through `toHaveTextContent` change to `toHaveAccessibleName` with the same string. Change only the matcher.

**Append to `R/RecapEntry.test.tsx`.** Add after Plan A's `describe('the personal poster')` block, never reordering it, and reuse its `personalHandler` and `serve()`:

```tsx
describe('the personal poster opened from the home', () => {
    it('opens the poster without the opening once it is offered, and logs the home surface', async () => {
        /* serve the overview (two or more members) and personalHandler({ offered: true }) as Plan A's block does */
        renderEntry({ openPersonal: true });
        expect(await screen.findByTestId(/personal-poster|recap-personal-page/)).toBeInTheDocument();
        expect(screen.queryByTestId('recap-opening')).toBeNull();
        expect(clientLog).toHaveBeenCalledWith('recap_personal', expect.objectContaining({ phase: 'open', surface: 'home' }));
    });

    it('Back from that poster returns to the home', async () => {
        const onBack = vi.fn();
        renderEntry({ openPersonal: true, onBack });
        await userEvent.click(await screen.findByRole('button', { name: /Back|戻る|返回/ }));
        expect(onBack).toHaveBeenCalledOnce();
    });

    it('not offered: the list shows', async () => {
        /* personalHandler({ offered: false }) */
        renderEntry({ openPersonal: true });
        expect(await screen.findByRole('heading', { level: 2, name: i18n.t('recap.entry.heading') })).toBeInTheDocument();
        expect(screen.queryByTestId(/personal-poster|recap-personal-page/)).toBeNull();
    });
});
```

Use the file's real helper names, the personal page's real test id and the Back button's real name. The comments above mark the two places where the file's own `serve` calls go; Plan A's block shows them. Task 5 changes the list heading to `level: 1`, so the last test's `level: 2` is changed there.

**Append to `F/MemoriesFeature.test.tsx`:**

```tsx
    it('a recap route with personal opens the entry with openPersonal', async () => {
        /* render the feature at { page: 'recap', year: 2026, personal: true } as the file's deep-link tests do */
        expect(vi.mocked(RecapEntry).mock.lastCall?.[0]).toMatchObject({ year: 2026, openPersonal: true });
    });
```

If the file does not mock `RecapEntry`, assert on what the existing recap-route test asserts and on `openPersonal` through a `vi.mock('./recap/RecapEntry', …)` spy added for this case.

- [ ] **Step 3: Run them and see them fail.**

```bash
cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2/frontend && npx vitest run src/features/memories/home src/features/memories/MemoriesHome.test.tsx src/features/memories/MemoriesFeature.test.tsx src/features/memories/recap/RecapEntry.test.tsx; cd ..
```

Expected: FAIL. The new modules cannot be resolved, and the today row, figures, descriptions, stamp and `openPersonal` are missing.

- [ ] **Step 4: Strings.**
- Add to the five locales, with the values from "Copy":
  - `recapEyebrow`, `recapPeople`, `recapPeopleAll`, `recapStart`, `myYear`
  - `stampYearsAgo`, `openDay`
  - `countdownDays`, `countdownBirthday`, `countdownAnniversary`
  - `descAlbum`, `descMemoir`, `descFavorites`, `descRadio`, `descCalendar`, `descGacha`
- Append them to `MEMORIES_PAPER_KEYS`.
- Append `recapPeople`, `recapPeopleAll`, `stampYearsAgo` and `countdownDays` to `MEMORIES_PAPER_EN_PLURALS`.
- Add the ja pins:

```ts
        expect(lookup(ja, 'memories.paper.recapStart')).toBe('振り返りをはじめる');
        expect(lookup(ja, 'memories.paper.openDay')).toBe('この日をひらく');
        expect(lookup(ja, 'memories.paper.recapPeople')).toBe('{{count, number}} 人と ・ いまのところ');
```

- [ ] **Step 5: The personal poster from the home.**
- **`F/memoriesLog.ts`:** set `RECAP_PERSONAL_SURFACES = ['list', 'opening', 'home'] as const`. Add one line to its doc comment: `home` means the poster was opened by the home's "My year".
- **`backend/tests/fixtures/memories_log_codes.json`:** append `"home"` to `"recap_personal.surface"`, one value per line as the file writes them.
- **`R/personal/PersonalPosterPage.tsx`:** change only the `PersonalSurface` doc line, if it names the surfaces.
- **`F/MemoriesFeature.tsx`:**
  - The `MemoriesRoute` recap member becomes `{ page: 'recap'; year: number; memberPath?: string; personal?: true }`.
  - The recap branch passes `openPersonal={route.personal === true}` to `RecapEntry`; `onBack={() => go(HOME)}` stays.
  - If the router validates route fields (deep links, `notify_open_memories`), a `personal` field from outside is dropped there: only the home sets it.
- **`R/RecapEntry.tsx`** (re-read it; never move Plan A's code):
  - Add the prop `/** Open the personal poster as soon as it is offered (the home's "My year"); Back then returns to the home. */ openPersonal?: boolean`.
  - The `openingSeen` initial set also holds `initialYear` when `openPersonal` is set (as it does for `memberPath`), so the opening never plays first.
  - Add `const personalFromHome = useRef(openPersonal === true);` and an effect: `if (personalFromHome.current && offered) { personalFromHome.current = false; setPersonalOpen('home'); }` with deps `[offered]`.
  - When `personal` resolves not offered or failed, the ref is cleared (`personalFromHome.current = false`) in the same effect's `personal.status !== 'loading'` branch. The list shows, and Plan A's `logRecapLoad('personal', …)` already records why.
  - While it waits, the list's loading state shows; there is no new copy.
  - In the `PersonalPosterPage` `onBack`: when `personalOpen === 'home'`, call the entry's `onBack()` (the home). Otherwise keep Plan A's back-to-list code unchanged.

- [ ] **Step 6: Implement the home.**

**`H/useRecapFan.ts`:**

```ts
import { fetchAlbumMonths } from '../api';
import { useMemoriesQuery } from '../shared/useMemoriesQuery';
import type { AlbumMonthSummary } from '../types';

/**
 * Up to `max` picture covers of the recap year, oldest first, spread evenly over the months that
 * have one (always the first and the last). Deterministic: the album's own covers, no new rule.
 */
export function pickFanMonths(months: readonly AlbumMonthSummary[], year: number, max = 5): AlbumMonthSummary[] {
    const pool = months
        .filter((m) => m.month.startsWith(`${year}-`) && m.cover.type === 'picture' && Boolean(m.cover.media_url))
        .sort((a, b) => a.month.localeCompare(b.month));
    if (pool.length <= max) return pool;
    return Array.from({ length: max }, (_, i) => pool[Math.round((i * (pool.length - 1)) / (max - 1))]);
}

/**
 * The home hero's photo fan (spec 3.1): the album's cached, pre-warmed months list (`kind=all`,
 * warmed after each sync by `warm_album`), read only while the hero is shown (the recap season).
 * Logged as the album's own `album` view. No read when `year` is null.
 */
export function useRecapFan(service: string, year: number | null): AlbumMonthSummary[] {
    const months = useMemoriesQuery('album', (signal) => fetchAlbumMonths(service, { kind: 'all' }, signal), [service, year], {
        enabled: year !== null,
        count: (d) => d.months.length,
    });
    return year !== null && months.data ? pickFanMonths(months.data.months, year) : [];
}
```

Check `AlbumQuery` first (`grep -n "interface AlbumQuery" -A5 frontend/src/features/memories/api.ts`). If `member` is required, pass `{ kind: 'all', member: undefined }`.

**`H/usePersonalOffer.ts`:**

```ts
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from '../../../i18n';
import type { MemoriesRoute } from '../MemoriesFeature';
import { logRecapLoad, outcomeOf } from '../memoriesLog';
import { fetchPersonal } from '../recap/personal/api';
import { personalTitle, type Part } from '../recap/personal/personalCopy';

export interface PersonalOffer {
    offered: boolean;
    /** The personal poster's title rows (Plan A's own copy; name parts are drawn `lang="ja"`), or null. */
    title: Part[][] | null;
    /** How many people the fan's year was with (the payload's `people`), or null. */
    people: number | null;
    /** Opens the personal poster directly (`{ page: 'recap', year, personal: true }`), or null. */
    open: (() => void) | null;
}

const NONE: PersonalOffer = { offered: false, title: null, people: null, open: null };

/**
 * The home hero's seam to the personal poster (Plan A's `GET …/recap/{year}/personal`). It offers
 * only an `ok` payload of this year that is `offered`; every other outcome logs `recap_load`
 * `personal` as `RecapEntry` does (an aborted request logs nothing) and offers nothing, so the hero
 * keeps the recap's own line. `go` is read through a ref: a new `go` never refetches.
 */
export function usePersonalOffer(service: string, year: number | null, go: (r: MemoriesRoute) => void): PersonalOffer {
    const { t } = useTranslation();
    const goRef = useRef(go);
    goRef.current = go;
    const [offer, setOffer] = useState<PersonalOffer>(NONE);
    useEffect(() => {
        setOffer(NONE);
        if (year === null) return undefined;
        const controller = new AbortController();
        void fetchPersonal(service, year, controller.signal).then((res) => {
            const outcome = outcomeOf(res);
            if (outcome === null) return;
            if (res.status !== 'ok') {
                logRecapLoad('personal', outcome, res.status === 'rejected' ? { error_code: res.httpStatus } : {});
                return;
            }
            logRecapLoad('personal', res.data.offered ? 'ok' : 'empty', { count: res.data.entries.length });
            if (res.data.year !== year || !res.data.offered) return;
            setOffer({
                offered: true,
                title: personalTitle(t, service, res.data.people, res.data.single),
                people: res.data.people,
                open: () => goRef.current({ page: 'recap', year, personal: true }),
            });
        });
        return () => controller.abort();
    }, [service, year, t]);
    return offer;
}
```

Import `outcomeOf` and `logRecapLoad` from wherever Step 1 found them. If they are local to `RecapEntry.tsx`, export them from there unchanged and import them from `../recap/RecapEntry`.

**`H/RecapHero.tsx`:**

```tsx
import React from 'react';
import { ChevronRight } from 'lucide-react';
import { Button, Figure } from '../../../design/primitives';
import { useTranslation } from '../../../i18n';
import { dateTimeFormat } from '../../../utils/intlCache';
import type { MemoriesRoute } from '../MemoriesFeature';
import type { Part } from '../recap/personal/personalCopy';
import { MemoryThumb } from '../shared/MemoryThumb';
import { PaperTile } from '../shared/PaperTile';
import { PhotoCard } from '../shared/PhotoCard';
import type { RecapCardState } from './RecapHubCard';
import { usePersonalOffer } from './usePersonalOffer';
import { useRecapFan } from './useRecapFan';

interface RecapHeroProps {
    service: string;
    recap: Extract<RecapCardState, { kind: 'open' }>;
    onOpenRecap: (year: number) => void;
    go: (next: MemoriesRoute) => void;
}

/** One title row as text, a name part in Japanese. */
const PartsLine: React.FC<{ parts: Part[] }> = ({ parts }) => (
    <>{parts.map((p, i) => (p.name ? <span key={i} lang="ja">{p.text}</span> : <React.Fragment key={i}>{p.text}</React.Fragment>))}</>
);

/** The first title row without its trailing comma ("和 空野 ひかり，" → "和 空野 ひかり"). */
const withoutComma = (row: Part[]): Part[] => {
    const last = row[row.length - 1];
    if (!last || last.name) return row;
    return [...row.slice(0, -1), { text: last.text.replace(/[，,、]\s*$/, '') }].filter((p) => p.text.length > 0);
};

/**
 * The home's recap hero in the season (spec 3.1, `home.html`): a paper tile with the eyebrow,
 * the year as the key figure, the title line (the personal title's last row when it is offered,
 * else the recap's slope line `recap.entry.heading`), the quiet people line ("with {n} people ・ so
 * far" while the year is partial; her name when it is one person), the one primary action
 * "Start the recap" and the quiet "My year ›" link. At the right, a fan of up to five photos from
 * different months (decorative, `aria-hidden`), hidden below lg.
 */
export const RecapHero: React.FC<RecapHeroProps> = ({ service, recap, onOpenRecap, go }) => {
    const { t, i18n } = useTranslation();
    const offer = usePersonalOffer(service, recap.year, go);
    const fan = useRecapFan(service, recap.year);
    const monthFormat = dateTimeFormat(i18n.language, { month: 'short', timeZone: 'UTC' });
    const rows = offer.title;
    let people: React.ReactNode = null;
    if (offer.people === 1 && rows && rows.length > 1) people = <PartsLine parts={withoutComma(rows[0])} />;
    else if (offer.people !== null && offer.people > 1) {
        people = t(recap.partial ? 'memories.paper.recapPeople' : 'memories.paper.recapPeopleAll', { count: offer.people });
    }
    return (
        <section data-testid="memories-recap-hero" aria-labelledby="memories-recap-hero-year">
            <PaperTile className="flex items-center gap-8 px-10 py-8">
                <div className="flex min-w-0 flex-1 flex-col items-start gap-3">
                    <p className="text-memories-eyebrow font-semibold uppercase tracking-memories-eyebrow text-accent-strong">{t('memories.paper.recapEyebrow')}</p>
                    <h2 id="memories-recap-hero-year"><Figure value={recap.year} phrase={String(recap.year)} size="xl" grouping={false} /></h2>
                    <p data-testid="memories-recap-hero-line" className="font-display text-heading text-primary">
                        {rows ? <PartsLine parts={rows[rows.length - 1]} /> : t('recap.entry.heading')}
                    </p>
                    {people && <p data-testid="memories-recap-hero-people" className="text-small text-secondary">{people}</p>}
                    <div className="flex items-center gap-4">
                        <Button variant="primary" onClick={() => onOpenRecap(recap.year)}>{t('memories.paper.recapStart')}</Button>
                        {offer.open && (
                            <button
                                type="button"
                                onClick={offer.open}
                                className="flex items-center gap-1 text-small text-secondary hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                            >
                                {t('memories.paper.myYear')}
                                <ChevronRight aria-hidden="true" className="h-4 w-4" />
                            </button>
                        )}
                    </div>
                </div>
                {fan.length > 0 && (
                    <div data-testid="memories-recap-fan" aria-hidden="true" className="hidden shrink-0 items-end -space-x-8 lg:flex">
                        {fan.map((m, i) => (
                            <PhotoCard key={m.month} index={i}>
                                <MemoryThumb message={m.cover} px={160} className="block h-40 w-32 rounded-xs" />
                                <span className="mt-1 block text-center text-caption text-secondary">
                                    {monthFormat.format(new Date(Date.UTC(Number(m.month.slice(0, 4)), Number(m.month.slice(5)) - 1, 1)))}
                                </span>
                            </PhotoCard>
                        ))}
                    </div>
                )}
            </PaperTile>
        </section>
    );
};
```

Check the primary variant's name first: `grep -n "primary:" frontend/src/design/primitives/Button.tsx`. It is the accent gradient, which is the page's one primary action. If `recap.entry.heading` no longer holds the slope line after Plan A, use the key the recap list's heading shows now, and say so in the commit body.

**`H/hubCards.ts`:**
- Add to `HubCardBase`, with doc lines:
  - `descKey?: string`: the card's one-line description;
  - `surface?: 'cork' | 'night'`: the favourites cork and the radio night.
- Set `descKey` on the cards:
  - album `memories.paper.descAlbum`
  - memoir `descMemoir`
  - favorites `descFavorites`
  - radio `descRadio`
  - gacha `descGacha`
  - calendar `descCalendar`
- Set `surface: 'cork'` on favorites and `surface: 'night'` on radio.
- Reorder `HUB_CARDS` to the mock's order: album, memoir, favorites, recap, radio, calendar, gacha.
- Remove `hubCardsInOrder` (grep for other callers first).

**`H/HubEntryCard.tsx`:**
- `HUB_CARD_BUTTON` becomes `flex h-full w-full flex-col items-start gap-3 rounded-card px-5 py-5 text-left …` (focus ring and hover glow kept). `HUB_CARD_STILL` becomes the same, without the interaction classes.
- `HubCardFace` becomes `{ icon, title, line?: HubCardLine, desc?: React.ReactNode, surface?: 'cork' | 'night', quiet? }`:
  1. A row `flex items-center gap-2`: the icon (`h-6 w-6`, `text-muted`; `text-memories-night-ink` on night), then the serif title (`font-display text-title`).
  2. When the line has a count: `<Figure value={line.count} phrase={t(line.key, { count: line.count })} size="sm" tone={surface === 'night' ? 'night' : surface === 'cork' ? 'ink' : 'accent'} />`. When the line has no count, the line as `text-small`.
  3. `desc` as `text-small`.
  - All text on cork is `text-primary`, and on night `text-memories-night-ink`.
- `HubEntryCard`:
  - It wraps the button in `<PaperTile className={cn('relative h-full', SURFACE[card.surface])}>`, where `SURFACE = { cork: 'bg-memories-cork border-transparent', night: 'bg-memories-night text-memories-night-ink border-transparent' }`.
  - It passes `line`, `desc={card.descKey ? t(card.descKey) : undefined}` and `surface`.
  - **Cork:** before the button, the board's washi strip, the same classes as `CorkBoard`'s `cork-washi`, at the top right: `<span data-testid="memories-hub-cork-washi" aria-hidden="true" className="absolute right-6 top-0 z-10 h-4 w-16 -rotate-3 bg-memories-washi motion-reduce:rotate-0" />`. There is no new token.
  - **Night:** at the top right, `<span className="absolute right-4 top-4 flex items-center gap-1 text-caption text-memories-night-ink"><span aria-hidden="true" className="h-1.5 w-1.5 rounded-pill bg-memories-onair" />{t('memories.radio.onAir')}</span>`. The lamp is a non-text dot, as its token requires.
- `HubParkedCard`: `<PaperTile locked className="relative h-full">`, with the face `quiet` and its `desc`, and the corner label unchanged.

**`H/RecapHubCard.tsx`** (out of season; in the grid):
- Remove `wide`.
- Its tile is a `PaperTile` and its face uses the new `HubCardFace`.
- The `open` state draws `<Figure value={recap.year} phrase={t(recap.partial ? 'recap.entry.partial' : 'recap.entry.year', { year: recap.year })} size="sm" grouping={false} />` as the line.
- The other states keep their text lines.

**`H/OnThisDayCard.tsx`:**
- Drop `Atmosphere` and the frosted classes. The card is `<PaperTile className="h-full">` around the button (`flex h-full w-full items-start gap-5 px-6 py-5 text-left`, focus and hover classes kept).
- The text column holds:
  - the name row (unchanged);
  - the heading (`momentLabel`, unchanged);
  - her words, as `line-clamp-2`;
  - `t('memories.paper.openDay')` with the chevron.
- Right of the text column, at the top, the stamp: `<span data-testid="memories-hub-otd-stamp" className="flex shrink-0 rotate-2 flex-col items-center rounded-md border border-strong px-3 py-1 text-caption text-secondary">`. It holds two lines:
  - the years-ago line: `t('memories.paper.stampYearsAgo', { count: moment.years_ago })`, or the year for `first`;
  - below it, `<span className="font-display text-title text-primary">{m}.{d}</span>`.
  - It uses neutral ink, not the accent.
- After the stamp, the photo: `<span data-testid="memories-hub-otd-photo"><PhotoCard index={1}><MemoryThumb … className="block h-32 w-32 rounded-xs …sepia" /></PhotoCard></span>`. The photo is shown only when there is one, as today.
- Update the component's doc comment.

**`H/CountdownCard.tsx`:**
- Not today:
  - The button gets `aria-label={text}`, where `text` is the existing sentence with the name filled in (`t('memories.home.birthdayIn', { name, count })` or `anniversaryIn`).
  - Inside it, an aria-hidden block holds:
    - `<Figure value={daysLeft} phrase={t('memories.paper.countdownDays', { count: daysLeft })} size="md" />`;
    - the occasion line (`countdownBirthday` / `countdownAnniversary`, split around `NAME_MARK` into a `lang="ja"` span as today) in `font-display text-title`;
    - `<span data-testid="memories-hub-countdown-date" className="text-small text-secondary">{dateTimeFormat(i18n.language, { month: 'long', day: 'numeric', timeZone: 'UTC' }).format(new Date(`${countdown.date}T00:00:00Z`))}</span>`.
- Today: keep the current rendering (no figure, no `aria-label`).
- The card is `<PaperTile className="h-full">`. The icon disc goes; the figure leads.

**`H/HubSlots.tsx`:** drop `sameTime` and `SameTimeLine`. It keeps the children and the capsule. Update its doc comment. `H/HubSlots.test.tsx`'s same-time tests move to `MemoriesHome.test.tsx` (above). `SameTimeLine.test.tsx` does not change.

**`S/PageHeader.tsx`:** add `titleSize?: 'page' | 'home'` (default `page`; `home` → `text-memories-home-title`). Add one test line to `S/PageHeader.test.tsx`: `render(<PageHeader service="hinatazaka46" title="回憶" titleSize="home" />)`; the `h1` has `text-memories-home-title`.

**`F/MemoriesHome.tsx`:**

```tsx
        <PaperGround data-testid="memories-home" data-service={service} className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <PageHeader service={service} title={t('memories.home.title')} titleSize="home">
                <SameTimeLine service={service} initial={data?.same_time ?? null} go={go} />
                <HubGatheringLine key={service} refreshing={hub.status === 'ready' && data?.refreshing === true} polling={hub.polling} capped={hub.pollCapped} />
            </PageHeader>
            <div data-testid="memories-hub-board" className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-6 pb-6 pt-1">
                {hero && <RecapHero service={service} recap={hero} onOpenRecap={onOpenRecap} go={go} />}
                {(moment || countdown) && (
                    <div data-testid="memories-hub-today" className={cn('grid grid-cols-1 gap-3 lg:grid-cols-9', hub.status === 'loading' && 'min-h-48')}>
                        {moment && <div data-testid="memories-hub-moment" className={cn('flex flex-col', countdown ? 'lg:col-span-5' : 'lg:col-span-9')}>{moment}</div>}
                        {countdown && <CountdownCard countdown={countdown} go={go} className={moment ? 'lg:col-span-4' : 'lg:col-span-9'} />}
                    </div>
                )}
                <HubSlots service={service} go={go} capsule={data?.capsule ?? null} />
                <div data-testid="memories-hub-grid" className="grid auto-rows-min grid-cols-2 gap-3 lg:grid-cols-3">
                    {HUB_CARDS.map((card) => {
                        if (card.action === 'recap') return hero ? null : <RecapHubCard key={card.id} recap={recap} onOpenRecap={onOpenRecap} onRetry={onRetry} />;
                        if (card.parked) return <HubParkedCard key={card.id} card={card} />;
                        return <HubEntryCard key={card.id} card={card} line={hubCardLine(card, counts)} onOpen={() => go(card.route)} />;
                    })}
                </div>
            </div>
        </PaperGround>
```

with `const hero = recapFirst && recap.kind === 'open' ? recap : null;` and `const countdown = data?.countdown ?? null;`. The moment's loading skeleton (`MemoriesStatus`) keeps its place in the today row.
- `HubSlots` now renders only the capsule below the today row.
- At 960 × 640 the row is one column, so the countdown sits under the moment.
- Update `MemoriesHome`'s doc comment: the header with the same-time line, the hero in season, the today row, the grid at two columns below lg.

- [ ] **Step 7: Run the tests, then the gates.**

```bash
cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2/frontend && npx vitest run src/features/memories/home src/features/memories/MemoriesHome.test.tsx src/features/memories/MemoriesFeature.test.tsx src/features/memories/recap src/features/memories/memoriesLog.test.ts src/features/memories/shared src/i18n && npx tsc --noEmit && npm run lint && npx vitest run; cd .. && uv run pytest -q -p no:cacheprovider backend/tests/test_client_log_api.py
```

Expected: PASS. The backend check proves the fixture and the frontend lists agree.

- [ ] **Step 8: Commit.**

```bash
cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2 && git add frontend/src/features/memories/MemoriesHome.tsx frontend/src/features/memories/MemoriesHome.test.tsx frontend/src/features/memories/MemoriesFeature.tsx frontend/src/features/memories/MemoriesFeature.test.tsx \
  frontend/src/features/memories/home frontend/src/features/memories/shared/PageHeader.tsx frontend/src/features/memories/shared/PageHeader.test.tsx \
  frontend/src/features/memories/recap/RecapEntry.tsx frontend/src/features/memories/recap/RecapEntry.test.tsx frontend/src/features/memories/memoriesLog.ts backend/tests/fixtures/memories_log_codes.json \
  frontend/src/i18n/memoriesPaper.test.ts frontend/src/i18n/locales/en.json frontend/src/i18n/locales/ja.json frontend/src/i18n/locales/zh-TW.json frontend/src/i18n/locales/zh-CN.json frontend/src/i18n/locales/yue.json
git status --short   # add PersonalPosterPage.tsx and memoriesLog.test.ts by name only if Step 5 changed them
uv run git commit -F - <<'EOF'
feat(memories): lay the home on paper with a recap hero in season

The home uses the paper page header, with the same-time line under
its title. In December and January a hero tile shows the recap year
as a figure, the personal title line, Start the recap, My year, which
opens the personal poster directly and returns home, and a fan of up
to five photos. On This Day and the countdown share a today row with
a date stamp, a figure and the date, and every entry card has a
figure and a one-line description; the grid is two columns below lg.
EOF
```

---

## Task 3: The memoir

**Files:**
- Modify: `F/memoir/MemoirPage.tsx`, `F/memoir/MemoirPage.test.tsx`
- Modify: `F/memoir/MemoirHeader.tsx`, `F/memoir/MemoirHeader.test.tsx`
- Modify: `F/memoir/Binder.tsx`, `F/memoir/Binder.test.tsx`
- Modify: `F/memoir/CardTile.tsx`, `F/memoir/CardTile.test.tsx`
- Modify: `F/memoir/binderModel.ts` (+ its test file `binderModel.test.ts`)
- Modify: `L/*.json` (add `memories.paper.memoirSubtitle`, `memoirViews`, `togetherDays`, `daysToGo`; remove `memories.memoir.chipDays`), `frontend/src/i18n/memoriesPaper.test.ts`, `frontend/src/i18n/memoriesCore.test.ts`

**Interfaces:**
- Consumes:
  - `PageHeader`, `PaperGround`, `SectionHeading`, `PaperTile`, `PhotoCard`, `TextTabs`, `MemberPane variant="rail"`, `Figure`
  - `MemoirHeaderPayload`, `MemoirMember`, `BinderCard`
- Produces:
  - `daysToGo(card: BinderCard): number | null`
  - `MemoirHeader` props gain `progress?: { earned: number; total: number } | null`

### Steps

- [ ] **Step 1: Write the failing tests.** Append to `F/memoir/binderModel.test.ts`:

```ts
describe('daysToGo', () => {
    const card = (over: Partial<BinderCard>): BinderCard => ({
        key: 'anniv.365', earned: false, foil: false, rare: false, date: null, face: null, refs: [],
        progress: { current: 241, target: 365 }, years: null, detail: null, letter: null, ...over,
    } as BinderCard);

    it('is the days left of a locked anniversary card', () => {
        expect(daysToGo(card({}))).toBe(124);
    });
    it('is null for an earned card, a card without progress or a card that is not an anniversary', () => {
        expect(daysToGo(card({ earned: true }))).toBeNull();
        expect(daysToGo(card({ progress: null }))).toBeNull();
        expect(daysToGo(card({ key: 'count.messages.1000' }))).toBeNull();
    });
    it('is null once the target is reached (never 0 days to go)', () => {
        expect(daysToGo(card({ progress: { current: 365, target: 365 } }))).toBeNull();
    });
});
```

Read `BinderCard` in `types.ts` first and fill the literal with its real fields. The cast keeps the test honest if a field is optional.

Append to `F/memoir/CardTile.test.tsx` (read its render helper first):

```tsx
    it('a locked anniversary tile says how many days are left, as a quiet line (no figure)', async () => {
        await i18n.changeLanguage('zh-TW');
        renderTile({ key: 'anniv.365', earned: false, progress: { current: 241, target: 365 } });
        const tile = screen.getByTestId(/binder-card/);
        expect(screen.getByTestId('card-days-to-go')).toHaveTextContent('還有 124 天');
        expect(screen.getByTestId('card-days-to-go')).toHaveClass('text-secondary');
        expect(tile.querySelector('[data-figure-numeral]')).toBeNull();
        expect(tile).toHaveClass('border-dashed');
    });
```

Replace `renderTile` and the `binder-card` test id with whatever the file already uses. Read it first.

Replace the chip tests in `F/memoir/MemoirHeader.test.tsx`. **Existing assertions that change:**
- `shows her avatar, serif name and each chip as its own moment` → `shows her avatar in a photo card, her name as an h2 and the together figure`.
- `formats the numbers with the locale separators` (it reads `購読 1,204 日` from the first `memoir-chip`) → the same check through the figure.
- `hides every chip whose value is null` and `offers とある一日 as a chip button…` keep their intent with the new test ids.

The replacements:

```tsx
    it('shows her avatar in a photo card, her name as an h2 and together-for as a figure', async () => {
        await i18n.changeLanguage('zh-TW');
        render(<MemoirHeader header={{ ...headerPayload({ subscription_days: 376, nickname_count: 1707, voice_seconds: 3180 }), name: '空野 ひかり' }} onNames={vi.fn()} />);
        expect(screen.getByRole('heading', { level: 2, name: '空野 ひかり' })).toHaveAttribute('lang', 'ja');
        const photo = screen.getByTestId('photo-card');
        expect(photo).toHaveClass('hidden', 'md:inline-block');
        const together = screen.getByTestId('memoir-together');
        expect(together).toHaveTextContent('一起走了 376 天');
        expect(together.querySelector('[data-figure-numeral]')).toHaveTextContent('376');
        expect(together.querySelector('[data-figure-numeral]')).toHaveClass('text-memories-figure-sm');
    });

    it('lists the facts on one line: the names (a button), the voice and the 24 hours link', async () => {
        await i18n.changeLanguage('zh-TW');
        const onNames = vi.fn();
        render(<MemoirHeader header={{ ...headerPayload({ subscription_days: 376, nickname_count: 1707, voice_seconds: 3180 }), name: '空野 ひかり' }} onNames={onNames} onDay24={vi.fn()} />);
        const facts = screen.getByTestId('memoir-facts');
        await userEvent.click(within(facts).getByRole('button', { name: '她叫了你 1,707 次' }));
        expect(onNames).toHaveBeenCalled();
        expect(facts).toHaveTextContent('語音共 53 分');
        expect(within(facts).getByRole('button', { name: /她的 24 小時|24/ })).toBeInTheDocument();
    });

    it('shows the binder progress as a figure in a right block that drops below lg', async () => {
        await i18n.changeLanguage('zh-TW');
        render(<MemoirHeader header={{ ...headerPayload(), name: '空野 ひかり' }} progress={{ earned: 35, total: 43 }} onNames={vi.fn()} />);
        const block = screen.getByTestId('memoir-progress');
        expect(block).toHaveClass('hidden', 'lg:flex');
        expect(block.querySelector('[data-figure-numeral]')).toHaveTextContent('35');
        expect(block.querySelector('[data-figure-numeral]')).toHaveClass('text-memories-figure-sm');
        expect(within(block).getByText('卡冊')).toHaveClass('text-small', 'text-secondary');
        expect(within(block).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '35');
    });

    it('hides each fact whose value is null and the together figure when the days are null', () => {
        render(<MemoirHeader header={{ ...headerPayload({ subscription_days: null, nickname_count: null, voice_seconds: null }), name: '空野 ひかり' }} onNames={vi.fn()} />);
        expect(screen.queryByTestId('memoir-together')).toBeNull();
        expect(screen.getByTestId('memoir-facts')).toBeEmptyDOMElement();
    });
```

Before writing these:
- `headerPayload` in `memoir/__fixtures__.ts` takes chip overrides only (`Partial<MemoirHeaderPayload['chips']>`), and its default name is real. So every test builds `{ ...headerPayload({ …chips }), name: '空野 ひかり' }`.
- Read the day24 key's zh-TW value, so you know the exact button name to use in place of the regex.
- Use the voice copy that `voiceChip(3180)` gives (53 min).

`MemoirPage.test.tsx`: read it first. **Existing assertions that change:**
- Line-level checks `getByRole('button', { name: '生写真帳' })` with `aria-pressed` still pass, because `TextTabs` buttons keep `aria-pressed`.
- If a test reads the pane's trailing `… / 43 枚` text, change it to `35 / 43` (`memories.paper.railProgress`, no unit).

Add:

```tsx
    it('heads the page with the member count as the subtitle and uses the paper rail', async () => {
        renderPage();
        await screen.findByRole('heading', { level: 1 });
        expect(screen.getByTestId('memories-page-header')).toHaveTextContent(/\d+ 人 ・ ひとりずつの生写真帳とタイムライン/);
        expect(screen.getByTestId('memories-page-memoir')).toHaveAttribute('data-memories-paper');
        expect(screen.getByRole('group', { name: '生写真帳とタイムライン' })).toBeInTheDocument();
    });
```

The file runs in ja; check its `beforeAll`. The old `Pill` group had no label, so `TextTabs` uses the new key `memories.paper.memoirViews` (ja `生写真帳とタイムライン`).

`Binder.test.tsx`: the shelf headings stay `level: 3`, the `binder-shelf-subtitle` test id stays (through `captionTestId`), and each `section` keeps `aria-labelledby="binder-shelf-<key>"` (through `id`). So nothing existing changes. Add one check that each shelf heading's rule exists, `expect(within(shelf).getByTestId('section-rule')).toBeInTheDocument()`, and one that the section is named by its heading, `expect(screen.getAllByRole('region')[0]).toHaveAccessibleName(/.+/)`. Use the shelf query the file already uses.

Strings: add `memoirSubtitle`, `memoirViews`, `togetherDays` and `daysToGo` to the five locales and to `MEMORIES_PAPER_KEYS`. Add `memoirSubtitle`, `togetherDays` and `daysToGo` to `MEMORIES_PAPER_EN_PLURALS`. Remove `memories.memoir.chipDays` from the five locales. Remove `'memories.memoir.chipDays'` from `MEMORIES_CORE_KEYS` and the ja reference line `expect(lookup(ja, 'memories.memoir.chipDays')).toBe('購読 {{days, number}} 日');` from `frontend/src/i18n/memoriesCore.test.ts`; the replacement is the ja pin added here:

```ts
        expect(lookup(ja, 'memories.paper.togetherDays')).toBe('一緒に歩いて {{count, number}} 日');
        expect(lookup(ja, 'memories.paper.daysToGo')).toBe('あと {{count, number}} 日');
        expect(lookup(ja, 'memories.paper.memoirViews')).toBe('生写真帳とタイムライン');
```

Grep first, so nothing else still reads the removed key: `grep -rn "chipDays" frontend/src docs`. Only `MemoirHeader.tsx` and the two test files may hit.

- [ ] **Step 2: Run them and see them fail.**

```bash
cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2/frontend && npx vitest run src/features/memories/memoir src/i18n/memoriesPaper.test.ts src/i18n/memoriesCore.test.ts; cd ..
```

Expected: FAIL. `daysToGo` is not exported, and there is no figure, `memoir-facts` or subtitle.

- [ ] **Step 3: Implement.** In `binderModel.ts`:

```ts
/**
 * Days left until a locked anniversary card is earned (spec 3.2 "days to go"): the card's own
 * day progress (`M/cards.py` `_anniversary_cards`: `current` = today's day number, `target` = the
 * anniversary's). Null for any other card, an earned one, or one already at its target. Only the
 * anniversaries have a date known in advance.
 */
export function daysToGo(card: BinderCard): number | null {
    if (card.earned || !card.progress || !card.key.startsWith('anniv.')) return null;
    const left = card.progress.target - card.progress.current;
    return left > 0 ? left : null;
}
```

`CardTile.tsx`, for an unearned card:
- The outer element uses `PaperTile locked` classes (dashed `border-memories-silhouette`, transparent). It already has the dashed silhouette, so swap only what differs.
- When `daysToGo(card)` is a number, render `<p data-testid="card-days-to-go" className="text-caption tabular-nums text-secondary">{t('memories.paper.daysToGo', { count: n })}</p>` above the existing progress bar. It is a quiet line, not a `Figure`: a shelf would otherwise hold several accent figures.
- The bar and the condition text stay.
- Earned tiles do not change.

`Binder.tsx`: each shelf's title-plus-subtitle becomes `<SectionHeading title={title} caption={subtitle} level={3} lang="ja" id={`binder-shelf-${shelf.key}`} captionTestId="binder-shelf-subtitle" />`, with the same `SHELF_COPY` values. The `section`'s `aria-labelledby` stays. The row of `CardTile`s does not change.

`MemoirHeader.tsx`:
- Replace the chip row with:
  - her photo, about 112 × 144 as in `pages.html`: `<PhotoCard index={0} className="hidden md:inline-block">`. Inside it, the photo is a plain `<img src={resizedAvatarUrl(header.avatar_url, width)} alt="" className="block h-36 w-28 rounded-xs object-cover" />` (`AVATAR_PX` becomes 112). Use `Avatar` instead only if it can draw a square at that size: read `D/primitives/Avatar.tsx`. Without an avatar URL, draw `Avatar size="xl" decorative`;
  - the `h2` name (unchanged);
  - `{days !== null && <span data-testid="memoir-together"><Figure value={days} phrase={t('memories.paper.togetherDays', { count: days })} size="sm" /></span>}`;
  - `<p data-testid="memoir-facts" className="flex flex-wrap items-center gap-x-2 text-small text-secondary">`, holding the names fact (a text button, `hover:text-primary`, focus ring), the voice text and the day24 text button with a `ChevronRight`, separated by aria-hidden `t('memories.paper.dot')` spans placed only between present items.
- At the right, when `progress && progress.total > 0`:
  - `<div data-testid="memoir-progress" className="hidden shrink-0 flex-col items-end gap-2 lg:flex">`;
  - inside it, `<span className="text-small text-secondary">{t('memories.memoir.tabBinder')}</span>`, `<Figure value={progress.earned} phrase={t('memories.memoir.progress', { earned: progress.earned, total: progress.total })} size="sm" />`, and a bar `<div role="progressbar" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.earned} aria-label={t('memories.memoir.tabBinder')} className="h-1.5 w-40 overflow-hidden rounded-pill bg-sunken"><div className="h-full rounded-pill bg-accent" style={{ width: `${(100 * progress.earned) / progress.total}%` }} /></div>`. The fill is state, so the accent is allowed.
- Drop `CHIP` and `CHIP_BUTTON`.

`MemoirHeaderPlaceholder` keeps its shapes, sized to the new header: one circle, then three lines.

`MemoirPage.tsx`:
- The root becomes `PaperGround` (keeping `data-testid` and `data-service`).
- `PageHeader` gets `subtitle={members ? t('memories.paper.memoirSubtitle', { count: members.length }) : undefined}`.
- `MemberPane` gets `variant="rail"`, and `Trailing` renders `t('memories.paper.railProgress', { earned, total })` in place of `memories.memoir.progress` (the graduated `Flower2` mark stays).
- `MemoirHeader` gets `progress={selected?.progress ?? null}`.
- The tab `Pill`s become `<TextTabs label={t('memories.paper.memoirViews')} tabs={[{ id: 'binder', label: t('memories.memoir.tabBinder') }, { id: 'timeline', label: t('memories.memoir.tabTimeline') }]} selected={tab === 'binder' || tab === 'timeline' ? tab : null} onSelect={(id) => pickTab(id as MemoirTab)} />`.
- The pane keeps its scroll behaviour.

Update the doc comments of `MemoirPage` and `MemoirHeader`.

Fixed layout check: the timeline tab keeps its month rail fixed at the bottom. With the 96 px header and the taller member hero, check in the dev server at 960 × 640 that the rail stays visible without a page scroll. If it does not, the hero's facts line wraps under the name and the photo is already hidden below md; record the result in the commit body. Task 6 repeats the check.

- [ ] **Step 4: Run the tests, then the gates.**

```bash
cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2/frontend && npx vitest run src/features/memories/memoir src/features/memories/shared src/i18n && npx tsc --noEmit && npm run lint && npx vitest run; cd ..
```

Expected: PASS.

- [ ] **Step 5: Commit.**

```bash
cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2 && git add frontend/src/features/memories/memoir/MemoirPage.tsx frontend/src/features/memories/memoir/MemoirPage.test.tsx frontend/src/features/memories/memoir/MemoirHeader.tsx frontend/src/features/memories/memoir/MemoirHeader.test.tsx \
  frontend/src/features/memories/memoir/Binder.tsx frontend/src/features/memories/memoir/Binder.test.tsx frontend/src/features/memories/memoir/CardTile.tsx frontend/src/features/memories/memoir/CardTile.test.tsx \
  frontend/src/features/memories/memoir/binderModel.ts frontend/src/features/memories/memoir/binderModel.test.ts \
  frontend/src/i18n/memoriesPaper.test.ts frontend/src/i18n/memoriesCore.test.ts frontend/src/i18n/locales/en.json frontend/src/i18n/locales/ja.json frontend/src/i18n/locales/zh-TW.json frontend/src/i18n/locales/zh-CN.json frontend/src/i18n/locales/yue.json
uv run git commit -F - <<'EOF'
feat(memories): give the memoir a member hero on paper

Her page opens with her photo, her name and how many days the fan
has walked with her, drawn as a figure; the names, voice and her 24
hours sit on one quiet line, and the binder progress is a figure and
a bar at the right. The tabs are serif text tabs, the shelves have
section headings, the member rail shows each binder count at its
right edge, and a locked anniversary card says how many days are
left. The subscribed-days pill and its string are gone.
EOF
```

---

## Task 4: The calendar and the album

**Files:**
- Modify: `F/calendar/CalendarAlbumPage.tsx`, `F/calendar/CalendarAlbumPage.test.tsx`, `F/calendar/DayCell.tsx`, `F/calendar/DayCell.test.tsx`
- Modify: `F/album/AlbumPage.tsx`, `F/album/AlbumPage.test.tsx`, `F/album/MonthSection.tsx`, `F/album/PolaroidCover.tsx` (the `h2` it held goes)
- Modify: `L/*.json` (`memories.paper.calendarLine`, `calendarToday`, `albumSubtitle`), `frontend/src/i18n/memoriesPaper.test.ts`

**Interfaces:**
- Consumes:
  - `PageHeader`, `PaperGround`, `MonthHeading`, `monthHeadingPhrase`, `MemberPane variant="rail"`, `PhotoCard`
  - `MonthTitleButton` `children`
  - `jstNow()`
- Produces:
  - `DayCell` props gain `today?: boolean`
  - `calendarPhotoDays(days: readonly CalendarDay[]): number` in `F/calendar/CalendarAlbumPage.tsx` (exported for its test)
  - `MonthGrid` (in `CalendarAlbumPage.tsx`) gains `onPhotoDays?: (n: number | null) => void`

### Steps

- [ ] **Step 1: Write the failing tests.** In `F/calendar/DayCell.test.tsx`, **replace** the two tests that assert the old structure:
- `leaves a day without data grey and not clickable` asserts `bg-sunken`. It becomes:

```tsx
    it('leaves a day without data as a paper cell with its numeral, not clickable', () => {
        render(<DayCell cell={cellOf('2024-09-17')} data={undefined} onOpen={vi.fn()} />);
        expect(screen.queryByRole('button')).toBeNull();
        const cell = screen.getByTestId('calendar-cell-2024-09-17');
        expect(cell).toHaveClass('bg-memories-paper', 'border', 'border-memories-paper');
        expect(cell).not.toHaveClass('bg-sunken');
        expect(cell.textContent).toBe('17');
    });
```

- `fades an out-of-month cell` asserts `opacity-60`. It becomes:

```tsx
    it('does not draw a neighbouring month’s day (an empty, hidden cell keeps the grid)', () => {
        const outside = SEPT[41];
        expect(outside.inMonth).toBe(false);
        render(<DayCell cell={outside} data={undefined} onOpen={vi.fn()} />);
        const cell = screen.getByTestId(`calendar-cell-${outside.dateStr}`);
        expect(cell).toHaveAttribute('data-outside');
        expect(cell).toHaveAttribute('aria-hidden', 'true');
        expect(cell).toBeEmptyDOMElement();
    });
```

Add:

```tsx
    it('a day with data but no photo is a paper button with its numeral', () => {
        render(<DayCell cell={cellOf('2024-09-16')} data={calendarDay('2024-09-16', 2)} onOpen={vi.fn()} />);
        expect(screen.getByTestId('calendar-cell-2024-09-16')).toHaveClass('bg-memories-paper', 'border-memories-paper');
        expect(screen.getByRole('button')).toBeInTheDocument();
    });

    it('a photo day keeps the photo with a white number chip', () => {
        render(<DayCell cell={cellOf('2024-09-14')} data={calendarDay('2024-09-14', 2, cellPhoto(41, '2024-09-14'))} onOpen={vi.fn()} />);
        expect(screen.getByText('14')).toHaveClass('bg-card');
    });

    it('rings today and marks it as the current date', () => {
        render(<DayCell cell={cellOf('2024-09-14')} data={calendarDay('2024-09-14', 1)} today onOpen={vi.fn()} />);
        const cell = screen.getByTestId('calendar-cell-2024-09-14');
        expect(cell).toHaveAttribute('aria-current', 'date');
        expect(cell).toHaveClass('ring-2', 'ring-accent');
    });
```

The weekend and holiday tone tests and the member dot tests do not change.

Append to `F/calendar/CalendarAlbumPage.test.tsx`:

```tsx
    it('heads the calendar with "Open any day", the member picker at the right and the month as a figure', async () => {
        renderPage();
        await waitFor(() => expect(within(cell('2024-09-14')).getByRole('button')).toBeInTheDocument());
        const header = screen.getByTestId('memories-page-header');
        expect(header).toHaveTextContent('Open any day');
        expect(within(header).getByRole('combobox')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /September 2024/ })).toBeInTheDocument();
    });

    it('says how many days of the month kept a photo, and today’s date in this month', async () => {
        renderPage();
        await waitFor(() => expect(within(cell('2024-09-14')).getByRole('button')).toBeInTheDocument());
        expect(screen.getByTestId('calendar-quiet-line')).toHaveTextContent('1 day with photos this month');
        expect(screen.getByTestId('calendar-quiet-line')).toHaveTextContent('today 9.20');
        expect(screen.getByTestId('memories-page-header')).not.toContainElement(screen.getByTestId('calendar-quiet-line'));
        expect(cell('2024-09-20')).toHaveAttribute('aria-current', 'date');
    });
```

The fixture month has a photo on the 14th only; check `monthPayload` in `calendar/__fixtures__.ts`. The system time is 2024-09-20 JST. Use the member `Select` primitive's real role: read `frontend/src/design/primitives/Select.tsx`. It is `combobox` for a native select or a listbox button, so use whichever it renders. **Existing assertions:**
- The weekday header test and the `button name /September 2024/` checks still pass: `MonthTitleButton` keeps the title as screen-reader text.
- The "says so when the month has no memories, and never prints 0" test also needs the quiet line to be absent when the count is 0. Add `expect(screen.queryByTestId('calendar-quiet-line')).toBeNull()` there.

In `F/album/AlbumPage.test.tsx`, **change** the assertions that read the old structure:
- At the `old` section (`expect(old).toHaveClass('bg-sunken')`): becomes `expect(old).toHaveClass('border', 'border-memories-paper'); expect(old).not.toHaveClass('bg-sunken');`.
- `shows the month label once when the cover has no words` keeps its three expectations unchanged: `MonthHeading` is the h2, and in en it draws "October 2026" once.
- The `labels a cover without words with the month only` test: read it. If it asserts the polaroid holds the `h2`, it becomes "the polaroid holds no heading; the month heading is the band's h2": `expect(within(within(bare).getByTestId('album-polaroid')).queryByRole('heading')).toBeNull()`.

Add:

```tsx
    it('heads the album with the picture count and moves the filter pills into the header', async () => {
        renderAlbum();
        const header = await screen.findByTestId('memories-page-header');
        await waitFor(() => expect(header).toHaveTextContent(/photos · leaf through them month by month/));
        expect(within(header).getByRole('button', { name: /Photos/ })).toHaveAttribute('aria-pressed');
    });

    it('gives every month band an h2 month heading with its count', async () => {
        renderAlbum();
        const band = await screen.findByTestId('album-month-2026-10');
        expect(within(band).getByRole('heading', { level: 2, name: 'October 2026' })).toBeInTheDocument();
        expect(within(band).getByTestId('month-heading-count')).toHaveTextContent(/photos?/);
    });

    it('uses the paper rail with the total on the Everyone row', async () => {
        renderAlbum();
        const all = await screen.findByRole('button', { name: /Everyone/ });
        expect(all.querySelector('.ml-auto')).not.toBeNull();
    });
```

Use the filter key's real en label (read `FILTERS` in `AlbumPage.tsx`) and the file's own fixture months.

Strings: add `calendarLine`, `calendarToday` and `albumSubtitle` to the five locales, `MEMORIES_PAPER_KEYS` and `MEMORIES_PAPER_EN_PLURALS` (`calendarLine` and `albumSubtitle` are plurals).

- [ ] **Step 2: Run them and see them fail.**

```bash
cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2/frontend && npx vitest run src/features/memories/calendar src/features/memories/album src/i18n/memoriesPaper.test.ts; cd ..
```

Expected: FAIL.

- [ ] **Step 3: Implement the calendar.** In `DayCell.tsx`:
- Add a `today?: boolean` prop.
- An out-of-month cell becomes `<div data-testid=… data-outside="" aria-hidden="true" className="min-h-0 min-w-0" />`, with no corner.
- A day without data becomes `rounded-md border border-memories-paper bg-memories-paper` with the corner. Its numeral stays `text-muted` (4.76:1 on paper).
- A day with data:
  - The outer `div` is `relative … rounded-md`. It is `bg-card shadow-card` when it has a photo, and `border border-memories-paper bg-memories-paper` when it has none.
  - When `today`, the outer cell gets `aria-current="date"` and `ring-2 ring-accent`.
  - The number chip on a photo is `bg-card` (white) in place of `bg-frost backdrop-blur-frost`; the holiday chip keeps frost.
- Update the doc comment: paper cells, no neighbouring days, today's ring. Neighbouring days carry no weekend colour, because they are not drawn.

The High Contrast rule for `[aria-current="date"]` already exists.

In `CalendarAlbumPage.tsx`:
- The root becomes `PaperGround`.
- `PageHeader`: `subtitle={t('memories.paper.descCalendar')}` and `right={<the member Select, moved here unchanged>}`. It gets no children.
- The month's days are loaded inside `MonthGrid` (`useMemoriesQuery('calendar', …)`), not in the page, so the count comes up from it:
  - `MonthGrid` gains `onPhotoDays?: (n: number | null) => void`.
  - An effect in `MonthGrid` reports `shown && !busy ? calendarPhotoDays(shown.days) : null`, using the grid's own names for the shown month and its busy flag. It reports null while another month loads, so a stale count never shows.
  - The page keeps `const [photoDays, setPhotoDays] = useState<number | null>(null);` and passes `onPhotoDays={setPhotoDays}`.
- The quiet line sits at the right of the month row, as in `pages.html`: it is the last child of the toolbar row (`OlderMonthButton` / `MonthTitleButton` / `NewerMonthButton`):

```tsx
    {photoDays !== null && photoDays > 0 && (
        <p data-testid="calendar-quiet-line" className="ml-auto text-small text-secondary">
            {t('memories.paper.calendarLine', { count: photoDays })}
            {todayInMonth && (<><span aria-hidden="true"> {t('memories.paper.dot')} </span>{t('memories.paper.calendarToday', { date: `${now.month}.${now.day}` })}</>)}
        </p>
    )}
```

- Add near the top of the module:

```ts
/** Days of the month that kept a photo (the quiet line's count). */
export function calendarPhotoDays(days: readonly CalendarDay[]): number {
    return days.filter((d) => d.photo !== null).length;
}
```

- In the page: `const now = jstNow();` and `const todayInMonth = month === `${now.year}-${String(now.month).padStart(2, '0')}`;`. They are computed in render; the page re-renders on route change, which is enough.
- The toolbar keeps `OlderMonthButton` / `MonthTitleButton` / `NewerMonthButton`. `MonthTitleButton` gets `children={<MonthHeading month={month} as="span" size="lg" />}` (84 px, as in the mock) and keeps `title` (the screen-reader title).
- `today` is computed inside `MonthGrid`: `const now = jstNow(); const pad = (n: number) => String(n).padStart(2, '0'); const todayStr = `${now.year}-${pad(now.month)}-${pad(now.day)}`;`. The grid passes `today={cell.dateStr === todayStr}` to each `DayCell`.
- The grid keeps `useCellPx` and fills the remaining height. The header grows by about 40 px and the 84 px figure row by about 50 px, so cells get smaller, but there is still no page scroll. Check this in the dev server at 960 × 640 and record it in the commit body; Task 6 repeats it. If the grid would scroll there, the figure drops to `size="md"` below lg (`lg:` variants on the `MonthHeading` wrapper), and the commit body says so.

- [ ] **Step 4: Implement the album.** In `AlbumPage.tsx`:
- The root becomes `PaperGround`.
- `PageHeader` gets:
  - `subtitle={total > 0 ? t('memories.paper.albumSubtitle', { count: total }) : undefined}`, where `total` is the value the page already computes for the all row;
  - `right={<>{FILTERS.map(… the same Pill code …)}</>}`, with the pills unchanged.
- The `AlbumPregenBar` stays in the content column, in a `shrink-0 px-4` row of its own, rendered only when active (read its component; it already hides itself when idle).
- `MemberPane` gets `variant="rail"`.

In `MonthSection.tsx`:
- The band drops `bg-sunken` when there is no tint and becomes `border border-memories-paper`. The cover tint branch stays (open question 3 in the notes).
- The heading: replace `{hasWords && <h2 …>{label}</h2>}` with `<MonthHeading month={month} count={summary.count} size="md" />` (64 px, as in the mock), always rendered.

In `PolaroidCover.tsx`:
- Remove the `h2` that held the label when there are no words. A cover with words keeps them as the caption; a cover without words has no caption.
- Correct its doc comment, which says "the polaroid can hold the band's h2".
- It keeps its `-rotate-1`, its classes and `COVER_PX`; those classes already are the paper border, the polaroid shadow and a tilt.

Update the doc comments in `MonthSection.tsx` ("the month label is the band's heading").

- [ ] **Step 5: Run the tests, then the gates.**

```bash
cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2/frontend && npx vitest run src/features/memories/calendar src/features/memories/album src/core/calendar src/i18n && npx tsc --noEmit && npm run lint && npx vitest run; cd ..
```

Expected: PASS.

- [ ] **Step 6: Commit.**

```bash
cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2 && git add frontend/src/features/memories/calendar/CalendarAlbumPage.tsx frontend/src/features/memories/calendar/CalendarAlbumPage.test.tsx frontend/src/features/memories/calendar/DayCell.tsx frontend/src/features/memories/calendar/DayCell.test.tsx \
  frontend/src/features/memories/album/AlbumPage.tsx frontend/src/features/memories/album/AlbumPage.test.tsx frontend/src/features/memories/album/MonthSection.tsx frontend/src/features/memories/album/PolaroidCover.tsx \
  frontend/src/i18n/memoriesPaper.test.ts frontend/src/i18n/locales/en.json frontend/src/i18n/locales/ja.json frontend/src/i18n/locales/zh-TW.json frontend/src/i18n/locales/zh-CN.json frontend/src/i18n/locales/yue.json
uv run git commit -F - <<'EOF'
feat(memories): lay the calendar and the album on paper

The calendar header says Open any day with the member picker at the
right, the month is a serif figure, and a quiet line says how many
days kept a photo and what today is. Days without photos are paper
cells, neighbouring months are not drawn and today has a ring. The
album header carries the picture count and the filters, the rail
shows the totals at the right edge, and every month band has a month
heading with its count.
EOF
```

---

## Task 5: The other pages, the changelog and the docs

**Files:**
- Modify: `F/favorites/FavoritesPage.tsx`, `F/radio/RadioPage.tsx`, `F/onThisDay/OnThisDayPage.tsx`, `F/calendar/DayPage.tsx`, `F/gacha/GachaPage.tsx`, `R/RecapEntry.tsx`
- Modify the tests: `F/favorites/FavoritesPage.test.tsx`, `F/radio/RadioPage.test.tsx`, `F/onThisDay/OnThisDayPage.test.tsx`, `F/calendar/DayPage.test.tsx`, `F/gacha/GachaPage.test.tsx`, `R/RecapEntry.test.tsx` (one check each)
- Modify: `CHANGELOG.md`, `docs/superpowers/specs/2026-12-18-memories-paper-uplift-design.md` (an "As built" paragraph), `docs/design/DESIGN_SYSTEM.md`

**Interfaces:**
- Consumes: `PageHeader` (`tone`), `PaperGround`.
- Produces: nothing new.

### Steps

- [ ] **Step 1: Write the failing checks.** Add one test to each page test file. Read each file's render helper and language first. The pattern:

```tsx
    it('lies on the paper under the Memories page header', async () => {
        renderPage();
        expect(await screen.findByTestId('memories-page-header')).toBeInTheDocument();
        expect(screen.getByTestId('memories-page-favorites')).toHaveAttribute('data-memories-paper');
        expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    });
```

Use each page's own root test id: favorites, onThisDay, day, gacha (`F/gacha/GachaPage.test.tsx` exists; the page is parked, but its own test still renders it). For the radio:

```tsx
    it('wears the night header over its own page', async () => {
        renderPage();
        expect(await screen.findByTestId('memories-page-header')).toHaveClass('bg-memories-night');
        expect(screen.getByTestId('memories-page-radio')).toHaveAttribute('data-memories-paper');
    });
```

For `R/RecapEntry.test.tsx` (the member list view), add no new focus test: a plain mount focuses nothing. The list heading takes focus only after the opening ends or after Back from a member, and existing tests cover both.

**Existing assertions that change in `R/RecapEntry.test.tsx`:**
- Every test that finds the list heading by `{ level: 2, … }` changes to `level: 1`; `grep -n "level: 2" frontend/src/features/memories/recap/RecapEntry.test.tsx` lists them. This includes the focus tests after the opening and after Back from a member, and Task 2's "not offered: the list shows".
- Any test that asserts the ghost Back button's class (as opposed to its name) changes to the `PageHeader` Back.
- To one of the focus tests, add `expect(screen.getByTestId('memories-page-header')).toContainElement(h1)`, where `h1` is the heading it already holds.

Plan A added tests here; never reorder them.

`DayPage.test.tsx` already asserts the `h1` date, and it still passes.

- [ ] **Step 2: Run them and see them fail.**

```bash
cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2/frontend && npx vitest run src/features/memories/favorites src/features/memories/radio src/features/memories/onThisDay src/features/memories/calendar/DayPage.test.tsx src/features/memories/recap/RecapEntry.test.tsx; cd ..
```

Expected: FAIL, because there is no `data-memories-paper` and no page header in `RecapEntry`.

- [ ] **Step 3: Implement.**
- **Favorites, On This Day, Day and gacha:** the root `div` becomes `PaperGround` with the same test id, `data-service` and layout classes.
  - The favorites cork body stays `bg-memories-cork` inside it.
  - On This Day keeps its right controls in `PageHeader`'s `right`.
- **Radio:** the root becomes `PaperGround` (paper), and `PageHeader` gets `tone="night"`; the `Station` keeps its night surface.
- **`R/RecapEntry.tsx`, list view only:**
  - Replace the ghost Back button and the list `header` with `<PageHeader service={service} title={t('recap.entry.heading')} onBack={onBack} right={<the year chevrons, unchanged>}>{the partial line, unchanged}</PageHeader>`.
  - Change both `querySelector<HTMLElement>('h2')` focus calls to `'h1'`.
  - Wrap the list view's root in `PaperGround`.
  - Read the file first. Plan A added the "My {year}" entry card here: leave it and its focus code alone. If `recap.entry.heading` is no longer the list's heading key after Plan A, use whatever key the list's `h2` shows now.
  - The player and the poster views do not change.

Fixed layout check (dev server, 960 × 640, with the 96 px header): the radio station, the On This Day year strip and the favourites board fit without a page scroll. Record the result in the commit body; Task 6 repeats it.

- [ ] **Step 4: Changelog, spec and docs.**
  - In `CHANGELOG.md`, under `[Unreleased]` → `### Changed` (a restyle of existing pages, not a new feature), add one entry. Create the `### Changed` heading under `[Unreleased]` if it is missing, in Keep a Changelog order (after `### Added`). Read the section first and keep Plan A's and Plan B's entries as they are:

```markdown
- **Memories pages feel like paper now.** Every page sits on warm paper with a soft wash of your group's colour, a calm header and the key numbers drawn large. In December and January the home opens with your year in review, and member pages, the calendar and the album show how long you have walked together and what each month kept.
```

  - In the spec, add "As built (R7)" at the end. It names:
    - the shared pieces and where they live;
    - the hero's fan source (the album's cached months, season only);
    - the seam hook `usePersonalOffer`, and "My year" opening the personal poster directly (surface `home`, Back returns home);
    - the naming difference with Plan A, kept on purpose: the home link says 我的年表 / わたしの一年 (from the approved mock), while Plan A's card says 我的{{year}};
    - the countdown's date line omits the mock's "到時候會提醒你" (nothing in this wave promises a reminder);
    - the calendar count (member dots, no photo count);
    - the kept album tint;
    - the radio's night header on a paper page;
    - that Day24, Then and now and the names list are memoir tabs, not pages, so they have no own header.
  - In `DESIGN_SYSTEM.md`, the "Memories paper" subsection (Task 1) gets a "Where it is used" list: home, memoir, calendar, album, favorites, radio (night header), On This Day, Day, gacha, the recap member list.

- [ ] **Step 5: Run the tests, then the gates.**

```bash
cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2/frontend && npx vitest run src/features/memories && npx tsc --noEmit && npm run lint && npx vitest run && npm run build; cd ..
```

Expected: PASS, and the build succeeds.

- [ ] **Step 6: Commit.**

```bash
cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2 && git add frontend/src/features/memories/favorites/FavoritesPage.tsx frontend/src/features/memories/radio/RadioPage.tsx frontend/src/features/memories/onThisDay/OnThisDayPage.tsx frontend/src/features/memories/calendar/DayPage.tsx frontend/src/features/memories/gacha/GachaPage.tsx frontend/src/features/memories/recap/RecapEntry.tsx \
  frontend/src/features/memories/favorites/FavoritesPage.test.tsx frontend/src/features/memories/radio/RadioPage.test.tsx frontend/src/features/memories/onThisDay/OnThisDayPage.test.tsx frontend/src/features/memories/calendar/DayPage.test.tsx frontend/src/features/memories/gacha/GachaPage.test.tsx frontend/src/features/memories/recap/RecapEntry.test.tsx \
  CHANGELOG.md docs/superpowers/specs/2026-12-18-memories-paper-uplift-design.md docs/design/DESIGN_SYSTEM.md
uv run git commit -F - <<'EOF'
feat(memories): bring the other pages onto paper

Favorites, On This Day, the day view, the gacha and the recap member
list now share the paper ground and the Memories page header; the
radio wears a night header. The recap list's heading is the page's
h1 and takes the focus as before. The changelog, the spec's as-built
notes and the design system say where the paper is used.
EOF
```

---

## Task 6: Verification (controller)

The controller runs this task, not an implementer subagent.

- [ ] **Step 1: The whole suites and gates.**

```bash
cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2/frontend && npx tsc --noEmit && npm run lint && npx vitest run && npm run build; cd .. && uv run pytest -q -p no:cacheprovider && uv run ruff check backend tests tooling && uv run mypy backend
```

Expected: all green. The backend is unchanged, so its run proves only that the poster wave is still green.

- [ ] **Step 2: Structural review.** Check each of these:
- `git diff <R7 base>..HEAD --stat -- backend` (the base recorded in Task 1 Step 1) shows only `backend/tests/fixtures/memories_log_codes.json` (the `home` surface).
- `grep -rn "md:grid-cols-3" frontend/src/features/memories` prints nothing.
- `grep -rn "chipDays" frontend/src` prints nothing.
- Every `PageHeader` call passes `service`.
- Each page has exactly one `h1`: open each page in the dev server and run `document.querySelectorAll('h1').length`.
- `D/guard.test.ts` baselines did not rise.
- The forced-colours block still has two `forced-color-adjust: none`.

- [ ] **Step 3: Dev-server pass at the two window sizes.** Run the dev build against the invented demo data. Never open a real database.
  - At 1280 × 800 and at the 960 × 640 minimum, visit home (in and out of season, by freezing the date with the dev clock override if one exists; otherwise check the home's season branch through its test only), memoir, calendar, album, favorites, radio, On This Day, Day and the recap list.
  - Confirm on each page:
    - no new page-level scroll: the calendar grid still fits; the memoir timeline's month rail, the radio station, the On This Day year strip and the favourites board stay in view;
    - the home matches `home.html` part by part: header with the same-time line, hero tile (year figure, title, people line, Start, My year, fan), today row (stamp and photo beside the countdown's figure, occasion and date), cards with figure and description, cork with washi, night with ON AIR, dashed parked gacha;
    - the memoir, calendar and album match `pages.html` part by part;
    - "My year" opens the personal poster directly, and Back returns to the home;
    - the fan and the memoir right block are gone at 960;
    - the grid is two columns at 960 and three at 1280;
    - the eyebrow names the group.
  - Repeat with Windows High Contrast (Aquatic) through the emulation used in the 0.5.0 audit: no wash, tile borders visible, selected rail row and today ring in system colours.

- [ ] **Step 4: Real-data look (owner's machine, read-only).** Build the verify copy as in earlier waves and open the paper pages on the owner's real archive. Compare against the mock-ups for proportion only. Note any page where a long member name, a five-digit count or a Cantonese subtitle truncates badly, and file each as a minor. Never copy a real name, message or screenshot into the repo.

- [ ] **Step 5: Report.** Write the ledger entry in `.superpowers/sdd/progress.md` with:
- the commit list;
- the test counts;
- the answers to the open questions in `.superpowers/sdd/r7-plan-notes.md` as the owner decided them;
- the minors found in Step 4.
