# Recap posters — Plan B: the member poster styles (Title page, Year map, Twelve months), the style picker and Soft focus Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The member poster page offers four styles in place of one: the existing Sentence style, a Title page (her photo over the year, three facts and one line of hers), a Year map (the year's grid, three pinned days, no photo and none of her words) and Twelve months (the month-best photos in a 4 × 3 grid). A row of pills above the preview picks the style, listing only the styles the recap can draw; the style is kept for the session. "Blur the photo" becomes a light **Soft focus**, made once as a bitmap and used by the preview and the export alike. The 32 px frost and the **Share version** preset are removed everywhere. The line about her original photo shows whenever the style on screen draws a photo. Every style saves at 1080 × 1350.

**Architecture:** The backend serves what the styles need in the recap payload's `poster` block (`PAYLOAD_VERSION` 7 → 8): `styles` (the drawable styles, in picker order), `facts` (up to three Title page facts, chosen by fixed floors), `phrase` (her most-said phrase when it is at most 26 display columns) and `counts` (messages and photos, for the Year map's footnote). The poster block is no longer null when the recap has no sentence or no photo: it is null only when no style can be drawn. The month photos are not served again: Twelve months reads the cover's film strip. The fan's letters are read for the `letters` fact, and each room's `letters.json` joins the cache key. The rules live in `M/recap_slides.py` (a rule module; Plan A has already moved `RULES_VERSION` to 33, so Plan B re-pins the digest at 33 and does not bump). On the frontend, three pure views under `R/poster/styles/` draw the new styles in poster units (448 × 560) beside the unchanged `PosterView`, sharing a `PosterFoot` extracted from it; `R/poster/posterStyles.ts` holds the pure rules (available styles, controls per style, the session memory, the line of hers, the pins, the month tiles). `R/poster/softFocus.ts` and `R/poster/useSoftFocus.ts` replace `R/share/sharePhotos.ts` and `R/poster/useFrosted.ts`. `PosterPage` learns the style: which controls apply, which nodes the export copy draws, which photos are softened, and the `style` / `soft` fields of its log lines.

**Tech Stack:** Backend: Python (uv), FastAPI, SQLite, structlog, pytest + time-machine. Frontend: React 18 + TypeScript, Vite, Tailwind with design tokens (`frontend/src/design/`), i18next (five locales), vitest + Testing Library + msw, `html-to-image` for the export, Playwright's headless Chromium for the gallery shots.

## Global Constraints

Standing rules (`.superpowers/sdd/r6-decisions.md` §4, after the R5 plan's list, updated for this wave):

- `uv` only (`uv run pytest`, never pip / bare python). Commits with `uv run git commit`, Conventional
  Commits per `docs/DOC_FORMATS.md` (subject ≤ 72 chars, body wrapped at 72). Stage files by name.
- Backend suite is run without a path argument (`uv run pytest -q -p no:cacheprovider`); the frontend's
  whole vitest suite runs once before a commit that touches tokens, locales or shared primitives.
- UI: tokens and primitives of `D/` only; `D/guard.test.ts` must pass **without a new baseline entry**;
  read `docs/design/DESIGN_SYSTEM.md` before touching UI. Group colour only for identity, state and the
  one primary action; ★ and danger keep their semantic colours.
- Every user-facing string is a key in all five locales (parity test). Logs carry ids, codes, counts and
  durations only — never text, names or paths. All file I/O `encoding="utf-8"`, `pathlib.Path`.
- The shipped app has no AI: every statement on a poster comes from a deterministic rule over the fan's
  own data. Members are never ranked against each other.
- Tests and fixtures use invented text and names only: no real message, member name or nickname.
- WSL filesystem safety (MANDATORY): never run `find /` or any recursive search / scan starting at `/`
  or anywhere under `/mnt/c` (or any `/mnt/<drive>`) — this covers `find`, `bfs`, `grep -r`, `rg`, `fd`,
  `du`, `ls -R`, `tree` and `**` globs. Locate Python packages with `uv pip show -f <pkg>` or
  `uv run python -c "import pkg, os; print(os.path.dirname(pkg.__file__))"` or the project `.venv`.
  Limit any `find` to the project directory or `~` with `-xdev`, wrapped in `timeout`. Read single known
  files on `/mnt/c` by exact path only.

Working rules for this wave:

- **Where.** Worktree `/home/xtorker/repos/Project-Saka/SakaDesk-recap2`, branch `feat/recap-posters`. Start every shell command with `cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2`. Nothing is pushed. No task pushes, opens a PR or releases. Never use `git stash`.
- **Order.** Plan A (the personal year poster: the personal-poster plan written beside this one in `docs/superpowers/plans/`) is executed in full before this plan starts. Task 1 begins by checking that (see "State").
- **Commands.** Backend from the worktree root: `uv run pytest -q -p no:cacheprovider` (whole suite), `uv run ruff check backend tests tooling`, `uv run ruff format --check backend tests tooling`, `uv run mypy backend`. Frontend from `frontend/`: `npx vitest run <paths>` while working, then `npx tsc --noEmit`, `npm run lint`, `npx vitest run`, `npm run build`. Return to the worktree root afterwards.
- **Commits.** One commit per task unless the task says otherwise. Commit from the root with `uv run git commit -F - <<'EOF' … EOF`. The commit blocks below end before the attribution trailer: add, after a blank line, the trailer your own session's instructions give (it names the model that makes the commit; this branch's history has `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`).
- **Rule modules.** `M/recap.py`, `M/recap_slides.py`, `M/recap_slides_base.py`, `M/recap_choice.py` and the other modules of `RULE_MODULES` in `T/test_memories_recap_rules_version.py` are rule modules. Plan A bumped `RULES_VERSION` from 32 to 33 for this round (decisions §3.2: one bump for the round). Plan B does **not** bump it again: Task 1, the only task that opens rule modules, re-pins `PINNED` at 33 last, after `uv run ruff format`. A later fix of this plan that has to touch a rule module re-pins the digest at 33 as well. No other task opens a rule module: one that finds it must, stops and reports.
- **Design guard.** New and changed files have zero hits in `D/guard.test.ts`: no hex / `rgb()` / `hsl()` outside token files; no arbitrary `text-[…]`, `rounded-[…]`, `shadow-[…]`, `p-[…]`, `m-[…]`, `gap-[…]`; no named palette classes; no `z-40` / `z-50`. Arbitrary width, height and inset values (`w-[93px]`, `top-[341px]`) are allowed on the poster, as `PosterView` uses them. An inline `style` may carry geometry, never a colour. The stage type ladder is `text-stage-11/12/13/14/15/16/18/22/25/30/34/38/42/46/60/72/84/132/170`.
- **Forced colours.** Every poster style root sets `[forced-color-adjust:none]`, as `PosterView` does (the poster is artwork; the preview shows exactly what Save writes). No rule is added to the `@media (forced-colors: active)` block of `frontend/src/index.css`; its count of `forced-color-adjust: none` stays 2.
- **Logging codes** go to three places in one commit: the `as const` list in `frontend/src/features/memories/memoriesLog.ts` (the test's `emitted()` reads the lists), the doc comments over that list and over the logging function, and `T/fixtures/memories_log_codes.json` (keyed `event.field`). A new field also needs `ALLOWED_FIELDS` in `backend/api/client_log.py` and `ClientLogFieldKey` in `frontend/src/utils/clientLog.ts`. Then run `uv run pytest -q -p no:cacheprovider backend/tests/test_client_log_api.py` as a targeted check; the task's final backend run is still the whole suite.
- **Strings** go to the five locale files (`frontend/src/i18n/locales/{en,ja,zh-TW,zh-CN,yue}.json`) and to the key list of `frontend/src/i18n/recap.test.ts` in the same commit. zh-TW is the reference. Japanese never says 彼女, keeps one politeness level (です / ます in narration) and stays soft and indirect. No ranking of members. Cantonese is written Cantonese. No exclamation marks. Her own words and names are never translated.
- **Invented data only.** Tests, fixtures and examples use the invented names (`空野 ひかり`, `海辺 しずく`, `月丘 みのり`, `雲井 つばさ`, `森川 つむぎ`, nickname `ゆき`) and invented text. Some older test files hold a real name in a fixture: never copy from them. Never open a database file, anything under `/mnt/c`, or `.superpowers/sdd/real-shots/`.
- **Zero drift.** The spec, `DESIGN_SYSTEM.md`, module docstrings and code comments change in the commit that changes what they describe.
- **A stable base.** Re-read every file you edit before you edit it. Under `R/poster/` and in `R/RecapEntry.tsx` this plan names symbols, never line numbers. If a symbol named here is gone, stop and report `NEEDS_CONTEXT` with the `grep` that shows it.
- **Shared files.** Plan A has edited some files this plan edits too (the five locales, `frontend/src/i18n/recap.test.ts`, `memoriesLog.ts`, `memories_log_codes.json`, `backend/api/client_log.py`, `clientLog.ts`, `R/gallery.ts`, `R/SlideGallery.tsx`, `frontend/scripts/shoot-recap-gallery.mjs`, `R/posterImage.ts`, `CHANGELOG.md`). Add to them and change only the entries named here; never rewrite or reorder what Plan A added. The files only Plan A owns (`R/RecapEntry.tsx`, `R/Opening.tsx`, `R/slides/OpeningSlides.tsx`, `R/personal/*`, `M/recap_personal.py`) are not edited here, with three named exceptions in Task 1 (`R/openingSlides.ts`'s `version` literal, two `serve()` calls in `R/RecapEntry.test.tsx` and the version assertion in `R/Opening.test.tsx`), which the notes file explains.
- **Editing.** Edit files with your Edit / Write tools, or with `uv run python` for a script. Never bare `python3`, `python`, `pytest` or `pip`.
- **`.at()` in tests only.** Test files may use `Array.prototype.at` (`.at(-1)`): vitest runs them under Node. Never use it in `src` code, whose `lib` is ES2020.
- **Pressing Save in a Windows build.** A verification script presses Save with real input events only (a mouse click at the button, or Enter / Space on the focused button, sent to the window as input). A scripted `element.click()` that starts the second download of a session makes WebView2 ask "Download multiple files", and once that prompt is dismissed, downloads stay blocked until the app restarts.

**Sources:**
- Decisions: `.superpowers/sdd/r6-decisions.md` (§3.2 Plan B, §3.3 copy, §4 standing rules).
- Spec: `docs/superpowers/specs/2026-12-18-recap-posters-personal-design.md` (§3 member poster styles, §5 payload, §6 architecture, §7 logging / i18n / design system, §8 verification, §9 steps 3–6).
- The Recap 2.0 spec it builds on: `docs/superpowers/specs/2026-12-17-recap-2-design.md` (§6.3 month best, §7.3 year map, §7.11 phrase fallback, §8 poster, §8.4 saving and the share version, §9 payload, §10 architecture).
- The Memories spec's share rule: `docs/superpowers/specs/2026-11-10-memories-design.md` (the "Share" row: "No raw member photos or avatars").
- House rules: `docs/DOC_FORMATS.md`, `docs/design/DESIGN_SYSTEM.md`, the worktree's `CLAUDE.md`.
- The notes that go with this plan: `.superpowers/sdd/r6-plan-b-notes.md` (where the code differs from the spec, open questions, what Plan A is assumed to have added).

Path shorthands: `R/` = `frontend/src/features/memories/recap/`, `D/` = `frontend/src/design/`, `M/` = `backend/services/memories/`, `T/` = `backend/tests/`, `H/` = `frontend/src/features/memories/home/`, `L/` = `frontend/src/i18n/locales/`.

## State the plan was drafted against

- `feat/recap-posters` at `7fd545d0` (2026-12-18), before Plan A. Plan A runs first, so when Task 1 starts the head is Plan A's last commit. Check, before anything else:
  - `git log --oneline -1` is a commit of Plan A's (or of this plan's own tasks on top of it).
  - `grep -n "^RULES_VERSION" backend/services/memories/recap.py` prints `RULES_VERSION = 33`. If it prints 32, Plan A has not been executed: stop and report `NEEDS_CONTEXT`.
  - `grep -n "^PAYLOAD_VERSION" backend/services/memories/recap.py` prints `PAYLOAD_VERSION = 7`. Plan A does not change it; if it is not 7, stop and report.
- What the code is at `7fd545d0`, and how it differs from what the spec and the decisions assume (the notes file has the full list):
  - The poster block is built in `M/recap_slides.py` (`poster_block`, called by `build_slides`), not in `M/recap.py`. It returns None without a sentence (`skip("poster", "no_sentence")`) or a photo (`no_photo`), and `recap_choice.apply` assumes a non-null poster implies the `sentence` slide.
  - The month photos already reach the frontend: `cover.film` is `[{month, photo}]` from `month_best`. No new field is needed for Twelve months.
  - The member recap does not read `letters.json` today (`M/recap.py`'s docstring says so, and `T/test_memories_recap.py::test_letters_and_transcriptions_do_not_touch_the_cache` pins it). The `letters` fact needs `people.letters_of` and a fold of each room's `letters.json` stat into `_data_hash`.
  - `oyasumi_days` (the her-day slide) counts **days** with おやすみ, not times. The `oyasumi` fact uses that count; the copy says nights (open question 1 of the notes).
  - The year map's photo count exists nowhere in the payload; the footnote needs `counts.photos` (an addition to spec §5).
  - `R/poster/useFrosted.ts` uses `frostImage` from `R/share/sharePhotos.ts`; `share/` holds nothing else. Both go.
  - `R/openingSlides.ts` (a Plan-A-only file) builds a payload literal with `version: 7`; the type moving to 8 breaks it, so Task 1 changes that one literal.
  - `R/RecapEntry.test.tsx` has two tests that rely on the `standard` case having no poster (`returns to the member list after the last slide, with no poster…` and the second half of `the cover offers Poster only with a poster`). With v8, `standard` has a Year-map-only poster, so Task 1 serves those two with `poster: null`.
  - `R/Opening.test.tsx` (a Plan-A-only file) asserts `expect(p.version).toBe(7)` (line 53); Task 1 Step 13.7 changes it to 8.
- Nothing in this plan was run. The plan was drafted against the files as read at `7fd545d0`; Plan A's changes to the shared files were not visible.

### Controller amendments (applied 2026-12-18)

- Rulings: the nine recommended answers of the notes (b) and the deviations of (a) are accepted, so the plan's choices on them stand as written.
- Copy: `recap.poster.style.yearMap` is zh-TW 一年的地圖, zh-CN 一年的地图, yue 一年嘅地圖 (Strings table).
- B1: Task 1 also changes `R/Opening.test.tsx`'s version assertion to 8 (Files, Step 13.7, the commit's `git add`; Global Constraints' exceptions).
- S1: English counted keys use the bare key (singular) + `<key>_other` (Strings table note and rows; Task 3 Step 6).
- S2: `StylePicker` passes `selected` to `Pill` (it renders `aria-pressed`).
- S3: Task 2 Step 6 gives the exact `PosterView.test.tsx` edits against its `props(...)` helper and `SOFT` constant.
- S4: `NO_SENTENCE` is a `RecapPhrase`, `NO_PHOTO` has `w`/`h` null; no casts.
- S5: `openingPhoto` returns `NO_PHOTO` on an empty list, with a test; the empty-list test removes the sentence slide and the choice.
- S6: `test_no_poster_without_a_style` asserts the exact `recap.slide_skipped` line (`slide="poster"`, `reason="no_style"`).
- S7: Task 1 Step 10 states that `full_*` reach `letters`; the conditional fixture change is gone.
- S8: Title page facts are `truncate whitespace-nowrap` (tested); the page's `layout` / `paper_unfit` / `text_unfit` logs run only for the Sentence style (tested).
- M1: the Year map grid is 180 px (96–276), the footnote ends ≈ 302.
- M2: the three eyebrows are `leading-none`, so they end above the year.
- M3: a letter pin keeps its count; said in the `MapPin` doc comment and in Task 5's "as built" text.
- M4: `standard` joins `POSTER_PAGE_CASES` directly (its v8 poster is Year-map-only).
- M5: Task 1 Step 1 greps `recap.py` for a letters read Plan A may have added, and stops with NEEDS_CONTEXT if it finds one.
- M6: Global Constraints allow `.at()` in tests only.
- Tagline: `PosterFoot` (so every style, Sentence included) draws `recap.poster.tagline` when `walksTheSlope(serviceId)` (Plan A's `R/slopeGroups.ts`), else the new `recap.poster.taglineTogether`; the id is the `serviceId` prop the page fills from its `service`; foot test for both, gallery variant `year_map/other-group` (yodel), key in the table, Task 3 Step 6 and `POSTER_KEYS`; Task 1 Step 1 checks `slopeGroups.ts` exists. Task 5's docs and CHANGELOG do not describe the tagline, so they are unchanged.
- Rulings made while executing (2026-12-19), binding on Tasks 4–5:
  - `taglineTogether` is one Japanese line, 一緒に歩いた一年, in all five locales and is drawn like `tagline` (`lang="ja"`): `tagline` is the same Japanese brand line everywhere, so its sibling is too.
  - English `fact.stars` is "You kept {{count, number}} as a favorite" / "… as favorites" (the house test forbids "starred" in English).
  - Year map: row pitch 18 px (grid 216 px), each pin's date one type step larger; geometry lives in `styleGeometry.ts` only.
  - Twelve months: every month without a photo, whatever the reason, is one quiet tile (`bg-recap-letter` at `opacity-60`, no outline, no shadow, label muted); the spec's "left blank" is replaced.
  - Soft focus: the soft-bitmap cache keeps at most four entries (least recently used dropped, never one the current request wants); a failed soften is not cached and is retried on the next request.
  - `withMarks`, `GROUP_MARK`, `NICK_MARK` and `groupMark` live in `poster/posterMarks.tsx`.
  - Test files cannot use `Array.prototype.at()` (the tests' lib is ES2020): M6 is void, use index access.
  - Twelve months never dead-ends on one photo: a tile whose photo fails to load, or has no file, is drawn as the quiet tile in the preview and the saved copy alike; `photo_error` is logged once per photo.
  - A style with no photo swap never says "choose another one": a refused Save shows the new key `saveFailedPhotoFixed` (Strings table).
  - The style picker is first in the controls column, not above the preview (the poster stays large at 960 × 640); spec §3.5 is corrected in Task 5.

## File map

**Backend**
- `M/recap_slides_base.py` — `SlideInputs` gains `letter_days`.
- `M/recap_slides.py` — `poster_facts`, `poster_phrase`, `poster_styles`; `poster_block` takes the built slides and the month photos and serves `styles`, `facts`, `phrase`, `counts`; null only without a style.
- `M/recap_choice.py` — `apply` logs `no_sentence_slide` only for a resolved choice.
- `M/recap.py` — `PAYLOAD_VERSION = 8`; `_letters_stat` in `_data_hash`; `_letter_days`; `_build_sync(letter_days=…)`; docstrings.
- Tests: `T/test_memories_recap_poster_styles.py` (new); `T/test_memories_recap_slides.py`, `T/test_memories_recap_choice.py`, `T/test_memories_recap.py`, `T/test_memories_recap_rules_version.py`, `T/test_client_log_api.py`, `T/fixtures/memories_log_codes.json`.
- `backend/api/client_log.py` — `ALLOWED_FIELDS`: `blur` → `soft`, `style` added.

**Frontend**
- `R/api.ts` — `RecapPosterStyle`, `RecapPosterFact`, `RecapPoster.facts/phrase/styles/counts`, `version: 8`.
- `R/__fixtures__/contract/recap_v7.json` → `recap_v8.json`; `R/__fixtures__/v7.ts` → `v8.ts` (and every importer).
- `R/contract.test.ts`, `R/openingSlides.ts` (`version: 8` only), `R/RecapEntry.test.tsx` (two `serve` calls only).
- `R/poster/softFocus.ts` (new), `R/poster/useSoftFocus.ts` (new); `R/poster/useFrosted.ts`, `R/share/sharePhotos.ts` and their tests removed.
- `R/poster/PosterFoot.tsx` (new, extracted from `PosterView`), `R/poster/PosterView.tsx`.
- `R/poster/posterStyles.ts` (new): the pure rules of the styles and the picker.
- `R/poster/styles/TitlePage.tsx`, `R/poster/styles/YearMapPoster.tsx`, `R/poster/styles/TwelveMonths.tsx`, `R/poster/styles/styleGeometry.ts` (new).
- `R/poster/StylePicker.tsx` (new), `R/poster/PosterPicker.tsx` (`photosOnly`), `R/poster/posterSelect.ts` (safe fallbacks), `R/poster/PosterPage.tsx`.
- `frontend/src/features/memories/memoriesLog.ts`, `frontend/src/utils/clientLog.ts`.
- Gallery: `R/gallery.ts`, `R/SlideGallery.tsx`, `R/__fixtures__/galleryVariants.ts`, `frontend/src/design/DesignPage.tsx`, `frontend/scripts/shoot-recap-gallery.mjs`, `R/shootRecapGallery.test.ts`.
- Locales `L/*.json` and `frontend/src/i18n/recap.test.ts`.

**Docs**
- `docs/superpowers/specs/2026-12-18-recap-posters-personal-design.md` (§3 "As built"), `docs/superpowers/specs/2026-12-17-recap-2-design.md` (§8.4, §9, §10 pointers), `docs/superpowers/specs/2026-11-10-memories-design.md` (the share rule), `docs/design/DESIGN_SYSTEM.md` (the poster page, the gallery), `CHANGELOG.md`.

## Tasks

1. Backend poster block v8 (styles, facts, phrase, counts, letters in the hash) with the contract fixture and the frontend contract.
2. Soft focus in place of the frost; the Share version removed; the log field `blur` → `soft`.
3. The three style views, `PosterFoot`, their pure rules and gallery pages.
4. The style picker and `PosterPage` learning the style (controls, export, session memory, logs, copy).
5. Docs as built and the CHANGELOG.
6. Controller verification.

---

### Task 1: The poster block v8 — styles, facts, phrase and counts

**Files:**
- Create: `backend/tests/test_memories_recap_poster_styles.py`
- Modify: `backend/services/memories/recap_slides_base.py` (`SlideInputs`)
- Modify: `backend/services/memories/recap_slides.py` (constants, `poster_facts`, `poster_phrase`, `poster_styles`, `poster_block`, `build_slides`, `__all__`, module docstring if it describes the poster)
- Modify: `backend/services/memories/recap_choice.py` (`apply`)
- Modify: `backend/services/memories/recap.py` (`PAYLOAD_VERSION`, module docstring, `_letters_stat`, `_data_hash`, `_letter_days`, `_build_sync`, `build_member_recap`, "v7" in docstrings and section comments)
- Modify: `backend/tests/test_memories_recap_slides.py` (the two `poster_block` tests)
- Modify: `backend/tests/test_memories_recap_choice.py` (`test_a_poster_implies_a_sentence_slide_in_every_contract_case`, `test_apply_without_a_sentence_slide_logs_and_leaves_the_poster`)
- Modify: `backend/tests/test_memories_recap.py` (`PAYLOAD_KEYS` users, `test_full_member_payload_v7`, `test_letters_and_transcriptions_do_not_touch_the_cache`, `CONTRACT`, `CONTRACT_VARIANTS`, `contract_variants`, `test_contract_fixture_for_the_frontend`, "v7" in docstrings)
- Modify: `backend/tests/test_memories_recap_rules_version.py` (`PINNED` digest, version stays 33)
- Rename + regenerate: `frontend/src/features/memories/recap/__fixtures__/contract/recap_v7.json` → `recap_v8.json`
- Rename: `R/__fixtures__/v7.ts` → `R/__fixtures__/v8.ts`; every importer (found by grep)
- Modify: `R/api.ts`, `R/contract.test.ts`, `R/openingSlides.ts` (the `version` literal only), `R/RecapEntry.test.tsx` (two `serve` calls only), `R/Opening.test.tsx` (the version assertion only), `frontend/scripts/shoot-recap-gallery.mjs` (`FIXTURE` only)

**Interfaces:**
- Consumes: `SlideInputs` (`M/recap_slides_base.py`); `slide_voice` output `{count, minutes, …}`; `slide_her_day` output `{oyasumi_days, …}`; `month_best` → `dict[int, Photo]`; `YearText.top_phrase: Phrase | None`; `heart.display_cols(str) -> float`; `STARS_MIN` (`M/recap_slides_year.py`); `people.letters_of(service, sdir, summary) -> list[tuple[str, int, date]]`; `_stat(path) -> str`.
- Produces (backend):
  - `SlideInputs.letter_days: tuple[date, ...] = ()` — JST dates of the fan's letters to her.
  - `recap_slides.POSTER_STYLES = ("sentence", "title_page", "year_map", "twelve_months")`
  - `recap_slides.poster_facts(inp: SlideInputs, *, voice: Mapping[str, Any] | None, her_day: Mapping[str, Any] | None) -> list[dict[str, Any]]` — `[{"key": k, "n": int}]`, `voice` also `"m": int`; at most 3.
  - `recap_slides.poster_phrase(inp: SlideInputs) -> str | None`
  - `recap_slides.poster_styles(*, sentence: bool, photos: int, facts: int, year_map: bool, months: int) -> list[str]`
  - `recap_slides.poster_block(inp, pick, hero, sentence_day, *, built: Mapping[str, dict[str, Any] | None], months: Mapping[int, Photo]) -> dict[str, Any] | None` — keys `sentences, photos, weekly, chosen, facts, phrase, styles, counts`.
  - `recap.PAYLOAD_VERSION = 8`; `recap._letters_stat(service_data_dir: Path, rooms: Mapping[str, Any]) -> str`; `recap._letter_days(service: str, sdir: Path, summary) -> tuple[date, ...]` (async).
- Produces (frontend, `R/api.ts`):
  - `export const RECAP_POSTER_STYLES = ['sentence', 'title_page', 'year_map', 'twelve_months'] as const;`
  - `export type RecapPosterStyle = (typeof RECAP_POSTER_STYLES)[number];`
  - `export type RecapPosterFactKey = 'nickname' | 'voice' | 'oyasumi' | 'letters' | 'stars' | 'photos' | 'messages';`
  - `export type RecapPosterFact = { key: Exclude<RecapPosterFactKey, 'voice'>; n: number } | { key: 'voice'; n: number; m: number };`
  - `RecapPoster` gains `facts: RecapPosterFact[]; phrase: string | null; styles: RecapPosterStyle[]; counts: { messages: number; photos: number }`; `RecapPayload.version: 8`.
  - `R/__fixtures__/v8.ts` exports what `v7.ts` exported (`RECAP_CASES`, `recapCase`, `slideOf`, `withSlide`, `overviewFixture`, `yearsFixture`, `RecapCaseName`).

The rules (spec §3.2–3.4, as served):
- **Facts**, in this order, the first three whose floor is met: `nickname` (`inp.nickname_messages` ≥ 30); `voice` (the voice slide is shown, so ≥ 5 voices and ≥ 300 s, and `count` ≥ 5 and `minutes` ≥ 5; `n` = count, `m` = minutes as the slide rounds them); `oyasumi` (the her-day slide's `oyasumi_days`, served from 10); `letters` (letters whose JST date is inside `period.start … period.end`, ≥ 1); `stars` (★ messages of the period, ≥ `STARS_MIN` = 5); `photos` (her `picture` messages of the period, ≥ 12); `messages` (`period.messages`, always). A fact below its floor is skipped, never served as zero.
- **Phrase**: `year_text.top_phrase.text` when its `display_cols` is at most 26 (the nickname placeholder counts 4), else null. The frontend draws the current sentence when it is at most 26 columns as drawn, else this phrase, else nothing.
- **Styles**, in this order: `sentence` when the `sentence` slide is shown; `title_page` when the poster has a photo and at least two facts; `year_map` when the `year_map` slide is shown; `twelve_months` when `month_best` has at least six months.
- **The block** is null when no style can be drawn (`skip("poster", "no_style")`). `sentences` is served only with the `sentence` style (else `[]`); `photos` is `poster_photos(...)` whenever there are photos. `counts = {"messages": period.messages, "photos": her picture messages of the period}`. One `recap.poster_styles` line carries the style booleans and the facts' count.

- [ ] **Step 1: Check the state**

```bash
cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2
git log --oneline -3
grep -n "^RULES_VERSION\|^PAYLOAD_VERSION" backend/services/memories/recap.py
grep -n "^PINNED\|RULE_MODULES" backend/tests/test_memories_recap_rules_version.py
grep -rln "__fixtures__/v7'" frontend/src | sort
grep -n "_letters_stat\|_letter_days\|letters.json" backend/services/memories/recap.py
test -f frontend/src/features/memories/recap/slopeGroups.ts && echo slope-ok
```

Expected: `RULES_VERSION = 33`, `PAYLOAD_VERSION = 7`, `PINNED = (33, "…")`. Keep the importer list: Step 13 renames them. The last grep must print only the module docstring's mention of `letters.json` (if any): if Plan A already added `_letters_stat`, `_letter_days` or a letters read, stop and report NEEDS_CONTEXT so the controller decides how to reuse it, instead of adding a second one. `slope-ok` must print (Plan A's `R/slopeGroups.ts`, which Task 3's foot uses); if the file is missing, stop and report NEEDS_CONTEXT.

- [ ] **Step 2: Write the failing rule tests**

Create `backend/tests/test_memories_recap_poster_styles.py`:

```python
"""The member poster's styles, facts and line (posters spec §3, ``recap_slides``).

Invented data only, built with the factory of ``test_memories_recap_slides``.
"""

from __future__ import annotations

from dataclasses import replace
from datetime import date

import pytest
from structlog.testing import capture_logs

from backend.services.memories import heart
from backend.services.memories import recap_slides as rs
from backend.services.memories.recap_text import Phrase, YearText
from backend.tests.test_memories_recap_slides import THE_LINE, fact, inputs, pic

VOICE_OK = {"count": 5, "minutes": 5}
HER_DAY_OK = {"oyasumi_days": 10}


def msgs(n: int, *, first: int = 1000, **kw) -> list:
    """``n`` of her messages spread over 2026 (ids from ``first``)."""
    return [
        fact(first + k, date(2026, 1 + k % 12, 1 + (k // 12) % 28), **kw)
        for k in range(n)
    ]


def keys(inp, voice=None, her_day=None) -> list[str]:
    return [f["key"] for f in rs.poster_facts(inp, voice=voice, her_day=her_day)]


def test_the_first_three_facts_that_meet_their_floor_in_order() -> None:
    inp = replace(inputs(msgs(40), nick=30), letter_days=(date(2026, 2, 1),))
    assert rs.poster_facts(inp, voice=VOICE_OK, her_day=HER_DAY_OK) == [
        {"key": "nickname", "n": 30},
        {"key": "voice", "n": 5, "m": 5},
        {"key": "oyasumi", "n": 10},
    ]


def test_the_order_of_every_fact_and_messages_last() -> None:
    items = msgs(12, type_="picture", media="m/p.jpg") + msgs(5, first=2000, fav=True)
    inp = replace(inputs(items), letter_days=(date(2026, 3, 1),))
    # nickname, voice, oyasumi below their floors: letters, stars, photos are the three
    assert keys(inp) == ["letters", "stars", "photos"]
    assert keys(replace(inp, letter_days=())) == ["stars", "photos", "messages"]


def test_nickname_floor_is_thirty() -> None:
    assert "nickname" not in keys(inputs(msgs(3), nick=29))
    assert keys(inputs(msgs(3), nick=30)) == ["nickname", "messages"]


@pytest.mark.parametrize(
    ("voice", "shown"),
    [
        (None, False),
        ({"count": 4, "minutes": 9}, False),
        ({"count": 5, "minutes": 4}, False),
        ({"count": 5, "minutes": 5}, True),
    ],
)
def test_voice_floor_is_five_calls_and_five_minutes(voice, shown) -> None:
    assert ("voice" in keys(inputs(msgs(3)), voice=voice)) is shown


@pytest.mark.parametrize(
    ("her_day", "shown"),
    [(None, False), ({"oyasumi_days": None}, False), ({"oyasumi_days": 9}, False), ({"oyasumi_days": 10}, True)],
)
def test_oyasumi_floor_is_ten_days(her_day, shown) -> None:
    assert ("oyasumi" in keys(inputs(msgs(3)), her_day=her_day)) is shown


def test_letters_count_only_inside_the_period() -> None:
    base = inputs(msgs(3), start=date(2026, 1, 1), end=date(2026, 6, 30))
    outside = replace(base, letter_days=(date(2025, 12, 31), date(2026, 7, 1)))
    assert "letters" not in keys(outside)
    inside = replace(base, letter_days=(date(2026, 1, 1), date(2026, 6, 30), date(2026, 7, 1)))
    assert rs.poster_facts(inside, voice=None, her_day=None)[0] == {"key": "letters", "n": 2}


def test_stars_floor_is_five() -> None:
    assert "stars" not in keys(inputs(msgs(4, fav=True)))
    assert rs.poster_facts(inputs(msgs(5, fav=True)), voice=None, her_day=None)[0] == {
        "key": "stars",
        "n": 5,
    }


def test_photos_floor_is_twelve() -> None:
    assert "photos" not in keys(inputs(msgs(11, type_="picture", media="m/p.jpg")))
    got = rs.poster_facts(inputs(msgs(12, type_="picture", media="m/p.jpg")), voice=None, her_day=None)
    assert got[0] == {"key": "photos", "n": 12}


def test_messages_is_always_a_fact() -> None:
    assert rs.poster_facts(inputs(msgs(3)), voice=None, her_day=None) == [
        {"key": "messages", "n": 3}
    ]


def phrase(text: str) -> Phrase:
    return Phrase(text=text, count=40, hour=21, sig=heart.sig_key(text))


@pytest.mark.parametrize(
    ("text", "served"),
    [
        ("おやすみなさい", True),
        ("あ" * 26, True),
        ("あ" * 27, False),
        ("a" * 47, True),  # 47 x 0.55 = 25.85 columns
        ("%%%" + "あ" * 22, True),  # the placeholder counts 4
        ("%%%" + "あ" * 23, False),
    ],
)
def test_phrase_is_her_top_phrase_within_26_columns(text, served) -> None:
    inp = inputs(yt=YearText(top_phrase=phrase(text), phrase_ranking=[phrase(text)]))
    assert rs.poster_phrase(inp) == (text if served else None)


def test_no_phrase_without_a_top_phrase() -> None:
    assert rs.poster_phrase(inputs()) is None


def test_styles_in_picker_order_each_by_its_rule() -> None:
    every = dict(sentence=True, photos=1, facts=2, year_map=True, months=6)
    assert rs.poster_styles(**every) == list(rs.POSTER_STYLES)
    assert rs.poster_styles(**{**every, "sentence": False}) == ["title_page", "year_map", "twelve_months"]
    assert "title_page" not in rs.poster_styles(**{**every, "facts": 1})
    assert "title_page" not in rs.poster_styles(**{**every, "photos": 0})
    assert "year_map" not in rs.poster_styles(**{**every, "year_map": False})
    assert "twelve_months" not in rs.poster_styles(**{**every, "months": 5})
    assert rs.poster_styles(sentence=False, photos=0, facts=3, year_map=False, months=0) == []


YEAR_MAP = {"month_from": 1, "month_to": 12, "pins": []}


def test_a_poster_without_sentence_or_photo_is_a_year_map() -> None:
    inp = inputs(msgs(20))
    built = {"sentence": None, "voice": None, "her_day": {"oyasumi_days": None}, "year_map": YEAR_MAP}
    with capture_logs() as logs:
        out = rs.poster_block(inp, None, None, None, built=built, months={})
    assert out is not None
    assert out["styles"] == ["year_map"]
    assert out["sentences"] == [] and out["photos"] == []
    assert out["facts"] == [{"key": "messages", "n": 20}]
    assert out["phrase"] is None
    assert out["counts"] == {"messages": 20, "photos": 0}
    assert out["chosen"] == {"sentence": False, "photo": False}
    assert len(out["weekly"]) == 53
    line = next(e for e in logs if e["event"] == "recap.poster_styles")
    assert line == {
        "event": "recap.poster_styles",
        "log_level": "info",
        "sentence": False,
        "title_page": False,
        "year_map": True,
        "twelve_months": False,
        "facts": 1,
    }


def test_no_poster_without_a_style() -> None:
    built = {"sentence": None, "voice": None, "her_day": None, "year_map": None}
    with capture_logs() as logs:
        assert rs.poster_block(inputs(msgs(3)), None, None, None, built=built, months={}) is None
    assert any(
        e["event"] == "recap.slide_skipped" and e.get("slide") == "poster" and e.get("reason") == "no_style"
        for e in logs
    )


def test_every_style_with_a_sentence_photos_facts_and_six_months() -> None:
    photos = [pic(k, date(2026, k, 5)) for k in range(1, 8)]
    items = msgs(12, type_="picture", media="m/p.jpg") + msgs(5, first=2000, fav=True)
    inp = inputs(items, yt=YearText(sentences=[THE_LINE]), photos=photos)
    pick = rs.the_sentence(inp, rs.Reserved())
    months = {p.date.month: p for p in photos}
    built = {"sentence": {"mode": "sentence"}, "voice": None, "her_day": None, "year_map": YEAR_MAP}
    out = rs.poster_block(inp, pick, photos[0], THE_LINE.date, built=built, months=months)
    assert out is not None
    assert out["styles"] == ["sentence", "title_page", "year_map", "twelve_months"]
    assert out["sentences"][0]["text"] == THE_LINE.text
    assert out["photos"][0]["message_id"] == photos[0].key[1]
    assert [f["key"] for f in out["facts"]] == ["stars", "photos", "messages"]
    assert out["counts"] == {"messages": 17, "photos": 12}


def test_photos_without_a_sentence_slide_serve_no_sentences() -> None:
    photos = [pic(1, date(2026, 5, 5))]
    inp = inputs(msgs(12, type_="picture", media="m/p.jpg"), yt=YearText(sentences=[THE_LINE]), photos=photos)
    pick = rs.the_sentence(inp, rs.Reserved())
    built = {"sentence": None, "voice": None, "her_day": None, "year_map": YEAR_MAP}
    out = rs.poster_block(inp, pick, photos[0], THE_LINE.date, built=built, months={5: photos[0]})
    assert out is not None
    assert out["styles"] == ["title_page", "year_map"]
    assert out["sentences"] == []
    assert len(out["photos"]) == 1
```

- [ ] **Step 3: Run them to see them fail**

```bash
cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2
uv run pytest -q -p no:cacheprovider backend/tests/test_memories_recap_poster_styles.py
```

Expected: errors (`AttributeError: module ... has no attribute 'poster_facts'` / `'SlideInputs' ... letter_days`).

- [ ] **Step 4: `SlideInputs.letter_days`**

In `M/recap_slides_base.py`, add as the last field of `SlideInputs` (after `extra_photos`), and one line to its docstring where the fields are described:

```python
    letter_days: tuple[date, ...] = ()  # JST dates of the fan's letters to her (posters §3.2)
```

- [ ] **Step 5: The rules in `M/recap_slides.py`**

Add to the imports: `from collections.abc import Mapping`, `from backend.services.memories import heart`, and `STARS_MIN` to the `recap_slides_year` import list. After `WEEKS = 53` add:

```python
POSTER_STYLES = ("sentence", "title_page", "year_map", "twelve_months")
TITLE_FACTS = 3  # the Title page draws at most three facts …
TITLE_FACTS_MIN = 2  # … and is offered from two
NICKNAME_FACT_MIN = 30
VOICE_FACT_MIN = 5  # calls, and minutes
OYASUMI_FACT_MIN = 10  # days (the her-day slide's count)
LETTERS_FACT_MIN = 1
PHOTOS_FACT_MIN = 12
TITLE_LINE_COLS = 26.0
TWELVE_MONTHS_MIN = 6


def poster_facts(
    inp: SlideInputs,
    *,
    voice: Mapping[str, Any] | None,
    her_day: Mapping[str, Any] | None,
) -> list[dict[str, Any]]:
    """Posters §3.2: the Title page's facts, the first three whose floor is met.

    In order: ``nickname`` (messages that call the fan by name, from 30),
    ``voice`` (the voice slide's calls and minutes, from five of each),
    ``oyasumi`` (the her-day slide's days with おやすみ, from 10),
    ``letters`` (the fan's letters dated inside the period, from one),
    ``stars`` (★ messages, from five), ``photos`` (her pictures, from 12) and
    ``messages`` (always). A fact below its floor is left out, never zero.
    """
    out: list[dict[str, Any]] = []
    if inp.nickname_messages >= NICKNAME_FACT_MIN:
        out.append({"key": "nickname", "n": inp.nickname_messages})
    if voice is not None and voice["count"] >= VOICE_FACT_MIN and voice["minutes"] >= VOICE_FACT_MIN:
        out.append({"key": "voice", "n": voice["count"], "m": voice["minutes"]})
    oyasumi = None if her_day is None else her_day.get("oyasumi_days")
    if oyasumi is not None and oyasumi >= OYASUMI_FACT_MIN:
        out.append({"key": "oyasumi", "n": oyasumi})
    start, end = inp.period.start, inp.period.end
    letters = sum(1 for d in inp.letter_days if start <= d <= end)
    if letters >= LETTERS_FACT_MIN:
        out.append({"key": "letters", "n": letters})
    stars = sum(1 for _, f in inp.items if f.favorited)
    if stars >= STARS_MIN:
        out.append({"key": "stars", "n": stars})
    photos = _picture_count(inp)
    if photos >= PHOTOS_FACT_MIN:
        out.append({"key": "photos", "n": photos})
    out.append({"key": "messages", "n": inp.period.messages})
    return out[:TITLE_FACTS]


def _picture_count(inp: SlideInputs) -> int:
    return sum(1 for _, f in inp.items if f.type == "picture")


def poster_phrase(inp: SlideInputs) -> str | None:
    """Posters §3.2: her most-said phrase when it is at most 26 display columns."""
    top = inp.year_text.top_phrase
    if top is None or heart.display_cols(top.text) > TITLE_LINE_COLS:
        return None
    return top.text


def poster_styles(
    *, sentence: bool, photos: int, facts: int, year_map: bool, months: int
) -> list[str]:
    """Posters §3.5: the styles that can be drawn, in the picker's order."""
    ok = {
        "sentence": sentence,
        "title_page": photos > 0 and facts >= TITLE_FACTS_MIN,
        "year_map": year_map,
        "twelve_months": months >= TWELVE_MONTHS_MIN,
    }
    return [s for s in POSTER_STYLES if ok[s]]
```

Replace `poster_block` with:

```python
def poster_block(
    inp: SlideInputs,
    pick: SentencePick | None,
    hero: Photo | None,
    sentence_day: date | None,
    *,
    built: Mapping[str, dict[str, Any] | None],
    months: Mapping[int, Photo],
) -> dict[str, Any] | None:
    """§8.3 / §9 and posters §3, §5: the poster's material for every style.

    ``pick`` is the sentence decision ``build_slides`` took once
    (``the_sentence``); ``built`` the slides as built (``sentence``,
    ``voice``, ``her_day``, ``year_map`` are read); ``months`` the
    month-best photos (``month_best``, the cover's film strip).
    ``styles``: :func:`poster_styles`. ``sentences``: with the ``sentence``
    style only (else empty), the pick first, then the other
    ``year_text.sentences`` (the pick is not repeated); eight at most.
    ``photos``: ``recap_photos.poster_photos`` (the hero first). ``facts``:
    :func:`poster_facts`; ``phrase``: :func:`poster_phrase`; ``counts``:
    the period's messages and her pictures (the Year map's footnote).
    ``weekly[i]`` counts the messages of days ``7i … 7i+6`` from January 1
    (the 53rd week also takes the year's last day). ``chosen`` starts with
    both parts ``False``; ``recap_choice.apply`` sets it. ``None`` when no
    style can be drawn.
    """
    photos = poster_photos(inp.photos, hero, sentence_day)
    facts = poster_facts(inp, voice=built.get("voice"), her_day=built.get("her_day"))
    sentence = pick is not None and built.get("sentence") is not None
    styles = poster_styles(
        sentence=sentence,
        photos=len(photos),
        facts=len(facts),
        year_map=built.get("year_map") is not None,
        months=len(months),
    )
    logger.info(
        "recap.poster_styles",
        **{s: s in styles for s in POSTER_STYLES},
        facts=len(facts),
    )
    if not styles:
        skip("poster", "no_style")
        return None
    sentences: list[dict[str, Any]] = []
    if sentence and pick is not None:
        sentences = [pick_json(inp, pick)]
        sentences += [
            line_json(inp, ln) for ln in inp.year_text.sentences if ln != pick.line
        ]
    jan_1 = date(inp.year, 1, 1)
    weekly = [0] * WEEKS
    for _, f in inp.items:
        weekly[min(WEEKS - 1, max(0, (f.jst_date - jan_1).days // 7))] += 1
    return {
        "sentences": sentences[:POSTER_SENTENCES],
        "photos": [photo_json(inp, p) for p in photos],
        "weekly": weekly,
        "chosen": {"sentence": False, "photo": False},
        "facts": facts,
        "phrase": poster_phrase(inp),
        "styles": styles,
        "counts": {"messages": inp.period.messages, "photos": _picture_count(inp)},
    }
```

In `build_slides`, replace `poster = poster_block(inp, pick, hero, sentence_day)` with:

```python
    poster = poster_block(inp, pick, hero, sentence_day, built=built, months=months)
```

and in its docstring replace "the same pick goes to ``slide_sentence`` and ``poster_block``" by "the same pick goes to ``slide_sentence`` and ``poster_block``, which also reads the built slides and the month photos". Add `"POSTER_STYLES"`, `"poster_facts"`, `"poster_phrase"`, `"poster_styles"` to `__all__`.

- [ ] **Step 6: Run the rule tests**

```bash
cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2
uv run pytest -q -p no:cacheprovider backend/tests/test_memories_recap_poster_styles.py
```

Expected: all pass. Fix the `skip` assertion of Step 2 to its exact shape if it was left loose.

- [ ] **Step 7: Update the two `poster_block` tests of `T/test_memories_recap_slides.py`**

Replace `test_poster_weekly_sentences_and_photos_hero_first` and `test_poster_phrase_first_and_none_without_sentence_or_photo` with:

```python
POSTER_BUILT = {
    "sentence": {"mode": "sentence"},
    "voice": None,
    "her_day": None,
    "year_map": {"month_from": 1, "month_to": 12, "pins": []},
}


def test_poster_weekly_sentences_and_photos_hero_first() -> None:
    facts = [
        fact(1, date(2026, 1, 1)),
        fact(2, date(2026, 1, 7)),
        fact(3, date(2026, 1, 8)),
        fact(4, date(2026, 12, 31)),
    ]
    alt = line("きみの笑顔が見たいな😊", date(2026, 6, 6), 501, score=7)
    hero = pic(1, date(2026, 5, 5), score=10)
    pool = [pic(2, date(2026, 5, 6), score=400), hero, pic(3, date(2026, 5, 6))]
    inp = inputs(facts, yt=YearText(sentences=[THE_LINE, alt]), photos=pool)
    out = rs.poster_block(
        inp, rs.the_sentence(inp, rs.Reserved()), hero, THE_LINE.date,
        built=POSTER_BUILT, months={5: hero},
    )
    assert out is not None
    assert out["sentences"] == [sent_json(THE_LINE), sent_json(alt)]
    assert out["photos"] == [pic_json(hero), pic_json(pool[0])]  # one per date
    assert len(out["weekly"]) == 53
    assert out["weekly"][0] == 2 and out["weekly"][1] == 1 and out["weekly"][52] == 1
    assert sum(out["weekly"]) == len(facts)
    assert out["styles"] == ["sentence", "year_map"]


def test_poster_phrase_first_and_the_styles_without_sentence_or_photo() -> None:
    weak = replace(THE_LINE, score=5.5)
    hero = pic(1, date(2026, 5, 5))
    inp = inputs(
        yt=YearText(sentences=[weak], top_phrase=PHRASE, phrase_ranking=[PHRASE]),
        photos=[hero],
    )
    out = rs.poster_block(
        inp, rs.the_sentence(inp, rs.Reserved()), hero, None,
        built=POSTER_BUILT, months={5: hero},
    )
    assert out is not None
    assert [s["text"] for s in out["sentences"]] == [PHRASE.text, weak.text]
    no_pick = rs.poster_block(inputs(photos=[hero]), None, hero, None, built=POSTER_BUILT, months={})
    assert no_pick is not None and no_pick["styles"] == ["year_map"]
    no_photo = inputs(yt=YearText(sentences=[THE_LINE]))
    pick = rs.the_sentence(no_photo, rs.Reserved())
    shown = rs.poster_block(
        no_photo, pick, None, THE_LINE.date, built={**POSTER_BUILT, "sentence": None}, months={}
    )
    assert shown is not None and shown["photos"] == [] and shown["sentences"] == []
```

Then `uv run ruff format backend/tests/test_memories_recap_slides.py backend/tests/test_memories_recap_poster_styles.py`.

- [ ] **Step 8: `recap_choice.apply`**

In `M/recap_choice.py` `apply`, replace the comment and the `if slide is None:` branch with:

```python
    # A poster may come without the sentence slide (the Year map, Title page or
    # Twelve months styles alone): a resolved choice then has nowhere to go.
    slide = next((s for s in slides if s["key"] == "sentence"), None)
    if slide is None:
        log_skipped(inp, "no_sentence_slide")
        return
```

In `T/test_memories_recap_choice.py`, replace `test_a_poster_implies_a_sentence_slide_in_every_contract_case` and `test_apply_without_a_sentence_slide_logs_and_leaves_the_poster` with:

```python
def test_a_poster_has_the_sentence_slide_exactly_with_the_sentence_style():
    data = json.loads(CONTRACT.read_text(encoding="utf-8"))
    for name, r in data["member_recaps"].items():
        if r["poster"] is not None:
            has = "sentence" in slides_of(r)
            assert has is ("sentence" in r["poster"]["styles"]), name
            if not has:
                assert r["poster"]["sentences"] == [], name


@pytest.mark.parametrize("resolved", [False, True])
def test_apply_without_a_sentence_slide_leaves_the_poster_and_logs_a_resolved_choice(
    resolved,
):
    from types import SimpleNamespace

    inp = SimpleNamespace(
        member_id="34",
        year=2026,
        chosen_photo=object() if resolved else None,
        chosen_line=None,
    )
    poster = {"sentences": [], "photos": []}
    with capture_logs() as logs:
        recap_choice.apply(inp, [{"key": "cover", "data": {}}], poster)  # type: ignore[arg-type]
    assert poster == {"sentences": [], "photos": []}
    skipped = [e for e in logs if e["event"] == "recap.choice_skipped"]
    assert [e["reason"] for e in skipped] == (["no_sentence_slide"] if resolved else [])
    assert all(set(e) <= {"event", "log_level", "reason", "member_id", "year"} for e in skipped)
```

(`CONTRACT` in that file points at the fixture; Step 13 renames the path where it is defined — `grep -n "^CONTRACT" backend/tests/test_memories_recap_choice.py` — if it is defined there rather than imported.)

- [ ] **Step 9: Letters in `M/recap.py`**

1. `PAYLOAD_VERSION = 8`.
2. After `_subscriptions_stat` add:

```python
def _letters_stat(service_data_dir: Path, rooms: Mapping[str, Any]) -> str:
    """The stat of each room's ``letters.json`` (the Title page's ``letters`` fact)."""
    return ",".join(_stat(service_data_dir / rel / "letters.json") for rel in sorted(rooms))
```

3. In `_data_hash`, after `parts.append(_subscriptions_stat(service_data_dir))` add `parts.append(_letters_stat(service_data_dir, rooms))`.
4. Add near `_room_indexes`:

```python
async def _letter_days(
    service: str, service_data_dir: Path, summary: mi.MemberSummary
) -> tuple[date, ...]:
    """JST dates of the fan's letters to her (``people.letters_of``), for the facts."""
    return tuple(d for _, _, d in await people.letters_of(service, service_data_dir, summary))
```

5. `_build_sync` gains a parameter `letter_days: tuple[date, ...]` after `choice` (docstring: "``letter_days`` the JST dates of the fan's letters (:func:`_letter_days`)"), and right after `inp, stats = ri.build_inputs(...)` adds `inp = dataclasses.replace(inp, letter_days=letter_days)` (import `dataclasses` at the top, or add `replace` to the existing `from dataclasses import dataclass`, and use the name you imported).
6. In `build_member_recap`, after `quiet = await _quiet_days(...)` inside `if recap_tier:`, add `letters = await _letter_days(service, service_data_dir, summary)` with `letters: tuple[date, ...] = ()` declared beside `quiet`, and pass `letters` as the last argument of the `asyncio.to_thread(_build_sync, …)` call.
7. Docstrings: the module docstring's sentence "``letters.json`` and ``transcriptions.json`` are not read by recap 2.0 and are not part of the hash." becomes "Each room's ``letters.json`` is part of the hash (its stat): the Title page counts the fan's letters. ``transcriptions.json`` is not read and is not part of the hash." Replace "v7" by "v8" in the module's first line, the section comment `# --- composition (payload v7) ---` and the docstrings of `_build_sync` and `build_member_recap` (`grep -n "v7" backend/services/memories/recap.py` must print nothing afterwards). Where the docstring lists the payload's `poster` keys, add `facts`, `phrase`, `styles`, `counts` and say that it is null only without a style.

`Mapping` and `Any` are already imported in `recap.py` (`from collections.abc import Mapping, Sequence`, `from typing import TYPE_CHECKING, Any`).

- [ ] **Step 10: Update `T/test_memories_recap.py`**

1. `test_full_member_payload_v7` → rename `test_full_member_payload_v8`; `assert p["version"] == recap.PAYLOAD_VERSION == 8`; replace the poster-keys line with:

```python
    assert set(p["poster"]) == {
        "sentences", "photos", "weekly", "chosen", "facts", "phrase", "styles", "counts",
    }
    assert p["poster"]["styles"] == ["sentence", "title_page", "year_map", "twelve_months"]
    assert 2 <= len(p["poster"]["facts"]) <= 3
    assert p["poster"]["facts"][-1]["key"] in {"messages", "photos", "stars", "letters", "oyasumi", "voice"}
    assert p["poster"]["counts"]["messages"] == p["period"]["messages"]
```

2. Replace `test_letters_and_transcriptions_do_not_touch_the_cache` with:

```python
@pytest.mark.asyncio
async def test_letters_change_the_cache_key_and_transcriptions_do_not(full):
    await build(full, "空野ひかり", PARTIAL)
    room = full / "messages" / HIKARI[0] / HIKARI[1]
    (room / "transcriptions.json").write_text("{}", encoding="utf-8")
    with capture_logs() as logs:
        await build(full, "空野ひかり", PARTIAL)
    assert [e["outcome"] for e in logs if e["event"] == "recap.cache"] == ["hit"]
    (room / "letters.json").write_text('{"letters": []}', encoding="utf-8")
    with capture_logs() as logs:
        await build(full, "空野ひかり", PARTIAL)
    assert [e["outcome"] for e in logs if e["event"] == "recap.cache"] == ["miss"]


LETTERS = [
    {"id": 1, "text": "いつもありがとう", "created_at": "2026-03-14T03:00:00Z"},
    {"id": 2, "text": "おつかれさまでした", "created_at": "2026-11-02T03:00:00Z"},
    {"id": 3, "text": "あけましておめでとう", "created_at": "2025-12-31T14:59:00Z"},
]


@pytest.mark.asyncio
async def test_the_letters_fact_counts_the_fans_letters_in_the_period(svc):
    rows = full_rows()
    write_room(svc, HIKARI, rows, letters=LETTERS)
    write_images(svc, HIKARI, IMAGE_SIZES)
    write_subs(svc, {"34": "2024-07-24"})
    p = await build(svc, "空野ひかり", PARTIAL)
    facts = {f["key"]: f for f in p["poster"]["facts"]}
    keys = [f["key"] for f in p["poster"]["facts"]]
    # letters comes before stars, photos and messages; 2025-12-31 14:59 UTC is 2025-12-31 23:59 JST
    assert "letters" in keys and facts["letters"]["n"] == 2
```

(`write_room` in this file passes `letters` on to `arch.write_room`; `full_rows()` reaches the `voice`, `stars` and `photos` floors, so `letters` is in the first three only when fewer than three facts above it are met. If the assertion fails because `nickname`, `voice` and `oyasumi` are all met, assert `"letters" not in keys` there and keep the count check in `test_memories_recap_poster_styles.py`; report which in your summary.)

3. Contract: set `CONTRACT = … / "recap_v8.json"`; in `CONTRACT_VARIANTS` replace `"poster:null_with_slides"` by `"poster:year_map_only"`, `"poster:every_style"` and `"poster:facts_with_letters"`; in `contract_variants` replace the two `poster:null_with_slides` lines with:

```python
        po = rec["poster"]
        if sl and po is not None and po["styles"] == ["year_map"]:
            out.add("poster:year_map_only")
        if po is not None and po["styles"] == ["sentence", "title_page", "year_map", "twelve_months"]:
            out.add("poster:every_style")
        if po is not None and any(f["key"] == "letters" for f in po["facts"]):
            out.add("poster:facts_with_letters")
```

4. In `test_contract_fixture_for_the_frontend`, write the full room with letters: `write_room(full_svc, HIKARI, full_rows(), letters=LETTERS)`; replace "v7" by "v8" in its docstring and in the `pytest.fail` message; the module docstring's "the v7 composition" becomes "the v8 composition", and the section comment `# --- composition (payload v7) ---` "payload v8".

(`full_*` reach `letters`: nickname 29 < 30 and no おやすみ, so the facts are voice, letters, stars.)

- [ ] **Step 11: Run the backend recap tests and regenerate the fixture**

```bash
cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2
git mv frontend/src/features/memories/recap/__fixtures__/contract/recap_v7.json frontend/src/features/memories/recap/__fixtures__/contract/recap_v8.json
uv run pytest -q -p no:cacheprovider backend/tests/test_memories_recap.py backend/tests/test_memories_recap_slides.py backend/tests/test_memories_recap_choice.py backend/tests/test_memories_recap_poster_styles.py
```

Expected: one failure, `recap v8 contract fixture regenerated: review the diff and commit it`, and the rules-version test failing on the digest. Run the same command again: only the rules-version failure remains (it runs in the whole suite). Check the regenerated JSON:

```bash
uv run python - <<'EOF'
import json
from pathlib import Path
p = Path("frontend/src/features/memories/recap/__fixtures__/contract/recap_v8.json")
d = json.loads(p.read_text(encoding="utf-8"))
for name, r in sorted(d["member_recaps"].items()):
    po = r["poster"]
    print(name, r["version"], None if po is None else (po["styles"], [f["key"] for f in po["facts"]], po["phrase"] is not None, po["counts"]))
EOF
```

Expected: every case `8`; `standard` and `final_open` `(['year_map'], …)`; the `full_*` cases all four styles; `tier_short` / `tier_none` `None`.

- [ ] **Step 12: Re-pin the digest at 33**

```bash
cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2
uv run ruff format backend
uv run pytest -q -p no:cacheprovider backend/tests/test_memories_recap_rules_version.py
```

The failure prints the new digest. Put it in `PINNED = (33, "<new digest>")` of `T/test_memories_recap_rules_version.py` (the version stays 33) and run the test again: pass.

- [ ] **Step 13: The frontend contract**

1. `git mv frontend/src/features/memories/recap/__fixtures__/v7.ts frontend/src/features/memories/recap/__fixtures__/v8.ts`; in it, `import fixture from './contract/recap_v8.json';` and "v7" → "v8" in its doc comment.
2. Rewrite the importers (the list of Step 1, plus any file Plan A added):

```bash
cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2
grep -rl "__fixtures__/v7'\|from './v7'" frontend/src | xargs sed -i "s#__fixtures__/v7'#__fixtures__/v8'#; s#from './v7'#from './v8'#"
grep -rn "__fixtures__/v7\|from './v7'\|recap_v7" frontend/src frontend/scripts
```

Expected after the second grep: only `contract.test.ts` (edited next) and `frontend/scripts/shoot-recap-gallery.mjs` (`FIXTURE`: change to `recap_v8.json`).
3. `R/api.ts`: add after `RecapPosterChosen`:

```ts
/** The member poster's styles, in the picker's order (posters spec §3.5); the backend serves those it can draw. */
export const RECAP_POSTER_STYLES = ['sentence', 'title_page', 'year_map', 'twelve_months'] as const;
export type RecapPosterStyle = (typeof RECAP_POSTER_STYLES)[number];

/** A Title page fact (posters spec §3.2): a count, and for `voice` the minutes too. */
export type RecapPosterFactKey = 'nickname' | 'voice' | 'oyasumi' | 'letters' | 'stars' | 'photos' | 'messages';
export type RecapPosterFact =
    | { key: Exclude<RecapPosterFactKey, 'voice'>; n: number }
    | { key: 'voice'; n: number; m: number };
```

and extend `RecapPoster`:

```ts
export interface RecapPoster {
    /** Up to 8, the app's pick first; a phrase-mode sentence has no message. Empty without the `sentence` style. */
    sentences: (RecapSentence | RecapPhrase)[];
    /** Up to 12, the hero first; empty when the period has no photo the poster can use. */
    photos: RecapPhoto[];
    /** Her messages per week, 53 entries. */
    weekly: number[];
    /** Which parts of the `sentence` slide come from the fan's choice (`chosen_by_fan` is their or). */
    chosen: RecapPosterChosen;
    /** The Title page's facts, at most three, in the order they are drawn. */
    facts: RecapPosterFact[];
    /** Her most-said phrase when it is at most 26 display columns (the Title page's fallback line). */
    phrase: string | null;
    /** The styles that can be drawn, in picker order; never empty (no style → no poster). */
    styles: RecapPosterStyle[];
    /** The period's messages and her photos (the Year map's footnote). */
    counts: { messages: number; photos: number };
}
```

and `version: 8;` in `RecapPayload`.
4. `R/openingSlides.ts`: `version: 7,` → `version: 8,` (the one literal; nothing else in that file changes).
5. `R/contract.test.ts`: the header comment and the `describe` title say v8; `import fixture from './__fixtures__/contract/recap_v8.json';`; `import { RECAP_CASES, recapCase, slideOf } from './__fixtures__/v8';`; add `RECAP_POSTER_STYLES` and `type RecapPosterFact` to the imports from `./api`; replace the `poster` shape and the `version` check:

```ts
type Fact<K extends RecapPosterFact['key']> = Extract<RecapPosterFact, { key: K }>;
const countFact = obj<Fact<'nickname'>>({ key: str, n: int } satisfies Shape<Fact<'nickname'>>);
const fact = tagged('key', {
    nickname: countFact, oyasumi: countFact, letters: countFact, stars: countFact, photos: countFact, messages: countFact,
    voice: obj<Fact<'voice'>>({ key: str, n: int, m: int } satisfies Shape<Fact<'voice'>>),
});

const poster = obj<RecapPoster>({
    sentences: arrayOf(sentenceOrPhrase), photos: arrayOf(photo), weekly: arrayOf(int, 53),
    chosen: obj<RecapPosterChosen>({ sentence: bool, photo: bool } satisfies Shape<RecapPosterChosen>),
    facts: arrayOf(fact), phrase: nullable(str), styles: arrayOf(oneOf(...RECAP_POSTER_STYLES)),
    counts: obj<RecapPoster['counts']>({ messages: int, photos: int }),
} satisfies Shape<RecapPoster>);
```

`version: oneOf(8)`. Replace the test `marks the chosen parts on the poster and the slide together (full_chosen)`'s loop condition `if (c.poster)` by `if (c.poster && c.poster.styles.includes('sentence'))`, and add to the `describe`:

```ts
    it('serves the styles in picker order, never empty, each by its rule', () => {
        const seen = new Set<string>();
        for (const [name, r] of typed) {
            if (!r.poster) continue;
            const { styles, facts, photos, phrase } = r.poster;
            styles.forEach((s) => seen.add(s));
            expect(styles.length, name).toBeGreaterThan(0);
            expect(styles, name).toEqual(RECAP_POSTER_STYLES.filter((s) => styles.includes(s)));
            expect(styles.includes('sentence'), name).toBe(r.slides.some((s) => s.key === 'sentence'));
            expect(styles.includes('year_map'), name).toBe(r.slides.some((s) => s.key === 'year_map'));
            if (styles.includes('title_page')) expect(photos.length > 0 && facts.length >= 2, name).toBe(true);
            const film = r.slides.find((s) => s.key === 'cover');
            if (styles.includes('twelve_months') && film?.key === 'cover') expect(film.data.film.length, name).toBeGreaterThanOrEqual(6);
            expect(facts.length, name).toBeLessThanOrEqual(3);
            expect(facts.map((f) => f.key).at(-1) === 'messages' || facts.length === 3, name).toBe(true);
            if (phrase !== null) expect(phrase.length, name).toBeGreaterThan(0);
        }
        expect([...seen].sort()).toEqual([...RECAP_POSTER_STYLES].sort());
        expect(typed.some(([, r]) => r.poster?.styles.join() === 'year_map')).toBe(true);
    });
```

6. `R/RecapEntry.test.tsx`: in `returns to the member list after the last slide, with no poster, and logs the end`, replace `serve();` with `serve({ recap: { ...recapCase('standard'), poster: null } });`; in `the cover offers Poster only with a poster`, replace the `serve();` after `unmount();` the same way. Nothing else in that file changes.
7. `R/Opening.test.tsx`: `expect(p.version).toBe(7)` → `expect(p.version).toBe(8)`. If `openingSlides.ts` writes the literal `version: 7`, item 4 has changed it to `8` (the type allows only 8). Nothing else in either file changes.

- [ ] **Step 14: Run the frontend checks**

```bash
cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2/frontend
npx tsc --noEmit
npx vitest run src/features/memories/recap
npm run lint
cd ..
```

Expected: clean. A test elsewhere that assumed `poster` implies a `sentence` slide on a fixture case fails here: change its condition to `poster.styles.includes('sentence')` (as in Step 13.5), never the fixture.

- [ ] **Step 15: Whole backend suite and lint**

```bash
cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2
uv run pytest -q -p no:cacheprovider
uv run ruff check backend tests tooling
uv run ruff format --check backend tests tooling
uv run mypy backend
```

Expected: all pass.

- [ ] **Step 16: Commit**

```bash
cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2
git add backend/services/memories/recap_slides_base.py backend/services/memories/recap_slides.py \
  backend/services/memories/recap_choice.py backend/services/memories/recap.py \
  backend/tests/test_memories_recap_poster_styles.py backend/tests/test_memories_recap_slides.py \
  backend/tests/test_memories_recap_choice.py backend/tests/test_memories_recap.py \
  backend/tests/test_memories_recap_rules_version.py \
  frontend/src/features/memories/recap/__fixtures__/contract/recap_v8.json \
  frontend/src/features/memories/recap/__fixtures__/v8.ts \
  frontend/src/features/memories/recap/api.ts frontend/src/features/memories/recap/contract.test.ts \
  frontend/src/features/memories/recap/openingSlides.ts frontend/src/features/memories/recap/RecapEntry.test.tsx \
  frontend/src/features/memories/recap/Opening.test.tsx \
  frontend/scripts/shoot-recap-gallery.mjs
git add $(git diff --name-only -- frontend/src)
git status --short
uv run git commit -F - <<'EOF'
feat(memories): serve the poster styles, facts and phrase (v8)

The recap's poster block now names the styles the poster page can
draw (sentence, title page, year map, twelve months), the title
page's facts by fixed floors, her most-said phrase within 26
columns and the counts the year map's footnote needs. It is null
only when no style can be drawn, so a recap without a sentence or a
photo still offers its year map. The fan's letters are read for the
letters fact and their file's stat joins the cache key.

Payload version 7 -> 8; the contract fixture is renamed to
recap_v8.json with its typed loader. RULES_VERSION stays 33 (bumped
once this round by the personal poster); the digest is re-pinned.
EOF
```

`git status --short` before the commit must show no unstaged change and the `v7` paths as renamed.

---

### Task 2: Soft focus in place of the frost; the Share version removed

**Files:**
- Create: `R/poster/softFocus.ts`, `R/poster/softFocus.test.ts`, `R/poster/useSoftFocus.ts`, `R/poster/useSoftFocus.test.ts`
- Delete: `R/share/sharePhotos.ts`, `R/share/sharePhotos.test.ts`, `R/poster/useFrosted.ts`, `R/poster/useFrosted.test.ts` (the `share/` folder is then empty and goes)
- Modify: `R/poster/PosterView.tsx`, `R/poster/PosterView.test.tsx`
- Modify: `R/poster/PosterPage.tsx` (header comment, state, `useSoftFocus`, `save`, `saveHeld`, the switch rows, the Share version block, the notice line), `R/poster/PosterPage.test.tsx`, `R/poster/PosterPage.noNode.test.tsx`
- Modify: `R/SlideGallery.tsx` (`GalleryPoster`), `R/__fixtures__/galleryVariants.ts` (`PosterVariant`, `posterVariant`, `POSTER_VARIANTS`), `R/gallery.test.ts`, `R/SlideGallery.test.tsx`, `frontend/scripts/shoot-recap-gallery.mjs` (doc comments of `--poster` only)
- Modify: `frontend/src/features/memories/memoriesLog.ts`, `frontend/src/features/memories/memoriesLog.test.ts` (if it names `blur_failed`), `frontend/src/utils/clientLog.ts`, `frontend/src/utils/clientLog.test.ts`, `backend/api/client_log.py`, `backend/tests/test_client_log_api.py`, `backend/tests/fixtures/memories_log_codes.json`
- Modify: `L/{en,ja,zh-TW,zh-CN,yue}.json`, `frontend/src/i18n/recap.test.ts`

**Interfaces:**
- Consumes: `POSTER_EXPORT_WIDTH` (`R/posterImage.ts`), `POSTER.W` (`R/poster/fitPoster.ts`).
- Produces:
  - `R/poster/softFocus.ts`: `SOFT_RADIUS_SHARE = 0.008`, `SOFT_JPEG_QUALITY = 0.92`, `SOFT_EDGE_RADII = 3`, `interface CanvasEnv`, `browserCanvasEnv`, `canvasFilterSupported(ctx, env?)`, `boxBlurByRescale(canvas, ctx, env, factors)` (both moved verbatim from `sharePhotos.ts`), `interface SoftBox { w: number; h: number }`, `softGeometry(natural: {w, h}, box: SoftBox, exportWidth?: number): { w: number; h: number; radius: number } | null`, `softImage(src: CanvasImageSource, box: SoftBox, env?: CanvasEnv): HTMLCanvasElement | null`, `softKey(src: string, box: SoftBox): string`.
  - `R/poster/useSoftFocus.ts`: `type SoftStatus = 'off' | 'pending' | 'ready' | 'failed'`, `interface SoftRequest { src: string; box: SoftBox }`, `interface SoftFocus { status: SoftStatus; urlOf(src: string): string | null; failed: readonly string[] }`, `useSoftFocus(requests: readonly SoftRequest[], on: boolean): SoftFocus`.
  - `PosterViewProps`: `blur` and `frosted` are replaced by `soft?: boolean` (the root's `data-soft`) and `photoSrc?: string | null` (the bitmap drawn in place of `photo.media_url`; `undefined` or `null` draws the original).
  - `logRecapPoster` extra: `soft?: boolean` in place of `blur?: boolean`; phase `soft_failed` in place of `blur_failed`.
  - `PosterVariant.soft: boolean` in place of `blur`; `POSTER_VARIANTS.soft` in place of `POSTER_VARIANTS.blur`.

The rules (spec §3.6, decisions §3.2):
- Soft focus is off by default. While on, every photo the poster draws is drawn from its soft bitmap once that is made; until then the original is drawn and Save is held with "Softening the photo…". A photo that cannot be softened (it does not load, the canvas throws, no 2D context) is drawn as it is: Save is not held, a line under the switch says so, and `soft_failed` is logged once per photo. Soft focus is a look, not a privacy measure: nothing depends on it.
- The bitmap: the photo scaled to what the export draws of it (its `cover` scale into its box at 1080 px, never above 1), blurred by 0.8 % of the export width converted to bitmap pixels, the edges under-drawn three radii past the canvas; a JPEG data URL.
- The line "This image contains her original photo…" shows whatever Soft focus is (the Sentence style always draws a photo; Task 4 hides it for the Year map).
- The Share version button, its two hints, its preset and the strings `blur`, `shareVersion`, `shareVersionHint`, `shareVersionHintBlurOnly`, `preparingBlur`, `blurUnavailable` are removed everywhere.

- [ ] **Step 1: Write the failing soft-focus tests**

Create `R/poster/softFocus.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { drawnSources, filterAt, recordingEnv } from '../__fixtures__/recordingCanvas';
import { SOFT_EDGE_RADII, SOFT_RADIUS_SHARE, canvasFilterSupported, softGeometry, softImage, softKey } from './softFocus';

const img = (width: number, height: number) =>
    ({ width, height, naturalWidth: width, naturalHeight: height }) as unknown as HTMLImageElement;

describe('softGeometry', () => {
    it('keeps a photo the export enlarges at its own size, with the radius in its own pixels', () => {
        // 2000 x 1000 covering the whole poster: 1350 / 1000 = 1.35 export px per photo px.
        const g = softGeometry({ w: 2000, h: 1000 }, { w: 448, h: 560 })!;
        expect([g.w, g.h]).toEqual([2000, 1000]);
        expect(g.radius).toBeCloseTo((SOFT_RADIUS_SHARE * 1080) / 1.35, 5);
    });

    it('shrinks a photo the export shrinks to what the export draws, the radius 0.8 % of 1080 there', () => {
        // 4000 x 3000 into a 93 x 84 tile: cover = max(224.2 / 4000, 202.5 / 3000).
        const g = softGeometry({ w: 4000, h: 3000 }, { w: 93, h: 84 })!;
        const cover = Math.max((93 * 1080) / 448 / 4000, (84 * 1080) / 448 / 3000);
        expect(g.w).toBe(Math.round(4000 * cover));
        expect(g.h).toBe(Math.round(3000 * cover));
        expect(g.radius).toBeCloseTo(SOFT_RADIUS_SHARE * 1080, 5);
    });

    it('is null for an empty photo or box', () => {
        expect(softGeometry({ w: 0, h: 10 }, { w: 448, h: 560 })).toBeNull();
        expect(softGeometry({ w: 10, h: 10 }, { w: 0, h: 560 })).toBeNull();
    });
});

describe('softImage', () => {
    it('draws the whole photo twice under one blur: past every edge, then exactly over the canvas', () => {
        const { env, made } = recordingEnv();
        const source = img(2000, 1000);
        const out = softImage(source, { w: 448, h: 560 }, env)!;
        const g = softGeometry({ w: 2000, h: 1000 }, { w: 448, h: 560 })!;
        const canvas = made[made.length - 1];
        expect(out).toBe(canvas.canvas);
        expect([out.width, out.height]).toEqual([g.w, g.h]);
        const draws = canvas.log.map((e, i) => [e, i] as const).filter(([e]) => e[0] === 'drawImage');
        expect(draws).toHaveLength(2);
        const e = Math.ceil(SOFT_EDGE_RADII * g.radius);
        expect(draws[0][0].slice(2, 10)).toEqual([0, 0, 2000, 1000, -e, -e, g.w + 2 * e, g.h + 2 * e]);
        expect(draws[1][0].slice(2, 10)).toEqual([0, 0, 2000, 1000, 0, 0, g.w, g.h]);
        for (const [, i] of draws) expect(filterAt(canvas.log, i)).toBe(`blur(${g.radius.toFixed(2)}px)`);
        expect(drawnSources(canvas.log).every((s) => s === source)).toBe(true);
    });

    it('box-blurs by rescaling where the canvas has no filter', () => {
        const { env, made } = recordingEnv({ filter: false });
        const out = softImage(img(1200, 900), { w: 448, h: 560 }, env);
        expect(out).not.toBeNull();
        expect(canvasFilterSupported(made[0].ctx, env)).toBe(false);
        // the bitmap, then one scratch canvas of the rescale pass
        expect(made.length).toBeGreaterThanOrEqual(2);
    });

    it('is null for an empty photo', () => {
        expect(softImage(img(0, 0), { w: 448, h: 560 }, recordingEnv().env)).toBeNull();
    });

    it('keys a bitmap by its source and its box', () => {
        expect(softKey('/a.jpg', { w: 93, h: 84 })).not.toBe(softKey('/a.jpg', { w: 448, h: 560 }));
        expect(softKey('/a.jpg', { w: 93, h: 84 })).toBe(softKey('/a.jpg', { w: 93, h: 84 }));
    });
});
```

Create `R/poster/useSoftFocus.test.ts`:

```ts
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useSoftFocus, type SoftRequest } from './useSoftFocus';

const softImage = vi.hoisted(() => vi.fn());
vi.mock('./softFocus', async (importOriginal) => ({ ...(await importOriginal<typeof import('./softFocus')>()), softImage }));

/** A stand-in `Image` that loads when the test says so. */
class FakeImage {
    static made: FakeImage[] = [];
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    decoding = '';
    src = '';
    constructor() { FakeImage.made.push(this); }
}

const BOX = { w: 448, h: 560 };
const req = (src: string): SoftRequest => ({ src, box: BOX });
const jpeg = { toDataURL: (type: string, q: number) => `data:${type};q=${q};base64,SOFT` };

beforeEach(() => {
    FakeImage.made = [];
    vi.stubGlobal('Image', FakeImage);
});
afterEach(() => {
    vi.unstubAllGlobals();
    softImage.mockReset();
});

describe('useSoftFocus', () => {
    it('is off while the switch is off and loads nothing', () => {
        const { result } = renderHook(() => useSoftFocus([req('/a.jpg')], false));
        expect(result.current.status).toBe('off');
        expect(result.current.urlOf('/a.jpg')).toBeNull();
        expect(FakeImage.made).toEqual([]);
    });

    it('is pending while loading, then ready with a JPEG data URL for that photo', () => {
        softImage.mockReturnValue(jpeg);
        const requests = [req('/a.jpg')];
        const { result } = renderHook(() => useSoftFocus(requests, true));
        expect(result.current.status).toBe('pending');
        expect(result.current.urlOf('/a.jpg')).toBeNull();
        expect(FakeImage.made[0].src).toBe('/a.jpg');
        expect(FakeImage.made[0].decoding).toBe('async');
        act(() => FakeImage.made[0].onload?.());
        expect(result.current.status).toBe('ready');
        expect(result.current.urlOf('/a.jpg')).toBe('data:image/jpeg;q=0.92;base64,SOFT');
        expect(softImage).toHaveBeenCalledWith(FakeImage.made[0], BOX);
    });

    it('stays pending until every photo is made (twelve tiles)', () => {
        softImage.mockReturnValue(jpeg);
        const requests = [req('/a.jpg'), req('/b.jpg')];
        const { result } = renderHook(() => useSoftFocus(requests, true));
        act(() => FakeImage.made[0].onload?.());
        expect(result.current.status).toBe('pending');
        expect(result.current.urlOf('/a.jpg')).not.toBeNull();
        act(() => FakeImage.made[1].onload?.());
        expect(result.current.status).toBe('ready');
    });

    it('a photo that cannot be softened fails alone and is drawn as it is', () => {
        softImage.mockImplementation((image: FakeImage) => (image.src === '/b.jpg' ? null : jpeg));
        const requests = [req('/a.jpg'), req('/b.jpg'), req('/c.jpg')];
        const { result } = renderHook(() => useSoftFocus(requests, true));
        act(() => { FakeImage.made[0].onload?.(); FakeImage.made[1].onload?.(); FakeImage.made[2].onerror?.(); });
        expect(result.current.status).toBe('failed');
        expect(result.current.failed).toEqual(['/b.jpg', '/c.jpg']);
        expect(result.current.urlOf('/a.jpg')).not.toBeNull();
        expect(result.current.urlOf('/b.jpg')).toBeNull();
    });

    it('a canvas that throws is a failure, never an uncaught error', () => {
        softImage.mockReturnValue({ toDataURL: () => { throw new Error('tainted'); } });
        const requests = [req('/a.jpg')];
        const { result } = renderHook(() => useSoftFocus(requests, true));
        act(() => FakeImage.made[0].onload?.());
        expect(result.current.status).toBe('failed');
    });

    it('makes each bitmap once: switching off and on again reuses it', () => {
        softImage.mockReturnValue(jpeg);
        const requests = [req('/a.jpg')];
        const { result, rerender } = renderHook(({ on }) => useSoftFocus(requests, on), { initialProps: { on: true } });
        act(() => FakeImage.made[0].onload?.());
        rerender({ on: false });
        rerender({ on: true });
        expect(FakeImage.made).toHaveLength(1);
        expect(result.current.status).toBe('ready');
    });

    it('a load that ends after unmount changes nothing', () => {
        softImage.mockReturnValue(jpeg);
        const requests = [req('/a.jpg')];
        const { unmount } = renderHook(() => useSoftFocus(requests, true));
        const image = FakeImage.made[0];
        unmount();
        expect(image.onload).toBeNull();
        expect(image.onerror).toBeNull();
    });
});
```

- [ ] **Step 2: Run them to see them fail**

```bash
cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2/frontend
npx vitest run src/features/memories/recap/poster/softFocus.test.ts src/features/memories/recap/poster/useSoftFocus.test.ts
cd ..
```

Expected: both fail to import `./softFocus` / `./useSoftFocus`.

- [ ] **Step 3: `R/poster/softFocus.ts`**

```ts
/**
 * Soft focus for the member poster (posters spec §3.6): a light Gaussian blur of a photo, made once
 * as a bitmap (`useSoftFocus`) and drawn by the preview and the export alike. It is a look, not a
 * privacy measure: the bitmap keeps the photo's whole frame and aspect, so the poster crops it
 * exactly as it crops the original (the her-box rules are unchanged).
 *
 * Size: the photo scaled to what the export draws of it (its `cover` scale into its box at
 * {@link POSTER_EXPORT_WIDTH}), never above its own size. Radius: {@link SOFT_RADIUS_SHARE} of the
 * export width (about 9 px at 1080) in export pixels, converted to bitmap pixels, so every photo
 * of every style is equally soft on the saved image. Edges: the photo is first drawn stretched
 * {@link SOFT_EDGE_RADII} radii past every edge under the same blur, so the blur at an edge samples
 * picture, never the transparency outside the canvas. Where the canvas `filter` is unsupported
 * ({@link canvasFilterSupported}, probed once per canvas factory) the bitmap is box-blurred by
 * downscale / upscale instead ({@link boxBlurByRescale}). The caller encodes it as a JPEG data URL:
 * the export can read a `data:` image, never a `blob:` one (`connect-src 'self'`).
 */
import { POSTER_EXPORT_WIDTH } from '../posterImage';
import { POSTER } from './fitPoster';

/** The blur radius as a share of the export width (0.8 %: 8.64 px at 1080). */
export const SOFT_RADIUS_SHARE = 0.008;
/** The JPEG quality of the bitmap's data URL. */
export const SOFT_JPEG_QUALITY = 0.92;
/** How far the under-layer reaches past each edge, in blur radii. */
export const SOFT_EDGE_RADII = 3;

export interface CanvasEnv {
    createCanvas(width: number, height: number): HTMLCanvasElement;
}

export const browserCanvasEnv: CanvasEnv = {
    createCanvas(width, height) {
        const c = document.createElement('canvas');
        c.width = width;
        c.height = height;
        return c;
    },
};
```

Then move `filterSupport`, `canvasFilterSupported`, `boxBlurByRescale` and `sizeOf` from `R/share/sharePhotos.ts` into this file verbatim (with their doc comments), and add:

```ts
/** The box a photo covers on the poster, in poster px (448 × 560 for a full-bleed photo). */
export interface SoftBox {
    w: number;
    h: number;
}

/**
 * The bitmap's size and its blur radius in bitmap px for a `natural`-sized photo that covers `box`
 * on a poster exported `exportWidth` px wide; null for an empty photo or box.
 */
export function softGeometry(
    natural: { w: number; h: number }, box: SoftBox, exportWidth: number = POSTER_EXPORT_WIDTH,
): { w: number; h: number; radius: number } | null {
    if (natural.w <= 0 || natural.h <= 0 || box.w <= 0 || box.h <= 0) return null;
    const px = exportWidth / POSTER.W;
    // Export px per photo px when the photo covers its box, and bitmap px per photo px (never above 1).
    const cover = Math.max((box.w * px) / natural.w, (box.h * px) / natural.h);
    const k = Math.min(1, cover);
    return {
        w: Math.max(1, Math.round(natural.w * k)),
        h: Math.max(1, Math.round(natural.h * k)),
        radius: (SOFT_RADIUS_SHARE * exportWidth * k) / cover,
    };
}

/**
 * The soft bitmap of a photo that covers `box` (see the module comment); null for an empty image or
 * when no 2D context is available. Never the source itself.
 */
export function softImage(src: CanvasImageSource, box: SoftBox, env: CanvasEnv = browserCanvasEnv): HTMLCanvasElement | null {
    const { w: nw, h: nh } = sizeOf(src);
    const g = softGeometry({ w: nw, h: nh }, box);
    if (!g) return null;
    const canvas = env.createCanvas(g.w, g.h);
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    if (canvasFilterSupported(ctx, env)) {
        const e = Math.ceil(SOFT_EDGE_RADII * g.radius);
        ctx.filter = `blur(${g.radius.toFixed(2)}px)`;
        ctx.drawImage(src, 0, 0, nw, nh, -e, -e, g.w + 2 * e, g.h + 2 * e);
        ctx.drawImage(src, 0, 0, nw, nh, 0, 0, g.w, g.h);
        ctx.filter = 'none';
        return canvas;
    }
    ctx.drawImage(src, 0, 0, nw, nh, 0, 0, g.w, g.h);
    return boxBlurByRescale(canvas, ctx, env, [Math.max(2, Math.round(g.radius))]) ? canvas : null;
}

/** One bitmap per photo and box. */
export const softKey = (src: string, box: SoftBox): string => `${box.w}x${box.h}|${src}`;
```

- [ ] **Step 4: `R/poster/useSoftFocus.ts`**

```ts
/**
 * The soft bitmaps of the photos a poster style draws (`softFocus.ts`), made once per photo and box
 * for the page's life and handed to every copy of the poster it mounts (the preview and the export),
 * so no copy can be saved with a bitmap the other has not got yet.
 *
 * Status: `off` (the switch is off, or nothing to soften), `pending` (a bitmap is still being
 * made: the original is drawn meanwhile and Save waits), `ready`, `failed` (a photo did not load,
 * or the canvas could not make or encode its bitmap: that photo is drawn as it is; caught, never
 * reaching the console). `urlOf(src)` is the bitmap's data URL once made, else null (draw the
 * original); `failed` lists the photos that could not be softened.
 */
import { useEffect, useRef, useState } from 'react';
import { SOFT_JPEG_QUALITY, softImage, softKey, type SoftBox } from './softFocus';

export type SoftStatus = 'off' | 'pending' | 'ready' | 'failed';
export interface SoftRequest {
    src: string;
    box: SoftBox;
}
export interface SoftFocus {
    status: SoftStatus;
    urlOf(src: string): string | null;
    failed: readonly string[];
}

export function useSoftFocus(requests: readonly SoftRequest[], on: boolean): SoftFocus {
    // Bitmaps made so far (null: could not be made), kept for the page's life.
    const made = useRef(new Map<string, string | null>());
    const [, setVersion] = useState(0);
    const wanted = on ? requests.filter((r) => r.src !== '') : [];
    const keys = wanted.map((r) => softKey(r.src, r.box));
    const latest = useRef(wanted);
    latest.current = wanted;
    const signature = keys.join('\n');

    useEffect(() => {
        if (!on) return undefined;
        let live = true;
        const loading: HTMLImageElement[] = [];
        for (const r of latest.current) {
            const key = softKey(r.src, r.box);
            if (made.current.has(key)) continue;
            const img = new Image();
            img.decoding = 'async';
            img.onload = () => {
                if (!live) return;
                let url: string | null = null;
                try {
                    url = softImage(img, r.box)?.toDataURL('image/jpeg', SOFT_JPEG_QUALITY) ?? null;
                } catch {
                    url = null;
                }
                made.current.set(key, url);
                setVersion((v) => v + 1);
            };
            img.onerror = () => {
                if (!live) return;
                made.current.set(key, null);
                setVersion((v) => v + 1);
            };
            img.src = r.src;
            loading.push(img);
        }
        return () => {
            live = false;
            for (const img of loading) {
                img.onload = null;
                img.onerror = null;
            }
        };
    }, [signature, on]);

    const urls = keys.map((k) => made.current.get(k));
    const status: SoftStatus = keys.length === 0 ? 'off'
        : urls.some((u) => u === undefined) ? 'pending'
            : urls.some((u) => u === null) ? 'failed' : 'ready';
    const bySrc = new Map(wanted.map((r, i) => [r.src, urls[i] ?? null]));
    return {
        status,
        urlOf: (src) => bySrc.get(src) ?? null,
        failed: wanted.filter((_, i) => urls[i] === null).map((r) => r.src),
    };
}
```

Run Step 2's command again: both files pass.

- [ ] **Step 5: Delete the frost**

```bash
cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2
git rm frontend/src/features/memories/recap/share/sharePhotos.ts frontend/src/features/memories/recap/share/sharePhotos.test.ts \
  frontend/src/features/memories/recap/poster/useFrosted.ts frontend/src/features/memories/recap/poster/useFrosted.test.ts
grep -rn "sharePhotos\|useFrosted\|frostImage\|FROST_\|Frosted" frontend/src frontend/scripts
```

The grep lists what the next steps change (`PosterView.tsx`, `PosterPage.tsx`, `SlideGallery.tsx` and their tests); when this task ends it prints nothing.

- [ ] **Step 6: `PosterView` draws the soft bitmap it is given**

In `R/poster/PosterView.tsx`:
1. In `PosterViewProps`, replace `blur: boolean;` and the `frosted` prop (with its doc comment) by:

```ts
    /** Soft focus is on (the root's `data-soft`); the bitmap itself comes as `photoSrc`. */
    soft?: boolean;
    /**
     * The bitmap drawn in place of `photo.media_url` (the soft copy, `useSoftFocus(...).urlOf`): it
     * keeps the photo's frame, so the same crop applies. `undefined` or null draws the original.
     */
    photoSrc?: string | null;
```

2. Delete `frostedOnly`. In the component, take `soft = false, photoSrc = null` in place of `blur, frosted`; `const src = photoSrc ?? (photo.media_url || null);`; in `img`, `style={{ objectPosition }}` (the crop applies to the soft copy too); the root's `data-blur={blur ? 'true' : 'false'}` becomes `data-soft={soft ? 'true' : 'false'}`.
3. In the header comment, replace the paragraph that starts "Blur: the photo drawn is `frosted`…" with: "Soft focus: the photo drawn is `photoSrc` when given (the soft bitmap the caller made once, `useSoftFocus`, for every copy it mounts), else the original; the bitmap keeps the photo's frame, so the crop is the same. The text never moves when Soft focus toggles."

In `R/poster/PosterView.test.tsx`:
1. Rename the constant `FROST` to `const SOFT = 'data:image/png;base64,soft';`.
2. In the helper `props(...)` at the top of the file, replace `blur: v.blur, frosted: FROST as string | null` with `soft: false`.
3. In the "draws 448 × 560" test, `expect(root).toHaveAttribute('data-blur', 'false');` becomes `expect(root).toHaveAttribute('data-soft', 'false');`.
4. Replace every other test about blur and the frost (`grep -n "blur\|frost\|Frost\|FROST" src/features/memories/recap/poster/PosterView.test.tsx` prints nothing afterwards) by these two:

```tsx
    it('draws the soft-focus copy in place of her photo when soft focus is on, with the same crop', () => {
        const p = props('face-left');
        const { container } = render(<PosterView {...p} soft photoSrc={SOFT} />);
        const img = within(container).getByTestId('poster-photo');
        expect(img.getAttribute('src')).toBe(SOFT);
        expect(container.querySelector('[data-soft="true"]')).not.toBeNull();
        const plain = render(<PosterView {...p} />).container;
        expect(within(plain).getByTestId('poster-photo').getAttribute('style')).toBe(img.getAttribute('style'));
    });

    it('falls back to her photo while the soft copy is not ready', () => {
        const p = props('face-left');
        const { container } = render(<PosterView {...p} soft photoSrc={null} />);
        expect(within(container).getByTestId('poster-photo').getAttribute('src')).toBe(p.photo.media_url);
    });
```

- [ ] **Step 7: The page: Soft focus, no Share version**

In `R/poster/PosterPage.tsx`:
1. Imports: drop `useFrosted`; add `import { useSoftFocus, type SoftRequest } from './useSoftFocus';`.
2. Drop `shareHintId` and the `shareVersion` function.
3. `const [blur, setBlur] = useState(false);` → `const [soft, setSoft] = useState(false);`.
4. Replace `const frost = useFrosted(shownPhoto.media_url, blur);` with:

```ts
    // The photo's box as drawn: the whole poster full-bleed, the paper layout's photo box.
    const softRequests = useMemo<SoftRequest[]>(
        () => [{ src: shownPhoto.media_url, box: shown === 'full' ? { w: POSTER.W, h: POSTER.H } : { w: paper.photo.w, h: paper.photo.h } }],
        [shownPhoto.media_url, shown, paper.photo.w, paper.photo.h],
    );
    const softened = useSoftFocus(softRequests, soft);
```

5. Replace the `blurFailed` ref and its effect with:

```ts
    // A photo that cannot be softened is drawn as it is: one line per photo for the visit.
    const softFailed = useRef(new Set<string>());
    useEffect(() => {
        for (const src of softened.failed) {
            if (softFailed.current.has(src)) continue;
            softFailed.current.add(src);
            logRecapPoster('soft_failed', { member_id: live.current.memberId });
        }
    }, [softened.failed]);
```

6. `saveRun`'s variant type and `save()`'s `variant`: `{ soft: boolean; nickname_shown: boolean }` and `{ soft, nickname_shown: !nicknameFallback && showNick }`.
7. `saveHeld`: replace the last two branches (`blur && frost.status === 'pending' …`) with `: soft && softened.status === 'pending' ? t('recap.poster.preparingSoft') : undefined;`.
8. `view`: replace `blur,` and `frosted: frost.url,` with `soft,` and `photoSrc: softened.urlOf(shownPhoto.media_url),`.
9. The switch rows: the first `label` becomes

```tsx
                            <label className="flex items-center justify-between gap-3">
                                <span aria-hidden="true" className="text-body text-primary">{t('recap.poster.soft')}</span>
                                <Switch aria-label={t('recap.poster.soft')} disabledReason={held} checked={soft} onCheckedChange={setSoft} />
                            </label>
                            {soft && softened.status === 'failed' && (
                                <p data-testid="poster-soft-unavailable" className="text-small text-secondary">{t('recap.poster.softUnavailable')}</p>
                            )}
```

10. Delete the Share version `div` (the `Button` with `aria-describedby={shareHintId}` and its hint `p`).
11. The notice: `{!blur && <p data-testid="poster-original-notice" …>}` becomes the same `p` without the condition.
12. The header comment: replace "the Blur and Show my nickname switches, the Share version preset (blur on, nickname off), the line about her original photo while blur is off" with "the Soft focus and Show my nickname switches, the line about her original photo"; drop the sentence about the share version for a fan with no nickname ("…share version too (nothing private to mask)…": keep "draws the story's fallback word, without the foot's "with" line; the Show my nickname switch is not shown"); replace the frost sentences ("frosted copy (`useFrosted`) goes to both posters…", "held while a frost is pending…", "refused when the photo cannot be frosted (the original is never saved in its place)") with "the soft bitmaps (`useSoftFocus`) go to both posters; Save is held while one is being made; a photo that cannot be softened is drawn and saved as it is, with a line that says so".

- [ ] **Step 8: The page's tests**

In `R/poster/PosterPage.test.tsx`:
1. Replace the `useFrosted` mock and its state with:

```ts
vi.mock('./useSoftFocus', () => ({ useSoftFocus: vi.fn() }));
import { useSoftFocus, type SoftFocus, type SoftRequest } from './useSoftFocus';

const SOFT = 'data:image/jpeg;base64,SOFT';

/** What the mocked `useSoftFocus` answers while Soft focus is on (`off` while it is off). */
let softOn: (requests: readonly SoftRequest[]) => SoftFocus = () => ({ status: 'ready', urlOf: () => SOFT, failed: [] });
const OFF: SoftFocus = { status: 'off', urlOf: () => null, failed: [] };
```

and in `beforeEach`:

```ts
    softOn = () => ({ status: 'ready', urlOf: () => SOFT, failed: [] });
    vi.mocked(useSoftFocus).mockReset();
    vi.mocked(useSoftFocus).mockImplementation((requests, on) => (on ? softOn(requests) : OFF));
```

2. In `the layout switch and the toggles have names and pressed / checked states` and `clicking a switch row's text toggles its switch`, the switch is `'ソフトフォーカス'` (the text and the name).
3. Delete `the share version sets blur on and the nickname off, and hides the original-photo line` and `the Share version button is described by its hint`; replace the three frost tests (`holds Save while the frost is pending…`, `a failed frost disables Save…`, `hands both copies the same frosted photo`) with:

```ts
    it('the original-photo line shows with Soft focus off and on, and there is no Share version', async () => {
        renderPage();
        expect(screen.getByTestId('poster-original-notice')).toHaveTextContent('この画像には元の写真が含まれています');
        await userEvent.click(screen.getByRole('switch', { name: 'ソフトフォーカス' }));
        expect(screen.getByTestId('poster-original-notice')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: '共有用' })).toBeNull();
        expect(screen.queryByText(/共有するときに/)).toBeNull();
    });

    it('holds Save while the soft copy is being made, and lets it go once ready', () => {
        softOn = () => ({ status: 'pending', urlOf: () => null, failed: [] });
        const { rerender } = renderPage({ recap: recapCase('full_final') });
        act(() => { screen.getByRole('switch', { name: 'ソフトフォーカス' }).click(); });
        const save = () => screen.getByRole('button', { name: '画像を保存' });
        expect(save()).toHaveAttribute('aria-disabled', 'true');
        expect(save()).toHaveAccessibleDescription('写真をやわらかくしています…');
        const held = screen.getByTestId('poster-save-held');
        expect(held).toHaveTextContent('写真をやわらかくしています…');
        expect(held).toHaveAttribute('role', 'status');
        expect(held).toHaveAttribute('aria-live', 'polite');
        // the original is drawn meanwhile
        expect(previewSrc()).toBe(recapCase('full_final').poster!.photos[0].media_url);
        softOn = () => ({ status: 'ready', urlOf: () => SOFT, failed: [] });
        rerender(<Harness initial={recapCase('full_final')} />);
        expect(save()).not.toHaveAttribute('aria-disabled');
        expect(screen.getByTestId('poster-save-held')).toBe(held);
        expect(held).toHaveTextContent('');
        expect(previewSrc()).toBe(SOFT);
    });

    it('a photo that cannot be softened is drawn and saved as it is, with a line and one soft_failed', async () => {
        const original = recapCase('full_final').poster!.photos[0].media_url;
        softOn = (requests) => ({ status: 'failed', urlOf: () => null, failed: requests.map((r) => r.src) });
        renderPage();
        await userEvent.click(screen.getByRole('switch', { name: 'ソフトフォーカス' }));
        expect(screen.getByTestId('poster-soft-unavailable')).toHaveTextContent('この写真はやわらかくできないため、そのまま表示しています');
        expect(previewSrc()).toBe(original);
        await userEvent.click(screen.getByRole('switch', { name: 'ニックネームを表示' }));
        expect(phases('soft_failed')).toEqual([['recap_poster', { phase: 'soft_failed', member_id: '58' }]]);
        const save = screen.getByRole('button', { name: '画像を保存' });
        expect(save).not.toHaveAttribute('aria-disabled');
        await userEvent.click(save);
        await waitFor(() => expect(savePng).toHaveBeenCalled());
        expect(phases('save')[0][1]).toMatchObject({ outcome: 'handed_off', soft: true, nickname_shown: false });
    });

    it('hands both copies the same soft photo, made for the box the layout draws', async () => {
        renderPage();
        await userEvent.click(screen.getByRole('switch', { name: 'ソフトフォーカス' }));
        expect(screen.getAllByTestId('poster-photo').map((img) => img.getAttribute('src'))).toEqual([SOFT, SOFT]);
        const last = vi.mocked(useSoftFocus).mock.calls.at(-1)!;
        expect(last[0]).toEqual([{ src: recapCase('full_final').poster!.photos[0].media_url, box: { w: 448, h: 560 } }]);
        await userEvent.click(screen.getByRole('button', { name: '余白' }));
        const paper = vi.mocked(useSoftFocus).mock.calls.at(-1)![0][0].box;
        expect(paper.w).toBeLessThan(448);
    });
```

4. `shows her sentences with the nickname the poster draws…`: replace `await userEvent.click(screen.getByRole('button', { name: '共有用' }));` with `await userEvent.click(screen.getByRole('switch', { name: 'ニックネームを表示' }));` and rename the test `… the mask once the nickname is hidden`.
5. `a fan with no nickname`: rename to `draws the story's fallback word without the switch`; delete the line expecting `写真をぼかします。公開で共有するときに` and the last four lines (from the click on `共有用`).
6. Every other mention (`grep -n "blur\|Blur\|ぼかし\|共有用\|frost\|FROST" src/features/memories/recap/poster/PosterPage.test.tsx src/features/memories/recap/poster/PosterPage.noNode.test.tsx`): a `save` / `save_failed` expectation's `blur: false` becomes `soft: false`; a held-controls list that names the Share version button loses it and names the `ソフトフォーカス` switch where it named `写真をぼかす`; `PosterPage.noNode.test.tsx`'s `useFrosted` mock becomes `vi.mock('./useSoftFocus', () => ({ useSoftFocus: () => ({ status: 'off', urlOf: () => null, failed: [] }) }))`. When the grep prints nothing, the step is done.

- [ ] **Step 9: Logs: `blur` → `soft`, `blur_failed` → `soft_failed`**

1. `frontend/src/features/memories/memoriesLog.ts`: in `RECAP_POSTER_PHASES` replace `'blur_failed'` by `'soft_failed'` in place; in `logRecapPoster`'s `extra`, `blur?: boolean` → `soft?: boolean`; in its doc comment, "with the variant saved as booleans (`blur`, `nickname_shown`)" → "(`soft`, `nickname_shown`)" and "`blur_failed` the photo could not be frosted (once per photo; Save is held)" → "`soft_failed` a photo could not be softened (once per photo; it is drawn and saved as it is)".
2. `frontend/src/utils/clientLog.ts`: `| 'blur' | 'nickname_shown'` → `| 'soft' | 'nickname_shown'`. `frontend/src/utils/clientLog.test.ts`: `blur: true` → `soft: true` (both places).
3. `backend/api/client_log.py` `ALLOWED_FIELDS`: `"blur",` → `"soft",`.
4. `backend/tests/fixtures/memories_log_codes.json`: in `recap_poster.phase`, `"blur_failed"` → `"soft_failed"` in place.
5. `backend/tests/test_client_log_api.py`: in `test_recap_poster_fixture_has_the_r4_vocabulary`, `"blur_failed",` → `"soft_failed",`; in `test_recap_poster_save_carries_the_variant_as_booleans`, the docstring "(blur, nickname shown)" → "(soft focus, nickname shown)" and `"blur": True` → `"soft": True`; add:

```python
def test_recap_poster_no_longer_takes_blur():
    r = client.post(
        "/api/client-log",
        json={"event": "recap_poster", "fields": {"phase": "save", "blur": True}},
    )
    assert r.status_code == 422
```

(Before adding it, check that an unknown field is answered 422: `grep -n "422" backend/tests/test_client_log_api.py | head`. If unknown fields are dropped with 204 instead, assert that and name the test `…_drops_blur`.)

```bash
cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2
uv run pytest -q -p no:cacheprovider backend/tests/test_client_log_api.py
grep -rn "blur_failed\|'blur'\|\"blur\"" frontend/src/features/memories frontend/src/utils backend/api backend/tests/fixtures
```

Expected: pass; the grep prints nothing.

- [ ] **Step 10: The gallery**

1. `R/__fixtures__/galleryVariants.ts`: in `PosterVariant`, `blur: boolean;` → `soft: boolean;`; in `posterVariant`, `blur: false` → `soft: false`; in `POSTER_VARIANTS`, `blur: () => posterVariant(faceLeft(10), { blur: true }),` → `soft: () => posterVariant(faceLeft(10), { soft: true }),`; in the doc comment over `POSTER_VARIANTS`, "the blurred share version and the hidden nickname" → "Soft focus and the hidden nickname".
2. `R/SlideGallery.tsx` `GalleryPoster`: replace `const frost = useFrosted(variant.photo.media_url, variant.blur);` with

```tsx
    const box = shown === 'full' ? { w: POSTER.W, h: POSTER.H } : { w: paper.photo.w, h: paper.photo.h };
    const requests = useMemo(() => [{ src: variant.photo.media_url, box }], [variant.photo.media_url, box.w, box.h]);
    const softened = useSoftFocus(requests, variant.soft);
```

(import `POSTER` from `./poster/fitPoster` and `useSoftFocus` from `./poster/useSoftFocus`; drop the `useFrosted` import); on `PosterView`, `blur={variant.blur}` / `frosted={frost.url}` → `soft={variant.soft}` / `photoSrc={softened.urlOf(variant.photo.media_url)}`; `const settled = softened.status !== 'pending';`; the frame's `data-frost={frost.status}` → `data-soft={softened.status}`. In its doc comment, "its frosted photo made once (`useFrosted`)" → "its soft bitmap made once (`useSoftFocus`)" and "(blur off, or the frost ready or failed), so a blur shot never captures a frost still pending" → "(Soft focus off, or its bitmap ready or failed), so a soft shot never captures a bitmap still being made".
3. `R/gallery.test.ts` and `R/SlideGallery.test.tsx`: the variant name `blur` → `soft` (`grep -n "blur\|frost" src/features/memories/recap/gallery.test.ts src/features/memories/recap/SlideGallery.test.tsx`); a `data-frost` assertion becomes `data-soft`.
4. `frontend/scripts/shoot-recap-gallery.mjs`: in the `--poster` doc comment, "(`data-ready`: the frost of a blurred poster ready or failed)" → "(`data-ready`: the soft bitmap ready or failed)"; `R/shootRecapGallery.test.ts`: the examples with the variant `blur` become `soft` (`poster-paper-soft.en.png`, `poster-full-soft@960x640.ja.rm.png`).

- [ ] **Step 11: Strings**

In each of `L/{zh-TW,en,ja,zh-CN,yue}.json`, under `recap.poster`, delete `blur`, `shareVersion`, `shareVersionHint`, `shareVersionHintBlurOnly`, `preparingBlur`, `blurUnavailable`, and add `soft`, `preparingSoft`, `softUnavailable` with the values of the table "Strings" at the end of this plan. In `frontend/src/i18n/recap.test.ts` `POSTER_KEYS`, remove `'blur'`, `'shareVersion'`, `'shareVersionHint'`, `'shareVersionHintBlurOnly'`, `'preparingBlur'`, `'blurUnavailable'` and add `'soft'`, `'preparingSoft'`, `'softUnavailable'`; if the file has a guard naming a removed key (`grep -n "shareVersion\|blur" src/i18n/recap.test.ts`), drop that guard's removed key only. Then add to the "year poster strings" `describe`:

```ts
    it('names no share version and no blur any more', () => {
        for (const [code, data] of Object.entries(locales)) {
            const poster = lookup(data, 'recap.poster') as Record<string, unknown>;
            for (const gone of ['blur', 'shareVersion', 'shareVersionHint', 'shareVersionHintBlurOnly', 'preparingBlur', 'blurUnavailable']) {
                expect(poster[gone], `${code} ${gone}`).toBeUndefined();
            }
        }
    });
```

- [ ] **Step 12: Run everything**

```bash
cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2/frontend
grep -rn "sharePhotos\|useFrosted\|frostImage\|Frosted\|shareVersion\|preparingBlur\|blurUnavailable" src scripts
npx tsc --noEmit
npm run lint
npx vitest run
npm run build
cd ..
uv run pytest -q -p no:cacheprovider
```

Expected: the grep prints nothing; everything passes.

- [ ] **Step 13: Commit**

```bash
cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2
git add frontend/src/features/memories/recap/poster/softFocus.ts frontend/src/features/memories/recap/poster/softFocus.test.ts \
  frontend/src/features/memories/recap/poster/useSoftFocus.ts frontend/src/features/memories/recap/poster/useSoftFocus.test.ts \
  frontend/src/features/memories/recap/poster/PosterView.tsx frontend/src/features/memories/recap/poster/PosterView.test.tsx \
  frontend/src/features/memories/recap/poster/PosterPage.tsx frontend/src/features/memories/recap/poster/PosterPage.test.tsx \
  frontend/src/features/memories/recap/poster/PosterPage.noNode.test.tsx \
  frontend/src/features/memories/recap/SlideGallery.tsx frontend/src/features/memories/recap/SlideGallery.test.tsx \
  frontend/src/features/memories/recap/gallery.test.ts frontend/src/features/memories/recap/__fixtures__/galleryVariants.ts \
  frontend/src/features/memories/recap/shootRecapGallery.test.ts frontend/scripts/shoot-recap-gallery.mjs \
  frontend/src/features/memories/memoriesLog.ts frontend/src/utils/clientLog.ts frontend/src/utils/clientLog.test.ts \
  backend/api/client_log.py backend/tests/test_client_log_api.py backend/tests/fixtures/memories_log_codes.json \
  frontend/src/i18n/locales/en.json frontend/src/i18n/locales/ja.json frontend/src/i18n/locales/zh-TW.json \
  frontend/src/i18n/locales/zh-CN.json frontend/src/i18n/locales/yue.json frontend/src/i18n/recap.test.ts
git status --short
uv run git commit -F - <<'EOF'
feat(memories): soften the poster photo in place of the frost

"Blur the photo" becomes Soft focus: a light Gaussian blur (0.8 %
of the export width) made once per photo as a JPEG bitmap and drawn
by the preview and the export alike. A photo that cannot be softened
is drawn and saved as it is, with a line, instead of holding Save.

The 32 px frost and the Share version preset go, with their hints
and strings: the poster no longer offers a share export of her
photo. The log field blur becomes soft and blur_failed soft_failed.
EOF
```

`git status --short` must show the four deleted files staged (from `git rm`) and nothing unstaged.

---

### Task 3: The three style views, `PosterFoot`, their rules and gallery pages

**Files:**
- Create: `R/poster/PosterFoot.tsx`, `R/poster/PosterFoot.test.tsx`
- Create: `R/poster/posterStyles.ts`, `R/poster/posterStyles.test.ts`
- Create: `R/poster/styles/styleGeometry.ts`, `R/poster/styles/TitlePage.tsx`, `R/poster/styles/YearMapPoster.tsx`, `R/poster/styles/TwelveMonths.tsx`, `R/poster/styles/styles.test.tsx`
- Modify: `R/poster/PosterView.tsx` (the foot moves to `PosterFoot`), `R/poster/PosterView.test.tsx` only if a foot assertion reads a removed internal
- Modify: `R/gallery.ts` (`POSTER_STYLE_SHOTS`, `galleryPosterStyleQuery`, `galleryPosterStyleHref`), `R/gallery.test.ts`
- Modify: `R/__fixtures__/galleryVariants.ts` (`POSTER_STYLE_VARIANTS`), `R/__fixtures__/galleryVariants.test.ts`
- Modify: `R/SlideGallery.tsx` (`PosterStyleGalleryPage`), `R/SlideGallery.test.tsx`, `frontend/src/design/DesignPage.tsx` (one route)
- Modify: `frontend/scripts/shoot-recap-gallery.mjs` (`--poster-style`), `R/shootRecapGallery.test.ts`
- Modify: `L/{en,ja,zh-TW,zh-CN,yue}.json` (`recap.poster.titleEyebrow`, `recap.poster.fact.*`, `recap.poster.mapMessages`, `recap.poster.mapPhotos`), `frontend/src/i18n/recap.test.ts`

**Interfaces:**
- Consumes: `walksTheSlope(serviceId: string): boolean` (`R/slopeGroups.ts`, Plan A); `RecapPayload`, `RecapPoster`, `RecapPosterFact`, `RecapPhoto`, `YearMapData`, `YearMapPin`, `RecapPeriod` (`R/api.ts`); `crop`, `POSTER` (`R/poster/fitPoster.ts`); `posterNickname`, `posterWithNickname` (`R/poster/posterFits.ts`); `dlen` (`R/slides/kit/text.ts`); `yearGrid`, `HeatLevel`, `DaySlot` (`R/slides/kit/yearGrid.ts`); `yearMapPinCards`, `pinLabelCopy`, `monthDay`, `yearMapMonth`, `monthLabel`, `sentenceDate`, `CopyLine` (`R/recapCopy.ts`); `splitNickname` (`frontend/src/features/messages/utils/nickname.ts`); `shownNickname` (`frontend/src/features/memories/shared/nicknameMask.ts`); `getServiceDisplayName`.
- Produces:
  - `R/poster/PosterFoot.tsx`: `GROUP_MARK`, `NICK_MARK`, `withMarks(text, marks)` (moved from `PosterView`), `interface PosterFootProps { tone: 'dark' | 'paper'; year: number; serviceId: string; memberName: string; nickname: string; showNickname: boolean; nicknameFallback?: boolean; detail: string | null; weekly: readonly number[] | null }`, `PosterFoot: React.FC<PosterFootProps>` (`data-testid="poster-foot"`, bars `poster-bars` only when `weekly` is not null).
  - `R/poster/posterStyles.ts`: `TITLE_LINE_COLS = 26`, `titleLine(current: string | null, phrase: string | null, nickname: string): string | null`; `factCopy(fact: RecapPosterFact): CopyLine`; `factSize(lines: readonly string[]): 12 | 11`; `MAP_PINS = 3`, `interface MapPin { date: string; labels: CopyLine[] }`, `mapPins(pins: readonly YearMapPin[]): MapPin[]`; `mapFootnote(counts: RecapPoster['counts']): CopyLine[]`; `type MonthTile = { month: number; kind: 'photo'; photo: RecapPhoto } | { month: number; kind: 'paper' | 'blank' }`, `TWELVE_MONTHS_MIN = 6`, `monthRange(recap: RecapPayload): { from: number; to: number }`, `filmOf(recap: RecapPayload): { month: number; photo: RecapPhoto }[]`, `monthTiles(film, range): MonthTile[]`; `yearMapOf(recap: RecapPayload): YearMapData | null`.
  - `R/poster/styles/styleGeometry.ts`: `FOOT_TOP`, `TITLE`, `MAP`, `TWELVE` (poster px).
  - `R/poster/styles/TitlePage.tsx`: `interface TitlePageProps { photo: RecapPhoto; photoSrc?: string | null; soft?: boolean; year: number; serviceId: string; memberName: string; nickname: string; showNickname: boolean; nicknameFallback?: boolean; facts: readonly RecapPosterFact[]; line: string | null; onPhotoError?: () => void }`, `TitlePage` (`forwardRef<HTMLDivElement>`).
  - `R/poster/styles/YearMapPoster.tsx`: `interface YearMapPosterProps { data: YearMapData; period: RecapPeriod | null; counts: RecapPoster['counts']; year; serviceId; memberName; nickname; showNickname; nicknameFallback? }`, `YearMapPoster` (`forwardRef`).
  - `R/poster/styles/TwelveMonths.tsx`: `interface TwelveMonthsProps { tiles: readonly MonthTile[]; srcOf?: (photo: RecapPhoto) => string | null; soft?: boolean; weekly: readonly number[]; year; serviceId; memberName; nickname; showNickname; nicknameFallback?; onPhotoError?: () => void }`, `TwelveMonths` (`forwardRef`), `TWELVE_TILE_BOX = { w: TWELVE.TILE_W, h: TWELVE.TILE_H }`.
  - Every style root: `data-testid="poster-view"`, `data-recap-poster=""`, `data-style="<style>"`, `data-soft`, 448 × 560, `[forced-color-adjust:none]`, `overflow-hidden`; `PosterView` gains `data-style="sentence"`.
  - Gallery: `?view=design&posterStyle=<title_page|year_map|twelve_months>[&variant=<name>]` (`PosterStyleGalleryPage`; index links `a[data-poster-style-shot][data-variant]`; the shot frame `recap-gallery-poster-style` with `data-ready="true"`); every block a style draws carries `data-poster-block="<name>"`. Shooter: `--poster-style <style>`, shots `poster-style-<style>-<variant>[@<W>x<H>][.<lang>][.rm][.fc].png`, `blocksProblem(blocks, footTop)`.

Geometry (poster px; checked by hand against `POSTER.FOOT` = 430, the foot's top with the bars, and 464 without them — the bars' `mt-3` + 22 px):
- **Title page** (`bg-memories-paper`, paper tone): photo 448 × 325 at the top, cropped by `crop(photo, 448, 325, 0.5, POSTER.TARGET_Y.vertical)`; eyebrow "{group} ・ MEMORIES" `text-stage-11 leading-none` at y 341 (to 352); the year `text-stage-46 leading-none` at x 26, y 357 (to 403); the facts at x 168, y 362, 254 wide, `text-stage-12` (or `-11` when a line is wider than 254 px by the estimate), up to three lines of 17 px (to ≈ 413); her line `text-stage-14 leading-tight`, `lang="ja"`, at y 421 (to ≈ 439); the foot without bars (top 464). Her name is the foot's.
- **Year map** (`bg-memories-paper`): eyebrow `leading-none` at y 28 (to 39), the year `text-stage-34 leading-none` at y 44 (to 78); the grid from y 96, a row per month of the slide's `month_from … month_to` (at most 12 × 15 px = 180 px, to 276): a 24 px month label, 2 px gap, 31 cells of 10 px at a 12 px pitch (24 + 2 + 370 = 396 = 448 − 2 × 26); the footnote `text-stage-12` 10 px under the grid (to ≈ 302 for twelve rows, clear of the pins at 312); three pin cards 124 px wide with 12 px gaps from y 312, each a date line and a label of up to three lines at `text-stage-13` (to ≈ 384); the foot without bars (open question 2 of the notes).
- **Twelve months** (`bg-memories-paper`): eyebrow `leading-none` at y 28 (to 39), the year `text-stage-34 leading-none` at y 44; tiles 93 × 84 at x 26 + 101·col, y 92 + 110·row (4 columns, 3 rows; the last tile ends at x 422 = 448 − 26), each with its month label `text-stage-11` 2 px under it (the last row's labels end at ≈ 414); the foot with the bars (top 430).

- [ ] **Step 1: Write the failing rule tests**

Create `R/poster/posterStyles.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import type { RecapPayload, RecapPhoto, YearMapPin } from '../api';
import { recapCase, slideOf } from '../__fixtures__/v8';
import {
    MAP_PINS, TITLE_LINE_COLS, TWELVE_MONTHS_MIN, factCopy, factSize, filmOf, mapFootnote, mapPins, monthRange, monthTiles, titleLine, yearMapOf,
} from './posterStyles';

const photo = (id: number, month: number): RecapPhoto => ({
    message_id: id, member_path: 'svc/messages/34 空野 ひかり/58 空野 ひかり', media_url: `/m/${id}.jpg`,
    date: `2026-${String(month).padStart(2, '0')}-05`, w: 1200, h: 900, face: null, is_her: null, favorited: false,
});

describe('titleLine (spec §3.2)', () => {
    it('takes the current sentence when it is at most 26 columns as drawn', () => {
        expect(TITLE_LINE_COLS).toBe(26);
        expect(titleLine('あ'.repeat(26), 'おやすみ', 'ゆき')).toBe('あ'.repeat(26));
    });

    it('falls back to her phrase past 26 columns, and to nothing without one', () => {
        expect(titleLine('あ'.repeat(27), 'おやすみ', 'ゆき')).toBe('おやすみ');
        expect(titleLine('あ'.repeat(27), null, 'ゆき')).toBeNull();
        expect(titleLine(null, 'おやすみ', 'ゆき')).toBe('おやすみ');
        expect(titleLine('', null, 'ゆき')).toBeNull();
    });

    it('measures the nickname placeholder as the name drawn for it (the mask when hidden)', () => {
        const line = `%%%${'あ'.repeat(22)}`;
        expect(titleLine(line, null, 'ゆき')).toBe(line); // 2 + 22
        expect(titleLine(line, null, 'ゆきゆきゆき')).toBeNull(); // 6 + 22
        expect(titleLine(line, null, '')).toBeNull(); // 『＊＊＊』 is 5 + 22
    });

    it('drops a served phrase that the drawn nickname makes too long', () => {
        expect(titleLine(null, `%%%${'あ'.repeat(22)}`, 'ゆきゆきゆき')).toBeNull();
    });
});

describe('the facts', () => {
    it('reads each fact by its key, voice with its minutes', () => {
        expect(factCopy({ key: 'nickname', n: 42 })).toEqual({ key: 'recap.poster.fact.nickname', params: { count: 42 } });
        expect(factCopy({ key: 'voice', n: 6, m: 85 })).toEqual({ key: 'recap.poster.fact.voice', params: { count: 6, minutes: 85 } });
        for (const key of ['oyasumi', 'letters', 'stars', 'photos', 'messages'] as const) {
            expect(factCopy({ key, n: 3 }).key).toBe(`recap.poster.fact.${key}`);
        }
    });

    it('draws them at 12 px, at 11 when a line is wider than the column at 12', () => {
        expect(factSize(['傳來 1,234 則訊息', '說了 312 次晚安'])).toBe(12);
        expect(factSize(['Called you by name 1,234 times', 'x'.repeat(39)])).toBe(11); // 39 x .55 x 12 = 257 > 254
    });
});

describe('the year map', () => {
    const pin = (date: string, kind: YearMapPin['kind']): YearMapPin => {
        switch (kind) {
            case 'top_day': return { date, kind, quote: null, n: 40 };
            case 'latest': return { date, kind, quote: null, time: '03:10' };
            case 'letter': return { date, kind, quote: null, chars: 400 };
            default: return { date, kind, quote: null } as YearMapPin;
        }
    };

    it('keeps at most three pins: by the slide\'s kind order, then by date; drawn by date, labels only', () => {
        expect(MAP_PINS).toBe(3);
        const pins = [
            pin('2026-01-01', 'first'), pin('2026-03-03', 'quiet'), pin('2026-05-05', 'top_day'),
            pin('2026-06-06', 'latest'), pin('2026-09-09', 'letter'),
        ];
        const got = mapPins(pins);
        expect(got.map((p) => p.date)).toEqual(['2026-05-05', '2026-06-06', '2026-09-09']);
        expect(got[0].labels).toEqual([{ key: 'recap.yearMap.pin.topDay' }]);
        expect(got.every((p) => p.labels.every((l) => !('detail' in l)))).toBe(true);
    });

    it('merges pins of one date into one card and ranks it by its first kind', () => {
        const got = mapPins([pin('2026-04-15', 'birthday'), pin('2026-04-15', 'first'), pin('2026-02-02', 'quiet')]);
        expect(got.map((p) => [p.date, p.labels.map((l) => l.key)])).toEqual([
            ['2026-02-02', ['recap.yearMap.pin.quiet']],
            ['2026-04-15', ['recap.yearMap.pin.birthday', 'recap.yearMap.pin.first']],
        ]);
    });

    it('breaks a tie of kinds by date', () => {
        const got = mapPins([pin('2026-08-01', 'quiet'), pin('2026-02-01', 'quiet'), pin('2026-05-01', 'quiet'), pin('2026-03-01', 'quiet')]);
        expect(got.map((p) => p.date)).toEqual(['2026-02-01', '2026-03-01', '2026-05-01']);
    });

    it('says each footnote part only above zero', () => {
        expect(mapFootnote({ messages: 812, photos: 64 })).toEqual([
            { key: 'recap.poster.mapMessages', params: { count: 812 } },
            { key: 'recap.poster.mapPhotos', params: { count: 64 } },
        ]);
        expect(mapFootnote({ messages: 812, photos: 0 })).toEqual([{ key: 'recap.poster.mapMessages', params: { count: 812 } }]);
        expect(mapFootnote({ messages: 0, photos: 0 })).toEqual([]);
    });

    it('reads the year map slide, or null without one', () => {
        expect(yearMapOf(recapCase('full_final'))).toEqual(slideOf(recapCase('full_final'), 'year_map'));
        const none: RecapPayload = { ...recapCase('full_final'), slides: [] };
        expect(yearMapOf(none)).toBeNull();
    });
});

describe('twelve months (spec §3.4)', () => {
    it('is offered from six months', () => {
        expect(TWELVE_MONTHS_MIN).toBe(6);
    });

    it('a tile per month: her photo, a paper tile without one, blank outside the period', () => {
        const film = [{ month: 3, photo: photo(1, 3) }, { month: 5, photo: photo(2, 5) }];
        const tiles = monthTiles(film, { from: 2, to: 10 });
        expect(tiles).toHaveLength(12);
        expect(tiles.map((t) => t.month)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
        expect(tiles.map((t) => t.kind)).toEqual([
            'blank', 'paper', 'photo', 'paper', 'photo', 'paper', 'paper', 'paper', 'paper', 'paper', 'blank', 'blank',
        ]);
        const march = tiles[2];
        expect(march.kind === 'photo' && march.photo.message_id).toBe(1);
    });

    it('reads the months from the year map, else from the period, and the film from the cover', () => {
        const r = recapCase('full_final');
        const map = slideOf(r, 'year_map');
        expect(monthRange(r)).toEqual({ from: map.month_from, to: map.month_to });
        const noMap: RecapPayload = { ...r, slides: r.slides.filter((s) => s.key !== 'year_map') };
        const start = Number(r.period!.start.slice(5, 7));
        const end = r.period!.ended ? Number(r.period!.end.slice(5, 7)) : 12;
        expect(monthRange(noMap)).toEqual({ from: start, to: end });
        expect(monthRange({ ...noMap, period: null })).toEqual({ from: 1, to: 12 });
        expect(filmOf(r)).toEqual(slideOf(r, 'cover').film);
        expect(filmOf({ ...r, slides: [] })).toEqual([]);
    });
});
```

Create `R/poster/styles/styles.test.tsx`:

```tsx
import { describe, it, expect, beforeAll } from 'vitest';
import { render, within } from '@testing-library/react';
import i18n from '../../../../../i18n';
import type { RecapPhoto } from '../../api';
import { recapCase, slideOf } from '../../__fixtures__/v8';
import { monthTiles } from '../posterStyles';
import { TitlePage } from './TitlePage';
import { YearMapPoster } from './YearMapPoster';
import { TwelveMonths } from './TwelveMonths';

const R = recapCase('full_final');
const PHOTO: RecapPhoto = R.poster!.photos[0];
const FOOT = { year: 2026, serviceId: 'hinatazaka46', memberName: '空野 ひかり', nickname: 'ゆき', showNickname: true };

beforeAll(async () => { await i18n.changeLanguage('zh-TW'); });

const root = (c: HTMLElement) => within(c).getByTestId('poster-view');

describe('every style is a 448 x 560 poster, artwork in forced colours', () => {
    const tiles = monthTiles(slideOf(R, 'cover').film, { from: 1, to: 12 });
    const cases = [
        ['title_page', <TitlePage key="t" {...FOOT} photo={PHOTO} facts={[{ key: 'messages', n: 812 }, { key: 'stars', n: 12 }]} line="おやすみ" />],
        ['year_map', <YearMapPoster key="y" {...FOOT} data={slideOf(R, 'year_map')} period={R.period} counts={{ messages: 812, photos: 64 }} />],
        ['twelve_months', <TwelveMonths key="m" {...FOOT} tiles={tiles} weekly={R.poster!.weekly} />],
    ] as const;
    it.each(cases)('%s', (style, node) => {
        const { container } = render(node);
        const view = root(container);
        expect(view).toHaveAttribute('data-style', style);
        expect(view).toHaveAttribute('data-recap-poster', '');
        expect(view.className).toContain('h-[560px]');
        expect(view.className).toContain('w-[448px]');
        expect(view.className).toContain('[forced-color-adjust:none]');
        expect(within(view).getByTestId('poster-foot')).toHaveTextContent('空野 ひかり');
        expect(within(view).getByTestId('poster-foot')).toHaveTextContent('ゆき');
    });
});

describe('TitlePage', () => {
    const facts = [{ key: 'nickname', n: 42 }, { key: 'voice', n: 6, m: 85 }, { key: 'messages', n: 812 }] as const;

    it('draws her photo, the eyebrow, the year, up to three facts and her line, and no bars', () => {
        const { container } = render(<TitlePage {...FOOT} photo={PHOTO} facts={[...facts]} line="%%%、おやすみ" />);
        const view = root(container);
        expect(within(view).getByTestId('poster-photo')).toHaveAttribute('src', PHOTO.media_url);
        expect(within(view).getByTestId('poster-title-eyebrow')).toHaveTextContent('MEMORIES');
        expect(within(view).getByTestId('poster-title-year')).toHaveTextContent('2026');
        const lines = within(view).getAllByTestId('poster-fact').map((p) => p.textContent);
        expect(lines).toEqual(['叫了你的名字 42 次', '打來 6 通，共 85 分鐘', '傳來 812 則訊息']);
        // a fact never wraps into her line: each stays on one line, cut with an ellipsis
        for (const li of within(view).getAllByTestId('poster-fact')) expect(li.className).toContain('truncate');
        expect(within(view).getByTestId('poster-title-line')).toHaveTextContent('ゆき、おやすみ');
        expect(within(view).getByTestId('poster-title-line')).toHaveAttribute('lang', 'ja');
        expect(within(view).queryByTestId('poster-bars')).toBeNull();
    });

    it('masks the nickname in her line when it is hidden, and leaves the line out without one', () => {
        const hidden = render(<TitlePage {...FOOT} showNickname={false} photo={PHOTO} facts={[...facts]} line="%%%、おやすみ" />);
        expect(within(root(hidden.container)).getByTestId('poster-title-line')).toHaveTextContent('『＊＊＊』、おやすみ');
        expect(within(root(hidden.container)).getByTestId('poster-foot').textContent).not.toContain('ゆき');
        const none = render(<TitlePage {...FOOT} photo={PHOTO} facts={[...facts]} line={null} />);
        expect(within(root(none.container)).queryByTestId('poster-title-line')).toBeNull();
    });

    it('draws the soft bitmap when given', () => {
        const { container } = render(<TitlePage {...FOOT} soft photoSrc="data:image/jpeg;base64,SOFT" photo={PHOTO} facts={[...facts]} line={null} />);
        expect(within(root(container)).getByTestId('poster-photo')).toHaveAttribute('src', 'data:image/jpeg;base64,SOFT');
        expect(root(container)).toHaveAttribute('data-soft', 'true');
    });
});

describe('YearMapPoster', () => {
    const data = slideOf(R, 'year_map');

    it('draws a row per month of the slide, 31 slots each, no photo and none of her words', () => {
        const { container } = render(<YearMapPoster {...FOOT} data={data} period={R.period} counts={{ messages: 812, photos: 64 }} />);
        const view = root(container);
        expect(within(view).getAllByTestId('poster-map-row')).toHaveLength(data.month_to - data.month_from + 1);
        expect(within(view).getAllByTestId('poster-map-cell')).toHaveLength((data.month_to - data.month_from + 1) * 31);
        expect(view.querySelector('img')).toBeNull();
        for (const p of data.pins) if (p.quote) expect(view.textContent).not.toContain(p.quote);
        expect(within(view).queryByTestId('poster-bars')).toBeNull();
    });

    it('pins at most three days, date and label only', () => {
        const { container } = render(<YearMapPoster {...FOOT} data={data} period={R.period} counts={{ messages: 812, photos: 64 }} />);
        const cards = within(root(container)).queryAllByTestId('poster-map-pin');
        expect(cards.length).toBe(Math.min(3, new Set(data.pins.map((p) => p.date)).size));
    });

    it('says the messages and the photos under the grid, each only above zero', () => {
        const both = render(<YearMapPoster {...FOOT} data={data} period={R.period} counts={{ messages: 812, photos: 64 }} />);
        expect(within(root(both.container)).getByTestId('poster-map-note')).toHaveTextContent('812 則訊息・64 張照片');
        const one = render(<YearMapPoster {...FOOT} data={data} period={R.period} counts={{ messages: 812, photos: 0 }} />);
        expect(within(root(one.container)).getByTestId('poster-map-note')).toHaveTextContent(/^812 則訊息$/);
    });
});

describe('TwelveMonths', () => {
    it('draws twelve slots: a photo, a paper tile with its label, or nothing; and the weekly bars', () => {
        const tiles = monthTiles([{ month: 3, photo: PHOTO }], { from: 2, to: 11 });
        const { container } = render(<TwelveMonths {...FOOT} tiles={tiles} weekly={R.poster!.weekly} />);
        const view = root(container);
        const slots = within(view).getAllByTestId('poster-month');
        expect(slots).toHaveLength(12);
        expect(slots.map((s) => s.getAttribute('data-kind'))).toEqual(tiles.map((t) => t.kind));
        expect(within(slots[2]).getByTestId('poster-photo')).toHaveAttribute('src', PHOTO.media_url);
        expect(slots[1].textContent).toContain('2');
        expect(slots[0].textContent).toBe('');
        expect(within(view).getAllByTestId('poster-bar')).toHaveLength(53);
    });

    it('draws each photo from its soft bitmap when given', () => {
        const tiles = monthTiles([{ month: 3, photo: PHOTO }], { from: 1, to: 12 });
        const { container } = render(<TwelveMonths {...FOOT} soft srcOf={() => 'data:image/jpeg;base64,SOFT'} tiles={tiles} weekly={R.poster!.weekly} />);
        expect(within(root(container)).getByTestId('poster-photo')).toHaveAttribute('src', 'data:image/jpeg;base64,SOFT');
    });
});
```

Create `R/poster/PosterFoot.test.tsx`:

```tsx
import { describe, it, expect, beforeAll } from 'vitest';
import { render, screen } from '@testing-library/react';
import i18n from '../../../../i18n';
import { PosterFoot } from './PosterFoot';

const BASE = { year: 2026, serviceId: 'hinatazaka46', memberName: '空野 ひかり', nickname: 'ゆき', showNickname: true, detail: null };

beforeAll(async () => { await i18n.changeLanguage('zh-TW'); });

describe('PosterFoot', () => {
    it('draws the year line with the nickname, her name, the detail, the bars and the tagline', () => {
        render(<PosterFoot {...BASE} tone="paper" detail="5月24日" weekly={Array.from({ length: 53 }, (_, i) => i)} />);
        const foot = screen.getByTestId('poster-foot');
        expect(foot).toHaveTextContent('2026');
        expect(foot).toHaveTextContent('ゆき');
        expect(foot).toHaveTextContent('空野 ひかり');
        expect(screen.getByTestId('poster-date')).toHaveTextContent('5月24日');
        expect(screen.getAllByTestId('poster-bar')).toHaveLength(53);
        expect(foot).toHaveTextContent('SakaDesk');
    });

    it('says "the same slope" for a 坂 group and "walked together" for any other group', () => {
        const { unmount } = render(<PosterFoot {...BASE} tone="paper" weekly={null} />);
        expect(screen.getByTestId('poster-foot')).toHaveTextContent(i18n.t('recap.poster.tagline'));
        unmount();
        render(<PosterFoot {...BASE} serviceId="yodel" tone="paper" weekly={null} />);
        const foot = screen.getByTestId('poster-foot');
        expect(foot).toHaveTextContent('一起走過的一年');
        expect(foot.textContent).not.toContain(i18n.t('recap.poster.tagline'));
    });

    it('draws no bars and no detail when given none, and no "with" line for a hidden nickname or the fallback word', () => {
        render(<PosterFoot {...BASE} tone="dark" weekly={null} showNickname={false} />);
        expect(screen.queryByTestId('poster-bars')).toBeNull();
        expect(screen.queryByTestId('poster-date')).toBeNull();
        expect(screen.getByTestId('poster-foot').textContent).not.toContain('ゆき');
    });
});
```

- [ ] **Step 2: Run them to see them fail**

```bash
cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2/frontend
npx vitest run src/features/memories/recap/poster/posterStyles.test.ts src/features/memories/recap/poster/styles/styles.test.tsx src/features/memories/recap/poster/PosterFoot.test.tsx
cd ..
```

Expected: the imports fail.

- [ ] **Step 3: `PosterFoot`**

Create `R/poster/PosterFoot.tsx`, moving `WEEKS`, `BAR_H`, `BAR_MIN`, `NICK_MARK`, `GROUP_MARK`, `withMarks` and the foot's JSX out of `PosterView.tsx` unchanged:

```tsx
/**
 * The foot every member poster style ends in (posters spec §3): the year and the group (and "with
 * <nickname>" when shown; never for the fallback word) on one line that ends in an ellipsis, so its
 * height never grows; her name with `detail` at its right (the Sentence style's date or "said N
 * times"; null for none); the 53 weekly bars when `weekly` is given (the Sentence and Twelve months
 * styles); the Japanese tagline with the product name: "a year on the same slope" (`recap.poster.tagline`)
 * for a 坂 group (`walksTheSlope(serviceId)`), else "a year walked together"
 * (`recap.poster.taglineTogether`). Anchored 18 px above the poster's bottom, so
 * leaving the bars out lowers its top from `POSTER.FOOT` (430) to 464.
 */
import React from 'react';
import { useTranslation } from '../../../../i18n';
import { getServiceDisplayName } from '../../../../data/services';
import { cn } from '../../../../utils/classnames';
import { posterWithNickname } from './posterFits';
import { walksTheSlope } from '../slopeGroups';

/** Weeks in the foot's bars, their height and the faint floor of an empty week (poster px). */
const WEEKS = 53;
const BAR_H = 22;
const BAR_MIN = 2;

/** Private-use marks standing in for the nickname and the group in a translated line, so each can be wrapped. */
export const NICK_MARK = '\uE000';
export const GROUP_MARK = '\uE001';

/** `text` with each mark replaced by its node (the strings around them kept as they are). */
export function withMarks(text: string, marks: Record<string, React.ReactNode>): React.ReactNode[] {
    return text.split(/([\uE000\uE001])/u).filter((part) => part !== '')
        .map((part, i) => <React.Fragment key={i}>{part in marks ? marks[part] : part}</React.Fragment>);
}

/** The group's name as a translated line's `group` part (Japanese text). */
export const groupMark = (serviceId: string) => ({ [GROUP_MARK]: <span lang="ja">{getServiceDisplayName(serviceId)}</span> });

export interface PosterFootProps {
    tone: 'dark' | 'paper';
    year: number;
    serviceId: string;
    memberName: string;
    nickname: string;
    showNickname: boolean;
    nicknameFallback?: boolean;
    detail: string | null;
    weekly: readonly number[] | null;
}

export const PosterFoot: React.FC<PosterFootProps> = ({
    tone, year, serviceId, memberName, nickname, showNickname, nicknameFallback = false, detail, weekly,
}) => {
    const { t } = useTranslation();
    const dark = tone === 'dark';
    const footNickname = posterWithNickname({ nickname, showNickname, nicknameFallback });
    const yearLine = withMarks(t('recap.poster.footYear', { year, group: GROUP_MARK }), groupMark(serviceId));
    const withNickname = footNickname.trim() !== ''
        ? withMarks(t('recap.poster.withNickname', { nickname: NICK_MARK }), { [NICK_MARK]: <span lang="ja">{footNickname}</span> })
        : null;
    const weeks = weekly === null ? null : Array.from({ length: WEEKS }, (_, i) => weekly[i] ?? 0);
    const most = weeks === null ? 0 : Math.max(0, ...weeks);
    const tagline = t(walksTheSlope(serviceId) ? 'recap.poster.tagline' : 'recap.poster.taglineTogether');
    return (
        <div data-testid="poster-foot" className={cn('absolute bottom-[18px] left-[26px] right-[26px]', dark ? 'text-recap-on-dark' : 'text-primary')}>
            {/* … the existing year line, name row, bars and tagline of PosterView, with `full` read as `dark`,
                `dateLine` as `detail`, the tagline's `t('recap.poster.tagline')` as `tagline`, and the bars drawn
                only when `weeks` is not null … */}
        </div>
    );
};
```

The comment inside the `div` is the instruction for you, not code to keep: move the four children of `PosterView`'s `poster-foot` `div` here verbatim, replacing `full` by `dark`, `dateLine` by `detail`, `{t('recap.poster.tagline')}` in the tagline row by `{tagline}`, and wrapping the bars `div` in `{weeks !== null && ( … )}` with `weeks.map(…)`. Then in `PosterView.tsx` delete what moved, import `PosterFoot` and draw, in place of the foot `div`:

```tsx
            <PosterFoot
                tone={full ? 'dark' : 'paper'}
                year={year}
                serviceId={serviceId}
                memberName={memberName}
                nickname={nickname}
                showNickname={showNickname}
                nicknameFallback={nicknameFallback}
                detail={dateLine}
                weekly={weekly}
            />
```

and add `data-style="sentence"` to its root. The service id reaches the foot through the `serviceId` prop every style already takes: `PosterPage` passes its `service` prop (the page's `service`, as for `groupScopeStyle`) as `view.serviceId` to `PosterView` and as `foot.serviceId` to the three new styles (Task 4 Step 8), so the Sentence style picks its tagline the same way. `getServiceDisplayName` and `posterWithNickname` are no longer used by `PosterView` itself: drop the imports lint names. `PosterView.test.tsx` must pass unchanged.

- [ ] **Step 4: `posterStyles.ts`**

```ts
/**
 * The member poster styles' pure rules (posters spec §3): the Title page's line of hers and its
 * facts' copy and size, the Year map's pins and footnote, the Twelve months tiles, and where each
 * reads its data in the payload. No DOM; every rule is a function of the payload.
 */
import type { RecapPayload, RecapPhoto, RecapPoster, RecapPosterFact, YearMapData, YearMapPin } from '../api';
import type { CopyLine } from '../recapCopy';
import { yearMapPinCards } from '../recapCopy';
import { dlen } from '../slides/kit/text';
import { TITLE } from './styles/styleGeometry';

/** The longest line of hers the Title page draws, in display columns (the placeholder as drawn). */
export const TITLE_LINE_COLS = 26;

/**
 * The Title page's line (§3.2): the current sentence when it is at most {@link TITLE_LINE_COLS}
 * columns as drawn (`nickname` is the name drawn for the placeholder, '' when hidden), else her
 * most-said phrase when that fits too, else null.
 */
export function titleLine(current: string | null, phrase: string | null, nickname: string): string | null {
    for (const text of [current, phrase]) {
        if (text && dlen(text, nickname) <= TITLE_LINE_COLS) return text;
    }
    return null;
}

/** One fact as a copy line: `count`, and `minutes` for the calls. */
export function factCopy(fact: RecapPosterFact): CopyLine {
    return fact.key === 'voice'
        ? { key: 'recap.poster.fact.voice', params: { count: fact.n, minutes: fact.m } }
        : { key: `recap.poster.fact.${fact.key}`, params: { count: fact.n } };
}

/** The facts' size: 12 px, or 11 when a line (translated) is wider than the column at 12 by the estimate. */
export function factSize(lines: readonly string[]): 12 | 11 {
    return lines.every((line) => dlen(line, '') * 12 <= TITLE.FACTS_W) ? 12 : 11;
}

/** The Year map's pins, at most this many. */
export const MAP_PINS = 3;
/** The year map slide's pin order (spec §7.3 of Recap 2.0): the first kinds win a place. */
const PIN_ORDER: readonly YearMapPin['kind'][] = ['top_day', 'birthday', 'letter', 'latest', 'quiet', 'thousandth', 'first'];

export interface MapPin {
    date: string;
    /**
     * The app's phrases for the day, never her line. A letter pin keeps its count (`pinLabelCopy`'s
     * `chars`): it is the app's own phrase about the fan's letter, not a number of hers.
     */
    labels: CopyLine[];
}

/**
 * The Year map's pinned days (§3.3): the slide's pins merged by date (`yearMapPinCards`), the first
 * {@link MAP_PINS} by the slide's kind order (a date ranks by its first kind), ties by date, then
 * drawn by date. Date and label only: no quote and no detail (a letter pin's label keeps its count).
 */
export function mapPins(pins: readonly YearMapPin[]): MapPin[] {
    const rank = new Map<string, number>();
    for (const p of pins) {
        const at = PIN_ORDER.indexOf(p.kind);
        const r = at < 0 ? PIN_ORDER.length : at;
        rank.set(p.date, Math.min(rank.get(p.date) ?? r, r));
    }
    return yearMapPinCards(pins)
        .sort((a, b) => (rank.get(a.date)! - rank.get(b.date)!) || a.date.localeCompare(b.date))
        .slice(0, MAP_PINS)
        .sort((a, b) => a.date.localeCompare(b.date))
        .map((card) => ({ date: card.date, labels: card.labels.map(({ key, params }) => (params ? { key, params } : { key })) }));
}

/** The Year map's footnote parts (§3.3): her messages and her photos, each only above zero. */
export function mapFootnote(counts: RecapPoster['counts']): CopyLine[] {
    const parts: CopyLine[] = [];
    if (counts.messages > 0) parts.push({ key: 'recap.poster.mapMessages', params: { count: counts.messages } });
    if (counts.photos > 0) parts.push({ key: 'recap.poster.mapPhotos', params: { count: counts.photos } });
    return parts;
}

/** The `year_map` slide's data, or null. */
export function yearMapOf(recap: RecapPayload): YearMapData | null {
    const slide = recap.slides.find((s) => s.key === 'year_map');
    return slide && slide.key === 'year_map' ? slide.data : null;
}

/** Twelve months is offered from this many months with a photo (the backend's rule, §3.4). */
export const TWELVE_MONTHS_MIN = 6;

export type MonthTile =
    | { month: number; kind: 'photo'; photo: RecapPhoto }
    | { month: number; kind: 'paper' | 'blank' };

/** The cover's film strip: the month-best photos (§6.3 of Recap 2.0). */
export function filmOf(recap: RecapPayload): { month: number; photo: RecapPhoto }[] {
    const slide = recap.slides.find((s) => s.key === 'cover');
    return slide && slide.key === 'cover' ? slide.data.film : [];
}

/** The months of the period: the year map's, else from the period (to December while it runs), else the year. */
export function monthRange(recap: RecapPayload): { from: number; to: number } {
    const map = yearMapOf(recap);
    if (map) return { from: map.month_from, to: map.month_to };
    const period = recap.period;
    if (!period) return { from: 1, to: 12 };
    return { from: Number(period.start.slice(5, 7)), to: period.ended ? Number(period.end.slice(5, 7)) : 12 };
}

/** Twelve slots, January first: her month-best photo, a paper tile without one, blank outside the period. */
export function monthTiles(film: readonly { month: number; photo: RecapPhoto }[], range: { from: number; to: number }): MonthTile[] {
    const byMonth = new Map(film.map((f) => [f.month, f.photo]));
    return Array.from({ length: 12 }, (_, i): MonthTile => {
        const month = i + 1;
        if (month < range.from || month > range.to) return { month, kind: 'blank' };
        const photo = byMonth.get(month);
        return photo ? { month, kind: 'photo', photo } : { month, kind: 'paper' };
    });
}
```

`CopyLine` in `R/recapCopy.ts` is `{ key: string; params?: … }`: check its exact shape (`grep -n "export interface CopyLine" -A 5 src/features/memories/recap/recapCopy.ts`) and make `factCopy` / `mapPins` / `mapFootnote` return exactly that shape (the tests compare with `toEqual`).

- [ ] **Step 5: Geometry and the three views**

Create `R/poster/styles/styleGeometry.ts`:

```ts
/**
 * Where the Title page, Year map and Twelve months styles place their blocks (posters spec §3), in
 * poster px (448 × 560, `POSTER`). Every block ends above the foot: `FOOT_TOP.bars` (`POSTER.FOOT`)
 * for a style with the weekly bars, `FOOT_TOP.plain` without them (the bars' 12 px gap and 22 px
 * lifted). The gallery's shooter checks each block against the foot it draws (`--poster-style`).
 */
import { POSTER } from '../fitPoster';

export const FOOT_TOP = { bars: POSTER.FOOT, plain: POSTER.FOOT + 34 } as const;

export const TITLE = {
    PHOTO_H: 325, EYEBROW_Y: 341, YEAR_Y: 357, FACTS_X: 168, FACTS_Y: 362, FACTS_W: 254, LINE_Y: 421,
} as const;

export const MAP = {
    EYEBROW_Y: 28, YEAR_Y: 44, GRID_Y: 96, ROW: 15, CELL: 10, LABEL_W: 24, NOTE_GAP: 10, PINS_Y: 312, PIN_W: 124, PIN_GAP: 12,
} as const;

export const TWELVE = {
    EYEBROW_Y: 28, YEAR_Y: 44, GRID_Y: 92, TILE_W: 93, TILE_H: 84, COL: 101, ROW: 110, COLS: 4,
} as const;
```

Create `R/poster/styles/TitlePage.tsx`:

```tsx
/**
 * The Title page style (posters spec §3.2): the year as a book's title page. Her photo fills the
 * upper 325 px (cropped by the poster's her-box rule), then on paper the eyebrow "{group} ・
 * MEMORIES", the year, up to three facts and one line of hers (`titleLine`; left out when null);
 * the shared foot without the weekly bars. Presentational; `photoSrc` is the soft bitmap when Soft
 * focus is on.
 */
import React, { forwardRef } from 'react';
import { useTranslation } from '../../../../../i18n';
import { cn } from '../../../../../utils/classnames';
import { splitNickname } from '../../../../messages/utils/nickname';
import { shownNickname } from '../../../shared/nicknameMask';
import type { RecapPhoto, RecapPosterFact } from '../../api';
import { POSTER, crop } from '../fitPoster';
import { posterNickname } from '../posterFits';
import { GROUP_MARK, PosterFoot, groupMark, withMarks } from '../PosterFoot';
import { factCopy, factSize } from '../posterStyles';
import { TITLE } from './styleGeometry';

export interface TitlePageProps {
    photo: RecapPhoto;
    photoSrc?: string | null;
    soft?: boolean;
    year: number;
    serviceId: string;
    memberName: string;
    nickname: string;
    showNickname: boolean;
    nicknameFallback?: boolean;
    facts: readonly RecapPosterFact[];
    line: string | null;
    onPhotoError?: () => void;
}

export const TitlePage = forwardRef<HTMLDivElement, TitlePageProps>(({
    photo, photoSrc = null, soft = false, year, serviceId, memberName, nickname, showNickname, nicknameFallback = false, facts, line, onPhotoError,
}, ref) => {
    const { t } = useTranslation();
    const drawn = shownNickname(posterNickname({ nickname, showNickname, nicknameFallback }));
    const c = crop(photo, POSTER.W, TITLE.PHOTO_H, 0.5, POSTER.TARGET_Y.vertical);
    const src = photoSrc ?? (photo.media_url || null);
    const lines = facts.slice(0, 3).map((f) => { const copy = factCopy(f); return t(copy.key, copy.params); });
    const size = factSize(lines);
    return (
        <div
            ref={ref}
            data-testid="poster-view"
            data-recap-poster=""
            data-style="title_page"
            data-soft={soft ? 'true' : 'false'}
            className="relative h-[560px] w-[448px] overflow-hidden bg-memories-paper text-primary [forced-color-adjust:none]"
        >
            <div data-poster-block="photo" className="absolute left-0 top-0 w-[448px] overflow-hidden" style={{ height: TITLE.PHOTO_H }}>
                {src !== null && (
                    <img data-testid="poster-photo" alt="" src={src} className="absolute inset-0 h-full w-full object-cover" style={{ objectPosition: c.objectPosition }} onError={onPhotoError} />
                )}
            </div>
            <p data-testid="poster-title-eyebrow" data-poster-block="eyebrow" className="absolute left-[26px] right-[26px] truncate font-sans text-stage-11 font-semibold leading-none tracking-recap-poster-mark text-accent-strong" style={{ top: TITLE.EYEBROW_Y }}>
                {withMarks(t('recap.poster.titleEyebrow', { group: GROUP_MARK }), groupMark(serviceId))}
            </p>
            <p data-testid="poster-title-year" data-poster-block="year" className="absolute left-[26px] font-display text-stage-46 font-semibold leading-none" style={{ top: TITLE.YEAR_Y }}>
                {year}
            </p>
            <ul data-poster-block="facts" className="absolute flex flex-col" style={{ left: TITLE.FACTS_X, top: TITLE.FACTS_Y, width: TITLE.FACTS_W }}>
                {lines.map((text, i) => (
                    <li key={i} data-testid="poster-fact" className={cn('truncate whitespace-nowrap font-sans leading-snug', size === 12 ? 'text-stage-12' : 'text-stage-11')}>{text}</li>
                ))}
            </ul>
            {line !== null && (
                <p data-testid="poster-title-line" data-poster-block="line" lang="ja" className="absolute left-[26px] right-[26px] whitespace-nowrap font-display text-stage-14 leading-tight" style={{ top: TITLE.LINE_Y }}>
                    {splitNickname(line).map((part, i) => (part.placeholder
                        ? <span key={i} className="font-semibold">{drawn}</span>
                        : <React.Fragment key={i}>{part.text}</React.Fragment>))}
                </p>
            )}
            <PosterFoot tone="paper" year={year} serviceId={serviceId} memberName={memberName} nickname={nickname} showNickname={showNickname} nicknameFallback={nicknameFallback} detail={null} weekly={null} />
        </div>
    );
});
TitlePage.displayName = 'TitlePage';
```

`posterNickname` returns '' when the nickname is hidden; `shownNickname('')` is the mask 『＊＊＊』, as the Sentence style draws it.

Create `R/poster/styles/YearMapPoster.tsx`:

```tsx
/**
 * The Year map style (posters spec §3.3): the year at a glance with no photo and none of her words,
 * the one member poster that is free to share. The `year_map` slide's grid redrawn in poster units
 * (`yearGrid`: a row per month of the period, the four heat steps, ★ days, not-subscribed days
 * hatched, a pinned day in ink), up to three pinned days as date and label only (`mapPins`), one
 * footnote of her messages and photos (`mapFootnote`), and the shared foot without the weekly bars.
 */
import { forwardRef } from 'react';
import { Star } from 'lucide-react';
import { useTranslation } from '../../../../../i18n';
import { cn } from '../../../../../utils/classnames';
import type { RecapPeriod, RecapPoster, YearMapData } from '../../api';
import { monthDay, yearMapMonth } from '../../recapCopy';
import { yearGrid, type DaySlot, type HeatLevel } from '../../slides/kit/yearGrid';
import { GROUP_MARK, PosterFoot, groupMark, withMarks } from '../PosterFoot';
import { mapFootnote, mapPins } from '../posterStyles';
import { MAP } from './styleGeometry';

export interface YearMapPosterProps {
    data: YearMapData;
    period: RecapPeriod | null;
    counts: RecapPoster['counts'];
    year: number;
    serviceId: string;
    memberName: string;
    nickname: string;
    showNickname: boolean;
    nicknameFallback?: boolean;
}

const HEAT: Record<HeatLevel, string> = {
    1: 'bg-recap-heat-1', 2: 'bg-recap-heat-2', 3: 'bg-recap-heat-3', 4: 'bg-recap-heat-4',
};

/** How a day looks on the poster (the slide's `dayLook`, at a 10 px cell). */
function cellLook(day: DaySlot): string {
    if (day.pin !== null) return 'bg-recap-ink';
    switch (day.state) {
        case 'heat': return HEAT[day.level ?? 4];
        case 'none': return 'border border-recap-cell-line bg-card';
        case 'off': return 'bg-recap-hatch';
        case 'future': return 'border border-dotted border-recap-cell-line';
        case 'missing': return 'invisible';
        case 'outside': return '';
    }
}

export const YearMapPoster = forwardRef<HTMLDivElement, YearMapPosterProps>(({
    data, period, counts, year, serviceId, memberName, nickname, showNickname, nicknameFallback = false,
}, ref) => {
    const { t } = useTranslation();
    const pins = mapPins(data.pins);
    const grid = yearGrid(data, year, period, pins.map((p, i) => ({ date: p.date, number: i + 1 })));
    const note = mapFootnote(counts).map((c) => t(c.key, c.params)).join(t('recap.yearMap.pin.join'));
    const gridBottom = MAP.GRID_Y + grid.rows.length * MAP.ROW;
    return (
        <div
            ref={ref}
            data-testid="poster-view"
            data-recap-poster=""
            data-style="year_map"
            data-soft="false"
            className="relative h-[560px] w-[448px] overflow-hidden bg-memories-paper text-primary [forced-color-adjust:none]"
        >
            <p data-poster-block="eyebrow" className="absolute left-[26px] right-[26px] truncate font-sans text-stage-11 font-semibold leading-none tracking-recap-poster-mark text-accent-strong" style={{ top: MAP.EYEBROW_Y }}>
                {withMarks(t('recap.poster.titleEyebrow', { group: GROUP_MARK }), groupMark(serviceId))}
            </p>
            <p data-poster-block="year" className="absolute left-[26px] font-display text-stage-34 font-semibold leading-none" style={{ top: MAP.YEAR_Y }}>{year}</p>
            <div aria-hidden data-poster-block="grid" className="absolute left-[26px]" style={{ top: MAP.GRID_Y }}>
                {grid.rows.map((row) => (
                    <div key={row.month} data-testid="poster-map-row" className="flex items-center" style={{ height: MAP.ROW }}>
                        <span className="w-[24px] font-sans text-stage-11 leading-none text-secondary">{yearMapMonth(row.month, year, t)}</span>
                        <div className="ml-0.5 flex gap-0.5">
                            {row.days.map((day) => (
                                <span key={day.date} data-testid="poster-map-cell" data-state={day.state} className={cn('relative h-[10px] w-[10px] rounded-xs', cellLook(day))}>
                                    {day.star && <Star aria-hidden="true" strokeWidth={0} className="absolute -right-0.5 -top-0.5 h-[6px] w-[6px] fill-current text-semantic-star" />}
                                </span>
                            ))}
                        </div>
                    </div>
                ))}
            </div>
            {note !== '' && (
                <p data-testid="poster-map-note" data-poster-block="note" className="absolute left-[26px] right-[26px] font-sans text-stage-12 text-secondary" style={{ top: gridBottom + MAP.NOTE_GAP }}>{note}</p>
            )}
            <ol data-poster-block="pins" className="absolute left-[26px] flex" style={{ top: MAP.PINS_Y, gap: MAP.PIN_GAP }}>
                {pins.map((p) => (
                    <li key={p.date} data-testid="poster-map-pin" className="flex flex-col gap-0.5" style={{ width: MAP.PIN_W }}>
                        <span className="font-display text-stage-13 font-semibold">{monthDay(p.date, t)}</span>
                        <span className="font-sans text-stage-13 text-secondary">{p.labels.map((l) => t(l.key, l.params)).join(t('recap.yearMap.pin.join'))}</span>
                    </li>
                ))}
            </ol>
            <PosterFoot tone="paper" year={year} serviceId={serviceId} memberName={memberName} nickname={nickname} showNickname={showNickname} nicknameFallback={nicknameFallback} detail={null} weekly={null} />
        </div>
    );
});
YearMapPoster.displayName = 'YearMapPoster';
```

The inline `gap` on the `ol` is geometry (12 px), not a colour; if lint or the guard objects to the inline `gap`, use `gap-3` (12 px) instead. `rounded-xs` is the token `PosterView`'s bars use. `lucide-react`'s `Star` is what `R/slides/YearMap.tsx` imports: copy its import line from there.

Create `R/poster/styles/TwelveMonths.tsx`:

```tsx
/**
 * The Twelve months style (posters spec §3.4): the month-best photos (the cover's film strip) in a
 * 4 × 3 grid, January first, each with its month label; a month without a photo is a paper tile
 * with its label only, a month outside the period is left blank (`monthTiles`). No sentence; the
 * shared foot with the weekly bars. `srcOf` gives a photo's soft bitmap when Soft focus is on.
 */
import { forwardRef } from 'react';
import { useTranslation } from '../../../../../i18n';
import { cn } from '../../../../../utils/classnames';
import type { RecapPhoto } from '../../api';
import { monthLabel } from '../../recapCopy';
import { POSTER, crop } from '../fitPoster';
import { GROUP_MARK, PosterFoot, groupMark, withMarks } from '../PosterFoot';
import type { MonthTile } from '../posterStyles';
import { TWELVE } from './styleGeometry';

/** The box each month's photo covers (the soft bitmap is made for it). */
export const TWELVE_TILE_BOX = { w: TWELVE.TILE_W, h: TWELVE.TILE_H } as const;

export interface TwelveMonthsProps {
    tiles: readonly MonthTile[];
    srcOf?: (photo: RecapPhoto) => string | null;
    soft?: boolean;
    weekly: readonly number[];
    year: number;
    serviceId: string;
    memberName: string;
    nickname: string;
    showNickname: boolean;
    nicknameFallback?: boolean;
    onPhotoError?: () => void;
}

export const TwelveMonths = forwardRef<HTMLDivElement, TwelveMonthsProps>(({
    tiles, srcOf, soft = false, weekly, year, serviceId, memberName, nickname, showNickname, nicknameFallback = false, onPhotoError,
}, ref) => {
    const { t } = useTranslation();
    return (
        <div
            ref={ref}
            data-testid="poster-view"
            data-recap-poster=""
            data-style="twelve_months"
            data-soft={soft ? 'true' : 'false'}
            className="relative h-[560px] w-[448px] overflow-hidden bg-memories-paper text-primary [forced-color-adjust:none]"
        >
            <p data-poster-block="eyebrow" className="absolute left-[26px] right-[26px] truncate font-sans text-stage-11 font-semibold leading-none tracking-recap-poster-mark text-accent-strong" style={{ top: TWELVE.EYEBROW_Y }}>
                {withMarks(t('recap.poster.titleEyebrow', { group: GROUP_MARK }), groupMark(serviceId))}
            </p>
            <p data-poster-block="year" className="absolute left-[26px] font-display text-stage-34 font-semibold leading-none" style={{ top: TWELVE.YEAR_Y }}>{year}</p>
            {tiles.map((tile, i) => {
                const left = POSTER.M + (i % TWELVE.COLS) * TWELVE.COL;
                const top = TWELVE.GRID_Y + Math.floor(i / TWELVE.COLS) * TWELVE.ROW;
                const label = monthLabel(tile.month, year, t);
                const src = tile.kind === 'photo' ? (srcOf?.(tile.photo) ?? (tile.photo.media_url || null)) : null;
                return (
                    <div key={tile.month} data-testid="poster-month" data-kind={tile.kind} data-poster-block={`month-${tile.month}`} className="absolute" style={{ left, top, width: TWELVE.TILE_W }}>
                        {tile.kind !== 'blank' && (
                            <>
                                <div
                                    className={cn('relative overflow-hidden rounded-recap-poster-photo', tile.kind === 'photo' ? 'shadow-recap-print' : 'border border-recap-cell-line')}
                                    style={{ height: TWELVE.TILE_H }}
                                >
                                    {tile.kind === 'photo' && src !== null && (
                                        <img
                                            data-testid="poster-photo"
                                            alt=""
                                            src={src}
                                            className="absolute inset-0 h-full w-full object-cover"
                                            style={{ objectPosition: crop(tile.photo, TWELVE.TILE_W, TWELVE.TILE_H, 0.5, POSTER.TARGET_Y.vertical).objectPosition }}
                                            onError={onPhotoError}
                                        />
                                    )}
                                </div>
                                <p className="mt-0.5 font-sans text-stage-11 leading-none text-secondary">
                                    {label.numeral}{label.suffix && <small className="text-stage-11">{label.suffix}</small>}
                                </p>
                            </>
                        )}
                    </div>
                );
            })}
            <PosterFoot tone="paper" year={year} serviceId={serviceId} memberName={memberName} nickname={nickname} showNickname={showNickname} nicknameFallback={nicknameFallback} detail={null} weekly={weekly} />
        </div>
    );
});
TwelveMonths.displayName = 'TwelveMonths';
```

- [ ] **Step 6: The strings the views draw**

Add to each locale under `recap.poster`: `taglineTogether`, `titleEyebrow`, `fact` (an object with `nickname`, `voice`, `oyasumi`, `letters`, `stars`, `photos`, `messages`; in English each bare key holds the singular and `<key>_other` the plural, as the table's "key:" / "_other:" say), `mapMessages`, `mapPhotos`, with the values of the table "Strings" at the end of this plan. In `frontend/src/i18n/recap.test.ts`, add to `POSTER_KEYS`: `'taglineTogether', 'titleEyebrow', 'fact.nickname', 'fact.voice', 'fact.oyasumi', 'fact.letters', 'fact.stars', 'fact.photos', 'fact.messages', 'mapMessages', 'mapPhotos'`; add to `COUNTED_KEYS`: `'recap.poster.fact.nickname', 'recap.poster.fact.voice', 'recap.poster.fact.oyasumi', 'recap.poster.fact.letters', 'recap.poster.fact.stars', 'recap.poster.fact.photos', 'recap.poster.fact.messages', 'recap.poster.mapMessages', 'recap.poster.mapPhotos'`; and add to the "year poster strings" `describe`:

```ts
    it('the facts and the footnote take every number as a parameter, and ja never ranks or says 彼女', () => {
        const keys = ['fact.nickname', 'fact.voice', 'fact.oyasumi', 'fact.letters', 'fact.stars', 'fact.photos', 'fact.messages', 'mapMessages', 'mapPhotos'];
        for (const [code, data] of Object.entries(locales)) {
            for (const k of keys) {
                const text = String(lookup(data, `recap.poster.${k}`));
                expect(text, `${code} ${k}`).toMatch(/\{\{count, number\}\}/);
                expect(text.replace(/\{\{[^}]*\}\}/g, ''), `${code} ${k}`).not.toMatch(/[0-9!！]/);
            }
            expect(String(lookup(data, 'recap.poster.fact.voice')), code).toMatch(/\{\{minutes, number\}\}/);
            expect(String(lookup(data, 'recap.poster.titleEyebrow')), code).toMatch(/\{\{group\}\}.*MEMORIES/);
        }
        const ja = JSON.stringify(lookup(locales.ja, 'recap.poster'));
        expect(ja).not.toContain('彼女');
        expect(ja).not.toMatch(/いちばん|最も|一番/);
    });
```

(Use the file's own names for the locale table and `lookup`: read its top first. If `locales.ja` is not how the file names the Japanese table, use its name.)

- [ ] **Step 7: Run the view tests**

```bash
cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2/frontend
npx vitest run src/features/memories/recap/poster src/i18n/recap.test.ts
cd ..
```

Expected: pass. A test text that differs only by the locale's spacing (for instance `812 則訊息・64 張照片` against the zh-TW `join`) is corrected to what the table's strings give, never the other way round.

- [ ] **Step 8: Gallery pages and the shooter**

1. `R/gallery.ts`, after `galleryPosterHref`:

```ts
/** The member poster styles the style gallery draws (the Sentence style has its own pages: `poster=`). */
export const POSTER_STYLE_SHOTS = ['title_page', 'year_map', 'twelve_months'] as const;
export type PosterStyleShot = (typeof POSTER_STYLE_SHOTS)[number];

/** `?view=design&posterStyle=<style>[&variant=<name>]`; null when absent or not a style. */
export function galleryPosterStyleQuery(search: string): { style: PosterStyleShot; variant: string | null } | null {
    const params = new URLSearchParams(search);
    const style = params.get('posterStyle');
    if (!(POSTER_STYLE_SHOTS as readonly string[]).includes(style ?? '')) return null;
    return { style: style as PosterStyleShot, variant: params.get('variant') || null };
}

/** The address of a style gallery page (relative): the style's index, or one variant. */
export function galleryPosterStyleHref(style: PosterStyleShot, variant?: string): string {
    const q = new URLSearchParams({ view: 'design', posterStyle: style });
    if (variant) q.set('variant', variant);
    return `?${q}`;
}
```

and in `R/gallery.test.ts`:

```ts
    it('reads and writes the poster style gallery\'s address', () => {
        expect(galleryPosterStyleQuery('?view=design&posterStyle=year_map')).toEqual({ style: 'year_map', variant: null });
        expect(galleryPosterStyleQuery(galleryPosterStyleHref('title_page', 'two-facts'))).toEqual({ style: 'title_page', variant: 'two-facts' });
        expect(galleryPosterStyleQuery('?view=design&posterStyle=sentence')).toBeNull();
        expect(galleryPosterStyleQuery('?view=design')).toBeNull();
    });
```

2. `R/__fixtures__/galleryVariants.ts`, at the end (import `recapCase` / `slideOf` / `withSlide` from `./v8` if the file does not already, and `PosterStyleShot` from `../gallery`):

```ts
/** Variants drawn for another group than the page's: `other-group` is a group that is not a 坂 group (the foot's "walked together" tagline). */
export const POSTER_STYLE_VARIANT_SERVICE: Readonly<Record<string, string>> = { 'other-group': 'yodel' };

/**
 * The style gallery's variants (`?view=design&posterStyle=<style>&variant=<name>`), each a payload
 * built from a contract case (so it stays one the backend could serve): the Title page with three
 * and two facts, with her phrase as the line and with no line; the Year map of a whole year, of a
 * year still running, of a fan who subscribed late, with one pin, with no photo and of a group that
 * is not a 坂 group (`other-group`, drawn for `yodel`); Twelve months
 * with seven, twelve and six months of photos. A fresh copy on every call.
 */
export const POSTER_STYLE_VARIANTS: Record<PosterStyleShot, Record<string, () => RecapPayload>> = {
    title_page: {
        'three-facts': () => recapCase('full_final'),
        'two-facts': () => {
            const r = recapCase('full_final');
            r.poster!.facts = [{ key: 'voice', n: 6, m: 7 }, { key: 'messages', n: r.period!.messages }];
            return r;
        },
        'phrase-line': () => {
            const r = recapCase('full_final');
            const s = r.slides.find((x) => x.key === 'sentence');
            if (s && s.key === 'sentence') s.data.sentence = { ...s.data.sentence, text: 'あしたも%%%に会えるって思うだけで、どんなに寒い朝でもちゃんと起きられるんだよ' };
            r.poster!.phrase = 'おやすみなさい';
            return r;
        },
        'no-line': () => {
            const r = recapCase('full_final');
            const s = r.slides.find((x) => x.key === 'sentence');
            if (s && s.key === 'sentence') s.data.sentence = { ...s.data.sentence, text: 'あしたも%%%に会えるって思うだけで、どんなに寒い朝でもちゃんと起きられるんだよ' };
            r.poster!.phrase = null;
            return r;
        },
    },
    year_map: {
        'whole-year': () => recapCase('full_final'),
        'year-so-far': () => recapCase('full_partial'),
        'subscribed-late': () => recapCase('shift_resubscribed'),
        'one-pin': () => {
            const r = recapCase('full_final');
            const m = r.slides.find((x) => x.key === 'year_map');
            if (m && m.key === 'year_map') m.data.pins = m.data.pins.slice(0, 1);
            return r;
        },
        'no-photos': () => {
            const r = recapCase('standard');
            r.poster!.counts = { ...r.poster!.counts, photos: 0 };
            return r;
        },
        'other-group': () => recapCase('full_final'),
    },
    twelve_months: {
        seven: () => recapCase('full_final'),
        twelve: () => {
            const r = recapCase('full_final');
            const c = r.slides.find((x) => x.key === 'cover');
            if (c && c.key === 'cover') {
                const film = c.data.film;
                c.data.film = Array.from({ length: 12 }, (_, i) => ({ month: i + 1, photo: film[i % film.length].photo }));
            }
            return r;
        },
        'six-so-far': () => {
            const r = recapCase('full_partial');
            const c = r.slides.find((x) => x.key === 'cover');
            if (c && c.key === 'cover') c.data.film = c.data.film.slice(0, 6);
            return r;
        },
    },
};
```

In `R/__fixtures__/galleryVariants.test.ts` add:

```ts
    it('every poster style variant is drawable in its style', () => {
        for (const [style, variants] of Object.entries(POSTER_STYLE_VARIANTS)) {
            for (const [name, build] of Object.entries(variants)) {
                const r = build();
                expect(r.poster, `${style} ${name}`).not.toBeNull();
                if (style === 'year_map') expect(r.slides.some((s) => s.key === 'year_map'), name).toBe(true);
                if (style === 'title_page') expect(r.poster!.photos.length > 0 && r.poster!.facts.length >= 2, name).toBe(true);
                if (style === 'twelve_months') expect(filmOf(r).length, name).toBeGreaterThanOrEqual(6);
            }
        }
    });
```

(import `filmOf` from `../poster/posterStyles`). If `shift_resubscribed` or `full_partial` does not fit a variant's rule, pick the case that does from the fixture and keep the variant's name.

3. `R/SlideGallery.tsx`: add a page that draws one style of a payload through the same props `PosterPage` will give it (Task 4 reuses `stylePropsOf`; write it here in `R/poster/posterStyles.ts` and import it in both):

Append to `R/poster/posterStyles.ts`:

```ts
/** What the three data styles draw of a payload, for a shown photo and sentence and the drawn nickname. */
export function styleData(recap: RecapPayload, shown: { photo: RecapPhoto | null; text: string | null }, drawnNickname: string) {
    const poster = recap.poster!;
    return {
        title: { photo: shown.photo ?? poster.photos[0] ?? null, facts: poster.facts, line: titleLine(shown.text, poster.phrase, drawnNickname) },
        map: yearMapOf(recap),
        tiles: monthTiles(filmOf(recap), monthRange(recap)),
    };
}
```

and its test in `posterStyles.test.ts`:

```ts
describe('styleData', () => {
    it('gives each style what it draws from the payload', () => {
        const r = recapCase('full_final');
        const shown = { photo: r.poster!.photos[1], text: 'おやすみ' };
        const d = styleData(r, shown, 'ゆき');
        expect(d.title).toEqual({ photo: r.poster!.photos[1], facts: r.poster!.facts, line: 'おやすみ' });
        expect(d.map).toEqual(slideOf(r, 'year_map'));
        expect(d.tiles).toHaveLength(12);
        expect(styleData(r, { photo: null, text: null }, 'ゆき').title.photo).toEqual(r.poster!.photos[0]);
    });
});
```

In `R/SlideGallery.tsx` (import `POSTER_STYLE_VARIANTS`, `POSTER_STYLE_VARIANT_SERVICE`, `galleryPosterStyleHref`, `type PosterStyleShot`, `styleData`, `TitlePage`, `YearMapPoster`, `TwelveMonths`, `posterNickname`, `slideSentence` from their modules):

```tsx
/** One style of a payload, as the page draws it with Soft focus off and the nickname shown. */
const PosterStyleShotView: React.FC<{ style: PosterStyleShot; recap: RecapPayload; serviceId: string }> = ({ style, recap, serviceId }) => {
    const nickname = GALLERY_NICKNAME;
    const base = recap.poster!.styles.includes('sentence') ? slideSentence(recap) : null;
    const data = styleData(recap, { photo: base?.photo ?? null, text: base?.sentence.text ?? null }, posterNickname({ nickname, showNickname: true }));
    const foot = { year: recap.year, serviceId, memberName: recap.member.name, nickname, showNickname: true };
    if (style === 'title_page' && data.title.photo) return <TitlePage {...foot} photo={data.title.photo} facts={data.title.facts} line={data.title.line} />;
    if (style === 'year_map' && data.map) return <YearMapPoster {...foot} data={data.map} period={recap.period} counts={recap.poster!.counts} />;
    if (style === 'twelve_months') return <TwelveMonths {...foot} tiles={data.tiles} weekly={recap.poster!.weekly} />;
    return null;
};

/**
 * The poster style gallery (`?view=design&posterStyle=<style>[&variant=<name>]`): every variant of
 * the style, each under a link `a[data-poster-style-shot][data-variant]` to its own page, or one
 * alone in the shot frame (`recap-gallery-poster-style`, `data-ready="true"`: these styles wait for
 * nothing but their pictures), which `scripts/shoot-recap-gallery.mjs --poster-style <style>`
 * photographs.
 */
export const PosterStyleGalleryPage: React.FC<{ style: PosterStyleShot; variant: string | null; serviceId: string }> = ({ style, variant, serviceId }) => {
    const { t } = useTranslation();
    const variants = POSTER_STYLE_VARIANTS[style];
    const built = useMemo(
        () => Object.keys(variants).filter((name) => variant === null || name === variant).map((name) => ({ name, recap: galleryRecap(variants[name]()) })),
        [variants, variant],
    );
    if (variant !== null) {
        if (built.length === 0) {
            return <p data-testid="recap-gallery-missing" className="p-6 text-body text-secondary">{t('designPage.recapGalleryMissingCase', { recapCase: variant })}</p>;
        }
        return (
            <div data-testid="recap-gallery-poster-style" data-ready="true" data-style={style} data-variant={variant} className="inline-block bg-sunken p-6" style={groupScopeStyle(serviceGroupId(serviceId))}>
                <PosterStyleShotView style={style} recap={built[0].recap} serviceId={POSTER_STYLE_VARIANT_SERVICE[built[0].name] ?? serviceId} />
            </div>
        );
    }
    return (
        <div data-testid="recap-gallery-poster-styles" data-style={style} className="flex flex-wrap gap-8 bg-sunken p-6" style={groupScopeStyle(serviceGroupId(serviceId))}>
            {built.map(({ name, recap }) => (
                <figure key={name} className="flex flex-col gap-2">
                    <a href={galleryPosterStyleHref(style, name)} data-poster-style-shot={`${style}-${name}`} data-variant={name} className="text-small text-accent underline">{`${style} · ${name}`}</a>
                    <PosterStyleShotView style={style} recap={recap} serviceId={POSTER_STYLE_VARIANT_SERVICE[name] ?? serviceId} />
                </figure>
            ))}
        </div>
    );
};
```

`GALLERY_NICKNAME` is the constant `PosterPageShot` already uses; `galleryRecap` swaps media URLs for drawable pictures. Add one line to the file's header comment: "`?view=design&posterStyle=<style>[&variant=<name>]` draws the Title page, Year map or Twelve months style of every style variant (`POSTER_STYLE_VARIANTS`), each under a link to its own page (`PosterStyleGalleryPage`), which `--poster-style <style>` photographs." In `frontend/src/design/DesignPage.tsx`, before the `galleryPosterQuery` line, route it:

```tsx
    const posterStyle = galleryPosterStyleQuery(window.location.search);
    if (posterStyle) return <PosterStyleGalleryPage {...posterStyle} serviceId={serviceId} />;
```

(with the two names added to its imports). In `R/SlideGallery.test.tsx`:

```tsx
    it('draws every style variant under its link, and one alone in the shot frame', () => {
        const { unmount } = render(<PosterStyleGalleryPage style="year_map" variant={null} serviceId="hinatazaka46" />);
        const links = screen.getAllByRole('link');
        expect(links.map((a) => a.getAttribute('data-variant'))).toEqual(Object.keys(POSTER_STYLE_VARIANTS.year_map));
        expect(screen.getAllByTestId('poster-view').every((v) => v.getAttribute('data-style') === 'year_map')).toBe(true);
        unmount();
        render(<PosterStyleGalleryPage style="twelve_months" variant="twelve" serviceId="hinatazaka46" />);
        expect(screen.getByTestId('recap-gallery-poster-style')).toHaveAttribute('data-ready', 'true');
        expect(screen.getAllByTestId('poster-month')).toHaveLength(12);
    });

    it('draws the other-group variant for a group that is not a 坂 group', () => {
        render(<PosterStyleGalleryPage style="year_map" variant="other-group" serviceId="hinatazaka46" />);
        expect(screen.getByTestId('poster-foot')).toHaveTextContent(i18n.t('recap.poster.taglineTogether'));
    });
```

4. `frontend/scripts/shoot-recap-gallery.mjs`:
   - Beside `POSTER_LAYOUTS`: `/** The member poster styles the style gallery draws (`POSTER_STYLE_SHOTS` in `src/features/memories/recap/gallery.ts`). */ export const POSTER_STYLE_SHOTS = ['title_page', 'year_map', 'twelve_months'];`
   - `opts` gains `posterStyle: null`; `parseArgs` gains

```js
        } else if (arg === '--poster-style') {
            const v = value();
            if (!POSTER_STYLE_SHOTS.includes(v)) throw new Error(`--poster-style is one of ${POSTER_STYLE_SHOTS.join(', ')}`);
            opts.posterStyle = v;
```

     and, after the `--poster` check: `if (opts.posterStyle !== null && (opts.poster !== null || opts.posterPage !== null || opts.player || opts.slide !== null || opts.entry !== null || opts.case !== null)) throw new Error('--poster-style takes no --poster, --poster-page, --player, --slide, --entry or --case');`
   - Helpers:

```js
/** The style gallery in the shot's language: the style's index, or one variant's page. */
export function posterStyleUrl(opts, variant) {
    const q = new URLSearchParams({ view: 'design', lang: opts.lang, posterStyle: opts.posterStyle });
    if (variant) q.set('variant', variant);
    return `${opts.base}/?${q}`;
}

/** `poster-style-<style>-<variant>[@<W>x<H>][.<lang>][.rm][.fc].png`, by the rules of `posterName`. */
export function posterStyleName(opts, variant) {
    const { width, height } = opts.viewport;
    const sized = width !== DEFAULT_VIEWPORT.width || height !== DEFAULT_VIEWPORT.height;
    const lang = opts.lang === DEFAULT_LANG ? '' : `.${opts.lang}`;
    return `poster-style-${opts.posterStyle}-${variant}${sized ? `@${width}x${height}` : ''}${lang}${emulated(opts)}.png`;
}

/**
 * Blocks (`data-poster-block`, measured from the poster's top-left) that reach past the poster or
 * below the foot's top, allowing half a pixel; null when every block is inside.
 */
export function blocksProblem(blocks, footTop) {
    const out = blocks.filter((b) => b.top < -FOOT_SLACK_PX || b.left < -FOOT_SLACK_PX || b.right > POSTER_W + FOOT_SLACK_PX || b.bottom > footTop + FOOT_SLACK_PX);
    return out.length ? `${out.map((b) => b.name).join(', ')} past the poster or into the foot` : null;
}

/** Shoot every variant the style's index links; false when one could not be drawn or a block leaves its place. */
async function shootPosterStyles(page, opts, outDir) {
    await page.goto(posterStyleUrl(opts), { waitUntil: 'domcontentloaded' });
    await page.locator('[data-testid="recap-gallery-poster-styles"]').waitFor({ state: 'attached' });
    const variants = await page.$$eval('a[data-poster-style-shot]', (els) => els.map((el) => el.getAttribute('data-variant')));
    let ok = variants.length > 0;
    if (!ok) console.error(`poster style / ${opts.posterStyle}: the index lists no variant`);
    for (const variant of variants) {
        await page.goto(posterStyleUrl(opts, variant), { waitUntil: 'domcontentloaded' });
        const shown = page.locator('[data-testid="recap-gallery-poster-style"][data-ready="true"], [data-testid="recap-gallery-missing"]');
        await shown.first().waitFor({ state: 'attached' });
        if (await page.locator('[data-testid="recap-gallery-missing"]').count()) {
            console.error(`poster style / ${opts.posterStyle} / ${variant}: the gallery could not render it`);
            ok = false;
            continue;
        }
        await settle(page);
        const file = path.join(outDir, posterStyleName(opts, variant));
        await page.locator('[data-testid="recap-gallery-poster-style"]').screenshot({ path: file });
        const measured = await page.evaluate(() => {
            const view = document.querySelector('[data-testid="poster-view"]');
            const foot = view?.querySelector('[data-testid="poster-foot"]');
            if (!view || !foot) return null;
            const o = view.getBoundingClientRect();
            return {
                footTop: foot.getBoundingClientRect().top - o.top,
                blocks: [...view.querySelectorAll('[data-poster-block]')].map((el) => {
                    const r = el.getBoundingClientRect();
                    return { name: el.getAttribute('data-poster-block'), top: r.top - o.top, left: r.left - o.left, right: r.right - o.left, bottom: r.bottom - o.top };
                }),
            };
        });
        const problem = measured ? blocksProblem(measured.blocks, measured.footTop) : 'no poster drawn';
        console.info(`${file} (foot top ${measured ? measured.footTop.toFixed(2) : '?'} px)`);
        if (problem) {
            console.error(`poster style / ${opts.posterStyle} / ${variant}: ${problem}`);
            ok = false;
        }
    }
    return ok;
}
```

   - In `main`, beside the `--poster` branch: `if (opts.posterStyle !== null) { if (!(await shootPosterStyles(page, opts, outDir))) process.exitCode = 1; return; }`.
   - The usage comment at the top gains `npm run shoot:recap -- --poster-style title_page|year_map|twelve_months [--viewport <W>x<H>] [--lang <code>] [--reduced-motion] [--forced-colors]` and one paragraph describing it like `--poster`'s.

   In `R/shootRecapGallery.test.ts` (import `POSTER_STYLE_SHOTS` from `./gallery` and `POSTER_STYLE_SHOTS as SCRIPT_POSTER_STYLE_SHOTS, posterStyleUrl, posterStyleName, blocksProblem` from the script):

```ts
    it('shoots the poster style gallery with --poster-style', () => {
        const opts = parseArgs(['--poster-style', 'year_map', '--lang', 'ja', '--forced-colors']);
        expect(posterStyleUrl(opts)).toBe('http://localhost:5173/?view=design&lang=ja&posterStyle=year_map');
        expect(posterStyleUrl(opts, 'one-pin')).toBe('http://localhost:5173/?view=design&lang=ja&posterStyle=year_map&variant=one-pin');
        expect(posterStyleName(opts, 'one-pin')).toBe('poster-style-year_map-one-pin.ja.fc.png');
        expect(SCRIPT_POSTER_STYLE_SHOTS).toEqual([...POSTER_STYLE_SHOTS]);
        expect(() => parseArgs(['--poster-style', 'sentence'])).toThrow('--poster-style is one of title_page, year_map, twelve_months');
        expect(() => parseArgs(['--poster-style', 'year_map', '--poster', 'full'])).toThrow('--poster-style takes no --poster, --poster-page, --player, --slide, --entry or --case');
    });

    it('checks that every block stays inside the poster and above the foot, allowing half a pixel', () => {
        const inside = { name: 'facts', top: 362, left: 168, right: 422, bottom: 413 };
        expect(blocksProblem([inside], 464)).toBeNull();
        expect(blocksProblem([{ ...inside, bottom: 464.5 }], 464)).toBeNull();
        expect(blocksProblem([{ ...inside, bottom: 465 }], 464)).toBe('facts past the poster or into the foot');
        expect(blocksProblem([{ ...inside, name: 'pins', right: 449 }], 464)).toBe('pins past the poster or into the foot');
    });
```

- [ ] **Step 9: Run everything**

```bash
cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2/frontend
npx tsc --noEmit
npm run lint
npx vitest run
npm run build
cd ..
```

Expected: all pass, `D/guard.test.ts` included with no new baseline entry.

- [ ] **Step 10: Look at the styles**

With the dev server running (`cd frontend && npm run dev` in another shell, or the one the controller keeps), shoot each style in zh-TW, ja and en:

```bash
cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2/frontend
for s in title_page year_map twelve_months; do for l in zh-TW ja en; do npm run shoot:recap -- --poster-style $s --lang $l; done; done
cd ..
```

Expected: exit code 0 (no block past the poster or into the foot). Open three of the shots (`frontend/.recap-shots/poster-style-*.png`) with your Read tool and check by eye: the facts and the line do not touch the foot, the year map's pin labels wrap inside their 124 px, the month labels sit under their tiles. A block that fails the check is fixed in `styleGeometry.ts` (and its numbers in this task's geometry list are not to be trusted over the shot). If no dev server can be started in your session, say so in your report: the controller shoots them in Task 6.

- [ ] **Step 11: Commit**

```bash
cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2
git add frontend/src/features/memories/recap/poster/PosterFoot.tsx frontend/src/features/memories/recap/poster/PosterFoot.test.tsx \
  frontend/src/features/memories/recap/poster/PosterView.tsx \
  frontend/src/features/memories/recap/poster/posterStyles.ts frontend/src/features/memories/recap/poster/posterStyles.test.ts \
  frontend/src/features/memories/recap/poster/styles \
  frontend/src/features/memories/recap/gallery.ts frontend/src/features/memories/recap/gallery.test.ts \
  frontend/src/features/memories/recap/__fixtures__/galleryVariants.ts frontend/src/features/memories/recap/__fixtures__/galleryVariants.test.ts \
  frontend/src/features/memories/recap/SlideGallery.tsx frontend/src/features/memories/recap/SlideGallery.test.tsx \
  frontend/src/design/DesignPage.tsx frontend/scripts/shoot-recap-gallery.mjs frontend/src/features/memories/recap/shootRecapGallery.test.ts \
  frontend/src/i18n/locales/en.json frontend/src/i18n/locales/ja.json frontend/src/i18n/locales/zh-TW.json \
  frontend/src/i18n/locales/zh-CN.json frontend/src/i18n/locales/yue.json frontend/src/i18n/recap.test.ts
git status --short
uv run git commit -F - <<'EOF'
feat(memories): draw the title page, year map and twelve months posters

Three member poster styles beside the sentence poster, each a pure
448 x 560 view in poster units: a title page (her photo, the year,
up to three facts and one line of hers), a year map (the year's
grid and three pinned days, no photo and none of her words) and
twelve months (the month-best photos in a 4 x 3 grid). They share
the foot, now its own component, with or without the weekly bars.

The dev gallery draws every style variant and the shooter checks
that no block reaches the foot (--poster-style).
EOF
```

---

### Task 4: The style picker and the page that draws every style

**Files:**
- Create: `R/poster/StylePicker.tsx`, `R/poster/StylePicker.test.tsx`
- Modify: `R/poster/posterStyles.ts` (`availableStyles`, `styleControls`, `drawsPhoto`, the session memory), `R/poster/posterStyles.test.ts`
- Modify: `R/poster/posterSelect.ts` (`slideSentence`, `openingPhoto`, `nextPhoto` safe on empty lists), `R/poster/posterSelect.test.ts`
- Modify: `R/poster/usePosterChoice.ts` (`reset` and `shownPhoto` on empty lists), its test
- Modify: `R/poster/PosterPicker.tsx` (`photosOnly`), `R/poster/PosterPicker.test.tsx`
- Modify: `R/poster/PosterPage.tsx`, `R/poster/PosterPage.test.tsx`
- Modify: `frontend/src/features/memories/memoriesLog.ts` (phase `style`, extra `style`), `frontend/src/utils/clientLog.ts` (`'style'`), `backend/api/client_log.py` (`"style"`), `backend/tests/fixtures/memories_log_codes.json`, `backend/tests/test_client_log_api.py`
- Modify: `R/gallery.ts` and `frontend/scripts/shoot-recap-gallery.mjs` (`POSTER_PAGE_CASES` gains `standard`), `R/shootRecapGallery.test.ts`
- Modify: `L/*.json` (`recap.poster.styleLabel`, `recap.poster.style.*`), `frontend/src/i18n/recap.test.ts`

**Interfaces:**
- Consumes: Task 1's `RecapPoster.styles` (`RecapPosterStyle[]`, in the fixed order), Task 2's `useSoftFocus`, Task 3's views and `styleData`, `TWELVE_TILE_BOX`.
- Produces:
  - `posterStyles.ts`: `availableStyles(poster: RecapPoster): RecapPosterStyle[]` (the served list as is: the backend already omits and orders); `interface StyleControls { layout: boolean; sentenceSwaps: boolean; photoSwaps: boolean; pick: 'both' | 'photos' | null; soft: boolean; nickname: boolean }`; `styleControls(style: RecapPosterStyle, canChoose: boolean): StyleControls`; `drawsPhoto(style): boolean`; `styleMemoryKey(service: string, memberPath: string, year: number): string`; `rememberStyle(key, style): void`; `initialStyle(key, styles): RecapPosterStyle`; `forgetStyles(): void` (tests only).
  - `StylePicker.tsx`: `StylePicker: React.FC<{ styles: readonly RecapPosterStyle[]; value: RecapPosterStyle; onChange(style): void; disabledReason?: string }>`; null for fewer than two styles.
  - `PosterPickerProps.photosOnly?: boolean` (the Sentences tab is not drawn).
  - `logRecapPoster`: phase `style` (`{ style, member_id }`), `open` and `save` carry `style`.

The rules (spec §3.1, §3.5):
- The picker lists the served styles in their order (Sentence, Title page, Year map, Twelve months), says nothing of a style that is not served, and is not drawn when one style is served. It opens on the style last chosen for this member and year in this session (the app's life), else the first served.
- Controls by style: Sentence — layout, both swaps, Pick… (both tabs), Soft focus, nickname, the counter; Title page — Another photo and Pick… (photos only) when the poster serves the Sentence style (`canChoose`; otherwise none), Soft focus, nickname, the photo half of the counter; Year map — nickname only; Twelve months — Soft focus and nickname. Reset is shown for the Sentence and Title page styles when `canChoose`.
- The line "This image contains her original photo…" shows for every style that draws a photo, never for the Year map.
- Save exports the style shown at 1080 × 1350 through the same `renderToCanvas`; a style with no photo (Year map) is not refused for having no `img`.

- [ ] **Step 1: Failing tests for the rules and the picker**

Append to `R/poster/posterStyles.test.ts`:

```ts
import { availableStyles, drawsPhoto, forgetStyles, initialStyle, rememberStyle, styleControls, styleMemoryKey } from './posterStyles';

describe('the styles offered (spec §3.1)', () => {
    it('are the served list, in its order', () => {
        const r = recapCase('full_final');
        r.poster!.styles = ['sentence', 'title_page', 'year_map', 'twelve_months'];
        expect(availableStyles(r.poster!)).toEqual(['sentence', 'title_page', 'year_map', 'twelve_months']);
        r.poster!.styles = ['year_map'];
        expect(availableStyles(r.poster!)).toEqual(['year_map']);
    });

    it('each style shows its own controls', () => {
        expect(styleControls('sentence', true)).toEqual({ layout: true, sentenceSwaps: true, photoSwaps: true, pick: 'both', soft: true, nickname: true });
        expect(styleControls('title_page', true)).toEqual({ layout: false, sentenceSwaps: false, photoSwaps: true, pick: 'photos', soft: true, nickname: true });
        expect(styleControls('title_page', false)).toEqual({ layout: false, sentenceSwaps: false, photoSwaps: false, pick: null, soft: true, nickname: true });
        expect(styleControls('year_map', true)).toEqual({ layout: false, sentenceSwaps: false, photoSwaps: false, pick: null, soft: false, nickname: true });
        expect(styleControls('twelve_months', true)).toEqual({ layout: false, sentenceSwaps: false, photoSwaps: false, pick: null, soft: true, nickname: true });
    });

    it('every style but the year map draws a photo', () => {
        expect((['sentence', 'title_page', 'year_map', 'twelve_months'] as const).filter(drawsPhoto)).toEqual(['sentence', 'title_page', 'twelve_months']);
    });

    it('remembers the style per member and year for the session, else opens on the first', () => {
        forgetStyles();
        const a = styleMemoryKey('hinatazaka46', 'svc/58', 2026);
        const b = styleMemoryKey('hinatazaka46', 'svc/58', 2025);
        expect(initialStyle(a, ['sentence', 'year_map'])).toBe('sentence');
        rememberStyle(a, 'year_map');
        expect(initialStyle(a, ['sentence', 'year_map'])).toBe('year_map');
        expect(initialStyle(b, ['sentence', 'year_map'])).toBe('sentence');
        // a remembered style no longer served falls back to the first
        expect(initialStyle(a, ['sentence', 'title_page'])).toBe('sentence');
        forgetStyles();
        expect(initialStyle(a, ['sentence', 'year_map'])).toBe('sentence');
    });
});
```

Create `R/poster/StylePicker.test.tsx`:

```tsx
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '../../../../i18n';
import { StylePicker } from './StylePicker';

beforeAll(async () => { await i18n.changeLanguage('ja'); });

describe('StylePicker', () => {
    it('lists the styles in order as a labelled group, the shown one pressed', async () => {
        const onChange = vi.fn();
        render(<StylePicker styles={['sentence', 'title_page', 'year_map', 'twelve_months']} value="title_page" onChange={onChange} />);
        const group = screen.getByRole('group', { name: 'スタイル' });
        const buttons = Array.from(group.querySelectorAll('button'));
        expect(buttons.map((b) => b.textContent)).toEqual(['ひとこと', '扉ページ', '一年の地図', '十二か月']);
        expect(screen.getByRole('button', { name: '扉ページ' })).toHaveAttribute('aria-pressed', 'true');
        await userEvent.click(screen.getByRole('button', { name: '一年の地図' }));
        expect(onChange).toHaveBeenCalledWith('year_map');
    });

    it('says nothing of a style not served, and is not drawn for one style', () => {
        const { container, rerender } = render(<StylePicker styles={['sentence', 'year_map']} value="sentence" onChange={() => {}} />);
        expect(screen.queryByRole('button', { name: '扉ページ' })).toBeNull();
        rerender(<StylePicker styles={['year_map']} value="year_map" onChange={() => {}} />);
        expect(container).toBeEmptyDOMElement();
    });

    it('is held while saving', () => {
        render(<StylePicker styles={['sentence', 'year_map']} value="sentence" onChange={() => {}} disabledReason="保存しています…" />);
        expect(screen.getByRole('button', { name: '一年の地図' })).toHaveAttribute('aria-disabled', 'true');
    });
});
```

`Pill` (`design/primitives/Pill.tsx`) takes `selected` and renders it as `aria-pressed`; `disabledReason` renders `aria-disabled="true"`.

- [ ] **Step 2: Run them to see them fail**

```bash
cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2/frontend
npx vitest run src/features/memories/recap/poster/posterStyles.test.ts src/features/memories/recap/poster/StylePicker.test.tsx
cd ..
```

Expected: the new imports fail.

- [ ] **Step 3: The rules and the picker**

Append to `R/poster/posterStyles.ts` (import `RecapPosterStyle` from `../api`):

```ts
/** The member poster styles served for this poster, in the fixed order (the backend omits what it cannot draw). */
export function availableStyles(poster: RecapPoster): RecapPosterStyle[] {
    return [...poster.styles];
}

export interface StyleControls {
    layout: boolean;
    sentenceSwaps: boolean;
    photoSwaps: boolean;
    /** Pick…: both tabs, the photos tab alone, or none. */
    pick: 'both' | 'photos' | null;
    soft: boolean;
    nickname: boolean;
}

/**
 * The controls each style shows (spec §3.5). `canChoose`: the poster serves the Sentence style, so
 * its choice (photo and sentence, remembered by `usePosterChoice`) exists; the Title page swaps and
 * picks its photo through that same choice, and has no photo controls without it.
 */
export function styleControls(style: RecapPosterStyle, canChoose: boolean): StyleControls {
    switch (style) {
        case 'sentence': return { layout: true, sentenceSwaps: true, photoSwaps: true, pick: 'both', soft: true, nickname: true };
        case 'title_page': return { layout: false, sentenceSwaps: false, photoSwaps: canChoose, pick: canChoose ? 'photos' : null, soft: true, nickname: true };
        case 'year_map': return { layout: false, sentenceSwaps: false, photoSwaps: false, pick: null, soft: false, nickname: true };
        case 'twelve_months': return { layout: false, sentenceSwaps: false, photoSwaps: false, pick: null, soft: true, nickname: true };
    }
}

/** Whether a style draws one of her photos (the original-photo line, Soft focus, the image check). */
export const drawsPhoto = (style: RecapPosterStyle): boolean => style !== 'year_map';

/** The style last chosen per member and year, for the app's life (never stored). */
const chosen = new Map<string, RecapPosterStyle>();
export const styleMemoryKey = (service: string, memberPath: string, year: number): string => `${service}|${memberPath}|${year}`;
export function rememberStyle(key: string, style: RecapPosterStyle): void {
    chosen.set(key, style);
}
/** The remembered style when still served, else the first served. */
export function initialStyle(key: string, styles: readonly RecapPosterStyle[]): RecapPosterStyle {
    const last = chosen.get(key);
    return last !== undefined && styles.includes(last) ? last : styles[0];
}
/** Forget every remembered style (tests). */
export function forgetStyles(): void {
    chosen.clear();
}
```

Create `R/poster/StylePicker.tsx`, built like the page's layout group (copy its `Pill` props from `PosterPage.tsx` ≈ line 502):

```tsx
/**
 * The poster style picker (posters spec §3.1): one pill per served style, in the served order,
 * as a labelled group; not drawn when one style is served. Held (`disabledReason`) while saving.
 */
import React, { useId } from 'react';
import { useTranslation } from '../../../../i18n';
import { Pill } from '../../../../design/primitives';
import type { RecapPosterStyle } from '../api';

const LABEL: Record<RecapPosterStyle, string> = {
    sentence: 'recap.poster.style.sentence',
    title_page: 'recap.poster.style.titlePage',
    year_map: 'recap.poster.style.yearMap',
    twelve_months: 'recap.poster.style.twelveMonths',
};

export const StylePicker: React.FC<{
    styles: readonly RecapPosterStyle[];
    value: RecapPosterStyle;
    onChange: (style: RecapPosterStyle) => void;
    disabledReason?: string;
}> = ({ styles, value, onChange, disabledReason }) => {
    const { t } = useTranslation();
    const labelId = useId();
    if (styles.length < 2) return null;
    return (
        <div role="group" aria-labelledby={labelId} className="flex flex-col gap-2">
            <span id={labelId} className="text-small text-secondary">{t('recap.poster.styleLabel')}</span>
            <div className="flex flex-wrap gap-2">
                {styles.map((s) => (
                    <Pill key={s} selected={s === value} disabledReason={disabledReason} onClick={() => onChange(s)}>
                        {t(LABEL[s])}
                    </Pill>
                ))}
            </div>
        </div>
    );
};
```

(`Pill` renders `selected` as `aria-pressed`.) Add the strings `styleLabel` and `style.{sentence,titlePage,yearMap,twelveMonths}` to the five locales from the table "Strings", and to `POSTER_KEYS` in `recap.test.ts`. Run Step 2's command again: pass.

- [ ] **Step 4: Empty lists are safe**

A poster served without the Sentence style has `sentences: []` and may have `photos: []` (Year map only). In `R/poster/posterSelect.ts`:
- `nextPhoto(list, shown)`: `if (list.length === 0) return shown;` first.
- `slideSentence(recap)`: where it falls back to `poster.sentences[0]` / `poster.photos[0]`, use `?? NO_SENTENCE` / `?? NO_PHOTO` (the module constants below).
- `openingPhoto(recap, fitOf)`: its first line becomes `if (recap.poster!.photos.length === 0) return NO_PHOTO;` (it ends in `fits[0].p`, which throws on an empty list).

```ts
/** What the page holds when the poster serves no sentence / no photo (a style that draws neither). */
/** Stands in for the sentence on a page whose poster has no sentence style (never drawn, never offered by a swap). */
export const NO_SENTENCE: RecapPhrase = { text: '', date: null, message_id: null, member_path: null, favorited: false };
/** Stands in for her photo on a page whose poster has no photos. */
export const NO_PHOTO: RecapPhoto = { message_id: 0, member_path: '', media_url: '', date: '', w: null, h: null, face: null, is_her: null, favorited: false };
```

A phrase-shaped item has `message_id: null`, so `nextSentence` and the choice writer already treat it as not storable; `w: null` / `h: null` is the "unknown size" `crop()` and the layout fallbacks expect. In `usePosterChoice.ts`, `reset` (≈ line 429) and `shownPhoto` (≈ line 194) read `sentences[0]` / `photos[0]`: use `?? NO_SENTENCE` / `?? NO_PHOTO`. Tests in `R/poster/posterSelect.test.ts`:

```ts
describe('a poster without the sentence style', () => {
    it('selects nothing and never throws', () => {
        const r = recapCase('full_final');
        r.slides = r.slides.filter((x) => x.key !== 'sentence');
        r.poster = { ...r.poster!, sentences: [], photos: [], styles: ['year_map'], chosen: { sentence: false, photo: false } };
        expect(slideSentence(r).sentence).toEqual(NO_SENTENCE);
        expect(slideSentence(r).photo).toEqual(NO_PHOTO);
        expect(openingPhoto(r, fitOf)).toBe(NO_PHOTO);
        expect(nextPhoto([], NO_PHOTO)).toBe(NO_PHOTO);
    });
});
```

(`fitOf` is the measurer the file's existing `openingPhoto` tests use; import `NO_SENTENCE`, `NO_PHOTO`, `openingPhoto`, `nextPhoto` and `slideSentence` from `./posterSelect`.) Add the same guard test for `usePosterChoice`'s `reset` with empty lists (`renderHook`; read the file's existing harness and reuse it).

- [ ] **Step 5: `PosterPicker` with the photos tab alone**

In `R/poster/PosterPicker.tsx`, add to `PosterPickerProps`: `/** Draw the Photos tab alone (the Title page style picks only its photo). */ photosOnly?: boolean;`. In `OpenPicker`, `const tabs = props.photosOnly ? (['photos'] as const) : TABS;`, use `tabs` wherever `TABS` is used (the tab list, the arrow keys), and open on `'photos'` when `photosOnly`. Test in `PosterPicker.test.tsx` (reuse the file's render helper):

```ts
    it('draws the Photos tab alone for the title page', async () => {
        renderPicker({ photosOnly: true, initialTab: 'sentences' });
        expect(await screen.findAllByRole('tab')).toHaveLength(1);
        expect(screen.getByRole('tab', { selected: true })).toHaveTextContent('写真');
        expect(screen.queryByRole('tab', { name: /ひとこと|言葉/ })).toBeNull();
    });
```

(Use the file's helper name and the real Japanese tab names from `ja.json` `recap.poster.picker.*`.)

- [ ] **Step 6: Logs**

1. `memoriesLog.ts`: append `'style'` to `RECAP_POSTER_PHASES` (at the end, after whatever Plan A appended); `logRecapPoster` extra gains `style?: RecapPosterStyle` (import the type from `./recap/api`); doc comment: "`style` the fan chose another poster style (`style`); `open` and `save` carry the style shown".
2. `clientLog.ts` `ClientLogFieldKey`: add `| 'style'`. `client_log.py` `ALLOWED_FIELDS`: add `"style",` (and, if the module validates string values against a closed set per field — check `grep -n "ENUM\|_VALUES\|surface" backend/api/client_log.py | head` — add `style` with the four style names the way `surface` is).
3. `memories_log_codes.json`: `recap_poster.phase` gains `"style"` at the end; if the fixture lists field values, add `"style": ["sentence", "title_page", "year_map", "twelve_months"]`.
4. `test_client_log_api.py`: the vocabulary test's phase list gains `"style"` at the end; add

```python
def test_recap_poster_carries_the_style():
    r = client.post(
        "/api/client-log",
        json={"event": "recap_poster", "fields": {"phase": "style", "style": "year_map", "member_id": "58"}},
    )
    assert r.status_code == 204
```

(use the status code the file's other accepted posts assert).

- [ ] **Step 7: Failing page tests**

Add to `R/poster/PosterPage.test.tsx` (the file's `renderPage`, `phases`, `previewSrc`, `savePng`, `renderToCanvas` mocks stay as they are; `forgetStyles()` goes in its `beforeEach`):

```ts
describe('poster styles', () => {
    const every = () => {
        const r = recapCase('full_final');
        r.poster!.styles = ['sentence', 'title_page', 'year_map', 'twelve_months'];
        return r;
    };
    const style = (name: string) => screen.getByRole('button', { name });
    const shown = () => screen.getAllByTestId('poster-view')[0].getAttribute('data-style');

    it('opens on the first style, switches, logs it and remembers it for the member and year', async () => {
        const { unmount } = renderPage({ recap: every() });
        expect(shown()).toBe('sentence');
        await userEvent.click(style('一年の地図'));
        expect(shown()).toBe('year_map');
        expect(phases('style')).toEqual([['recap_poster', { phase: 'style', style: 'year_map', member_id: '58' }]]);
        unmount();
        renderPage({ recap: every() });
        expect(shown()).toBe('year_map');
        expect(phases('open').at(-1)![1]).toMatchObject({ style: 'year_map' });
    });

    it('has no picker for a poster with one style', () => {
        const r = recapCase('full_final');
        r.poster!.styles = ['sentence'];
        renderPage({ recap: r });
        expect(screen.queryByRole('group', { name: 'スタイル' })).toBeNull();
    });

    it('shows each style its own controls', async () => {
        renderPage({ recap: every() });
        const has = (name: string, role: 'button' | 'switch' = 'button') => screen.queryByRole(role, { name }) !== null;
        expect([has('余白'), has('別のひとこと'), has('別の写真'), has('ソフトフォーカス', 'switch'), has('ニックネームを表示', 'switch')]).toEqual([true, true, true, true, true]);
        await userEvent.click(style('扉ページ'));
        expect([has('余白'), has('別のひとこと'), has('別の写真'), has('ソフトフォーカス', 'switch'), has('ニックネームを表示', 'switch')]).toEqual([false, false, true, true, true]);
        await userEvent.click(style('一年の地図'));
        expect([has('余白'), has('別のひとこと'), has('別の写真'), has('ソフトフォーカス', 'switch'), has('ニックネームを表示', 'switch')]).toEqual([false, false, false, false, true]);
        expect(screen.queryByTestId('poster-status')).toBeNull();
        await userEvent.click(style('十二か月'));
        expect([has('余白'), has('別のひとこと'), has('別の写真'), has('ソフトフォーカス', 'switch'), has('ニックネームを表示', 'switch')]).toEqual([false, false, false, true, true]);
    });

    it('the title page picks its photo alone, and the counter counts photos only', async () => {
        renderPage({ recap: every() });
        await userEvent.click(style('扉ページ'));
        expect(screen.getByTestId('poster-status').textContent).not.toMatch(/ひとこと/);
        await userEvent.click(screen.getByRole('button', { name: /選ぶ/ }));
        expect(await screen.findAllByRole('tab')).toHaveLength(1);
    });

    it('a title page without the sentence style has no photo controls', async () => {
        const r = every();
        r.poster!.styles = ['title_page', 'year_map'];
        r.poster!.sentences = [];
        renderPage({ recap: r });
        expect(shown()).toBe('title_page');
        expect(screen.queryByRole('button', { name: '別の写真' })).toBeNull();
        expect(screen.queryByRole('button', { name: /選ぶ/ })).toBeNull();
    });

    it('says the image holds her photo for every style but the year map', async () => {
        renderPage({ recap: every() });
        for (const [name, notice] of [['扉ページ', true], ['一年の地図', false], ['十二か月', true], ['ひとこと', true]] as const) {
            await userEvent.click(style(name));
            expect(screen.queryByTestId('poster-original-notice') !== null, name).toBe(notice);
        }
    });

    it('a soft twelve months asks one bitmap per photo tile, for the tile box', async () => {
        renderPage({ recap: every() });
        await userEvent.click(style('十二か月'));
        await userEvent.click(screen.getByRole('switch', { name: 'ソフトフォーカス' }));
        const asked = vi.mocked(useSoftFocus).mock.calls.at(-1)![0];
        const film = slideOf(every(), 'cover').film;
        expect(asked).toEqual(film.map((f) => ({ src: f.photo.media_url, box: { w: 93, h: 84 } })));
    });

    it.each([['ひとこと', 'sentence'], ['扉ページ', 'title_page'], ['一年の地図', 'year_map'], ['十二か月', 'twelve_months']] as const)(
        'saves the %s style at 1080 wide (1350 tall), the style in the log',
        async (name, key) => {
            renderPage({ recap: every() });
            await userEvent.click(style(name));
            await userEvent.click(screen.getByRole('button', { name: '画像を保存' }));
            await waitFor(() => expect(savePng).toHaveBeenCalled());
            const [node, opts] = vi.mocked(renderToCanvas).mock.calls.at(-1)!;
            expect((node as HTMLElement).getAttribute('data-style')).toBe(key);
            expect(opts).toMatchObject({ width: 1080 });
            expect(phases('save').at(-1)![1]).toMatchObject({ outcome: 'handed_off', style: key });
        },
    );

    it('a year-map-only poster logs no sentence layout', () => {
        const r = recapCase('full_final');
        r.poster = { ...r.poster!, styles: ['year_map'], sentences: [], photos: [] };
        renderPage({ recap: r });
        expect(phases('layout')).toHaveLength(0);
        expect(phases('paper_unfit')).toHaveLength(0);
        expect(phases('text_unfit')).toHaveLength(0);
    });

    it('a year-map-only poster draws and saves with no photo at all', async () => {
        const r = recapCase('full_final');
        r.poster = { ...r.poster!, styles: ['year_map'], sentences: [], photos: [] };
        renderPage({ recap: r });
        expect(shown()).toBe('year_map');
        expect(screen.queryByTestId('poster-original-notice')).toBeNull();
        await userEvent.click(screen.getByRole('button', { name: '画像を保存' }));
        await waitFor(() => expect(savePng).toHaveBeenCalled());
    });
});
```

The 1350 height is the export's 448 : 560 ratio at 1080 wide; the existing `posterImage.test.ts` already checks the canvas height for a 448 × 560 node, so these tests check the width and that every style is that node. The Japanese names are those of `ja.json`: `余白` (layoutPaper), `別のひとこと`, `別の写真`, `自分で選ぶ…` (pick, matched by `/選ぶ/`); the style `ひとこと` is matched exactly, so it never matches `別のひとこと`. `slideOf` comes from `../__fixtures__/v8`.

Run: `cd frontend && npx vitest run src/features/memories/recap/poster/PosterPage.test.tsx; cd ..` — the new tests fail.

- [ ] **Step 8: The page**

In `R/poster/PosterPage.tsx`:
1. Imports: `StylePicker`; `availableStyles`, `drawsPhoto`, `initialStyle`, `rememberStyle`, `styleControls`, `styleData`, `styleMemoryKey` from `./posterStyles`; `TitlePage`, `YearMapPoster`, `TwelveMonths`, `TWELVE_TILE_BOX`; `type RecapPosterStyle`.
2. State, after `opening`:

```ts
    const styles = availableStyles(poster);
    const memoryKey = styleMemoryKey(service, memberPath, recap.year);
    const [style, setStyleState] = useState<RecapPosterStyle>(() => initialStyle(memoryKey, styles));
    const canChoose = styles.includes('sentence');
    const controls = styleControls(style, canChoose);
    const chooseStyle = (next: RecapPosterStyle) => {
        if (next === style) return;
        setStyleState(next);
        rememberStyle(memoryKey, next);
        logRecapPoster('style', { style: next, member_id: live.current.memberId });
    };
```

3. `open` log: `logRecapPoster('open', { surface, style, member_id: … })`; `save` / `save_failed` / `cancelled`: spread `style` with the variant (`saveRun`'s variant type becomes `{ style: RecapPosterStyle; soft: boolean; nickname_shown: boolean }`, built as `{ style, soft: soft && controls.soft, nickname_shown: … }`).
4. The soft requests (replacing Task 2's) follow the style:

```ts
    const drawn = posterNickname({ nickname: shownNicknameInput, showNickname: showNick, nicknameFallback });
    const data = useMemo(
        () => styleData(recap, { photo: canChoose ? shownPhoto : null, text: canChoose ? shownSentence.text : null }, drawn),
        [recap, canChoose, shownPhoto, shownSentence.text, drawn],
    );
    const softRequests = useMemo<SoftRequest[]>(() => {
        switch (style) {
            case 'sentence': return [{ src: shownPhoto.media_url, box: shown === 'full' ? { w: POSTER.W, h: POSTER.H } : { w: paper.photo.w, h: paper.photo.h } }];
            case 'title_page': return data.title.photo ? [{ src: data.title.photo.media_url, box: { w: POSTER.W, h: TITLE.PHOTO_H } }] : [];
            case 'twelve_months': return data.tiles.flatMap((t) => (t.kind === 'photo' ? [{ src: t.photo.media_url, box: TWELVE_TILE_BOX }] : []));
            case 'year_map': return [];
        }
    }, [style, shownPhoto.media_url, shown, paper.photo.w, paper.photo.h, data]);
    const softened = useSoftFocus(softRequests, soft && controls.soft);
```

(`shownNicknameInput` stands for the nickname value the page already passes into `posterFits`; use its name.)
5. The node both copies draw:

```tsx
    const foot = { year: recap.year, serviceId: service, memberName: recap.member.name, nickname: view.nickname, showNickname: view.showNickname, nicknameFallback };
    const drawStyle = (ref?: React.Ref<HTMLDivElement>) => {
        switch (style) {
            case 'sentence': return <PosterView ref={ref} {...view} />;
            case 'title_page': return data.title.photo
                ? <TitlePage ref={ref} {...foot} photo={data.title.photo} photoSrc={softened.urlOf(data.title.photo.media_url)} soft={soft} facts={data.title.facts} line={data.title.line} onPhotoError={onPhotoError} />
                : null;
            case 'year_map': return data.map ? <YearMapPoster ref={ref} {...foot} data={data.map} period={recap.period} counts={poster.counts} /> : null;
            case 'twelve_months': return <TwelveMonths ref={ref} {...foot} tiles={data.tiles} srcOf={(p) => softened.urlOf(p.media_url)} soft={soft} weekly={poster.weekly} onPhotoError={onPhotoError} />;
        }
    };
```

(`onPhotoError` is the handler `view` already passes to `PosterView`; if `view` has another name for it, use that.) Replace `<PosterView {...view} />` in the preview with `{drawStyle()}` and `<PosterView ref={exportRef} {...view} />` in the export portal with `{drawStyle(exportRef)}`.
6. `save()`: the image check becomes `if (drawsPhoto(style) && !node.querySelector('img'))`; `renderToCanvas(node, { width: POSTER_EXPORT_WIDTH, requireImages: drawsPhoto(style) })`.
7. The controls column: put `<StylePicker styles={styles} value={style} onChange={chooseStyle} disabledReason={held} />` first; wrap the layout group in `{controls.layout && …}`; Another sentence in `{controls.sentenceSwaps && …}`; Another photo in `{controls.photoSwaps && …}`; the Pick… button in `{controls.pick !== null && …}` and pass `photosOnly={controls.pick === 'photos'}` to `PosterPicker`; the counter: `style === 'sentence' ? counter : style === 'title_page' && canChoose ? photoCounter : null` where `photoCounter = photoAt === null ? t('recap.poster.counterPhotoPick') : t('recap.poster.counterPhoto', { index: photoAt, total: poster.photos.length })` and the `poster-status` `p` is drawn only when the counter is not null; the paper / placement notes and Use paper only for `style === 'sentence'`; the Soft focus row and its unavailable line in `{controls.soft && …}`; Reset in `{(style === 'sentence' || style === 'title_page') && canChoose && …}`; the notice line `{drawsPhoto(style) && <p data-testid="poster-original-notice" …>}`.
8. The `layout` / `paper_unfit` / `text_unfit` log effects run only while `style === 'sentence'` (add `style !== 'sentence'` as an early return in each effect and `style` to its deps), so a page that never shows the Sentence style leaves no breadcrumb for it.
9. `canSwapPhoto` and `other` are computed only when `canChoose` (`const otherPhoto = canChoose ? nextPhoto(poster.photos, shownPhoto) : shownPhoto;`).
10. Header comment: add a paragraph: "The style picker (`StylePicker`) offers the served styles (`poster.styles`: Sentence, Title page, Year map, Twelve months) and is not drawn for one; the page opens on the style last chosen for this member and year in the session (`posterStyles.ts`). Each style shows its own controls (`styleControls`); the Title page takes its photo from the Sentence style's choice. Save exports the style shown; the original-photo line shows for every style that draws a photo."

Run Step 7's command: pass. Then:

```bash
cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2/frontend
npx vitest run src/features/memories/recap
cd ..
```

Expected: pass (the existing PosterPage tests run on `full_final`, whose served styles start with `sentence`, so they see the page as before plus the picker).

- [ ] **Step 9: A gallery page case that has no sentence style**

`R/gallery.ts` `POSTER_PAGE_CASES` and the script's copy become `['full_final', 'phrase_fallback', 'standard']`: `recapCase('standard')` has no `sentence` slide, so under v8 its poster's styles are `['year_map']`, the page with no sentence style. `R/shootRecapGallery.test.ts` already compares the two lists; update its `--poster-page` error message expectation to the new list.

- [ ] **Step 10: Run everything**

```bash
cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2/frontend
npx tsc --noEmit
npm run lint
npx vitest run
npm run build
cd ..
uv run pytest -q -p no:cacheprovider
uv run ruff check backend
uv run mypy backend
```

Expected: all pass.

- [ ] **Step 11: Commit**

```bash
cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2
git add frontend/src/features/memories/recap frontend/src/features/memories/memoriesLog.ts frontend/src/utils/clientLog.ts \
  frontend/scripts/shoot-recap-gallery.mjs backend/api/client_log.py backend/tests/test_client_log_api.py \
  backend/tests/fixtures/memories_log_codes.json frontend/src/i18n/locales frontend/src/i18n/recap.test.ts
git status --short
uv run git commit -F - <<'EOF'
feat(memories): let the fan choose the member poster's style

A style picker above the poster's controls offers the styles the
recap can draw, in a fixed order, and is not shown for one. Each
style shows only its own controls; the title page takes its photo
from the sentence poster's choice. The page remembers the style per
member and year for the session, saves the style shown at 1080 x
1350 and says the image holds her photo only when it does.
EOF
```

`git status --short` must print nothing after the commit.

---

### Task 5: Docs and the changelog

**Files:**
- Modify: `docs/superpowers/specs/2026-12-18-recap-posters-personal-design.md` (§3: an "As built (R6 Plan B)" paragraph)
- Modify: `docs/superpowers/specs/2026-12-17-recap-2-design.md` (line ≈ 32 table row "Share"; §8.4 lines ≈ 280–286; §10 line ≈ 376)
- Modify: `docs/superpowers/specs/2026-11-10-memories-design.md` (line ≈ 206)
- Modify: `docs/design/DESIGN_SYSTEM.md` (the "Poster (R4)" section, ≈ lines 1283–1330)
- Modify: `CHANGELOG.md` (`[Unreleased]`)

- [ ] **Step 1: The posters spec, as built**

At the end of §3 of the posters spec add:

```markdown
**As built (R6 Plan B).** The backend serves `poster.styles` (`recap_slides.poster_styles`, the
fixed order, a style left out when its floor is not met), `facts` (at most three, each above its
floor), `phrase` (her most-said phrase when it fits 26 columns) and `counts` (messages, photos);
the payload is v8. The month photos are the cover's film strip, not a new field. The Year map pins at most three days, date and label only;
a letter pin's label keeps its count, the app's own phrase about the fan's letter. The page draws
each style as its own 448 × 560 view (`poster/styles/`), shares the foot (`PosterFoot`), offers
the styles in `StylePicker`, shows each style its own controls (`posterStyles.styleControls`) and
remembers the style per member and year for the session. Soft focus (`poster/softFocus.ts`) blurs
by 0.8 % of the export width; a photo that cannot be softened is drawn as it is. The Share version
and the 32 px frost are gone.
```

- [ ] **Step 2: Recap 2.0 spec and the Memories rule**

- Line ≈ 32 (the "Share" row): replace its text by "Year poster: four styles (see the posters spec §3); no share preset".
- §8.4 (≈ 280–286): delete the Share version bullet and the `frostImage` sentence; replace the "As built (R4)" sentence that names blur / the frost with: "Soft focus replaced the blur in R6 (posters spec §3.6): a look, not a privacy measure. The Share version was removed."
- §10 (≈ 376): `share/sharePhotos.ts` → `poster/softFocus.ts`.
- Memories spec line ≈ 206 ("No raw member photos or avatars…"): append "The year poster's photo styles are the fan's own keepsake, saved with a line that says the image holds her original photo; the Year map style holds none."

Check each by `grep -n "Share version\|frostImage\|sharePhotos\|useFrosted" docs/superpowers/specs/2026-12-17-recap-2-design.md docs/design/DESIGN_SYSTEM.md`: nothing current may name them (a dated history line may).

- [ ] **Step 3: DESIGN_SYSTEM.md**

In "Poster (R4)": rename the heading "Poster (R4, R6)"; in the controls list (≈ 1322) replace "Switch for Blur, … Share version Buttons" by "a `Pill` group for the style (`StylePicker`), Switches for Soft focus and Show my nickname"; add one paragraph: "Each style root is 448 × 560 with `[forced-color-adjust:none]` (the poster is artwork); every style ends in `PosterFoot`. Type comes from the stage ladder only (`text-stage-11 … -46`); geometry lives in `poster/styles/styleGeometry.ts` and is checked by the shooter (`--poster-style`)."

- [ ] **Step 4: CHANGELOG**

Under `[Unreleased]` → `### Added`, replace the sentence "with her photo blurred or your nickname hidden if you like" in the year-poster entry by "with your nickname hidden if you like", and add:

```markdown
- **Four ways to keep her year.** The year poster now comes as a single line of hers, a title page, a map of the year or twelve months of photos; pick the one you like, and soften her photos if you wish.
```

(Read `docs/DOC_FORMATS.md` first; the entry must keep its rules: bold lead-in, ≤ 3 sentences, no code names.)

- [ ] **Step 5: Commit**

```bash
cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2
git add docs/superpowers/specs/2026-12-18-recap-posters-personal-design.md docs/superpowers/specs/2026-12-17-recap-2-design.md \
  docs/superpowers/specs/2026-11-10-memories-design.md docs/design/DESIGN_SYSTEM.md CHANGELOG.md
uv run git commit -F - <<'EOF'
docs(memories): describe the poster styles and soft focus as built

The posters spec records what R6 built; the Recap 2.0 spec, the
design system and the Memories rule drop the Share version and the
frost and name Soft focus and the style picker. The changelog lists
the four styles.
EOF
```

---

### Task 6: Controller verification (not for a subagent)

Run by the controller after Tasks 1–5 are merged into the branch. Every step records its outcome in `.superpowers/sdd/r6-state.md` (append a dated "Plan B verification" block).

- [ ] **Step 1: The suites**

```bash
cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2
uv run pytest -q -p no:cacheprovider
uv run ruff check backend && uv run ruff format --check backend && uv run mypy backend
cd frontend && npx tsc --noEmit && npm run lint && npx vitest run && npm run build && cd ..
```

- [ ] **Step 2: Gallery shots, three languages**

With the dev server up: `--poster-style title_page|year_map|twelve_months` and `--poster full|paper` in zh-TW, ja and en; `--poster-page full_final` and the year-map-only case; once with `--forced-colors` and once with `--reduced-motion`. Look at every shot: no block in the foot, CJK lines unbroken, the en facts at 11 px where they must be, year map labels inside their columns, blank months empty, paper months labelled.

- [ ] **Step 3: The Windows build on real data**

Build the Windows test package as the R5 rounds did (`C:\D\saka-verify`), launch it with the owner's Windows login (never log in on WSL). On a full-tier member and a standard-tier member of the current year, and one past year: open the poster; check the styles offered against the data (a member with < 6 photo months has no Twelve months; < 2 facts no Title page); switch styles; close and reopen (the style is remembered; restart the app: it is not); Soft focus on each photo style and Save with real input events (a real click and a real Enter); open each saved PNG and check 1080 × 1350 and the softness; Year map: no original-photo line. High Contrast on: the poster keeps its colours, the controls follow the theme. The minimum window size: the controls column scrolls, nothing overlaps.

- [ ] **Step 4: Logs**

In the live log of that run, check one `recap.poster_styles` line per built member recap (booleans and `facts`, no text), `recap_poster` `open` / `style` / `save` lines with `style`, `soft` and no `blur`, and no `soft_failed` on a normal run.

- [ ] **Step 5: Report**

Report to the owner (zh-TW, short): what each style looks like (shots attached), any data-dependent surprises (a member whose facts fell below the floors), and the open questions of `.superpowers/sdd/r6-plan-b-notes.md` still standing.

---

## Strings

Every key Plan B adds, changes or removes, under `recap.poster` (English: the bare key holds the singular and `<key>_other` the plural, as every counted key in `en.json` does; add each new counted key to `COUNTED_KEYS` in `recap.test.ts`. The other locales take one form, under the bare key). `count` and `minutes` are formatted (`{{count, number}}`, `{{minutes, number}}`).

| Key | en | ja | zh-TW | zh-CN | yue |
|---|---|---|---|---|---|
| `taglineTogether` | 一緒に歩いた一年 | 一緒に歩いた一年 | 一緒に歩いた一年 | 一緒に歩いた一年 | 一緒に歩いた一年 |
| `styleLabel` | Style | スタイル | 樣式 | 样式 | 款式 |
| `style.sentence` | Sentence | ひとこと | 一句話 | 一句话 | 一句說話 |
| `style.titlePage` | Title page | 扉ページ | 扉頁 | 扉页 | 扉頁 |
| `style.yearMap` | Year map | 一年の地図 | 一年的地圖 | 一年的地图 | 一年嘅地圖 |
| `style.twelveMonths` | Twelve months | 十二か月 | 十二個月 | 十二个月 | 十二個月 |
| `titleEyebrow` | {{group}} · MEMORIES | {{group}} ・ MEMORIES | {{group}} ・ MEMORIES | {{group}} ・ MEMORIES | {{group}} ・ MEMORIES |
| `fact.nickname` | key: Called you by name {{count, number}} time · _other: Called you by name {{count, number}} times | 名前を呼んでくれた {{count, number}}回 | 叫了你的名字 {{count, number}} 次 | 叫了你的名字 {{count, number}} 次 | 叫咗你個名 {{count, number}} 次 |
| `fact.voice` | key: Called {{count, number}} time, {{minutes, number}} minutes in all · _other: Called {{count, number}} times, {{minutes, number}} minutes in all | 電話 {{count, number}}回、あわせて{{minutes, number}}分 | 打來 {{count, number}} 通，共 {{minutes, number}} 分鐘 | 打来 {{count, number}} 通，共 {{minutes, number}} 分钟 | 打嚟 {{count, number}} 次，一共 {{minutes, number}} 分鐘 |
| `fact.oyasumi` | key: Said good night on {{count, number}} night · _other: Said good night on {{count, number}} nights | おやすみが届いた夜 {{count, number}}晩 | {{count, number}} 個晚上說了晚安 | {{count, number}} 个晚上说了晚安 | {{count, number}} 晚同你講咗早唞 |
| `fact.letters` | key: You wrote {{count, number}} letter · _other: You wrote {{count, number}} letters | あなたが書いた手紙 {{count, number}}通 | 你寫了 {{count, number}} 封信 | 你写了 {{count, number}} 封信 | 你寫咗 {{count, number}} 封信 |
| `fact.stars` | key: You kept {{count, number}} as a favorite · _other: You kept {{count, number}} as favorites | お気に入り {{count, number}}件 | 你收藏了 {{count, number}} 則 | 你收藏了 {{count, number}} 条 | 你收藏咗 {{count, number}} 則 |
| `fact.photos` | key: Sent {{count, number}} photo · _other: Sent {{count, number}} photos | 届いた写真 {{count, number}}枚 | 傳來 {{count, number}} 張照片 | 发来 {{count, number}} 张照片 | 傳嚟 {{count, number}} 張相 |
| `fact.messages` | key: Sent {{count, number}} message · _other: Sent {{count, number}} messages | 届いたメッセージ {{count, number}}通 | 傳來 {{count, number}} 則訊息 | 发来 {{count, number}} 条消息 | 傳嚟 {{count, number}} 則訊息 |
| `saveFailedPhotoFixed` | A photo can't be used right now. Please try another style | 写真がいま使えないようです。ほかのスタイルを試してみてください | 有照片現在用不了，換一個樣式試試看 | 有照片现在用不了，换一个样式试试看 | 有相而家用唔到，換個樣式試下 |
| `mapMessages` | key: {{count, number}} message · _other: {{count, number}} messages | メッセージ {{count, number}}通 | {{count, number}} 則訊息 | {{count, number}} 条消息 | {{count, number}} 則訊息 |
| `mapPhotos` | key: {{count, number}} photo · _other: {{count, number}} photos | 写真 {{count, number}}枚 | {{count, number}} 張照片 | {{count, number}} 张照片 | {{count, number}} 張相 |
| `soft` | Soft focus | ソフトフォーカス | 柔焦 | 柔焦 | 柔焦 |
| `preparingSoft` | Softening the photo… | 写真をやわらかくしています… | 正在柔化照片… | 正在柔化照片… | 柔化緊張相… |
| `softUnavailable` | This photo cannot be softened; it is shown as it is | この写真はやわらかくできないため、そのまま表示しています | 這張照片無法柔焦，以原圖顯示 | 这张照片无法柔焦，以原图显示 | 呢張相柔化唔到，照原樣顯示 |
| `blur` | removed | removed | removed | removed | removed |
| `shareVersion` | removed | removed | removed | removed | removed |
| `shareVersionHint` | removed | removed | removed | removed | removed |
| `shareVersionHintBlurOnly` | removed | removed | removed | removed | removed |
| `preparingBlur` | removed | removed | removed | removed | removed |
| `blurUnavailable` | removed | removed | removed | removed | removed |

Kept as they are: `tagline` (drawn for the 坂 groups only, `walksTheSlope`; `taglineTogether` otherwise), `originalNotice` (shown for every style that draws a photo), `save`, `counter*`, `footYear`, `withNickname`.

The Japanese has no 彼女, no ranking word and no exclamation; the year map footnote joins its parts with `recap.yearMap.pin.join` (「・」 / " · ").
