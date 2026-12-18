# Recap 2.0 — R4: the year poster, the fan's choice and the pickers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When the story ends, the fan reaches a poster page. The page shows one photo and one sentence of hers on a 4:5 poster in two layouts, full-bleed and paper. The fan can swap the photo or the sentence, pick any photo or sentence of her year, blur the photo, hide the nickname and save a 1080 × 1350 PNG. A swap or a pick is stored per member and year. The closing `sentence` slide shows it from the next build on. The dead share-GIF path is removed.

**Architecture:** The payload stays the only source of truth: v7, with additive fields. The choice is a row in `app_state.db`. A new rule module, `recap_choice.py`, resolves that row against the year and applies it as the last step of `build_slides`: the story is built exactly as without a choice, then the sentence slide's sentence and photo are replaced. The frontend never keeps its own copy of the choice. Each press sends a `PUT` and then refetches, and the page holds an override only between the press and the answer. Layout runs in the frontend: `fitPoster.ts` is a pure function of the photo geometry, the text's columns and an injected measurer. `PosterView` draws the poster unscaled at 448 × 560. The page scales a wrapper around one copy and renders a second, unscaled copy off-screen for the export.

**Tech Stack:** Backend: Python 3.11, FastAPI, SQLite (`app_state.db`, migration step 3), structlog, pytest + time-machine. Frontend: React 18 + TypeScript, Vite, Tailwind with design tokens (`frontend/src/design/`), i18next (five locales), vitest + Testing Library + msw, html-to-image (already used by `posterImage.ts`), Playwright's headless Chromium for the gallery shots.

**Sources:**
- Decisions for this wave: `.superpowers/sdd/r4-decisions.md` (§0–§9). They are binding, and where they differ from the spec the spec is rewritten in the task named below.
- Spec: `docs/superpowers/specs/2026-12-17-recap-2-design.md`: §5.3 (candidates), §6.3 / §6.5 (photo score, face store and worker), §7.11 (`sentence`), §8.1–§8.4 (poster, pickers, share version), §9 (payload, routes), §10 (rule modules, cache), §12 (logging, i18n, design system), §13 (verification).
- Model plan for format and conventions: `docs/superpowers/plans/2026-12-17-recap-2-r3b-faces-frontend.md`.
- Prototype for look and geometry only (never copied as code): `.superpowers/recap2-prototype/build_preview2.py` (`POSTER_JS`: `fitFull`, `crop`, `face`, `ov`; CSS `.poster`, `.pfoot`).

**Path shorthands:** `R/` = `frontend/src/features/memories/recap/`, `D/` = `frontend/src/design/`, `M/` = `backend/services/memories/`, `T/` = `backend/tests/`.

## Global Constraints

Standing rules (decisions §9, verbatim):

- "`uv` only; commit with `uv run git commit`; stage by name; never `git stash`; no push."
- "Commit format per `docs/DOC_FORMATS.md` (first line ≤ 72, body wrapped at 72)."
- "No new dependency (Python or npm). No AI: every statement comes from a deterministic rule."
- "No real member data, message text or nickname in the repository; logs carry codes, counts and ids."
- "Design system: tokens and primitives only; the guard stays green without new allow-list entries; group accent only for identity, state and the primary action; ★ keeps `text-semantic-star`."
- "User strings in five locales; file I/O `utf-8`; no `print`, no `time.sleep`; docs match the code."
- "Backend suite always run whole, without a path argument; frontend: `tsc`, lint, the whole vitest suite, build. Coverage of the recap and faces modules stays at 100 %."
- "WSL: never scan from `/` or under `/mnt/<drive>` (find, grep -r, rg, fd, du, ls -R, tree, `**`); search inside the worktree only, `-xdev` on `find`, `timeout` on long scans."

Spec values that bind this wave:

- **Poster grid** (decisions §3, spec §8.2): `W = 448`, `H = 560`, margin `M = 26`, footer zone from `FOOT = 430`, paper photo height `PAPER_PHOTO_H = 388`, text padding `PAD = 8`, crop gap `GAP = 12`. Vertical sizes `30, 28, 26, 24, 22, 20, 18, 16`; horizontal sizes `19, 17, 15`; `MAX_TEXT_SHARE = 0.44`. Face growth: 0.14 each side, 0.32 above, 0.12 below. Face targets `ty`: 0.40 (vertical), 0.33 (horizontal), 0.25 without a face. Paper: sizes 24 down to 13, block ≤ `PAPER_PHOTO_H` tall and ≤ 168 wide, 22 px between photo and text.
- **Export:** 1080 × 1350 PNG (`renderToCanvas(node, { width: 1080 })` on the 448 × 560 node). File name `SakaDesk {year} {member name}.png`.
- **Payload:** `PAYLOAD_VERSION` stays 7. Additive: `poster.chosen = {sentence: bool, photo: bool}`. `sentence.data.chosen_by_fan` already exists and becomes `chosen.sentence or chosen.photo`. `RULES_VERSION` is 28 at the start of R4 (after the fix round). Task 2 raises it to 29 and Task 7 to 30, each re-pinned by the ratchet.
- **Routes:** `PUT` / `DELETE /api/memories/{service}/recap/{year}/choice?member=`. `GET …/recap/{year}/photos?member=&offset=` (page 48). `GET …/recap/{year}/sentences?member=&q=&offset=` (page 50). There is no `/photo-face` route.
- **Store:** `memories_recap_choice` in `app_state.db`, migration step 3, `WITHOUT ROWID`, primary key `(service, person_key, year)`.
- **Logs:** backend `recap.choice_applied`, `recap.choice_stale`, `recap.choice_unreadable`, `memories_user_store op=choice_set|choice_clear`, and `memories.api.reject reason=bad_body` for the choice routes. Frontend `recap_poster` with the phases of decisions §5. Never a text, a name, a nickname, a person key, a path, a file name or the filter string.

Working rules for every task:

- **Fix-round names.** A fix round lands before R4 and changes `recap.py`, `recap_inputs.py`, `recap_photos.py`, the `faces/*` modules, `RecapPlayer.tsx`, `RecapEntry.tsx`, `slideRegistry.ts`, `slides/CoverVideo.tsx`, a new React-free constants module under `R/slides/kit/` (`STAGE_W`, `STAGE_H`, `SENTENCE_INSET`, `SENTENCE_PITCH`), and `D/tokens/recap.ts`. This plan names functions, never line numbers. The two names the fix round introduced are resolved (HEAD `3ee91d24`): the `RecapEntry` handler that leaves a member and returns focus to her row is `backToRow` (it sets `returnFocus.current = selected` and calls `openMember(null)`; there is no `backToList` function, only the i18n key `recap.poster.backToList`), and the React-free constants module is `R/slides/kit/stage.ts` (`STAGE_W = 1280`, `STAGE_H = 800`, `SENTENCE_INSET = 84`, `SENTENCE_PITCH = 1.9`). The poster does not import `stage.ts`: `fitPoster` has its own `POSTER` grid.
- **Design guard.** New and changed files have zero hits in `D/guard.test.ts` (no hex / `rgb()` / `hsl()` outside token files; no arbitrary `text-[…]`, `rounded-[…]`, `shadow-[…]`, `p-[…]`, `m-[…]`, `gap-[…]`; no named palette classes; no `z-40` / `z-50`). Arbitrary width, height and inset values (`w-[448px]`, `left-[26px]`) are allowed. An inline `style` may carry geometry and the `--ds-recap-poster-fit-size` variable, never a colour.
- **Logging codes** go to three places in one commit: the `as const` list in `frontend/src/features/memories/memoriesLog.ts`, `T/fixtures/memories_log_codes.json` (keyed `event.field`) and `emitted()` in `frontend/src/features/memories/memoriesLog.test.ts`. Then run `uv run pytest -q -p no:cacheprovider backend/tests/test_client_log_api.py` (a targeted check; the task's final backend run is still the whole suite).
- **Strings** go to the five locale files (`frontend/src/i18n/locales/{en,ja,zh-TW,zh-CN,yue}.json`) and to the key lists of `frontend/src/i18n/recap.test.ts` in the same commit. zh-TW is the reference. ja is natural and polite, zh-CN and yue are adapted rather than mirrored, en is plain. No exclamation marks anywhere.
- **Commands.** Backend from the worktree root: `uv run pytest -q -p no:cacheprovider` (whole suite), `uv run ruff check backend`, `uv run ruff format --check backend`, `uv run mypy backend`. Frontend from `frontend/`: `npx vitest run <paths>` while working, then `npx tsc --noEmit`, `npm run lint`, `npx vitest run`, `npm run build`. Return to the worktree root afterwards. Commit from the root with `uv run git commit` and stage files by name. The trailer is `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- **Contract fixture.** `test_contract_fixture_for_the_frontend` rewrites `R/__fixtures__/contract/recap_v7.json` and fails once with "recap v7 contract fixture regenerated: review the diff and commit it". Run it again and it passes. Review the diff and commit the JSON with the task.
- **Invented data only.** Tests and fixtures use the existing invented names (`空野 ひかり`, `月丘 みのり`, nickname `ゆき`) and invented message text.
- **Zero drift.** The spec, `DESIGN_SYSTEM.md`, module docstrings and code comments change in the commit that changes what they describe.

## Decisions taken for this wave

Each item restates `.superpowers/sdd/r4-decisions.md`. It names the spec section it implements, or the one it departs from and rewrites.

1. **The poster is a page after the story, not a slide** (decisions §1; implements spec §8, **departs from §7.11 bullet 3**). When the player ends and `poster` is not null, `RecapEntry` shows `PosterPage`. Without a poster the end returns to the list, as today. The cover gains a quiet text button, "Poster", shown only with a poster. The sentence slide stays passive: no chips, nothing focusable. Spec §7.11 bullet 3 is rewritten in Task 2: the chips live on the poster page, and a choice made there is what the slide shows from the next build on.
2. **The payload is the only source of the choice** (decisions §2; implements spec §8.3). Each press sends a `PUT` and then refetches. The page keeps an override only between a press and its answer. The latest press wins, and presses within 400 ms send one request.
3. **The choice is applied late** (decisions §2; implements spec §8.3 "used by the sentence slide and the poster"). `build_slides` builds the story without the choice. Its last step, `recap_choice.apply`, replaces the sentence slide's `sentence`, `photo` and `mode`, sets `chosen_by_fan` and fills `poster.chosen`. `poster.sentences` / `poster.photos` keep the app's order. A chosen sentence is always in `sentence` mode: a phrase cannot be chosen, so `phrase_count` is dropped.
4. **Storage** (decisions §2; implements spec §8.3). The row is `memories_recap_choice (service, person_key, year, photo_path, photo_message_id, sentence_path, sentence_message_id, sentence_text, set_at)`. `person_key` is `people.person_key(summary)`. The photo and the sentence are independent. Both null deletes the row. The helpers live in `user_store.py` and log ids and outcomes only. The person key is never logged, because it holds room folder names.
5. **Resolving** (decisions §2; implements spec §8.3). The photo must be a picture message of hers inside the period. The sentence's message must be hers and inside the period, and the stored text must equal a sentence that today's splitter makes from it. A part that does not resolve is ignored for this build and logged `recap.choice_stale part=photo|sentence`. Its row is kept.
6. **Faces for a chosen photo outside the pool** (decisions §2; implements spec §8.3 "asks the face worker"). Its job is appended to the request's face jobs, at the same priority and inside the same wait. Its row is read separately from the pool's and is faced with the pool's identity, so the pool's identity, `missing` and counts do not change.
7. **No `/photo-face` route** (decisions §2; **departs from spec §9**, rewritten in Task 2). A picked photo gets its face through the refetch. The page shows "Preparing this photo…" until the payload carries it as final (amendment 9: a recap that is still `partial` for that photo is retried).
8. **Cache** (decisions §2; implements spec §10, "a later wave adds the fan's choice row"). A short digest of the row (`-` when there is none) is read once per request, before the cache read, and folded into `_data_hash`. An unreadable store makes the request uncacheable and builds without a choice.
9. **`recap_choice.py` is a rule module** (decisions §2). It is added to `RULE_MODULES`, and the docs say "thirteen".
10. **Layout in the frontend** (decisions §3; implements spec §8.2). `fitPoster` / `fitPaper` are pure and never touch the DOM. Font sizes are token data (`recap.poster`). The chosen size reaches the text through one variable and one utility, `text-recap-poster-fit`. The stage ladder gains no steps.
11. **Rows for horizontal text** (decisions §3). They are packed from the vertical columns' segments, and a segment wider than the box wraps alone. There is no phrase library and no `word-break: auto-phrase`. Because the rows depend on the size, `fitPoster` takes `rowsAt(size)`, a function, instead of one fixed row list (a refinement of decisions §3's "the horizontal rows").
12. **`overlap`** is the intersection area in poster px² (decisions §3). The least-overlap fallback compares placements of one photo, so the unit does not matter there.
13. **Blur** (decisions §4; implements spec §8.4). The photo is replaced by `frostImage`'s canvas as a data URL in the same `<img>` box. The placement is not recomputed, and the original image is never in the export node while blur is on.
14. **Pickers are last** (decisions §6). They are Tasks 7 and 8, and they are the first to slip. "Pick…" is only rendered once Task 8 lands.
15. **Removal** (decisions §7; implements spec §8.4 "Removed"). Task 3 removes `share_gif.py`, its route and tests, the `recap_share` log event and the export kinds other than `png` (no caller outside the recap uses them). Pillow stays.
16. **Export kinds** (decisions §5). `ExportKind` becomes `"png"` on both sides. A `kind=gif` export request becomes a 422 from FastAPI's `Literal` validation, not a 400.

## Controller amendments (2026-12-18, after reviewing the draft)

These override the task text below wherever the two differ.

1. **One tagline, in Japanese, in every locale.** The approved preview carries 「同じ坂道を歩いた一年」 on a
   zh-TW screen: the line is part of the artwork, like the word "SakaDesk", and the poster's sentence is
   Japanese whatever the interface language is. `recap.poster.tagline` holds that same line in all five
   locale files (it stays a key, so a locale can take its own line later). This replaces the zh-TW and en
   wordings of decisions §4 and settles open point 7. " ・ with {nickname}" stays translated.
2. **Open points 2–6, 8 and 9: accepted as recommended** (`overlap` as an area; `rowsAt(size)`; 422 for
   a non-PNG export kind; the picker build reads the pool's sizes as a recap build does; a pending press
   is sent when the page unmounts; the `style` log field goes only if nothing else sends it; the picker
   tabs follow `MediaGalleryModal`'s tab pattern).
3. **Open point 1 (real names in two test files):** Task 3 replaces them as planned. The repo-wide check
   is the controller's (Task 9); implementers do not need to know any real name.
4. **Windows and real data are the controller's.** No implementer builds, installs or runs the Windows
   app or reads real data. In Task 9 the logs are read from the verify copy's data folder
   (`C:\D\saka-verify\appdata\logs`), never from the live `AppData\Local\SakaDesk`.
5. **Every task that draws UI ends by looking at it:** run the gallery shots the task names and open
   the PNGs (as the R2 and R3b tasks did); say in the report what is on them.
6. **The reviewer's eleven inherited points** (`.superpowers/sdd/r3-wave-review-frontend.md`, "What R4
   inherits") are answered as follows — the list under "Self-review" restates the decisions instead:
   (1) a two-dimensional `coversFace`, built beside `textSide.ts` → Task 4; (2) the served box is the
   clipped one, and since the fix round the backend scores that same box → `fitPoster` reads the served
   box only; (3) `is_her` gets its first reader in the picker's photo order → Task 7; (4) no chips on
   the slide → Decision 1; (5) a picked photo is shown only when the payload carries its face → Tasks 6
   and 8; (6) `Sentence.test.tsx` keeps "nothing focusable" → Task 6 must not touch that assertion;
   (7) a choice names the message, never a position → Tasks 1 and 2; (8) the poster page has no
   progress bar, so the chrome span does not apply; (9) the wait is the design system's `StatusBlock`
   from 200 ms → Tasks 6 and 8; (10) log codes in three places → working rules; (11) the constants
   module exists after the fix round → `R/slides/kit/stage.ts`.
7. **Look-ups are resolved before Task 1 is dispatched:** done on 2026-12-18 against HEAD `3ee91d24`:
   the leave handler is `backToRow` and the constants module is `R/slides/kit/stage.ts`; the plan's code
   was checked against that commit (see "Verification against the code" at the end).
8. **Open point 10 is settled: Task 6 builds its own surface for looking.** The design page gains
   `?view=design&posterPage=<case>` (the real `PosterPage` on a fixture case, no backend) and the shot
   script gains `--poster-page <case>`, `--forced-colors` and `--keys <list>`. Task 6's text carries the
   details (its "Gallery page" bullet and Step 4); no page shot stays pending.
9. **A picked photo whose face is still being analysed (after Task 2's review).** The backend now says
   `faces: "partial"` (and does not cache the recap) while a chosen photo outside the pool has no stored
   face row and the wait did not settle. The page therefore keeps "Preparing this photo…" while the
   refetched payload carries the awaited photo with `face: null` **and** `faces === 'partial'`, and
   refetches again after `AWAIT_RETRY_MS = 1500`, at most `AWAIT_RETRIES = 4` times; after the last one
   it shows the photo as it is. A payload whose `faces` is `ready` or `unavailable` is final: the photo
   shows at once, with or without a face. Tasks 6 and 8 carry the details.
10. **The picker offers only sentences the poster can set (after Task 4's review).** `yt.candidates`
    has no length bound; only the app's own poster pick has one (`10 <= len(sig) <= 64`). Task 7 names
    that upper bound once (`POSTER_SIG_MAX = 64` in `recap_text.py`, used by the app's pick and by
    `recap_choice.picker_sentences`) and the picker drops every line whose `sig` is longer. There is no
    lower bound for the picker. The choice route keeps its own 1–400 bound: it guards the API, and a
    longer sentence stored by hand still draws (horizontal rows; the paper layout clamps its photo box).
11. **What Task 5's review changed for the page (governs Task 6 where its text differs).**
    `PosterView` takes `frosted: string | null` and never frosts by itself; `useFrosted(src, on)`
    returns `{ url, status: 'off' | 'pending' | 'ready' | 'failed' }`; both fits come from
    `posterFits({ photo, text, nickname, showNickname }, measure)` (`R/poster/posterFits.ts`), which is
    the only place that cuts a text into columns and rows, and `PaperFit` carries its `lines`; the
    rows' box ends at `FOOT − PAD − GAP`; the shot run fails when the foot's top is above `POSTER.FOOT`.
    Task 6's section carries the consequences (its "Amendment 11" block).
12. **What Task 6's review changed for the picker (governs Task 8 where its text differs).** The
    page's choice machine lives in `R/poster/usePosterChoice.ts`; its `pickPhoto` / `pickSentence`
    are the picker's entry points. The page is two columns from `md` (the app's minimum window is
    960 px wide). `PosterView` ignores forced colours. Task 8's section carries the consequences
    (its "Amendment 12" block).

## File structure

| File | Task | Responsibility |
|---|---|---|
| `backend/services/app_state.py` (modify) | 1 | Migration step 3 `memories_recap_choice`; version table row 3; `_REQUIRED_SCHEMA` |
| `M/user_store.py` (modify) | 1 | `RecapChoice`; `recap_choice` / `set_recap_choice` / `clear_recap_choice` and their `a*` wrappers; docstring lists the table |
| `T/test_app_state_migrations.py` (modify) | 1 | Version 3, the new table, `steps == 3` |
| `T/test_memories_user_store.py` (modify) | 1 | Choice round trip, independence, delete on both-null, log fields |
| `M/recap_choice.py` (create) | 2, 7 | Rule module: `token`, `photo_item`, `sentence_line`, `resolve`, `apply`; Task 7: `picker_photos`, `picker_sentences`, `filter_sentences` |
| `M/recap_slides_base.py` (modify) | 2, 7 | `SlideInputs.chosen_photo`, `chosen_line`; Task 7: `extra_photos` |
| `M/recap_inputs.py` (modify) | 2, 7 | `attach_faces(extra=)`, `FaceData.extra`; `face_jobs_for(choice=)`; `build_inputs(choice=)`; Task 7: `build_inputs(more_photos=)` |
| `M/recap_slides.py` (modify) | 2 | `poster_block` adds `chosen`; `build_slides` ends with `recap_choice.apply` |
| `M/recap.py` (modify) | 2, 7 | Read the row, `_data_hash(choice_token)`, pass the choice down; RULES 29 / 30; "thirteen"; Task 7: `build_picker_lists` |
| `M/recap_text.py` (modify) | 7 | `YearText.starred_low`: ★ sentences scoring ≤ 0 |
| `backend/api/memories.py` (modify) | 2, 3, 7 | Choice `PUT` / `DELETE`; remove `share_gif` + `_assemble_share_gif`; picker `GET`s |
| `T/test_memories_recap_choice.py` (create) | 2, 7 | Resolve, apply, stale, faces of a chosen photo, cache digest, routes; Task 7: picker lists and routes |
| `T/test_memories_recap.py` (modify) | 2 | Contract case `full_chosen`; `poster.chosen` key; poster ⇒ sentence slide |
| `T/test_memories_recap_rules_version.py` (modify) | 2, 7 | `RULE_MODULES` + `recap_choice.py`; re-pin |
| `M/share_gif.py`, `T/test_memories_share_gif.py` (delete) | 3 | Dead share-GIF path |
| `M/exports.py`, `T/test_memories_export.py`, `T/test_memories_api.py` (modify) | 3 | `ExportKind = Literal["png"]`; tests trimmed; invented names |
| `backend/api/client_log.py`, `T/test_client_log_api.py` (modify) | 3, 6 | Drop `recap_share`; R4 `recap_poster` vocabulary |
| `T/fixtures/memories_log_codes.json` (modify) | 6 | `recap_poster.phase`, `.surface`, `.reason` |
| `D/tokens/recap.ts`, `D/cssVars.ts`, `frontend/tailwind.config.js`, `frontend/src/utils/classnames.ts`, `D/recapTokens.test.ts`, `docs/design/DESIGN_SYSTEM.md` (modify) | 4 | Poster tokens, the fit-size variable and utility, scrims, tracking, leading, radii |
| `R/poster/fitPoster.ts`, `R/poster/fitPoster.test.ts` (create) | 4 | `fitPoster`, `fitPaper`, `packRows`, `estimateMeasure`, the constants |
| `R/poster/PosterView.tsx`, `R/poster/PosterView.test.tsx` (create) | 5 | Draws both layouts at 448 × 560 |
| `R/poster/posterText.tsx` (create) | 5 | Her words on the poster: columns / rows, upright digits, nickname mark |
| `R/poster/useMeasure.ts`, `R/poster/useFrosted.ts` (create) | 5 | DOM measurer with estimate fallback; frosted data URL |
| `R/poster/posterSelect.ts`, `R/poster/posterSelect.test.ts` (create) | 6 | Shown photo / sentence, cycling, opening photo, counter |
| `R/safeMemberId.ts` (create) | 6 | `safeMemberId`, moved out of `RecapEntry.tsx` so `PosterPage` can share it without an import cycle |
| `R/recapCopy.ts` (modify) | 5 | Export the private `sentenceDate` for the poster footer |
| `R/__fixtures__/galleryVariants.ts`, `galleryVariants.test.ts`, `R/gallery.ts`, `R/gallery.test.ts`, `R/SlideGallery.tsx`, `D/DesignPage.tsx`, `frontend/scripts/shoot-recap-gallery.mjs`, `.d.mts`, `R/shootRecapGallery.test.ts` (modify) | 5 | Poster gallery (`?poster=<layout>`) and `--poster` shots |
| `R/poster/PosterPage.tsx`, `R/poster/PosterPage.test.tsx`, `R/poster/usePosterScale.ts` (create) | 6 | The page: preview, controls, choice client, save |
| `frontend/src/features/memories/api.ts` (modify) | 6, 8 | `putRecapChoice`, `deleteRecapChoice`; Task 8: `fetchRecapPhotos`, `fetchRecapSentences` |
| `R/api.ts`, `R/contract.test.ts` (modify) | 2, 7 | `RecapPoster.chosen`; Task 7: picker page types |
| `R/RecapEntry.tsx`, `R/RecapEntry.test.tsx`, `R/RecapPlayer.tsx`, `R/RecapPlayer.test.tsx`, `R/slides/common.tsx`, `R/slides/Cover.tsx`, `R/slides/Cover.test.tsx` (modify) | 6 | Poster view state, `onPoster` gate prop, cover shortcut |
| `R/posterImage.ts`, `R/posterImage.test.ts` (modify) | 3, 6 | `ExportKind = 'png'`; 1080 × 1350 comment; invented names |
| `R/share/sharePhotos.ts` (modify) | 3 | Stale "collage layer" comment |
| `frontend/src/features/memories/memoriesLog.ts`, `memoriesLog.test.ts`, `frontend/src/utils/clientLog.ts` (modify) | 6 | Poster phases, surfaces, reasons; `size` in the helper |
| `frontend/src/i18n/locales/*.json`, `frontend/src/i18n/recap.test.ts` (modify) | 5, 6, 8 | `recap.poster.*`, `recap.picker.*`, `recap.cover.poster` |
| `R/poster/PosterPicker.tsx`, `R/poster/PosterPicker.test.tsx` (create) | 8 | Two-tab picker dialog |
| `docs/superpowers/specs/2026-12-17-recap-2-design.md` (modify) | 2, 3, 6, 7 | §7.11 bullet 3, §8.3, §9 routes, §10 cache sentence and "thirteen", §8.4 as built |

---

### Task 1: The choice row (migration step 3 and `user_store`)

**Files:**
- Modify: `backend/services/app_state.py`, `M/user_store.py`, `T/test_app_state_migrations.py`, `T/test_memories_user_store.py`

**Interfaces:**
- Consumes (verified): `app_state._MIGRATIONS`, `SCHEMA_VERSION = len(_MIGRATIONS)`, `_REQUIRED_SCHEMA`, the step style of `_step2_memories_notify(c)` (one `c.execute("""CREATE TABLE IF NOT EXISTS … WITHOUT ROWID""")` per table); `user_store._db(op)`, `_utc_iso(now)`, `_from_iso(s)`, `_EVENT = "memories_user_store"`, the cover trio (`cover_overrides`, `set_cover_override`, `clear_cover_override`) and their `a*` wrappers.
- Produces:

```python
# backend/services/memories/user_store.py
@dataclass(frozen=True)
class RecapChoice:
    """The fan's poster choice for one person-year (``memories_recap_choice``)."""

    photo: tuple[str, int] | None  # (member_path, message_id)
    sentence: tuple[str, int, str] | None  # (member_path, message_id, text)
    set_at: datetime  # aware UTC


def recap_choice(service: str, person_key: str, year: int) -> RecapChoice | None: ...
def set_recap_choice(
    service: str,
    person_key: str,
    year: int,
    *,
    photo: tuple[str, int] | None,
    sentence: tuple[str, int, str] | None,
    now: datetime,
) -> None: ...  # replaces the row; both None deletes it
def clear_recap_choice(service: str, person_key: str, year: int) -> bool: ...
async def arecap_choice(service: str, person_key: str, year: int) -> RecapChoice | None: ...
async def aset_recap_choice(...same keywords...) -> None: ...
async def aclear_recap_choice(service: str, person_key: str, year: int) -> bool: ...
```

Logs: `memories_user_store op="choice_set" service=<id> year=<int> photo=<bool> sentence=<bool>`, and `op="choice_clear" service year outcome="cleared"|"not_found"`. `set_recap_choice` with both parts `None` logs `op="choice_clear"`, because that is what it does. A read logs nothing unless it fails: `_db("choice_read")` logs `outcome="error"`.

- [ ] **Step 1: Failing tests.**

In `T/test_app_state_migrations.py`:
- Add `"memories_recap_choice"` to `NEW_TABLES`.
- Replace each literal current version `2` (in `test_schema_version_matches_step_count`, `test_fresh_db_ends_at_current_version_with_all_tables`, `test_version0_db_keeps_rows_and_gains_tables` including `steps == 2`, `test_init_db_twice_is_a_noop`, `test_dropped_table_at_current_version_heals`, `test_half_applied_step_at_old_version_heals` and `test_concurrent_first_start`) with `3`. Keep the explicit number: it is the ratchet.
- Leave `missing == 3` in `test_dropped_table_at_current_version_heals` as it is. It counts the dropped capsule table and its two indexes.
- Add:

```python
def test_recap_choice_table_is_keyed_by_service_person_year(db):
    app_state.init_db()
    with closing(sqlite3.connect(db)) as c:
        cols = [r[1] for r in c.execute("PRAGMA table_info(memories_recap_choice)")]
        pk = [r[1] for r in sorted(c.execute("PRAGMA table_info(memories_recap_choice)"), key=lambda r: r[5]) if r[5]]
        sql = c.execute(
            "SELECT sql FROM sqlite_master WHERE name='memories_recap_choice'"
        ).fetchone()[0]
    assert cols == [
        "service", "person_key", "year", "photo_path", "photo_message_id",
        "sentence_path", "sentence_message_id", "sentence_text", "set_at",
    ]
    assert pk == ["service", "person_key", "year"]
    assert "WITHOUT ROWID" in sql
```

In `T/test_memories_user_store.py` (the module is imported as `us`: `from backend.services.memories import user_store as us`; the autouse `db` fixture, which returns the database path, `SVC`, `OTHER` and `NOW` are already there):

```python
PERSON = "34 空野 ひかり|58 空野 ひかり"
PHOTO = ("日向坂46/messages/34 空野 ひかり/58 空野 ひかり", 3503)
LINE = ("日向坂46/messages/34 空野 ひかり/58 空野 ひかり", 3001, "%%%と見た夕焼け、ずっと覚えてるね")


def test_recap_choice_round_trip_and_parts_are_independent():
    assert us.recap_choice(SVC, PERSON, 2026) is None
    us.set_recap_choice(SVC, PERSON, 2026, photo=PHOTO, sentence=None, now=NOW)
    got = us.recap_choice(SVC, PERSON, 2026)
    assert got == us.RecapChoice(photo=PHOTO, sentence=None, set_at=NOW)
    later = NOW + timedelta(minutes=5)
    us.set_recap_choice(SVC, PERSON, 2026, photo=None, sentence=LINE, now=later)
    assert us.recap_choice(SVC, PERSON, 2026) == us.RecapChoice(
        photo=None, sentence=LINE, set_at=later
    )  # the PUT replaces the whole row
    assert us.recap_choice(SVC, PERSON, 2025) is None
    assert us.recap_choice(OTHER, PERSON, 2026) is None


def test_recap_choice_both_null_deletes_and_clear_is_idempotent():
    us.set_recap_choice(SVC, PERSON, 2026, photo=PHOTO, sentence=LINE, now=NOW)
    us.set_recap_choice(SVC, PERSON, 2026, photo=None, sentence=None, now=NOW)
    assert us.recap_choice(SVC, PERSON, 2026) is None
    us.set_recap_choice(SVC, PERSON, 2026, photo=PHOTO, sentence=None, now=NOW)
    assert us.clear_recap_choice(SVC, PERSON, 2026) is True
    assert us.clear_recap_choice(SVC, PERSON, 2026) is False


def test_recap_choice_logs_ids_and_outcomes_only():
    with capture_logs() as logs:
        us.set_recap_choice(SVC, PERSON, 2026, photo=PHOTO, sentence=LINE, now=NOW)
        us.set_recap_choice(SVC, PERSON, 2026, photo=None, sentence=None, now=NOW)
        us.clear_recap_choice(SVC, PERSON, 2026)
    events = [e for e in logs if e.get("event") == "memories_user_store"]
    assert [(e["op"], e.get("outcome")) for e in events] == [
        ("choice_set", None), ("choice_clear", "cleared"), ("choice_clear", "not_found"),
    ]
    assert events[0]["photo"] is True and events[0]["sentence"] is True
    text = repr(events)
    for secret in (PERSON, PHOTO[0], LINE[2], "空野"):
        assert secret not in text


@pytest.mark.asyncio
async def test_recap_choice_async_wrappers():
    await us.aset_recap_choice(SVC, PERSON, 2026, photo=PHOTO, sentence=None, now=NOW)
    assert (await us.arecap_choice(SVC, PERSON, 2026)).photo == PHOTO
    assert await us.aclear_recap_choice(SVC, PERSON, 2026) is True
```

`timedelta`, `json`, `sqlite3`, `closing`, `pytest` and `capture_logs` are already imported. `test_sqlite_error_is_logged_and_reraised` is a single case (an `IntegrityError` from `add_note`), not a table, so leave it and add one more test for the read path:

```python
def test_recap_choice_read_error_is_logged_and_reraised(db):
    with closing(sqlite3.connect(db)) as c, c:
        c.execute("DROP TABLE memories_recap_choice")
    with capture_logs() as logs, pytest.raises(sqlite3.OperationalError):
        us.recap_choice(SVC, PERSON, 2026)
    [e] = [e for e in logs if e.get("outcome") == "error"]
    assert e["event"] == "memories_user_store"
    assert e["op"] == "choice_read" and e["error_type"] == "OperationalError"
    assert PERSON not in json.dumps(e, ensure_ascii=False, default=str)
```

(`app_state.connect()` does not heal a dropped table; only `init_db()` does, so the read raises.)

- [ ] **Step 2: Run, expect failures.** `uv run pytest -q -p no:cacheprovider backend/tests/test_app_state_migrations.py backend/tests/test_memories_user_store.py`. Expect the migration tests to fail on `3 != 2` and the store tests to fail with `AttributeError: … has no attribute 'recap_choice'`.

- [ ] **Step 3: Migration step 3.** In `app_state.py`:
  - Add the version-table row `3       Memories recap poster choice: ``memories_recap_choice``.` before the closing `=======` line of the docstring, and add "the recap poster choice" to the opening sentence's list.
  - Append the step and register it:

```python
def _step3_memories_recap_choice(c: sqlite3.Connection) -> None:
    """Version 3: the fan's recap poster choice (one row per person-year).

    The photo and the sentence are independent parts; a part is all-null when
    the fan kept the app's pick. ``person_key`` is ``people.person_key``.
    """
    c.execute(
        """
        CREATE TABLE IF NOT EXISTS memories_recap_choice (
          service TEXT NOT NULL, person_key TEXT NOT NULL, year INTEGER NOT NULL,
          photo_path TEXT NULL, photo_message_id INTEGER NULL,
          sentence_path TEXT NULL, sentence_message_id INTEGER NULL,
          sentence_text TEXT NULL,
          set_at TEXT NOT NULL,
          PRIMARY KEY (service, person_key, year)
        ) WITHOUT ROWID
        """
    )


_MIGRATIONS: tuple[Callable[[sqlite3.Connection], None], ...] = (
    _step1_memories_user_state,
    _step2_memories_notify,
    _step3_memories_recap_choice,
)
```

  - Add `"memories_recap_choice"` to `_REQUIRED_SCHEMA`.

- [ ] **Step 4: `user_store` helpers.** The module docstring's first sentence today reads "The only module that touches ``memories_capsule_notes``, ``memories_cover_overrides`` and ``memories_gacha_pulls`` (created by ``app_state`` migration step 1), plus the ``memories_gacha_salt`` pref." Rewrite it to "The only module that touches ``memories_capsule_notes``, ``memories_cover_overrides`` and ``memories_gacha_pulls`` (created by ``app_state`` migration step 1) and ``memories_recap_choice`` (step 3), plus the ``memories_gacha_salt`` pref." Add this section after the cover trio (`# ---…--- covers`) and before the `# ---…--- gacha` header:

```python
# ----------------------------------------------------------------- recap choice


@dataclass(frozen=True)
class RecapChoice:
    """The fan's poster choice for one person-year (``memories_recap_choice``).

    ``photo`` is ``(member_path, message_id)``; ``sentence`` is
    ``(member_path, message_id, text)``. A part is ``None`` when the fan kept
    the app's pick for it.
    """

    photo: tuple[str, int] | None
    sentence: tuple[str, int, str] | None
    set_at: datetime


def recap_choice(service: str, person_key: str, year: int) -> RecapChoice | None:
    """The stored choice of one person-year, or ``None``."""
    with _db("choice_read") as c:
        row = c.execute(
            "SELECT photo_path, photo_message_id, sentence_path, sentence_message_id, "
            "sentence_text, set_at FROM memories_recap_choice "
            "WHERE service=? AND person_key=? AND year=?",
            (service, person_key, year),
        ).fetchone()
    if row is None:
        return None
    p_path, p_mid, s_path, s_mid, s_text, set_at = row
    photo = (p_path, p_mid) if p_path is not None and p_mid is not None else None
    sentence = (
        (s_path, s_mid, s_text)
        if s_path is not None and s_mid is not None and s_text is not None
        else None
    )
    return RecapChoice(photo=photo, sentence=sentence, set_at=_from_iso(set_at))


def set_recap_choice(
    service: str,
    person_key: str,
    year: int,
    *,
    photo: tuple[str, int] | None,
    sentence: tuple[str, int, str] | None,
    now: datetime,
) -> None:
    """Replace the person-year's row; both parts ``None`` deletes it."""
    if photo is None and sentence is None:
        clear_recap_choice(service, person_key, year)
        return
    ts = _utc_iso(now)
    p_path, p_mid = photo if photo is not None else (None, None)
    s_path, s_mid, s_text = sentence if sentence is not None else (None, None, None)
    with _db("choice_set") as c:
        c.execute(
            "INSERT INTO memories_recap_choice(service, person_key, year, photo_path, "
            "photo_message_id, sentence_path, sentence_message_id, sentence_text, set_at) "
            "VALUES(?,?,?,?,?,?,?,?,?) "
            "ON CONFLICT(service, person_key, year) DO UPDATE SET "
            "photo_path=excluded.photo_path, photo_message_id=excluded.photo_message_id, "
            "sentence_path=excluded.sentence_path, "
            "sentence_message_id=excluded.sentence_message_id, "
            "sentence_text=excluded.sentence_text, set_at=excluded.set_at",
            (service, person_key, year, p_path, p_mid, s_path, s_mid, s_text, ts),
        )
    # The person key holds room folder names and the text is hers: never logged.
    logger.info(
        _EVENT,
        op="choice_set",
        service=service,
        year=year,
        photo=photo is not None,
        sentence=sentence is not None,
    )


def clear_recap_choice(service: str, person_key: str, year: int) -> bool:
    with _db("choice_clear") as c:
        cur = c.execute(
            "DELETE FROM memories_recap_choice WHERE service=? AND person_key=? AND year=?",
            (service, person_key, year),
        )
        cleared = cur.rowcount > 0
    logger.info(
        _EVENT,
        op="choice_clear",
        service=service,
        year=year,
        outcome="cleared" if cleared else "not_found",
    )
    return cleared
```

  Add the async wrappers after `aclear_cover_override`:

```python
async def arecap_choice(service: str, person_key: str, year: int) -> RecapChoice | None:
    return await asyncio.to_thread(recap_choice, service, person_key, year)


async def aset_recap_choice(
    service: str,
    person_key: str,
    year: int,
    *,
    photo: tuple[str, int] | None,
    sentence: tuple[str, int, str] | None,
    now: datetime,
) -> None:
    await asyncio.to_thread(
        lambda: set_recap_choice(
            service, person_key, year, photo=photo, sentence=sentence, now=now
        )
    )


async def aclear_recap_choice(service: str, person_key: str, year: int) -> bool:
    return await asyncio.to_thread(clear_recap_choice, service, person_key, year)
```

- [ ] **Step 5: Run.** Run the two files again, then the whole backend suite: `uv run pytest -q -p no:cacheprovider`. Expect all passed. `user_store.py` keeps 100 % coverage: every branch above has a test, including the both-null delete. Then run `uv run ruff check backend && uv run ruff format --check backend && uv run mypy backend`.

- [ ] **Step 6: Commit.**

```bash
cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2
git add backend/services/app_state.py backend/services/memories/user_store.py \
  backend/tests/test_app_state_migrations.py backend/tests/test_memories_user_store.py
uv run git commit -F - <<'EOF'
feat(memories): store the fan's recap poster choice

Migration step 3 adds memories_recap_choice to app_state.db: one row
per service, person and year, with an independent photo part and
sentence part. The user_store helpers replace or clear the row and
log ids and outcomes only, never the text or the person key.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
```

---

### Task 2: The choice in the recap (resolve, apply late, faces, cache, routes)

**Files:**
- Create: `M/recap_choice.py`, `T/test_memories_recap_choice.py`
- Modify: `M/recap_slides_base.py`, `M/recap_inputs.py`, `M/recap_slides.py`, `M/recap.py`, `backend/api/memories.py`, `T/test_memories_recap.py`, `T/test_memories_recap_rules_version.py`, `R/api.ts`, `R/contract.test.ts`, `R/__fixtures__/contract/recap_v7.json` (regenerated), spec §7.11 / §8.3 / §9 / §10

**Interfaces:**
- Consumes (verified): `user_store.RecapChoice` and `arecap_choice` (Task 1); `people.person_key(summary)`, `people.chat_path(sdir, room)`, `people.media_rel(media_file)`; `heart.normalise_newlines`, `heart.sentence_spans(text) -> list[tuple[str, list[Span]]]`, `heart.sig_key(s)`; `recap_text.Line(text, date, key, score, tags, sig, favorited)`; `recap_photos.Photo`; `recap_slides_base.SlideInputs`, `photo_json(inp, p)`, `line_json(inp, line)`, `Item = tuple[str, Fact]`; `recap_inputs._photo(item)`, `_sized(service_data_dir, p, f)`, `period_items`, `face_jobs(...)`, `face_jobs_for(...)`, `attach_faces(...)`, `_with_faces(...)`, `build_inputs(...)`; `recap._data_hash`, `_face_todo`, `_build_sync`, `build_member_recap`; API `_service_dir`, `_check_year`, `_person`, `_store_guard`, `_read_capped`, `_join_body`, `_bad_body`.
- Produces:

```python
# backend/services/memories/recap_choice.py
CHOICE_TEXT_MAX = 400

def token(choice: RecapChoice | None) -> str: ...            # "-" or 16 hex chars
def photo_item(choice: RecapChoice | None, items: Sequence[Item],
               paths: Mapping[str, str]) -> Item | None: ...
def sentence_line(choice: RecapChoice | None, items: Sequence[Item],
                  paths: Mapping[str, str], texts: Callable[[str, int], str]) -> Line | None: ...
def apply(inp: SlideInputs, slides: list[dict[str, Any]], poster: dict[str, Any] | None) -> None: ...

# recap_slides_base.SlideInputs (new fields, defaults keep every caller valid)
chosen_photo: Photo | None = None
chosen_line: Line | None = None

# recap_inputs
@dataclass(frozen=True)
class FaceData: ...; extra: tuple[Photo, ...] = ()
def attach_faces(service_data_dir, photos, videos, model, *, settled=False, rooms=(),
                 extra: Sequence[Photo] = ()) -> FaceData: ...
def face_jobs_for(service_data_dir, summary, tagged, year, now, *,
                  choice: RecapChoice | None = None) -> list[FaceJob]: ...
def build_inputs(*, ..., choice: RecapChoice | None = None) -> tuple[SlideInputs, InputStats]: ...

# recap
def _data_hash(service_data_dir, rooms, phase, now, faces_token, choice_token) -> str: ...
```

Payload additions (v7, additive):

```jsonc
"poster": { "sentences": [...], "photos": [...], "weekly": [...],
            "chosen": { "sentence": false, "photo": false } }
// sentence slide: "chosen_by_fan": chosen.sentence || chosen.photo
```

Routes:

```
PUT    /api/memories/{service}/recap/{year}/choice?member=<chat path>   → 204
  body {"photo": {"member_path": str, "message_id": int} | null,
        "sentence": {"member_path": str, "message_id": int, "text": str} | null}
  400 bad_body: not JSON, other keys, wrong types, text not 1–400 chars,
                a member_path that is not one of her own rooms, body > 4096 bytes
  400 year out of range, 404 unknown member, 503 store_unavailable
DELETE /api/memories/{service}/recap/{year}/choice?member=<chat path>   → 204 (idempotent)
```

- [ ] **Step 1: Failing tests (rule module and build).** Create `T/test_memories_recap_choice.py`. It reuses the helpers of `test_memories_recap.py` by import (`backend/tests` is a package and `T/test_memories_api.py` already imports from that module this way). Redefine the `svc` and `full` fixtures here exactly as in `test_memories_recap.py` (they are not moved to `T/conftest.py`). Import the autouse `_fast_face_polls` fixture by name: an imported fixture is collected, so it applies to this module too.

```python
"""The fan's poster choice in the recap (recap_choice.py, spec §8.3, R4 decisions §2)."""

from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timezone
from unittest.mock import patch

import pytest
import time_machine
from fastapi.testclient import TestClient
from structlog.testing import capture_logs

from backend.main import app
from backend.services import app_state
from backend.services.memories import index as mi
from backend.services.memories import people, recap_choice, user_store
from backend.services.memories import recap_inputs as ri
from backend.tests.faces_fakes import photo_result
from backend.tests.test_memories_recap import (
    CONTRACT,
    FINAL,
    HIKARI,
    IMAGE_SIZES,
    PHOTO_IDS,
    SERVICE,
    SVC_NAME,
    EngineFactory,
    _fast_face_polls,  # noqa: F401 - an autouse fixture: importing it applies it here
    build,
    faces_engine,
    full_rows,
    her_face,
    m,
    phrase_rows,
    pic,
    slides_of,
    start_faces,
    stop_faces,
    summary_of,
    write_images,
    write_room,
    write_subs,
)

NOW = datetime(2026, 12, 20, 3, 0, tzinfo=timezone.utc)


@pytest.fixture
def svc(tmp_path):  # as in test_memories_recap.py
    mi.set_db_path(tmp_path / "idx.db")
    app_state.set_db_path(tmp_path / "app.db")
    app_state.init_db()
    s = tmp_path / SVC_NAME
    s.mkdir()
    return s


@pytest.fixture
def full(svc):  # as in test_memories_recap.py
    write_room(svc, HIKARI, full_rows())
    write_images(svc, HIKARI, IMAGE_SIZES)
    write_subs(svc, {"34": "2024-07-24"})
    return svc


async def person(svc):
    return people.person_key(await summary_of(svc, "空野ひかり"))


def chat(svc, room=HIKARI):
    return people.chat_path(svc, f"messages/{room[0]}/{room[1]}")


async def choose(svc, *, photo=None, sentence=None):
    user_store.set_recap_choice(
        SERVICE, await person(svc), 2026, photo=photo, sentence=sentence, now=NOW
    )


@pytest.mark.asyncio
async def test_no_choice_builds_exactly_as_before(full):
    p = await build(full, "空野ひかり", FINAL)
    assert p["poster"]["chosen"] == {"sentence": False, "photo": False}
    assert slides_of(p)["sentence"]["chosen_by_fan"] is False


@pytest.mark.asyncio
async def test_a_chosen_photo_replaces_only_the_slide_photo(full):
    before = await build(full, "空野ひかり", FINAL)
    pick = PHOTO_IDS[3]
    await choose(full, photo=(chat(full), pick))
    with capture_logs() as logs:
        after = await build(full, "空野ひかり", FINAL)
    s = slides_of(after)["sentence"]
    assert s["photo"]["message_id"] == pick
    assert s["sentence"] == slides_of(before)["sentence"]["sentence"]
    assert s["chosen_by_fan"] is True
    assert after["poster"]["chosen"] == {"sentence": False, "photo": True}
    # the story is built as without the choice: every other slide is unchanged
    assert [x for x in after["slides"] if x["key"] != "sentence"] == [
        x for x in before["slides"] if x["key"] != "sentence"
    ]
    assert after["poster"]["photos"] == before["poster"]["photos"]
    applied = [e for e in logs if e["event"] == "recap.choice_applied"]
    assert applied and applied[0]["photo"] is True and applied[0]["sentence"] is False


@pytest.mark.asyncio
async def test_a_chosen_sentence_turns_a_phrase_slide_into_a_sentence(svc):
    write_room(svc, HIKARI, phrase_rows())       # the phrase_fallback case's rows (no write_subs, as there)
    pick_text = "今年もよろしくお願いします"          # message 1 of phrase_rows, 2026-01-02
    await choose(svc, sentence=(chat(svc), 1, pick_text))
    s = slides_of(await build(svc, "空野ひかり", FINAL))["sentence"]
    assert s["mode"] == "sentence" and "phrase_count" not in s
    assert s["sentence"]["text"] == pick_text and s["sentence"]["date"] is not None
```

(Message 1 of `phrase_rows()` is the invented line 「今年もよろしくお願いします」; before relying on it, confirm once in a REPL that `heart.sentence_spans(heart.normalise_newlines(text))` yields exactly that sentence, and that the `phrase_fallback` contract case's period contains 2026-01-02. If either fails, pick another message of `phrase_rows()` and write its id and sentence out as literals. Do not compute them in the test.)

```python
@pytest.mark.asyncio
@pytest.mark.parametrize(
    "part, row",
    [
        ("photo", lambda svc: {"photo": (chat(svc), 999999)}),            # no such message
        ("photo", lambda svc: {"photo": (chat(svc), 3000)}),              # a text message, not a picture
        ("photo", lambda svc: {"photo": ("日向坂46/messages/99 他の人/99 他の人", PHOTO_IDS[0])}),  # not her room
        ("sentence", lambda svc: {"sentence": (chat(svc), 3000, "書いていない文")}),  # text not a sentence of it
    ],
)
async def test_a_part_that_does_not_resolve_is_ignored_logged_and_kept(full, part, row):
    await choose(full, **row(full))
    with capture_logs() as logs:
        p = await build(full, "空野ひかり", FINAL)
    assert p["poster"]["chosen"][part] is False
    stale = [e for e in logs if e["event"] == "recap.choice_stale"]
    assert [e["part"] for e in stale] == [part]
    assert set(stale[0]) <= {"event", "log_level", "part", "member_id", "year", "timestamp"}
    assert user_store.recap_choice(SERVICE, await person(full), 2026) is not None
```

`full_rows` has no message before the period: the subscription starts 2024-07-24, so the 2026 period starts on 2026-01-01, and message 1 (2026-01-01 00:00:07 JST) is inside it. The "outside the period" case therefore adds its own message dated in 2025, which is outside the year's window and so outside `inp.items`:

```python
@pytest.mark.asyncio
async def test_a_sentence_outside_the_period_is_stale(full):
    text = "冬の空がきれいだったね"  # invented; one whole sentence (check with heart.sentence_spans)
    write_room(full, HIKARI, [*full_rows(), m(3701, "2025-12-20 21:00", text)])
    await choose(full, sentence=(chat(full), 3701, text))
    with capture_logs() as logs:
        p = await build(full, "空野ひかり", FINAL)
    assert p["poster"]["chosen"]["sentence"] is False
    assert [e["part"] for e in logs if e["event"] == "recap.choice_stale"] == ["sentence"]
```

```python
def test_a_poster_implies_a_sentence_slide_in_every_contract_case():
    data = json.loads(CONTRACT.read_text(encoding="utf-8"))
    for name, r in data["member_recaps"].items():
        if r["poster"] is not None:
            assert "sentence" in slides_of(r), name


def test_token_is_dash_without_a_row_and_changes_with_each_part():
    assert recap_choice.token(None) == "-"
    a = user_store.RecapChoice(photo=("p", 1), sentence=None, set_at=NOW)
    b = user_store.RecapChoice(photo=("p", 2), sentence=None, set_at=NOW)
    c = user_store.RecapChoice(photo=None, sentence=("p", 1, "x"), set_at=NOW)
    toks = {recap_choice.token(x) for x in (a, b, c)}
    assert len(toks) == 3 and all(len(t) == 16 for t in toks)
    # set_at is not part of the digest: re-saving the same choice keeps the cache
    assert recap_choice.token(a) == recap_choice.token(
        user_store.RecapChoice(photo=("p", 1), sentence=None, set_at=datetime(2027, 1, 1, tzinfo=timezone.utc))
    )


@pytest.mark.asyncio
async def test_the_cache_follows_the_row(full):
    first = await build(full, "空野ひかり", FINAL)
    with capture_logs() as logs:
        again = await build(full, "空野ひかり", FINAL)
    assert again == first and any(e.get("outcome") == "hit" for e in logs if e["event"] == "recap.cache")
    await choose(full, photo=(chat(full), PHOTO_IDS[3]))
    with capture_logs() as logs:
        await build(full, "空野ひかり", FINAL)
    assert any(e.get("outcome") == "miss" for e in logs if e["event"] == "recap.cache")


@pytest.mark.asyncio
async def test_an_unreadable_choice_store_builds_without_it_and_does_not_cache(full, monkeypatch):
    def boom(*_a, **_k):
        raise sqlite3.OperationalError("locked")

    monkeypatch.setattr(user_store, "recap_choice", boom)
    with capture_logs() as logs:
        p = await build(full, "空野ひかり", FINAL)
    assert p["poster"]["chosen"] == {"sentence": False, "photo": False}
    assert [e["error_type"] for e in logs if e["event"] == "recap.choice_unreadable"] == ["OperationalError"]
    assert any(e.get("outcome") == "uncacheable" for e in logs if e["event"] == "recap.cache")
```

Faces of a chosen photo outside the pool reuse the engine fakes of `test_memories_recap.py` (imported above): `faces_engine(**extra)` builds a `FakeEngine` whose `photos` dict (file name → `photo_result`) it fills itself, so passing `photos=` again is a `TypeError`; add a file by assigning `engine.photos[...]`. `her_face(seed)` takes a seed. `start_faces(EngineFactory(engine))` / `await stop_faces()` run the worker, and the imported autouse `_fast_face_polls` keeps the waits short.

`face_pool` keeps every favourite plus, per month, the 10 best and up to 20 others, so one more picture in `full` would land in the pool. The test keeps it out by wrapping `ri.face_pool` (`pool_photos` calls the module-level name, so the patch reaches both the jobs and the build). Message ids 3600–3602 are `full_rows`' ★ texts, so the extra uses 3700.

```python
@pytest.mark.asyncio
async def test_a_chosen_photo_outside_the_pool_is_faced_with_the_pool_identity(full, monkeypatch):
    extra_id = 3700
    write_room(full, HIKARI, [*full_rows(), pic(extra_id, "2026-05-02 12:00")])
    write_images(full, HIKARI, {extra_id: (40, 30)})
    real_pool = ri.face_pool
    monkeypatch.setattr(
        ri, "face_pool", lambda photos: [p for p in real_pool(photos) if p.key[1] != extra_id]
    )
    await choose(full, photo=(chat(full), extra_id))
    engine = faces_engine()
    engine.photos[f"{extra_id}.jpg"] = photo_result(w=40, h=30, faces=[her_face(extra_id)])
    start_faces(EngineFactory(engine))
    try:
        p = await build(full, "空野ひかり", FINAL)
    finally:
        await stop_faces()
    photo = slides_of(p)["sentence"]["photo"]
    assert photo["message_id"] == extra_id
    assert photo["w"] == 40 and photo["h"] == 30 and photo["face"] is not None
    assert p["faces"] == "ready"
    assert all(x["message_id"] != extra_id for x in p["poster"]["photos"])  # not in the pool
```

(The test pins three things: the job is queued with the pool's and runs in the same wait, the photo has `w`, `h` and `face`, and `faces` stays as the pool makes it.)

Route tests, in the same file, in the style of `T/test_memories_api.py` (a module-level `TestClient(app)`, `backend.api.memories.get_output_dir` patched to the output folder, and the clock held at `FINAL` so `_check_year` and the build see 2026). `T/test_memories_api.py` has no `api_full` fixture; write it here:

```python
@pytest.fixture
def api_full(tmp_path):
    mi.set_db_path(tmp_path / "idx.db")
    app_state.set_db_path(tmp_path / "app.db")
    app_state.init_db()
    svc = tmp_path / "out" / SVC_NAME
    svc.mkdir(parents=True)
    write_room(svc, HIKARI, full_rows())
    write_images(svc, HIKARI, IMAGE_SIZES)
    write_subs(svc, {"34": "2024-07-24"})
    with (
        patch("backend.api.memories.get_output_dir", return_value=svc.parent),
        time_machine.travel(FINAL, tick=False),
    ):
        yield TestClient(app), svc


def test_choice_put_then_get_applies_and_delete_resets(api_full):
    client, svc = api_full
    member = chat(svc)
    body = {"photo": {"member_path": member, "message_id": PHOTO_IDS[3]}, "sentence": None}
    r = client.put(f"/api/memories/{SERVICE}/recap/2026/choice", params={"member": member}, json=body)
    assert r.status_code == 204
    got = client.get(f"/api/memories/{SERVICE}/recap/2026", params={"member": member}).json()
    assert got["poster"]["chosen"]["photo"] is True
    assert client.delete(f"/api/memories/{SERVICE}/recap/2026/choice", params={"member": member}).status_code == 204
    assert client.delete(f"/api/memories/{SERVICE}/recap/2026/choice", params={"member": member}).status_code == 204


@pytest.mark.parametrize("body", [
    b"not json",
    b"[]",
    b'{"photo": null}',                                                  # missing key
    b'{"photo": null, "sentence": null, "x": 1}',                       # extra key
    b'{"photo": {"member_path": "a", "message_id": "1"}, "sentence": null}',   # id not int
    b'{"photo": {"member_path": "a", "message_id": true}, "sentence": null}',  # bool is not int
    b'{"photo": null, "sentence": {"member_path": "<own>", "message_id": 1, "text": ""}}',
    b'{"photo": null, "sentence": {"member_path": "<own>", "message_id": 1, "text": "<401 chars>"}}',
    b'{"photo": {"member_path": "<other room>", "message_id": 1}, "sentence": null}',
    b'{"photo": {"member_path": ["a"], "message_id": 1}, "sentence": null}',   # path not a string (unhashable)
    b'{"photo": null, "sentence": {"member_path": "<own>", "message_id": 1, "text": 5}}',  # text not a string
    b"x" * 4097,
])
def test_choice_put_rejects_bad_bodies(api_full, body): ...   # 400 detail "bad_body", one memories.api.reject reason=bad_body


def test_choice_routes_check_year_member_and_store(api_full, monkeypatch): ...
    # 400 for year 1999; 404 for an unknown member; 503 store_unavailable when
    # aset_recap_choice / aclear_recap_choice raise sqlite3.OperationalError
```

Replace `<own>`, `<other room>` and `<401 chars>` with real values built in the test (for example `"あ" * 401`). The placeholders are written here only to keep the table short.

In `T/test_memories_recap.py`:
- Imports: the module imports `recap`, `recap_inputs` (also as `ri`), `recap_lexicon`, `recap_slides`, `app_state`, `index as mi`, `oshi as oshi_mod` and the faces modules, but not `people`, `user_store` or `heart`. Add `from backend.services.memories import heart, people, user_store` for the `full_chosen` case and the `LETTER_SENTENCE` test. `datetime` and `timezone` are already imported.
- The poster-key assertion (the test that asserts `set(p["poster"]) == {"sentences", "photos", "weekly"}`) becomes `{"sentences", "photos", "weekly", "chosen"}`.
- In `test_contract_fixture_for_the_frontend`, after the `recaps = {…}` dict and before the faces case, add the case `full_chosen`. Set a choice on `full_svc` with a photo that is not the hero and a sentence of the `LETTER` message, then build again:

```python
    person = people.person_key(await summary_of(full_svc, "空野ひかり"))
    hero = slides_of(recaps["full_final"])["sentence"]["photo"]["message_id"]
    other = next(i for i in PHOTO_IDS if i != hero)
    user_store.set_recap_choice(
        SERVICE, person, 2026,
        photo=(people.chat_path(full_svc, f"messages/{HIKARI[0]}/{HIKARI[1]}"), other),
        sentence=(people.chat_path(full_svc, f"messages/{HIKARI[0]}/{HIKARI[1]}"), 3001, LETTER_SENTENCE),
        now=datetime(2026, 12, 20, tzinfo=timezone.utc),
    )
    recaps["full_chosen"] = await build(full_svc, "空野ひかり", FINAL)
    user_store.clear_recap_choice(SERVICE, person, 2026)
    assert recaps["full_chosen"]["poster"]["chosen"] == {"sentence": True, "photo": True}
```

`LETTER_SENTENCE` is a new module constant: the first sentence that `heart.sentence_spans` makes from `LETTER`, written out as a literal. A test asserts it, so a change to the splitter shows up here:

```python
def test_letter_sentence_constant_is_a_sentence_of_letter():
    sens = [s.strip() for s, _ in heart.sentence_spans(heart.normalise_newlines(LETTER))]
    assert LETTER_SENTENCE in sens
```

Check that the room's member path really is `messages/<room0>/<room1>` (`people.chat_path` and the payload's `member_path` in the fixture). Use the payload's own `member_path` when it differs: `slides_of(recaps["full_final"])["sentence"]["photo"]["member_path"]`.

- [ ] **Step 2: Run, expect failures.** `uv run pytest -q -p no:cacheprovider backend/tests/test_memories_recap_choice.py backend/tests/test_memories_recap.py`. Expect an `ImportError` for `recap_choice`, a `KeyError 'chosen'`, and 404 for the route.

- [ ] **Step 3: `recap_slides_base.SlideInputs`.** Add after `videos`:

```python
    # The fan's choice (recap_choice.py), resolved for this build; None keeps the app's pick.
    chosen_photo: Photo | None = None  # with its size and faces (attach_faces ``extra``)
    chosen_line: Line | None = None
```

- [ ] **Step 4: `M/recap_choice.py` (new rule module).**

```python
"""The fan's poster choice applied to a recap (spec §8.3, R4 decisions §2).

A rule module (``test_memories_recap_rules_version.RULE_MODULES``): a change
here bumps ``recap.RULES_VERSION``.

The story is built exactly as without a choice. ``apply`` is the last step of
``recap_slides.build_slides``: it replaces the sentence slide's sentence,
photo and mode, sets ``chosen_by_fan`` and fills ``poster.chosen``.
``poster.sentences`` / ``poster.photos`` keep the app's order.

A stored part resolves only against this build's year:

- the photo: a picture message of hers inside the period (``inp.items``),
  with a media file;
- the sentence: a message of hers inside the period whose text, split by
  today's splitter (``heart.sentence_spans``), still has a sentence equal
  to the stored text.

A part that does not resolve is ignored for this build and logged
``recap.choice_stale`` (``part``; ids only); its row is kept. Nothing here
reads the store: ``recap.build_member_recap`` reads the row once.
"""

from __future__ import annotations

import hashlib
from collections.abc import Callable, Mapping, Sequence
from typing import TYPE_CHECKING, Any

import structlog

from backend.services.memories import heart
from backend.services.memories.recap_slides_base import (
    Item,
    SlideInputs,
    line_json,
    photo_json,
)
from backend.services.memories.recap_text import Line

if TYPE_CHECKING:
    from backend.services.memories.user_store import RecapChoice

logger = structlog.get_logger(__name__)

CHOICE_TEXT_MAX = 400  # the PUT route's bound on a stored sentence (characters)


def token(choice: RecapChoice | None) -> str:
    """The row's digest for the cache hash: ``"-"`` without a row.

    ``set_at`` is left out, so storing the same choice again keeps the cache.
    """
    if choice is None:
        return "-"
    p = choice.photo or ("", "")
    s = choice.sentence or ("", "", "")
    raw = "\0".join(str(x) for x in (*p, *s))
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:16]


def _room_of(paths: Mapping[str, str], member_path: str) -> str | None:
    """Her room folder for a payload ``member_path`` (``inp.paths`` inverted)."""
    for room, path in paths.items():
        if path == member_path:
            return room
    return None


def _item(items: Sequence[Item], room: str, message_id: int) -> Item | None:
    for it in items:
        if it[0] == room and it[1].id == message_id:
            return it
    return None


def photo_item(
    choice: RecapChoice | None, items: Sequence[Item], paths: Mapping[str, str]
) -> Item | None:
    """The chosen photo's item, or ``None`` (no photo part, or it does not resolve)."""
    if choice is None or choice.photo is None:
        return None
    member_path, mid = choice.photo
    room = _room_of(paths, member_path)
    it = _item(items, room, mid) if room is not None else None
    if it is None or it[1].type != "picture" or not it[1].media_file:
        return None
    return it


def sentence_line(
    choice: RecapChoice | None,
    items: Sequence[Item],
    paths: Mapping[str, str],
    texts: Callable[[str, int], str],
) -> Line | None:
    """The chosen sentence as a ``Line`` of its message, or ``None``.

    Score and tags are not recomputed: the slide and the poster read only the
    text, date, key and ★ of a line.
    """
    if choice is None or choice.sentence is None:
        return None
    member_path, mid, text = choice.sentence
    room = _room_of(paths, member_path)
    it = _item(items, room, mid) if room is not None else None
    if it is None:
        return None
    body = heart.normalise_newlines(texts(it[0], it[1].id))
    if not any(sen.strip() == text for sen, _ in heart.sentence_spans(body)):
        return None
    return Line(
        text=text,
        date=it[1].jst_date,
        key=(it[0], it[1].id),
        score=0.0,
        tags=frozenset(),
        sig=heart.sig_key(text),
        favorited=it[1].favorited,
    )


def log_stale(choice: RecapChoice | None, photo: bool, line: bool, **ids: object) -> None:
    """One ``recap.choice_stale`` per stored part that did not resolve."""
    if choice is None:
        return
    if choice.photo is not None and not photo:
        logger.info("recap.choice_stale", part="photo", **ids)
    if choice.sentence is not None and not line:
        logger.info("recap.choice_stale", part="sentence", **ids)


def apply(
    inp: SlideInputs, slides: list[dict[str, Any]], poster: dict[str, Any] | None
) -> None:
    """Put the resolved choice on the sentence slide and ``poster.chosen`` (in place)."""
    if poster is None:
        return
    slide = next((s for s in slides if s["key"] == "sentence"), None)
    if slide is None:  # cannot happen: a poster implies the sentence slide
        return
    data = slide["data"]
    photo, line = inp.chosen_photo, inp.chosen_line
    if line is not None:
        data["mode"] = "sentence"
        data.pop("phrase_count", None)
        data["sentence"] = line_json(inp, line)
    if photo is not None:
        data["photo"] = photo_json(inp, photo)
    chosen = {"sentence": line is not None, "photo": photo is not None}
    data["chosen_by_fan"] = chosen["sentence"] or chosen["photo"]
    poster["chosen"] = chosen
    if photo is not None or line is not None:
        logger.info("recap.choice_applied", year=inp.year, **chosen)
```

`apply` has a defensive branch with no test (`slide is None`). Delete it rather than keep an untested line: `next(…)` raises `StopIteration` if the invariant breaks. Write `slide = next(s for s in slides if s["key"] == "sentence")` with the comment `# a poster implies the sentence slide (test pins it)`.

- [ ] **Step 5: `recap_inputs`: the extra photo, its job and the build.**

  1. `FaceData` gains its last field `extra: tuple[Photo, ...] = ()`. These are the extra photos with their faces, in the order given, never counted in `state`, `missing`, `her`, `not_her` or `dim`.
  2. `attach_faces(..., extra: Sequence[Photo] = ())`:
     - `model is None` → `_faces_off(photos)` returns `extra` unchanged. Give `_faces_off` and `_failed` an `extra` parameter and pass it through.
     - Otherwise, inside the same `try` as the pool's read, read the extras' rows separately:

```python
        want_x = _stamps(service_data_dir, ((p.key[0], p.media_file) for p in extra))
        xrows = store.photo_rows(sd, model, want_x) if want_x else {}
```

     - Then pass `extra` and `xrows` to `_with_faces`.
  3. `_with_faces(..., extra=(), xrows={})`. Factor the per-photo step into a helper, so that the pool's `ident` (built from the pool's rows only, as today) faces the extras too:

```python
    def faced(p: Photo, table: Mapping[store.RoomFile, store.PhotoRow]) -> Photo:
        rel = people.media_rel(p.media_file)
        row = table.get((p.key[0], rel)) if rel is not None else None
        if row is None or not row.readable:
            return p
        return replace(p, w=row.w, h=row.h, faces=identity.face_info(row, ident))

    out = [faced(p, rows) for p in photos]
    ...
    return FaceData(..., extra=tuple(faced(p, xrows) for p in extra))
```

  4. `face_jobs_for(..., *, choice=None)`. After `period` is known:

```python
    items = period_items(own, period)
    jobs = face_jobs(service_data_dir, items, room_loader(service_data_dir))
    paths = {rel: people.chat_path(service_data_dir, rel) for rel in summary.member_dirs}
    it = recap_choice.photo_item(choice, items, paths)
    rel = people.media_rel(it[1].media_file) if it is not None else None
    if it is not None and rel is not None and all(
        (j.member_dir, j.media_file) != (it[0], rel) for j in jobs if j.kind == "photo"
    ):
        from backend.services.memories.faces.worker import FaceJob

        jobs.append(FaceJob("photo", str(service_data_dir), it[0], rel, service_data_dir / rel))
    return jobs
```

     Import `recap_choice` at module top. It imports no faces code, so the lazy-import rule of decisions §0 holds.
  5. `build_inputs(..., choice=None)`. After `texts` is defined, and before `attach_faces`:

```python
    paths = {rel: people.chat_path(service_data_dir, rel) for rel in summary.member_dirs}
    photo_it = recap_choice.photo_item(choice, items, paths)
    line = recap_choice.sentence_line(choice, items, paths, texts)
    recap_choice.log_stale(
        choice, photo_it is not None, line is not None,
        member_id=summary.member_ids[0] if summary.member_ids else None, year=year,
    )
    sized = [_sized(service_data_dir, p, fact_of[p.key]) for p in pool_photos(items, texts)]
    in_pool = photo_it is not None and any(p.key == (photo_it[0], photo_it[1].id) for p in sized)
    extra = []
    if photo_it is not None and not in_pool:
        base = _photo(photo_it)
        assert base is not None  # photo_item only returns pictures with a media file
        extra = [_sized(service_data_dir, base, photo_it[1])]
```

     Pass `extra=extra` to `attach_faces`. Then set `chosen_photo` to the faced pool photo with that key when `in_pool`, else `fd.extra[0]` when `extra`, else `None`. Set `chosen_line=line`. Build `SlideInputs` with `paths=paths` (the same mapping as before), `chosen_photo=…` and `chosen_line=line`.

     Write it without the `assert` and without a dead branch: `base = cast(Photo, _photo(photo_it))  # photo_item only returns pictures with a media file` (`cast` from `typing`; `Photo` is already imported from `recap_photos`). The repo has no ruff section in `pyproject.toml`, so ruff runs its default rules; the `cast` is chosen to keep "no `assert` for checks" (CLAUDE.md) unambiguous, not because ruff would flag it.
  6. Update the module docstring: the choice's extra photo and job, "faced with the pool's identity, never counted".

- [ ] **Step 6: `recap_slides`.** In `poster_block`, the returned dict gains `"chosen": {"sentence": False, "photo": False}`. In `build_slides`, the path that returns a poster becomes:

```python
    poster = poster_block(inp, pick, hero, sentence_day)
    recap_choice.apply(inp, slides, poster)
    return slides, poster
```

  The floor path (`return [], None`) is unchanged. Import `recap_choice`.

- [ ] **Step 7: `recap.py`.**
  - `_data_hash(..., faces_token: str, choice_token: str)` appends `choice_token` after `faces_token`.
  - `_face_todo(..., model, choice)` passes `choice=choice` to `ri.face_jobs_for`.
  - `_build_sync(..., faces_settled, choice)` passes `choice=choice` to `ri.build_inputs`.
  - All three are called through `asyncio.to_thread` with **positional** arguments (`_data_hash, service_data_dir, rooms, phase, now, token` twice; `_face_todo, service_data_dir, summary, tagged, year, now, fw.model_id`; `_build_sync, service, …, model, settled`), so append `ctoken` / `choice` as the last positional argument of each call.
  - Imports: `sqlite3` is already imported. Add `user_store` and `recap_choice` to the `from backend.services.memories import …` lines, and `from backend.services.memories.user_store import RecapChoice` under the existing `if TYPE_CHECKING:` block (only the annotation needs it).
  - In `build_member_recap`, right after `person = people.person_key(summary)`:

```python
    choice, choice_ok = await _read_choice(service, person, year, member_id)
    ctoken = recap_choice.token(choice)
    cacheable = cacheable and choice_ok  # `cacheable` is set two lines above `person`
```

  with

```python
async def _read_choice(
    service: str, person: str, year: int, member_id: str | None
) -> tuple[RecapChoice | None, bool]:
    """The fan's choice row, and whether it could be read (else built without it, uncached)."""
    try:
        return await user_store.arecap_choice(service, person, year), True
    except sqlite3.Error as e:
        logger.warning(
            "recap.choice_unreadable", member_id=member_id, year=year, error_type=type(e).__name__
        )
        return None, False
```

    `user_store._db` already logged `outcome=error`. This line is the recap's own breadcrumb.
  - Both `_data_hash` calls pass `ctoken`. `_face_todo` and `_build_sync` receive `choice`.
  - Docstring: the `data_hash` paragraph adds "and the fan's choice row (``recap_choice.token``)". "twelve rule modules' sources" becomes "thirteen". The comment above `RULES_VERSION` says "any of the thirteen recap modules". The logs list gains `recap.choice_applied`, `recap.choice_stale` and `recap.choice_unreadable`.
  - `RULES_VERSION = 29`.

- [ ] **Step 8: The routes** in `backend/api/memories.py`, placed after `recap_member`:

```python
CHOICE_BODY_MAX = 4096
_CHOICE_KEYS = frozenset({"photo", "sentence"})
_CHOICE_PHOTO_KEYS = frozenset({"member_path", "message_id"})
_CHOICE_SENTENCE_KEYS = frozenset({"member_path", "message_id", "text"})


def _choice_id(v: object) -> int:
    if not isinstance(v, int) or isinstance(v, bool) or v < 0:
        raise _bad_body()
    return v


def _own_path(part: dict, own: frozenset[str]) -> bool:
    """``member_path`` is a string naming one of her own rooms (a list is not hashable)."""
    path = part["member_path"]
    return isinstance(path, str) and path in own


def _parse_choice_body(
    raw: bytes, own: frozenset[str]
) -> tuple[tuple[str, int] | None, tuple[str, int, str] | None]:
    """``(photo, sentence)`` of a ``PUT …/choice`` body; 400 ``bad_body`` otherwise.

    Exactly ``photo`` and ``sentence``, each ``null`` or an object with exactly
    its keys; every ``member_path`` one of her own rooms (``own``); ``text``
    1–``CHOICE_TEXT_MAX`` characters.
    """
    try:
        body = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        raise _bad_body() from None
    if not isinstance(body, dict) or set(body) != _CHOICE_KEYS:
        raise _bad_body()
    photo = sentence = None
    p, s = body["photo"], body["sentence"]
    if p is not None:
        if not isinstance(p, dict) or set(p) != _CHOICE_PHOTO_KEYS or not _own_path(p, own):
            raise _bad_body()
        photo = (p["member_path"], _choice_id(p["message_id"]))
    if s is not None:
        if not isinstance(s, dict) or set(s) != _CHOICE_SENTENCE_KEYS or not _own_path(s, own):
            raise _bad_body()
        text = s["text"]
        if not isinstance(text, str) or not 1 <= len(text) <= recap_choice.CHOICE_TEXT_MAX:
            raise _bad_body()
        sentence = (s["member_path"], _choice_id(s["message_id"]), text)
    return photo, sentence


@router.put("/{service}/recap/{year}/choice", status_code=204)
async def recap_choice_set_route(
    service: str, year: int, request: Request, member: str = Query(...)
) -> Response:
    """Store the fan's poster choice for one member-year (R4 decisions §2).

    Replaces the whole row; both parts ``null`` deletes it. The recap applies
    it from the next build on (``recap_choice.apply``).
    """
    now = datetime.now(timezone.utc)
    service_data_dir = _service_dir(service)
    _check_year(year, now)
    summary = await _person(service_data_dir, member, year=year)
    chunks = await _read_capped(request, CHOICE_BODY_MAX)
    if chunks is None:
        raise _bad_body()
    own = frozenset(people.chat_path(service_data_dir, r) for r in summary.member_dirs)
    photo, sentence = _parse_choice_body(_join_body(chunks), own)
    with _store_guard("choice_set"):
        await user_store.aset_recap_choice(
            service, people.person_key(summary), year, photo=photo, sentence=sentence, now=now
        )
    return Response(status_code=204)


@router.delete("/{service}/recap/{year}/choice", status_code=204)
async def recap_choice_clear_route(service: str, year: int, member: str = Query(...)) -> Response:
    """Back to the app's pick (idempotent: 204 either way)."""
    now = datetime.now(timezone.utc)
    service_data_dir = _service_dir(service)
    _check_year(year, now)
    summary = await _person(service_data_dir, member, year=year)
    with _store_guard("choice_clear"):
        await user_store.aclear_recap_choice(service, people.person_key(summary), year)
    return Response(status_code=204)
```

  Add `recap_choice` and `user_store` to the existing alphabetical `from backend.services.memories import (album, …, timeline)` list (`json`, `datetime`, `timezone`, `Query`, `Request` and `Response` are already imported; `people` is already in that list). `_bad_body()` is defined further down the module; that is fine, it is resolved at call time. Add the two routes to the module docstring's opening list ("… album cover overrides, the recap poster choice, …").

- [ ] **Step 9: The ratchet.** In `T/test_memories_recap_rules_version.py`, insert `"recap_choice.py",` before `"recap_slides.py",` in `RULE_MODULES`. The digest is SHA-256 over the sources of every module in `RULE_MODULES`, in order, so any later edit to one of them (a review fix, or `uv run ruff format backend`) changes it. Pin **last**: run `uv run ruff format backend` first, then `uv run pytest -q -p no:cacheprovider backend/tests/test_memories_recap_rules_version.py`. With `RULES_VERSION = 29` above the pinned 28 it prints `RULES_VERSION was bumped: pin the new pair here: PINNED = (29, '…')`. Paste that pair. If a rule module changes after pinning, the test then sees version 29 equal to the pinned 29 and only asks for a bump, with no pair. To get the new pair, set `PINNED` back to the R3 pair `(28, "803d237c7253bf2946089546c1fe634727799bf5ecae3c4706393fa3a9780940")` and run the test again.

- [ ] **Step 10: Contract fixture and frontend types.**
  - Run `uv run pytest -q -p no:cacheprovider backend/tests/test_memories_recap.py -k contract` twice: the first run regenerates the fixture and fails, the second passes. In the diff, every case's `poster` gains `chosen`, and the new case `full_chosen` appears. No other change is expected. Anything else is a regression: stop and report it.
  - In `R/api.ts`:

```ts
/** The fan's choice on the poster page (R4): which parts of the sentence slide are hers. */
export interface RecapPosterChosen {
    sentence: boolean;
    photo: boolean;
}

/** The year poster's material and the fan's choice (`PosterPage`). */
export interface RecapPoster {
    /** Up to 8, the app's pick first; a phrase-mode sentence has no message. */
    sentences: (RecapSentence | RecapPhrase)[];
    /** Up to 12, the hero first. */
    photos: RecapPhoto[];
    /** Her messages per week, 53 entries. */
    weekly: number[];
    /** Which parts of the `sentence` slide come from the fan's choice (`chosen_by_fan` is their or). */
    chosen: RecapPosterChosen;
}
```

  - In `R/contract.test.ts`: `const poster = obj<RecapPoster>({ sentences: …, photos: …, weekly: arrayOf(int, 53), chosen: obj<RecapPosterChosen>({ sentence: bool, photo: bool } satisfies Shape<RecapPosterChosen>) } satisfies Shape<RecapPoster>);`, and add `RecapPosterChosen` to the file's `import type { … } from './api'` list. The file reads the fixture JSON directly (`fixture.member_recaps`); it does not import the case helpers, so add `import { RECAP_CASES, recapCase, slideOf } from './__fixtures__/v7';`. Add one test:

```ts
it('marks the chosen parts on the poster and the slide together (full_chosen)', () => {
    const r = recapCase('full_chosen');
    expect(r.poster?.chosen).toEqual({ sentence: true, photo: true });
    expect(slideOf(r, 'sentence').chosen_by_fan).toBe(true);
    for (const name of RECAP_CASES) {
        const c = recapCase(name);
        if (c.poster) expect(slideOf(c, 'sentence').chosen_by_fan).toBe(c.poster.chosen.sentence || c.poster.chosen.photo);
    }
});
```

  - Find every hand-built `RecapPoster` in frontend fixtures and tests (`cd frontend && timeout 60 grep -rn "weekly:" src --include=*.ts --include=*.tsx`) and add `chosen: { sentence: false, photo: false }`.

- [ ] **Step 11: Spec (zero drift).**
  - §7.11 bullet 3 becomes: "The slide is passive: no chips and nothing focusable. The fan swaps or picks the sentence and the photo on the poster page (§8.3). The choice is stored and applied late: the story is built as without it, then the slide's sentence and photo are replaced and `chosen_by_fan` is set, so the slide shows it from the next build on."
  - §8.3: add "Resolving" (the two rules and `recap.choice_stale`) and "Faces of a chosen photo outside the pool" from decisions §2.
  - §9: drop `GET …/recap/{year}/photo-face?member=&message_id=`. Document `poster.chosen` and the choice body. Add a Semantics bullet: "a non-null `poster` implies a `sentence` slide; `chosen_by_fan` is `poster.chosen.sentence || poster.chosen.photo`".
  - §10: the cache sentence's "a later wave adds the fan's choice row" becomes "and the fan's choice row (`recap_choice.token`, `-` without one; an unreadable row makes the request uncacheable)". "twelve" becomes "thirteen", and the module table gains `recap_choice.py`.

- [ ] **Step 12: Run everything that changed.** Backend: `uv run pytest -q -p no:cacheprovider` (whole suite; coverage of `recap_choice.py`, `recap_inputs.py`, `recap_slides.py` and `recap.py` at 100 %), then `uv run ruff check backend && uv run ruff format --check backend && uv run mypy backend`. Frontend: `cd frontend && npx vitest run src/features/memories/recap/contract.test.ts && npx tsc --noEmit && cd ..`.

- [ ] **Step 13: Commit.**

```bash
git add backend/services/memories/recap_choice.py backend/services/memories/recap_slides_base.py \
  backend/services/memories/recap_inputs.py backend/services/memories/recap_slides.py \
  backend/services/memories/recap.py backend/api/memories.py \
  backend/tests/test_memories_recap_choice.py backend/tests/test_memories_recap.py \
  backend/tests/test_memories_recap_rules_version.py \
  frontend/src/features/memories/recap/api.ts frontend/src/features/memories/recap/contract.test.ts \
  frontend/src/features/memories/recap/__fixtures__/contract/recap_v7.json \
  docs/superpowers/specs/2026-12-17-recap-2-design.md   # plus any fixture that gained `chosen`
uv run git commit -F - <<'EOF'
feat(memories): apply the fan's poster choice to the recap

The new rule module recap_choice resolves the stored row against the
year and applies it as the last step of build_slides, so the story is
built as before and only the sentence slide changes. A chosen photo
outside the pool is faced with the pool's identity. The row's digest
joins the cache hash. PUT and DELETE .../choice store and reset it.
RULES_VERSION 29.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
```

---

### Task 3: Remove the share GIF, the dead log event and the extra export kinds

**Files:**
- Delete: `M/share_gif.py`, `T/test_memories_share_gif.py`
- Modify: `backend/api/memories.py`, `M/exports.py`, `T/test_memories_export.py`, `T/test_memories_api.py`, `backend/api/client_log.py`, `T/test_client_log_api.py`, `R/posterImage.ts`, `R/posterImage.test.ts`, `R/share/sharePhotos.ts`, spec §8.4

**Interfaces:**
- Produces: `exports.ExportKind = Literal["png"]`, `KINDS = ("png",)`, `MEDIA_TYPES = {"png": "image/png"}`, and a `magic_matches` with the PNG branch only. Frontend: `ExportKind = 'png'`, `EXPORT_MIME = { png: 'image/png' }`. `saveBlob` keeps its signature.

- [ ] **Step 1: Check the callers first.** Run:

```bash
cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2
timeout 60 grep -rn "share_gif\|ExportKind\|exports\.put\|saveBlob\|kind=gif\|kind=webm\|kind=mp4\|recap_share" \
  backend frontend/src --include=*.py --include=*.ts --include=*.tsx
```

  Expected: `M/share_gif.py`, `api/memories.py` (`share_gif_store`, `_assemble_share_gif`, the import), the export tests, `test_logout_race.py` (`put("png", …)`), `auth_service` (clears the store), `client_log.py` (`recap_share`), `test_client_log_api.py`, `posterImage.ts` and its test. If anything else uses `gif` / `webm` / `mp4`, stop and report.

- [ ] **Step 2: Change the tests first.**
  - Delete `T/test_memories_share_gif.py`.
  - `T/test_memories_api.py`:
    - Drop `share_gif` from the `from backend.services.memories import exports, share_gif` line. Delete the `png_frame` and `gif_body` helpers and the `base64` and `io` imports (only those helpers use them). Keep `json`: `json.loads` is also used near the top of the file. Rename the section comment "export and share-GIF uploads" to "export uploads".
    - In `test_upload_bodies_are_joined_off_the_event_loop`, post to `/export?kind=png` only, drop the `r2` / `gif` lines, and assert `on_loop == [False]`.
    - Drop the share-gif row of `test_upload_over_the_cap_is_413`.
    - Delete `test_share_gif_invalid_and_oversized_results`.
    - `test_export_whose_bytes_do_not_match_the_kind_is_400` today posts `PNG` with `kind=gif`, which becomes a 422. Make it post GIF bytes with `kind=png` and keep `== 400`. This file has no `GIF` constant (only `PNG`): add `GIF = b"GIF89a" + b"\x00" * 32` beside `PNG`.
    - Add `test_export_of_another_kind_is_422`, which posts PNG bytes with `kind=gif` and expects 422.
  - `T/test_memories_export.py`:
    - Drop `WEBM` and `MP4` and their rows; keep `GIF` (the mismatch test needs non-PNG bytes). `test_round_trip_serves_attachment` keeps the `png` case only.
    - `test_magic_mismatch_is_rejected` today asserts `post(PNG, "gif")`, `post(b"not an image", "png")` and `post(GIF, "mp4")` are 400. Both the `gif` and the `mp4` lines would now be 422 (the kind fails validation before the bytes are read). It becomes `post(GIF, "png") == 400` and `post(b"not an image", "png") == 400`, then `len(exports.store) == 0`. `test_unknown_kind_is_rejected` (`"exe"` → 422) stays as it is.
    - Change the `sanitize_filename` rows to `png`.
    - **Replace the real member name** with the invented `空野 ひかり` / `空野`, keeping each case's shape (spaces, length, CJK). It occurs five times: in `test_cjk_filename_is_kept_and_extension_forced`, in a `test_sanitize_filename` row and in `test_logs_carry_no_token_or_filename`. Find them by reading those three tests; the plan does not spell the name.
  - `T/test_client_log_api.py`: delete `test_recap_share_events_are_allowlisted` and `test_recap_share_rejects_free_text`. Add:

```python
def test_recap_share_is_no_longer_an_event():
    r = client.post("/api/client-log", json={"event": "recap_share", "fields": {"phase": "open"}})
    assert r.status_code == 422
```

  - `R/posterImage.test.ts`:
    - Delete the `'passes the kind through for R8 exports'` test.
    - Replace the real member surname with `空野` in the file-name test (it occurs twice in this file; find it by reading the test, the plan does not spell it).
    - Add a type-level check: `// @ts-expect-error only png remains` above `saveBlob(blob, 'gif' as never …)` is fragile, so instead assert `expect(EXPORT_KINDS).toEqual(['png'])` if Step 3 exports such a list. Otherwise rely on `tsc`.

- [ ] **Step 3: Remove and trim.**
  - `backend/api/memories.py`: delete the `share_gif` import, `_assemble_share_gif` and `share_gif_store` (`POST /share/gif`). The module docstring drops "and the share GIF". The `export_store` docstring "Hold a rendered export (PNG, GIF, WebM, MP4) in memory for a download." becomes "Hold a rendered PNG export in memory for a download."
  - Delete `M/share_gif.py`.
  - `M/exports.py`: `ExportKind = Literal["png"]`, `KINDS: tuple[ExportKind, ...] = ("png",)`, `MEDIA_TYPES = {"png": "image/png"}`, and `magic_matches` keeps the `png` branch and `return False`. The docstring's "images and clips" becomes "images". Keep `MAX_BYTES` (a 1080 × 1350 PNG is far below it).
  - `backend/api/client_log.py`: remove `"recap_share"` from `ClientEvent`. Keep the `style` field: check with `grep -n '"style"' backend/api/client_log.py frontend/src -r` whether anything else sends it, and remove it from `ALLOWED_FIELDS` and `ClientLogFieldKey` only if nothing does.
  - `R/posterImage.ts`: `export type ExportKind = 'png';` and `const EXPORT_MIME: Record<ExportKind, string> = { png: 'image/png' };`. The comment on `POSTER_EXPORT_WIDTH` (today "Width in pixels of an exported poster (a 9:16 stage gives 1080 × 1920).") becomes `/** The export's width in px: the 448 × 560 poster (4:5) gives 1080 × 1350. */`. Remove "for R8 exports" wording.
  - `R/share/sharePhotos.ts`: the `markFrosted` comment (today "Registers a canvas composed only of frosted images (the collage layer).") becomes `/** Registers a canvas composed only of frosted images (the poster's blurred photo). */`.
  - Spec §8.4: "Removed" gains "the `recap_share` log event; export kinds other than PNG".

- [ ] **Step 4: Run.** `uv run pytest -q -p no:cacheprovider` (whole suite), the ruff/mypy trio, then `cd frontend && npx vitest run src/features/memories/recap/posterImage.test.ts && npx tsc --noEmit && npm run lint && cd ..`.

- [ ] **Step 5: Commit.**

```bash
git rm backend/services/memories/share_gif.py backend/tests/test_memories_share_gif.py
git add backend/api/memories.py backend/services/memories/exports.py backend/api/client_log.py \
  backend/tests/test_memories_export.py backend/tests/test_memories_api.py backend/tests/test_client_log_api.py \
  frontend/src/features/memories/recap/posterImage.ts frontend/src/features/memories/recap/posterImage.test.ts \
  frontend/src/features/memories/recap/share/sharePhotos.ts docs/superpowers/specs/2026-12-17-recap-2-design.md
uv run git commit -F - <<'EOF'
refactor(memories): remove the share GIF and non-PNG exports

The poster saves one PNG, so the GIF assembly route, its module, the
recap_share log event and the gif/webm/mp4 export kinds go. Test
fixtures that used a real member's name now use invented ones.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
```

---

### Task 4: Poster tokens and `fitPoster.ts`

**Files:**
- Create: `R/poster/fitPoster.ts`, `R/poster/fitPoster.test.ts`
- Modify: `D/tokens/recap.ts`, `D/cssVars.ts`, `frontend/tailwind.config.js`, `frontend/src/utils/classnames.ts`, `D/recapTokens.test.ts`, `docs/design/DESIGN_SYSTEM.md` ("Recap stage" section)

**Interfaces:**
- Consumes (verified): `RecapPhoto`, `RecapFaceBox` (`R/api.ts`); `dlen(text, nickname)` (`R/slides/kit/text.ts`); `recap` (`D/tokens/recap.ts`); `staticTokenVars()` (`D/cssVars.ts`, its loops over `recap.tracking`, `recap.leading`, `recap.background`, `recap.radius`); `TW_MERGE_CLASS_GROUPS` (`utils/classnames.ts`).
- Produces (tokens):

| Token (`recap.*`) | Value | CSS variable | Utility |
|---|---|---|---|
| `poster.width` / `height` / `exportWidth` | 448 / 560 / 1080 | (data only) | (none) |
| `poster.vertical` | `[30, 28, 26, 24, 22, 20, 18, 16]` | (data only) | (none) |
| `poster.horizontal` | `[19, 17, 15]` | (data only) | (none) |
| `poster.paper` | `{ max: 24, min: 13 }` | (data only) | (none) |
| `poster.measureAt` | 20 | `--ds-recap-poster-fit-size` default `20px` | `text-recap-poster-fit` (`font-size: var(--ds-recap-poster-fit-size)`) |
| `tracking.posterColumn` | `0.07em` | `--ds-recap-tracking-poster-column` | `tracking-recap-poster-column` |
| `tracking.posterRow` | `0.05em` | `--ds-recap-tracking-poster-row` | `tracking-recap-poster-row` |
| `tracking.posterFoot` | `0.28em` | `--ds-recap-tracking-poster-foot` | `tracking-recap-poster-foot` |
| `tracking.posterMark` | `0.22em` | `--ds-recap-tracking-poster-mark` | `tracking-recap-poster-mark` |
| `leading.posterColumn` | `1.8` | `--ds-recap-leading-poster-column` | `leading-recap-poster-column` |
| `leading.posterRow` | `1.75` | `--ds-recap-leading-poster-row` | `leading-recap-poster-row` |
| `background.posterScrimRight` | `linear-gradient(270deg, navy(.5) 0%, navy(0) 54%), linear-gradient(180deg, navy(.30) 0%, navy(0) 24%, navy(0) 52%, navy(.82) 100%)` | `--ds-recap-poster-scrim-right` | `bg-recap-poster-scrim-right` |
| `background.posterScrimLeft` | the same with `90deg` | `--ds-recap-poster-scrim-left` | `bg-recap-poster-scrim-left` |
| `background.posterScrimBottom` | `linear-gradient(180deg, navy(.18) 0%, navy(0) 20%, navy(0) 38%, navy(.86) 100%)` | `--ds-recap-poster-scrim-bottom` | `bg-recap-poster-scrim-bottom` |
| `radius.poster` | `10px` | `--ds-recap-radius-poster` | `rounded-recap-poster` |
| `radius.posterPhoto` | `3px` | `--ds-recap-radius-poster-photo` | `rounded-recap-poster-photo` |

  `navy(a)` = `rgba(10, 14, 28, a)`, a new local helper `posterNavy` in `recap.ts` beside `scrimNavy`. The poster's navy is the prototype's: it is deeper than the slide scrim's `(10, 20, 40)`. Shadows reuse `shadow-recap-card` (preview wrapper) and `shadow-recap-print` (paper photo box), so the "at most four slide shadows" test is unchanged. Colours reuse `bg-recap-black`, `bg-memories-paper`, `text-recap-on-dark`, `bg-recap-on-dark-strong` / `-soft` (bars on full-bleed), `bg-recap-heat-3` / `-1` (bars on paper), `text-accent-strong` (the small line on paper), `text-primary` and `text-secondary`.

- Produces (module):

```ts
// R/poster/fitPoster.ts
export const POSTER = {
    W: 448, H: 560, M: 26, FOOT: 430, PAPER_PHOTO_H: 388, PAD: 8, GAP: 12,
    MAX_TEXT_SHARE: 0.44, PAPER_TEXT_MAX_W: 168, PAPER_GAP: 22,
    FACE_GROW: { side: 0.14, above: 0.32, below: 0.12 },
    TARGET_Y: { vertical: 0.4, horizontal: 0.33, noFace: 0.25 },
    COLUMN_PITCH: 1.8, ROW_PITCH: 1.75, GLYPH_ADVANCE: 1.07, ROW_ADVANCE: 1.05,
} as const;
export type PosterMode = 'vertical' | 'horizontal';
export type PosterSide = 'right' | 'left';
export interface Box { x: number; y: number; w: number; h: number }
export interface Crop { objectPosition: string; scale: number; offX: number; offY: number }
export type Measure = (mode: PosterMode, lines: readonly string[], size: number) => { w: number; h: number };
export type PosterPhotoGeometry = Pick<RecapPhoto, 'w' | 'h' | 'face'>;
export interface PosterFit {
    mode: PosterMode; size: number; side: PosterSide | null;
    /** The lines drawn: the columns (vertical) or the rows packed at `size` (horizontal). */
    lines: readonly string[];
    text: Box; crop: Crop; coversFace: boolean; overlap: number;
}
export interface PaperFit { size: number; text: Box; photo: Box; crop: Crop }
export function crop(photo: PosterPhotoGeometry, boxW: number, boxH: number, tx: number, ty: number): Crop;
export function fitPoster(photo: PosterPhotoGeometry, columns: readonly string[],
    rowsAt: (size: number) => readonly string[], measure: Measure): PosterFit;
export function fitPaper(photo: PosterPhotoGeometry, columns: readonly string[], measure: Measure): PaperFit;
export function packRows(columns: readonly string[], size: number, nickname: string): string[];
export function estimateMeasure(nickname: string): Measure;
/** `layout` log reason of a fit: `vertical_right`, `vertical_left`, `horizontal` or `covers_face`. */
export function fitReason(fit: PosterFit): 'vertical_right' | 'vertical_left' | 'horizontal' | 'covers_face';
```

- [ ] **Step 1: Failing token tests** in `D/recapTokens.test.ts`:
  - Add to the `it.each` of "recap stage utilities (tailwind.config.js)":

```ts
        ['letterSpacing', 'recap-poster-column', '--ds-recap-tracking-poster-column'],
        ['letterSpacing', 'recap-poster-row', '--ds-recap-tracking-poster-row'],
        ['letterSpacing', 'recap-poster-foot', '--ds-recap-tracking-poster-foot'],
        ['letterSpacing', 'recap-poster-mark', '--ds-recap-tracking-poster-mark'],
        ['lineHeight', 'recap-poster-column', '--ds-recap-leading-poster-column'],
        ['lineHeight', 'recap-poster-row', '--ds-recap-leading-poster-row'],
        ['fontSize', 'recap-poster-fit', '--ds-recap-poster-fit-size'],
        ['backgroundImage', 'recap-poster-scrim-right', '--ds-recap-poster-scrim-right'],
        ['backgroundImage', 'recap-poster-scrim-left', '--ds-recap-poster-scrim-left'],
        ['backgroundImage', 'recap-poster-scrim-bottom', '--ds-recap-poster-scrim-bottom'],
        ['borderRadius', 'recap-poster', '--ds-recap-radius-poster'],
        ['borderRadius', 'recap-poster-photo', '--ds-recap-radius-poster-photo'],
```

  - Add a block:

```ts
describe('recap poster tokens (R4)', () => {
    it('keeps the poster grid and size steps as data', () => {
        expect(recap.poster).toEqual({
            width: 448, height: 560, exportWidth: 1080,
            vertical: [30, 28, 26, 24, 22, 20, 18, 16], horizontal: [19, 17, 15],
            paper: { max: 24, min: 13 }, measureAt: 20,
        });
        expect(recap.poster.exportWidth / recap.poster.width * recap.poster.height).toBe(1350);
    });

    it('writes the fit size as one variable with a default, and never adds ladder steps', () => {
        const v = staticTokenVars();
        expect(v['--ds-recap-poster-fit-size']).toBe('20px');
        expect(Object.keys(recap.type)).toHaveLength(19);
    });

    it('writes the poster scrims, tracking, leading and radii (pinned values)', () => {
        const v = staticTokenVars();
        expect(v['--ds-recap-tracking-poster-column']).toBe('0.07em');
        expect(v['--ds-recap-tracking-poster-row']).toBe('0.05em');
        expect(v['--ds-recap-tracking-poster-foot']).toBe('0.28em');
        expect(v['--ds-recap-tracking-poster-mark']).toBe('0.22em');
        expect(v['--ds-recap-leading-poster-column']).toBe('1.8');
        expect(v['--ds-recap-leading-poster-row']).toBe('1.75');
        expect(v['--ds-recap-radius-poster']).toBe('10px');
        expect(v['--ds-recap-radius-poster-photo']).toBe('3px');
        expect(v['--ds-recap-poster-scrim-bottom']).toBe(
            'linear-gradient(180deg, rgba(10, 14, 28, 0.18) 0%, rgba(10, 14, 28, 0) 20%, rgba(10, 14, 28, 0) 38%, rgba(10, 14, 28, 0.86) 100%)');
        expect(v['--ds-recap-poster-scrim-right']).toContain('linear-gradient(270deg, rgba(10, 14, 28, 0.5) 0%, rgba(10, 14, 28, 0) 54%)');
        expect(v['--ds-recap-poster-scrim-left']).toContain('linear-gradient(90deg, rgba(10, 14, 28, 0.5) 0%');
        // the existing single-word names keep their variables (the loops now kebab-case)
        expect(v['--ds-recap-tracking-eyebrow']).toBe('0.32em');
    });

    it('merges the fit size with a colour and replaces a ladder step in cn()', () => {
        expect(cn('text-recap-on-dark text-recap-poster-fit')).toBe('text-recap-on-dark text-recap-poster-fit');
        expect(cn('text-stage-30 text-recap-poster-fit')).toBe('text-recap-poster-fit');
        expect(cn('tracking-stage-vertical tracking-recap-poster-column')).toBe('tracking-recap-poster-column');
        expect(cn('leading-stage-vertical leading-recap-poster-row')).toBe('leading-recap-poster-row');
    });
});
```

  - Add `'text-recap-poster-fit'`, `'tracking-recap-poster-column'`, `'tracking-recap-poster-row'`, `'tracking-recap-poster-foot'`, `'tracking-recap-poster-mark'`, `'leading-recap-poster-column'`, `'leading-recap-poster-row'`, `'bg-recap-poster-scrim-right'`, `'bg-recap-poster-scrim-left'`, `'bg-recap-poster-scrim-bottom'`, `'rounded-recap-poster'`, `'rounded-recap-poster-photo'` and `'--ds-recap-poster-fit-size'` to the "documents %s" list.

- [ ] **Step 2: Failing `fitPoster` tests** (`R/poster/fitPoster.test.ts`). The measurer here is `estimateMeasure('ゆき')`, and a fixed-box measurer makes the table exact:

```ts
import { describe, it, expect } from 'vitest';
import { POSTER, crop, estimateMeasure, fitPaper, fitPoster, fitReason, packRows, type Measure } from './fitPoster';
import { vsplit } from '../slides/kit/vsplit';

const NICK = 'ゆき';
/** A block of `cols` columns × `len` ems at `size`: the estimate's formula, so tables stay readable. */
const box = (cols: number, len: number): Measure => (mode, lines, size) =>
    mode === 'vertical'
        ? { w: cols * size * POSTER.COLUMN_PITCH, h: len * size * POSTER.GLYPH_ADVANCE }
        : { w: POSTER.W - 2 * POSTER.M, h: lines.length * size * POSTER.ROW_PITCH };
const cols = (n: number) => Array.from({ length: n }, () => 'あいうえおかきくけこ');
const rows = (size: number) => packRows(cols(3), size, NICK);
const landscape = { w: 2000, h: 1000 };
const portrait = { w: 1000, h: 1250 };
const face = (x: number, y = 0.2, w = 0.1, h = 0.2) => ({ x, y, w, h });

describe('fitPoster: the table (decisions §3)', () => {
    it.each([
        // [name, photo, columns, len, expected mode, side, coversFace]
        ['face left → text right', { ...landscape, face: face(0.1) }, 2, 10, 'vertical', 'right', false],
        ['face right → text left', { ...landscape, face: face(0.8) }, 2, 10, 'vertical', 'left', false],
        ['face centre, portrait → a side still clears', { ...portrait, face: face(0.4, 0.15, 0.2, 0.15) }, 2, 8, 'vertical', 'right', false],
        ['large face fills the frame → least overlap, marked', { ...landscape, face: face(0.05, 0.02, 0.9, 0.96) }, 3, 10, 'vertical', 'right', true],
        ['face at the top, square → horizontal below', { w: 1000, h: 1000, face: face(0.35, 0.02, 0.3, 0.3) }, 5, 18, 'horizontal', null, false],
        ['no face → right, never marked', { ...landscape, face: null }, 2, 10, 'vertical', 'right', false],
        ['no size → right, never marked', { w: null, h: null, face: null }, 2, 10, 'vertical', 'right', false],
        ['long text → horizontal', { ...landscape, face: face(0.1) }, 5, 40, 'horizontal', null, false],
    ] as const)('%s', (_n, photo, n, len, mode, side, covers) => {
        const fit = fitPoster(photo, cols(n), rows, box(n, len));
        expect(fit.mode).toBe(mode);
        expect(fit.side).toBe(side);
        expect(fit.coversFace).toBe(covers);
        if (!covers) expect(fit.overlap).toBe(0);
    });
```

Before committing, verify each row's expectation by hand from the algorithm in Step 4 and adjust the photo numbers rather than the expectation. Every row must assert what its name says. (Checked against Step 5's code on 2026-12-18: the first draft's square row, `face(0.3, 0.05, 0.4, 0.6)`, also overlapped the horizontal block, because the grown face then reaches y ≈ 404 and the rows' grown box starts at y ≈ 314, so it would have come out `covers_face`; `face(0.35, 0.02, 0.3, 0.3)` overlaps every vertical placement, by 5.5 px at size 16, and clears the horizontal one. The other rows hold as written. Note that `rows` packs `cols(3)` whatever `n` is, so every horizontal block here is three rows.)

```ts
    it('takes the largest vertical size that passes both bounds', () => {
        const fit = fitPoster({ ...landscape, face: face(0.1) }, cols(1), rows, box(1, 6));
        expect(fit.size).toBe(30);
        const tall = fitPoster({ ...landscape, face: face(0.1) }, cols(1), rows, box(1, 13));
        // 13 ems × 1.07 × 30 = 417.3 > FOOT − M − GAP = 392: skipped; × 28 = 389.5 ≤ 392: taken
        expect(tall.size).toBe(28);
    });

    it('skips a size whose block is wider than 44 % of the poster', () => {
        const fit = fitPoster({ ...landscape, face: face(0.1) }, cols(4), rows, box(4, 6));
        // 4 × 1.8 × s ≤ 197.12 → s ≤ 27.4: the first size is 26
        expect(fit.size).toBe(26);
    });

    it('places vertical text at the top margin, right or left, and grows the overlap box by PAD', () => {
        const r = fitPoster({ ...landscape, face: face(0.1) }, cols(2), rows, box(2, 10));
        expect(r.text.y).toBe(POSTER.M);
        expect(r.text.x + r.text.w).toBeCloseTo(POSTER.W - POSTER.M);
        const l = fitPoster({ ...landscape, face: face(0.8) }, cols(2), rows, box(2, 10));
        expect(l.text.x).toBe(POSTER.M);
    });

    it('puts horizontal text with its bottom edge at FOOT − PAD, the full inner width', () => {
        const fit = fitPoster({ ...landscape, face: face(0.1) }, cols(5), rows, box(5, 40));
        expect(fit.text.x).toBe(POSTER.M);
        expect(fit.text.w).toBe(POSTER.W - 2 * POSTER.M);
        expect(fit.text.y + fit.text.h).toBe(POSTER.FOOT - POSTER.PAD);
        expect(fit.lines).toEqual(rows(fit.size));
    });

    it('is deterministic', () => {
        const a = fitPoster({ ...landscape, face: face(0.3) }, cols(3), rows, box(3, 9));
        const b = fitPoster({ ...landscape, face: face(0.3) }, cols(3), rows, box(3, 9));
        expect(a).toEqual(b);
    });

    it('names the layout reason for the log', () => {
        expect(fitReason(fitPoster({ ...landscape, face: face(0.1) }, cols(2), rows, box(2, 10)))).toBe('vertical_right');
        expect(fitReason(fitPoster({ ...landscape, face: face(0.8) }, cols(2), rows, box(2, 10)))).toBe('vertical_left');
        expect(fitReason(fitPoster({ ...landscape, face: face(0.05, 0.02, 0.9, 0.96) }, cols(3), rows, box(3, 10)))).toBe('covers_face');
    });
});

describe('crop', () => {
    it('puts the face centre at the target when the overflow allows, as objectPosition', () => {
        const c = crop({ w: 2000, h: 1000, face: face(0.7, 0.3, 0.1, 0.2) }, 448, 560, 0.5, 0.4);
        expect(c.scale).toBeCloseTo(0.56);
        expect(c.offY).toBe(0);                                  // no vertical overflow
        expect(c.objectPosition).toMatch(/^\d+(\.\d+)?% 50%$/);
    });
    it('clamps to the picture and falls back to 50 % 25 % without a face or a size', () => {
        expect(crop({ w: null, h: null, face: null }, 448, 560, 0.5, 0.4).objectPosition).toBe('50% 25%');
        expect(crop({ w: 1000, h: 3000, face: null }, 448, 560, 0.5, 0.4).objectPosition).toBe('50% 25%');
    });
});

describe('fitPaper', () => {
    it('takes the largest size from 24 whose block fits 388 × 168', () => {
        const p = fitPaper({ ...landscape, face: face(0.4) }, cols(2), box(2, 10));
        expect(p.size).toBe(24);
        expect(p.text.x + p.text.w).toBeCloseTo(POSTER.W - POSTER.M);
        expect(p.photo).toEqual({ x: POSTER.M, y: POSTER.M, w: POSTER.W - 2 * POSTER.M - p.text.w - POSTER.PAPER_GAP, h: POSTER.PAPER_PHOTO_H });
    });
    it('goes down to 13 and never below', () => {
        expect(fitPaper({ ...landscape, face: null }, cols(5), box(5, 60)).size).toBe(13);
    });
});

describe('packRows', () => {
    it('joins whole columns into rows that fit the inner width, never splitting a column', () => {
        const columns = vsplit('%%%がいてくれたから、今日もがんばれたよ。ありがとう', NICK).lines;
        const out = packRows(columns, 19, NICK);
        expect(out.join('')).toBe(columns.join(''));
        for (const row of out) expect(columns.some((c) => row.includes(c)) || columns.includes(row)).toBe(true);
    });
    it('puts a column wider than the box on a row of its own', () => {
        const wide = 'あ'.repeat(40);
        expect(packRows(['い', wide, 'う'], 19, NICK)).toEqual(['い', wide, 'う']);
    });
});

describe('estimateMeasure', () => {
    it('uses the decided ems', () => {
        const m = estimateMeasure(NICK);
        expect(m('vertical', ['あいう', 'あ'], 20)).toEqual({ w: 2 * 20 * 1.8, h: 3 * 20 * 1.07 });
        expect(m('horizontal', ['あ', 'い', 'う'], 20)).toEqual({ w: POSTER.W - 2 * POSTER.M, h: 3 * 20 * 1.75 });
    });
});
```

  The comments in "takes the largest vertical size" and "skips a size whose block is wider" are computed against the bounds `h ≤ FOOT − M − GAP = 392` and `w ≤ 448 × 0.44 = 197.12`: 13 × 1.07 × 30 = 417.3 (skipped) and 13 × 1.07 × 28 = 389.5 (taken); 4 × 1.8 × s ≤ 197.12 gives s ≤ 27.4, so 26. In both tests the face at x 0.1 stays clear of the right-hand block, so the first size that passes the bounds is the one returned.

- [ ] **Step 3: Run, expect failures.** `cd frontend && npx vitest run src/design/recapTokens.test.ts src/features/memories/recap/poster/fitPoster.test.ts`.

- [ ] **Step 4: Tokens.**
  - `D/tokens/recap.ts`:
    - Add `const posterNavy = (alpha: number) => \`rgba(10, 14, 28, ${alpha})\`;` with a doc line: "The poster's scrim navy (deeper than the slide scrim's)".
    - Add to `recap`: `poster: { width: 448, height: 560, exportWidth: 1080, vertical: [30, 28, 26, 24, 22, 20, 18, 16], horizontal: [19, 17, 15], paper: { max: 24, min: 13 }, measureAt: 20 }`, with a JSDoc that points at `R/poster/fitPoster.ts`.
    - Add the four tracking keys, the two leading keys, the three background keys (built from `posterNavy`) and the two radius keys from the table.
  - `D/cssVars.ts`:
    - The loops over `recap.tracking`, `recap.leading` and `recap.radius` use `kebab(name)` (today they write `${name}` as is, while `recap.color`, `recap.background` and `recap.shadow` already use `kebab`; single-word names are unchanged).
    - Add `vars['--ds-recap-poster-fit-size'] = \`${recap.poster.measureAt}px\`;`.
    - `recap.background` already loops with `kebab`. `staticTokenVars()` has no generic loop over `recap`'s keys (each group is looped by name), so `recap.poster` needs no skip.
  - `frontend/tailwind.config.js`:
    - `letterSpacing` gains the four `recap-poster-*` keys.
    - `lineHeight` gains the two.
    - `fontSize` gains `'recap-poster-fit': 'var(--ds-recap-poster-fit-size)'` after the stage ladder, with the comment "the poster's fitted size: one variable set per text block (fitPoster.ts)".
    - `backgroundImage` gains the three scrims.
    - `borderRadius` gains `'recap-poster'` and `'recap-poster-photo'`.
  - `utils/classnames.ts` (`TW_MERGE_CLASS_GROUPS`):
    - `'font-size'` gains `'recap-poster-fit'`.
    - `tracking` gains the four.
    - `leading` gains the two.
    - `'bg-image'` gains the three scrims.
    - `rounded` gains the two radii.
  - `docs/design/DESIGN_SYSTEM.md`, "Recap stage" section: add a "Poster (R4)" table with one row per token above (name, value, utility, where it is used). Add one rule: "the poster's text takes its size from `--ds-recap-poster-fit-size`, set inline on the text block by `PosterView`; it never adds a stage-ladder step".

- [ ] **Step 5: `R/poster/fitPoster.ts`.**

```ts
/**
 * Where the year poster's sentence goes (spec §8.2, R4 decisions §3). Pure: a function of the
 * photo's size and her box, the text's lines and an injected measurer; never touches the DOM.
 * Poster units: 448 × 560 design px. The sizes are token data (`recap.poster`).
 */
import { recap } from '../../../../design/tokens/recap';
import type { RecapPhoto } from '../api';
import { dlen } from '../slides/kit/text';

export const POSTER = {
    W: recap.poster.width, H: recap.poster.height, M: 26, FOOT: 430, PAPER_PHOTO_H: 388, PAD: 8, GAP: 12,
    MAX_TEXT_SHARE: 0.44, PAPER_TEXT_MAX_W: 168, PAPER_GAP: 22,
    FACE_GROW: { side: 0.14, above: 0.32, below: 0.12 },
    TARGET_Y: { vertical: 0.4, horizontal: 0.33, noFace: 0.25 },
    /** Column pitch, row pitch (ems, `leading-recap-poster-*`), a glyph's advance down a column and along a row. */
    COLUMN_PITCH: 1.8, ROW_PITCH: 1.75, GLYPH_ADVANCE: 1.07, ROW_ADVANCE: 1.05,
} as const;

export type PosterMode = 'vertical' | 'horizontal';
export type PosterSide = 'right' | 'left';
export interface Box { x: number; y: number; w: number; h: number }
export interface Crop { objectPosition: string; scale: number; offX: number; offY: number }
export type Measure = (mode: PosterMode, lines: readonly string[], size: number) => { w: number; h: number };
export type PosterPhotoGeometry = Pick<RecapPhoto, 'w' | 'h' | 'face'>;

export interface PosterFit {
    mode: PosterMode;
    size: number;
    side: PosterSide | null;
    lines: readonly string[];
    /** The drawn text block (not grown). */
    text: Box;
    crop: Crop;
    coversFace: boolean;
    /** Intersection of the grown face box and the grown text box, poster px². */
    overlap: number;
}

export interface PaperFit { size: number; text: Box; photo: Box; crop: Crop }

const pct = (v: number) => `${Math.round(v * 100) / 100}%`;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * Cover-crop `photo` into `boxW` × `boxH` with her face centre aimed at (`tx`, `ty`) of the box,
 * the offset clamped to the picture (as `objpos.ts`). Without a face the centre column at 25 %
 * from the top; without a size `50% 25%` and scale 1.
 */
export function crop(photo: PosterPhotoGeometry, boxW: number, boxH: number, tx: number, ty: number): Crop {
    const { w, h, face } = photo;
    if (!w || !h) return { objectPosition: '50% 25%', scale: 1, offX: 0, offY: 0 };
    const scale = Math.max(boxW / w, boxH / h);
    const ox = w * scale - boxW;
    const oy = h * scale - boxH;
    let offX = ox / 2;
    let offY = oy * POSTER.TARGET_Y.noFace;
    if (face) {
        offX = clamp((face.x + face.w / 2) * w * scale - tx * boxW, 0, ox);
        offY = clamp((face.y + face.h / 2) * h * scale - ty * boxH, 0, oy);
    }
    const objectPosition = `${pct(ox < 1 ? 50 : (offX / ox) * 100)} ${pct(oy < 1 ? 50 : (offY / oy) * 100)}`;
    return { objectPosition, scale, offX, offY };
}

/** Her box where `c` draws it on the poster, grown by `FACE_GROW`; null without a face or a size. */
function grownFace(photo: PosterPhotoGeometry, c: Crop): Box | null {
    const { w, h, face } = photo;
    if (!face || !w || !h) return null;
    const fw = face.w * w * c.scale;
    const fh = face.h * h * c.scale;
    const x = face.x * w * c.scale - c.offX;
    const y = face.y * h * c.scale - c.offY;
    const g = POSTER.FACE_GROW;
    return { x: x - fw * g.side, y: y - fh * g.above, w: fw * (1 + 2 * g.side), h: fh * (1 + g.above + g.below) };
}

const grow = (b: Box, by: number): Box => ({ x: b.x - by, y: b.y - by, w: b.w + 2 * by, h: b.h + 2 * by });

function intersection(a: Box | null, b: Box): number {
    if (!a) return 0;
    const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
    const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    return w > 0 && h > 0 ? w * h : 0;
}

const hasFace = (p: PosterPhotoGeometry) => !!(p.face && p.w && p.h);

export function fitPoster(
    photo: PosterPhotoGeometry,
    columns: readonly string[],
    rowsAt: (size: number) => readonly string[],
    measure: Measure,
): PosterFit {
    const { W, M, FOOT, PAD, GAP, MAX_TEXT_SHARE, TARGET_Y } = POSTER;
    const tried: PosterFit[] = [];
    const sized = recap.poster.vertical.filter((size) => {
        const b = measure('vertical', columns, size);
        return b.h <= FOOT - M - GAP && b.w <= W * MAX_TEXT_SHARE;
    });
    for (const size of sized) {
        const b = measure('vertical', columns, size);
        for (const side of ['right', 'left'] as const) {
            const x0 = side === 'right' ? W - M - b.w : M;
            const text = { x: x0, y: M, w: b.w, h: b.h };
            const tx = side === 'right' ? (W - M - b.w - GAP) / 2 / W : (M + b.w + GAP + W) / 2 / W;
            const c = crop(photo, W, POSTER.H, tx, hasFace(photo) ? TARGET_Y.vertical : TARGET_Y.noFace);
            const overlap = intersection(grownFace(photo, c), grow(text, PAD));
            const fit: PosterFit = { mode: 'vertical', size, side, lines: columns, text, crop: c, coversFace: false, overlap };
            if (overlap === 0) return fit;
            tried.push(fit);
        }
    }
    for (const size of recap.poster.horizontal) {
        const lines = rowsAt(size);
        const b = measure('horizontal', lines, size);
        const text = { x: M, y: FOOT - PAD - b.h, w: W - 2 * M, h: b.h };
        const c = crop(photo, W, POSTER.H, 0.5, hasFace(photo) ? TARGET_Y.horizontal : TARGET_Y.noFace);
        const overlap = intersection(grownFace(photo, c), grow(text, PAD));
        const fit: PosterFit = { mode: 'horizontal', size, side: null, lines, text, crop: c, coversFace: false, overlap };
        if (overlap === 0) return fit;
        tried.push(fit);
    }
    const best = tried.reduce((a, b) => (b.overlap < a.overlap ? b : a));
    return { ...best, coversFace: true };
}
```

  A photo without a face or a size can never overlap, so it returns at the first vertical size that passes (on the right) or at the first horizontal size. `tried` is non-empty whenever the loops fall through, because `recap.poster.horizontal` is not empty, so `reduce` has a start. Note the case where no vertical size passes and every horizontal one overlaps: the least-overlap fallback then picks among the horizontal placements alone. The algorithm in decisions §3 allows that, and a test row covers it ("long text, face at the bottom": add it to the table).

```ts
export function fitPaper(photo: PosterPhotoGeometry, columns: readonly string[], measure: Measure): PaperFit {
    const { W, M, PAPER_PHOTO_H, PAPER_TEXT_MAX_W, PAPER_GAP } = POSTER;
    const { max, min } = recap.poster.paper;
    let size = min;
    for (let s = max; s >= min; s -= 1) {
        const b = measure('vertical', columns, s);
        if (b.h <= PAPER_PHOTO_H && b.w <= PAPER_TEXT_MAX_W) { size = s; break; }
    }
    const b = measure('vertical', columns, size);
    const photoBox = { x: M, y: M, w: W - 2 * M - b.w - PAPER_GAP, h: PAPER_PHOTO_H };
    return {
        size,
        text: { x: W - M - b.w, y: M, w: b.w, h: b.h },
        photo: photoBox,
        crop: crop(photo, photoBox.w, photoBox.h, 0.5, POSTER.TARGET_Y.vertical),
    };
}

/** Rows for horizontal text at `size`: whole columns joined while they fit the inner width. */
export function packRows(columns: readonly string[], size: number, nickname: string): string[] {
    const room = (POSTER.W - 2 * POSTER.M) / (size * POSTER.ROW_ADVANCE);
    const out: string[] = [];
    let row = '';
    for (const col of columns) {
        if (row && dlen(row + col, nickname) > room) {
            out.push(row);
            row = '';
        }
        row += col;
    }
    if (row) out.push(row);
    return out;
}

/** The em estimate (jsdom, unit tests, and the app when the hidden node measures 0). */
export function estimateMeasure(nickname: string): Measure {
    return (mode, lines, size) => mode === 'vertical'
        ? { w: lines.length * size * POSTER.COLUMN_PITCH, h: Math.max(0, ...lines.map((l) => dlen(l, nickname))) * size * POSTER.GLYPH_ADVANCE }
        : { w: POSTER.W - 2 * POSTER.M, h: lines.length * size * POSTER.ROW_PITCH };
}

export function fitReason(fit: PosterFit): 'vertical_right' | 'vertical_left' | 'horizontal' | 'covers_face' {
    if (fit.coversFace) return 'covers_face';
    return fit.mode === 'horizontal' ? 'horizontal' : fit.side === 'left' ? 'vertical_left' : 'vertical_right';
}
```

  A segment wider than the box ends up on a row of its own, because the row before it is flushed and nothing is appended to it before the next check. When the browser draws that row it wraps inside its own line box, and the DOM measurer measures exactly that.

- [ ] **Step 6: Run.** The two test files, then `npx vitest run src/design` (the guard included), `npx tsc --noEmit`, `npm run lint`.

- [ ] **Step 7: Commit.**

```bash
git add frontend/src/design/tokens/recap.ts frontend/src/design/cssVars.ts frontend/tailwind.config.js \
  frontend/src/utils/classnames.ts frontend/src/design/recapTokens.test.ts docs/design/DESIGN_SYSTEM.md \
  frontend/src/features/memories/recap/poster/fitPoster.ts frontend/src/features/memories/recap/poster/fitPoster.test.ts
uv run git commit -F - <<'EOF'
feat(memories): add poster tokens and the poster text placement

recap.poster holds the poster grid and its size steps as token data;
one variable and the text-recap-poster-fit utility carry the fitted
size, so the stage ladder gains no steps. fitPoster places the
sentence beside or below her face (spec 8.2) and fitPaper sizes the
paper layout; both are pure and take an injected measurer.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
```

---

### Task 5: `PosterView` and the poster gallery

**Files:**
- Create: `R/poster/PosterView.tsx`, `R/poster/PosterView.test.tsx`, `R/poster/posterText.tsx`, `R/poster/useMeasure.ts`, `R/poster/useFrosted.ts`
- Modify: `R/__fixtures__/galleryVariants.ts`, `R/__fixtures__/galleryVariants.test.ts`, `R/gallery.ts`, `R/gallery.test.ts`, `R/SlideGallery.tsx`, `D/DesignPage.tsx`, `frontend/scripts/shoot-recap-gallery.mjs`, `frontend/scripts/shoot-recap-gallery.d.mts`, `R/shootRecapGallery.test.ts`

**Interfaces:**
- Consumes (verified): Task 4's `fitPoster`, `fitPaper`, `packRows`, `estimateMeasure`, `POSTER`; `vsplit(text, nickname)`, `uprightDigits(line)` (`R/slides/kit/vsplit.ts`); `splitNickname` (`features/messages/utils/nickname`); `shownNickname`, `NICKNAME_MASK` (`features/memories/shared/nicknameMask.ts`); `frostImage(src, env?) → FrostedImage | null` (`R/share/sharePhotos.ts`); `getServiceDisplayName(serviceId)` (`frontend/src/data/services`); `pictureFor(photo)` (`R/gallery.ts`); `GALLERY_NICKNAME`-style invented nickname `ゆき`.
- Produces:

```ts
// R/poster/PosterView.tsx
export type PosterLayout = 'full' | 'paper';
export interface PosterViewProps {
    layout: PosterLayout;
    photo: RecapPhoto;
    /** Her words, placeholder kept. */
    text: string;
    /** Sentence mode: its date (`YYYY-MM-DD`). Phrase mode: null, and `phraseCount` is set. */
    date: string | null;
    phraseCount?: number | null;
    year: number;
    /** The service id (group name in the footer). */
    serviceId: string;
    memberName: string;
    /** The fan's nickname as entered; '' when none. */
    nickname: string;
    showNickname: boolean;
    blur: boolean;
    weekly: readonly number[];
    /** The full-bleed placement (from `fitPoster`) and the paper one (from `fitPaper`). */
    fit: PosterFit;
    paper: PaperFit;
}
export const PosterView: React.ForwardRefExoticComponent<PosterViewProps & React.RefAttributes<HTMLDivElement>>;
// root: data-testid="poster-view" data-layout data-mode data-side data-blur, w-[448px] h-[560px], no radius, no shadow

// R/poster/posterText.tsx
export const PosterText: React.FC<{ mode: PosterMode; lines: readonly string[]; nickname: string; size: number; dark: boolean; className?: string; style?: React.CSSProperties }>;

// R/poster/useMeasure.ts
/** The DOM measurer: a hidden node with the poster text's classes at `measureAt` (20 px), scaled linearly; the estimate when it measures 0. */
export function useMeasure(nickname: string): Measure;

// R/poster/useFrosted.ts
/** `frostImage(src)` as a PNG data URL while `on`; null while loading, off, or when frosting is unsupported. */
export function useFrosted(src: string, on: boolean): string | null;

// R/gallery.ts
export const POSTER_LAYOUTS = ['full', 'paper'] as const;
export function galleryPosterQuery(search: string): { layout: PosterLayout; variant: string | null } | null; // `poster=<layout>[&variant=<name>]`

// R/__fixtures__/galleryVariants.ts
export interface PosterVariant { photo: RecapPhoto; text: string; date: string | null; phraseCount?: number;
    nickname: string; showNickname: boolean; blur: boolean; weekly: number[] }
export const POSTER_VARIANTS: Record<string, () => PosterVariant>;
// names: face-left, face-right, face-centre, face-large, face-none, text-long, text-short, phrase, no-size, blur, nickname-hidden

// R/SlideGallery.tsx
export const PosterGalleryPage: React.FC<{ layout: PosterLayout; variant: string | null; serviceId: string }>;
// index: links a[data-poster-shot][data-variant]; single: data-testid="recap-gallery-poster" data-ready="true"

// frontend/scripts/shoot-recap-gallery.mjs
export const POSTER_LAYOUTS = ['full', 'paper'];
export function posterUrl(opts, variant?): string;   // `${base}/?view=design&lang=<lang>&poster=<layout>[&variant=<v>]`
export function posterName(opts, variant): string;   // `poster-<layout>-<variant>[@WxH][.<lang>][.rm].png`
```

**Structure of `PosterView`** (markup; exact classes):
- Root `div` (forwardRef): `relative h-[560px] w-[448px] overflow-hidden`. In full-bleed it is `bg-recap-black`, in paper `bg-memories-paper`. `data-testid="poster-view"`.
- **Full-bleed:**
  1. `<img data-testid="poster-photo" alt="" src={blur ? frosted : photo.media_url} className="absolute inset-0 h-full w-full object-cover" style={{ objectPosition: fit.crop.objectPosition }} />`. While blur is on and `frosted` is still null, the image is not rendered at all. The original never enters the node.
  2. Scrim `div aria-hidden className="absolute inset-0"` with `bg-recap-poster-scrim-right` (fit side right), `-left`, or `-bottom` (horizontal).
  3. `PosterText` at `fit.text` (`absolute`, `left/top` from the box, inline `style={{ left, top, '--ds-recap-poster-fit-size': \`${fit.size}px\` }}`), `dark`, `lang="ja"`, `font-reading font-semibold text-recap-on-dark text-shadow-recap text-recap-poster-fit`. Vertical uses `[writing-mode:vertical-rl] leading-recap-poster-column tracking-recap-poster-column whitespace-nowrap`; rows use `leading-recap-poster-row tracking-recap-poster-row`. The writing-mode class already exists in `HerVertical`.
- **Paper:**
  1. Photo box `div` at `paper.photo` (`absolute overflow-hidden rounded-recap-poster-photo shadow-recap-print`, inline geometry) holding the same `img` with `paper.crop.objectPosition`.
  2. `PosterText` at `paper.text`, `text-primary`, not dark, size `paper.size`, vertical.
- **Footer** (`absolute left-[26px] right-[26px] bottom-[18px]`; full-bleed `text-recap-on-dark`, paper `text-primary`):
  1. Small line: `font-sans text-stage-11 font-semibold tracking-recap-poster-foot`; paper adds `text-accent-strong`. Text: `t('recap.poster.footYear', { year, group: getServiceDisplayName(serviceId) })`, then, when `showNickname && nickname.trim()`, ` ・ ` + `t('recap.poster.withNickname', { nickname })` inside a `span lang="ja"` around the nickname.
  2. Name line `div className="relative mt-1"`: `<p lang="ja" className="font-display text-stage-25 font-semibold">{memberName}</p>` and, on its right (`absolute right-0 bottom-1 font-display text-stage-12`, paper `text-secondary`), the date through `sentenceDate(date, t): string | null` (`recapCopy.ts`, the formatter `sentenceMeta` uses, reading `recap.sentence.date`; today it is a private `function`, so export it, and draw no date when it returns null), or `t('recap.poster.saidTimes', { count: phraseCount })` in phrase mode. The element carries `data-testid="poster-date"`.
  3. Bars `div aria-hidden data-testid="poster-bars" className="mt-3 flex h-[22px] items-end gap-0.5"` (2 px on the default scale; an arbitrary `gap-[2px]` would fail the guard). There are 53 `span data-testid="poster-bar"`s, `flex-1 rounded-xs`. Height `max(2, round(22 · c / max))` px through an inline `style={{ height }}`. An empty week is the faint minimum bar (2 px). Colour: full-bleed `bg-recap-on-dark-strong`, or `bg-recap-on-dark-soft` when empty; paper `bg-recap-heat-3`, or `bg-recap-heat-1` when empty.
  4. Last line `div className="mt-2 flex justify-between font-sans text-stage-11 tracking-recap-poster-mark"`; paper adds `text-secondary`. It holds `t('recap.poster.tagline')` in a `span lang="ja"` (the line is Japanese in every locale, amendment 1) and `SakaDesk`. The locales have no product-name key (no `app.name`; "SakaDesk" appears only inside longer strings such as "Welcome to SakaDesk"), and `core/modals/AboutModal.tsx` already draws the name as a JSX literal, so write `SakaDesk` as a literal too (`lang="en"`).
- No statistics tiles, no emoji, no radius and no shadow on the root: those belong to the page's preview wrapper.

`PosterText` draws each line. Vertical lines are separated by `<br />` inside one block; rows are `<span className="block">` each. Every line goes through `uprightDigits` (a `{ tcy }` piece becomes `<span className="[text-combine-upright:all]">`, vertical only) and then `splitNickname`. A placeholder becomes `<span data-testid="poster-nickname" className={vertical ? 'border-l-2 py-1' : 'border-b-2 pb-0.5'} …>` with `border-recap-on-dark-strong` when dark and `border-accent` on paper, containing `shownNickname(showNickname ? nickname : '')`. A hidden nickname is drawn as `『＊＊＊』` (`NICKNAME_MASK`) and is not marked.

`useMeasure(nickname)` renders nothing. It creates one hidden `div` on `document.body` on first use (`aria-hidden`, `position: fixed; visibility: hidden; left: -10000px`) with the poster text classes at `--ds-recap-poster-fit-size: 20px`. It sets `innerHTML` from a text-only render of the lines (escape `&`, `<`, `>`; the nickname as `shownNickname(nickname)`; `<br>` between vertical lines, a `div` per row with `width: 396px`), reads `offsetWidth` / `offsetHeight`, scales by `size / 20`, and falls back to `estimateMeasure(nickname)` when either is 0. The node is removed when the component unmounts.

`useFrosted(src, on)` loads `new Image()` (`decoding = 'async'`). On load it calls `frostImage(img)` and then `canvas.toDataURL('image/png')`. It returns `null` while `!on`, while loading, or when `frostImage` returns `null`. When `frostImage` is unsupported, `PosterView` draws no photo under blur (the scrim and text remain): the original must never be shown in its place.

- [ ] **Step 1: Failing tests** (`R/poster/PosterView.test.tsx`):

```tsx
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import i18n from '../../../../i18n';
import { PosterView } from './PosterView';
import { estimateMeasure, fitPaper, fitPoster, packRows } from './fitPoster';
import { vsplit } from '../slides/kit/vsplit';
import { POSTER_VARIANTS } from '../__fixtures__/galleryVariants';

vi.mock('./useFrosted', () => ({ useFrosted: (_src: string, on: boolean) => (on ? 'data:image/png;base64,FROST' : null) }));

beforeAll(async () => { await i18n.changeLanguage('zh-TW'); });

function props(name: keyof typeof POSTER_VARIANTS, layout: 'full' | 'paper' = 'full') {
    const v = POSTER_VARIANTS[name]();
    const nick = v.showNickname ? v.nickname : '';
    const measure = estimateMeasure(nick);
    const columns = vsplit(v.text, nick).lines;
    return {
        layout, photo: v.photo, text: v.text, date: v.date, phraseCount: v.phraseCount ?? null,
        year: 2026, serviceId: 'hinatazaka46', memberName: '空野 ひかり', nickname: v.nickname,
        showNickname: v.showNickname, blur: v.blur, weekly: v.weekly,
        fit: fitPoster(v.photo, columns, (s) => packRows(columns, s, nick), measure),
        paper: fitPaper(v.photo, columns, measure),
    } as const;
}

describe('PosterView', () => {
    it('draws 448 × 560 with no radius or shadow of its own', () => {
        render(<PosterView {...props('face-left')} />);
        const root = screen.getByTestId('poster-view');
        expect(root.className).toMatch(/w-\[448px\]/);
        expect(root.className).toMatch(/h-\[560px\]/);
        expect(root.className).not.toMatch(/rounded|shadow/);
    });

    it('puts the text away from her face with the side scrim', () => {
        render(<PosterView {...props('face-right')} />);
        expect(screen.getByTestId('poster-view')).toHaveAttribute('data-side', 'left');
        expect(screen.getByTestId('poster-scrim').className).toContain('bg-recap-poster-scrim-left');
    });

    it('sets the fitted size through the one variable', () => {
        render(<PosterView {...props('face-left')} />);
        const text = screen.getByTestId('poster-text');
        expect(text.className).toContain('text-recap-poster-fit');
        expect(text.style.getPropertyValue('--ds-recap-poster-fit-size')).toMatch(/^\d+px$/);
    });

    it('marks the nickname, and draws the mask without a mark when it is hidden', () => {
        const { rerender } = render(<PosterView {...props('face-left')} />);
        expect(screen.getByTestId('poster-nickname')).toHaveTextContent('ゆき');
        expect(screen.getByTestId('poster-foot')).toHaveTextContent('和 ゆき');
        rerender(<PosterView {...props('nickname-hidden')} />);
        expect(screen.queryByTestId('poster-nickname')).toBeNull();
        expect(screen.getByTestId('poster-text')).toHaveTextContent('『＊＊＊』');
        expect(screen.getByTestId('poster-foot')).not.toHaveTextContent('和');
    });

    it('never puts the original photo in the node while blurred', () => {
        render(<PosterView {...props('blur')} />);
        const img = screen.getByTestId('poster-photo');
        expect(img.getAttribute('src')).toBe('data:image/png;base64,FROST');
        expect(screen.getByTestId('poster-view').innerHTML).not.toContain(POSTER_VARIANTS.blur().photo.media_url);
    });

    it('shows the count instead of a date in phrase mode', () => {
        render(<PosterView {...props('phrase')} />);
        expect(screen.getByTestId('poster-date')).toHaveTextContent(/128/);
    });

    it('draws 53 bars scaled to the largest week, an empty week at 2 px', () => {
        render(<PosterView {...props('face-left')} />);
        const bars = within(screen.getByTestId('poster-bars')).getAllByTestId('poster-bar');
        expect(bars).toHaveLength(53);
        expect(bars.map((b) => b.style.height)).toContain('22px');
        expect(bars.map((b) => b.style.height)).toContain('2px');
    });

    it('paper: photo box with the print shadow, text on the right in ink', () => {
        render(<PosterView {...props('face-left', 'paper')} />);
        expect(screen.getByTestId('poster-photo-box').className).toMatch(/rounded-recap-poster-photo.*shadow-recap-print|shadow-recap-print.*rounded-recap-poster-photo/);
        expect(screen.getByTestId('poster-text').className).toContain('text-primary');
    });

    it('sets 1–2 digit numbers upright only in vertical text', () => { /* text-short variant carries "24" */ });
});
```

  (Fill in the last test with the `text-short` variant, which contains a two-digit number, and the `[text-combine-upright:all]` span.) Tests for `useFrosted` and `useMeasure` go in their own files when they are not covered through `PosterView`. `useMeasure`'s DOM path is covered by stubbing `offsetWidth` / `offsetHeight` on `HTMLElement.prototype` in one test. The `0 → estimate` path is jsdom's default.

  `gallery.test.ts`: `galleryPosterQuery('?view=design&poster=paper&variant=blur')` gives `{ layout: 'paper', variant: 'blur' }`, `poster=other` gives `null`, and no `poster` gives `null`.

  `galleryVariants.test.ts`:
  - every `POSTER_VARIANTS` entry builds;
  - its photo passes the `contract.test.ts` photo shape (import the checker if it is exported, else assert the keys);
  - `weekly` has 53 entries;
  - every name of decisions §4 is present.

  `shootRecapGallery.test.ts`:

```ts
    it('shoots the poster gallery with --poster', () => {
        const opts = parseArgs(['--poster', 'paper', '--lang', 'en']);
        expect(posterUrl(opts)).toBe('http://localhost:5173/?view=design&lang=en&poster=paper');
        expect(posterUrl(opts, 'blur')).toBe('http://localhost:5173/?view=design&lang=en&poster=paper&variant=blur');
        expect(posterName(opts, 'blur')).toBe('poster-paper-blur.en.png');
        expect(() => parseArgs(['--poster', 'wide'])).toThrow('--poster is one of full, paper');
        expect(() => parseArgs(['--poster', 'full', '--player', '--slide', 'cover'])).toThrow('--poster takes no --player, --slide, --entry or --case');
    });
```

- [ ] **Step 2: Run, expect failures.** `npx vitest run src/features/memories/recap/poster src/features/memories/recap/gallery.test.ts src/features/memories/recap/__fixtures__/galleryVariants.test.ts src/features/memories/recap/shootRecapGallery.test.ts`.

- [ ] **Step 3: Implement** `posterText.tsx`, `useMeasure.ts`, `useFrosted.ts`, `PosterView.tsx` as specified above. The test ids are `poster-view`, `poster-photo`, `poster-photo-box`, `poster-scrim`, `poster-text`, `poster-nickname`, `poster-foot`, `poster-date`, `poster-bars` and `poster-bar`. The root's data attributes are `data-layout`, `data-mode` (`fit.mode` in full-bleed, `vertical` in paper), `data-side` (`right` / `left` / `bottom`) and `data-blur`.

- [ ] **Step 4: Gallery.**
  - `galleryVariants.ts`: add `POSTER_VARIANTS`. Each photo is a full `RecapPhoto` (`message_id`, `member_path`, `media_url`, `date`, `w`, `h`, `face`, `is_her`, `favorited`) with an invented id (9000+), `member_path: '日向坂46/messages/34 空野 ひかり/58 空野 ひかり'` and `media_url: pictureFor(photo)`. `pictureFor(photo: RecapPhoto): string` (`R/gallery.ts`) returns an SVG data URI drawn at the photo's proportions with a ring on the face box, so build the photo without `media_url` first, then add it.
    - `face-left`: `face {x: .1, y: .2, w: .1, h: .2}` on `2000 × 1000`.
    - `face-right`: `x: .8`.
    - `face-centre`: `{x: .4, y: .15, w: .2, h: .2}` on `1000 × 1250`.
    - `face-large`: `{x: .05, y: .02, w: .9, h: .96}`.
    - `face-none`: `face: null`.
    - `no-size`: `w: null, h: null`.
    - Invented texts: short `'あした24日、%%%に会えるね'`; default `'%%%がいてくれたから、今日もがんばれたよ'`; long `'あしたも%%%に会えるって思うだけで、どんなに寒い朝でもちゃんと起きられるんだよ、ほんとうにありがとう'`; phrase `'おやすみなさい'` with `phraseCount: 128`, `date: null`.
    - `weekly`: a fixed 53-number array with zeros and one maximum.
    - `nickname: 'ゆき'`, `showNickname: true`, `blur: false`, except `blur` (`blur: true`) and `nickname-hidden` (`showNickname: false`).
  - `gallery.ts`: add `POSTER_LAYOUTS` and `galleryPosterQuery`.
  - `SlideGallery.tsx`: add `PosterGalleryPage`. Without a variant it shows an index grid of every variant drawn unscaled, each under a link `a[data-poster-shot][data-variant=<name>]` to `?view=design&poster=<layout>&variant=<name>`. With a variant it shows a single page with `data-testid="recap-gallery-poster"` and `data-ready="true"`, the `PosterView` inside a `p-6` wrapper. Fits are computed with `useMeasure` so the shots use the real fonts.
  - `DesignPage.tsx`: the component already returns early for `galleryEntryStage` and `galleryQuery` right after `const serviceId = …` (all its hooks run before those lines). Before the `galleryQuery` line add `const posterQuery = galleryPosterQuery(window.location.search); if (posterQuery) return <PosterGalleryPage {...posterQuery} serviceId={serviceId} />;`, and extend the two imports (`PosterGalleryPage` from `../features/memories/recap/SlideGallery`, `galleryPosterQuery` from `../features/memories/recap/gallery`).
  - `shoot-recap-gallery.mjs`:
    - `opts.poster = null`.
    - `--poster <layout>` is validated against `POSTER_LAYOUTS`.
    - `--poster` takes no `--player`, `--slide`, `--entry` or `--case`, with that error message.
    - `posterUrl` and `posterName` follow the `entryName` rules (size, language, `.rm`).
    - In `main`, `if (opts.poster !== null) { await shootPosters(page, opts, outDir); return; }`, where `shootPosters` opens the index, collects `a[data-poster-shot]` and, for each variant, goes to `posterUrl(opts, v)`, waits for `[data-testid="recap-gallery-poster"][data-ready="true"]`, calls `settle(page)` and screenshots that locator.
    - Update `.d.mts` (`poster: string | null`, the two functions, `POSTER_LAYOUTS`).

- [ ] **Step 5: Run and look.** Run the tests from Step 2, then `npx tsc --noEmit`, `npm run lint` and `npx vitest run src/design/guard.test.ts`. Start `npm run dev -- --port 5173 --strictPort` in the background and run `npm run shoot:recap -- --poster full` and `npm run shoot:recap -- --poster paper`, plus `--lang ja` for one layout. **Open every PNG** with the Read tool. Check that:
  - the text never touches the face box;
  - the footer is legible;
  - the bars read;
  - blur shows no recoverable photo;
  - the mask is shown when the nickname is hidden;
  - the paper text is ink on paper.

  Fix what is off and stop the dev server. List the shots looked at in the report.

- [ ] **Step 6: Commit.**

```bash
git add frontend/src/features/memories/recap/poster/PosterView.tsx frontend/src/features/memories/recap/poster/PosterView.test.tsx \
  frontend/src/features/memories/recap/poster/posterText.tsx frontend/src/features/memories/recap/poster/useMeasure.ts \
  frontend/src/features/memories/recap/poster/useFrosted.ts \
  frontend/src/features/memories/recap/__fixtures__/galleryVariants.ts frontend/src/features/memories/recap/__fixtures__/galleryVariants.test.ts \
  frontend/src/features/memories/recap/gallery.ts frontend/src/features/memories/recap/gallery.test.ts \
  frontend/src/features/memories/recap/SlideGallery.tsx frontend/src/design/DesignPage.tsx \
  frontend/scripts/shoot-recap-gallery.mjs frontend/scripts/shoot-recap-gallery.d.mts \
  frontend/src/features/memories/recap/shootRecapGallery.test.ts frontend/src/features/memories/recap/recapCopy.ts \
  frontend/src/i18n/locales/en.json frontend/src/i18n/locales/ja.json frontend/src/i18n/locales/zh-TW.json \
  frontend/src/i18n/locales/zh-CN.json frontend/src/i18n/locales/yue.json frontend/src/i18n/recap.test.ts
uv run git commit -F - <<'EOF'
feat(memories): draw the year poster in two layouts

PosterView draws the full-bleed and paper posters at 448 x 560 from a
fit, with her words through the poster text kit, a frosted photo when
blurred and the weekly bars in the footer. The design page gains a
poster gallery and the shot script a --poster flag.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
```

  Add the i18n keys PosterView reads (`recap.poster.footYear`, `withNickname`, `saidTimes`, `tagline`) **in this task**, in five locales and in `recap.test.ts`, using the table of Task 6. Move those four rows here so this commit's tests pass.

---

### Task 6: `PosterPage`, saving, logging, i18n and the entry wiring

**Files:**
- Create: `R/poster/PosterPage.tsx`, `R/poster/PosterPage.test.tsx`, `R/poster/posterSelect.ts`, `R/poster/posterSelect.test.ts`, `R/poster/usePosterScale.ts`, `R/safeMemberId.ts`
- Modify: `frontend/src/features/memories/api.ts`, `R/RecapEntry.tsx`, `R/RecapEntry.test.tsx`, `R/RecapPlayer.tsx`, `R/RecapPlayer.test.tsx`, `R/slides/common.tsx`, `R/slides/Cover.tsx`, `R/slides/Cover.test.tsx`, `R/__fixtures__/fakeSlides.tsx`, `frontend/src/features/memories/memoriesLog.ts`, `memoriesLog.test.ts`, `T/fixtures/memories_log_codes.json`, `T/test_client_log_api.py`, the five locale files, `frontend/src/i18n/recap.test.ts`, spec §8.4 ("as built"); for the gallery page (amendment 8): `R/gallery.ts`, `R/gallery.test.ts`, `R/SlideGallery.tsx`, `D/DesignPage.tsx`, `frontend/scripts/shoot-recap-gallery.mjs`, its `.d.mts`, `R/shootRecapGallery.test.ts`

**Interfaces:**
- Consumes (verified): `fetchMemberRecap(service, year, memberPath, signal?) → Promise<PollResult<RecapPayload>>`; `MemoriesFetchError(httpStatus, code)` and the private `url()` / `sendJson()` of `features/memories/api.ts`; `renderToCanvas(node, { width })`, `canvasToPng`, `savePng`, `SaveError`, `POSTER_EXPORT_WIDTH` (`R/posterImage.ts`); `Button` (`loading`, `disabledReason`), `Pill` (`selected` → `aria-pressed`), `Switch` (`checked`, `onCheckedChange`, `aria-label`), `StatusBlock` (`kind="loading" variant="inline" label surface`) from `D/primitives`; `groupScopeStyle(groupId)` (`D/groupScope.ts`); `serviceGroupId(serviceId)` (`frontend/src/config/serviceGroup.ts`); `logRecapPoster` (`memoriesLog.ts`); Task 4/5 modules; `backToRow` (the fix round's handler in `RecapEntry`: back to the list with focus on her row); `safeMemberId` (today a private `const` in `RecapEntry.tsx`).
- Produces:

```ts
// features/memories/api.ts
export interface RecapChoiceBody {
    photo: { member_path: string; message_id: number } | null;
    sentence: { member_path: string; message_id: number; text: string } | null;
}
/** Store the poster choice (204). 400 `bad_body`, 404 unknown member, 503 `store_unavailable`. */
export function putRecapChoice(service: string, year: number, member: string, body: RecapChoiceBody, signal: AbortSignal): Promise<void>;
/** Back to the app's pick (204 either way). */
export function deleteRecapChoice(service: string, year: number, member: string, signal: AbortSignal): Promise<void>;

// R/poster/posterSelect.ts
export type PosterSentence = RecapSentence | RecapPhrase;
export function sameSentence(a: PosterSentence, b: PosterSentence): boolean;   // message_id + text
export function samePhoto(a: RecapPhoto, b: RecapPhoto): boolean;              // message_id + member_path
export function slideSentence(recap: RecapPayload): { sentence: PosterSentence; photo: RecapPhoto; phraseCount: number | null };
export function nextSentence(list: readonly PosterSentence[], shown: PosterSentence): RecapSentence | null; // skips phrases; null when none
export function nextPhoto(list: readonly RecapPhoto[], shown: RecapPhoto): RecapPhoto;
export function openingPhoto(recap: RecapPayload, fitOf: (p: RecapPhoto) => PosterFit): RecapPhoto;
export function counterIndex<T>(list: readonly T[], shown: T, same: (a: T, b: T) => boolean): number | null; // 1-based, null when outside
export function choiceBody(photo: RecapPhoto | null, sentence: RecapSentence | null): RecapChoiceBody;

// R/poster/PosterPage.tsx
export type PosterSurface = 'end' | 'cover';
export interface PosterPageProps {
    recap: RecapPayload;              // poster !== null
    service: string;
    memberPath: string;
    nickname: string;                 // as entered ('' when none)
    surface: PosterSurface;
    onRecap: (next: RecapPayload) => void;   // commit a refetched payload to RecapEntry's memberLoad
    onWatchAgain: () => void;
    onBack: () => void;               // RecapEntry's backToRow
}
export const PosterPage: React.FC<PosterPageProps>;
export const CHOICE_DEBOUNCE_MS = 400;

// R/slides/common.tsx — SlideProps gains
/** Given only to a gate, and only when the recap has a poster: opens the poster page. */
onPoster?: () => void;
// R/RecapPlayer.tsx — RecapPlayerProps gains `onPoster?: () => void`; passed as `onPoster={gate ? onPoster : undefined}`.

// memoriesLog.ts
export const RECAP_POSTER_PHASES = ['open', 'close', 'layout', 'swap', 'pick', 'reset', 'choice_failed', 'save', 'save_failed', 'font_fallback'] as const;
export const RECAP_POSTER_SURFACES = ['end', 'cover'] as const;
export const RECAP_POSTER_REASONS = ['vertical_right', 'vertical_left', 'horizontal', 'covers_face', 'paper', 'sentence', 'photo', 'render_failed', 'encode_failed', 'write_failed'] as const;
export function logRecapPoster(phase: RecapPosterPhase, extra?: {
    count?: number; dropped?: number; reason?: RecapPosterReason; outcome?: string; fallback?: string;
    member_id?: string; surface?: RecapPosterSurface; error_code?: string; size?: number;
}): void;
```

**Page layout** (`PosterPage`, markup):
- Root `section aria-labelledby={headingId}` with `data-testid="poster-page"` and `className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-6 lg:flex-row"`. The breakpoint is the decided minimum width; reuse an existing app breakpoint, `lg`.
- Heading `h2 id={headingId} tabIndex={-1} ref={headingRef} className="font-display text-heading text-primary"` reading `t('recap.poster.heading')`. It is focused on mount.
- **Preview column** `div ref={previewBox} className="flex min-h-0 flex-1 items-start justify-center"`: `figure aria-label={t('recap.poster.previewLabel')}` holding a wrapper `div className="overflow-hidden rounded-recap-poster shadow-recap-card" style={{ width: 448 * scale, height: 560 * scale }}`. Inside it sits `div style={{ transform: \`scale(${scale})\`, transformOrigin: 'top left' }}` with `<PosterView …/>`. Under it is the `StatusBlock` for a pending photo: `kind="loading" variant="inline" surface="recap_poster_photo" label={t('recap.poster.preparingPhoto')}`. That `StatusBlock` shows nothing for 200 ms on its own clock (`motion.loading.reveal`).
- **Control column** `div className="flex w-full max-w-sm flex-col gap-4"`:
  1. `div role="group" aria-labelledby={layoutLabelId}` with a visible label `t('recap.poster.layoutLabel')`. It holds two `Pill`s, Full-bleed and Paper (`selected`, `aria-pressed` from `Pill`), each with a caption `p className="text-caption text-secondary"` (`layoutFullCaption` / `layoutPaperCaption`).
  2. A row of `Button variant="secondary" size="sm"`: Another sentence (`disabledReason={t('recap.poster.noOtherSentence')}` when `nextSentence` gives null) and Another photo (disabled when the list has one photo). Task 8 adds "Pick…" after them.
  3. `p data-testid="poster-status" aria-live="polite" className="text-small text-secondary"` with `t('recap.poster.counter', { photo, sentence })`. Then the placement note (`noteHorizontal` or `noteCoversFace`). In the covers-face case, a `Button variant="ghost" size="sm"` reading `t('recap.poster.usePaper')` sets the layout to paper.
  4. Two rows, each with a label `span id` and a `Switch aria-label` (same text): `blur` (off) and `showNickname` (on).
  5. `Button variant="tonal" size="sm"` for the share version (`t('recap.poster.shareVersion')`), with its hint `p text-caption text-secondary` (`shareVersionHint`). It sets blur on and the nickname off.
  6. When `!blur`: `p data-testid="poster-original-notice" className="text-small text-secondary"` (`originalNotice`).
  7. `Button variant="primary" loading={saving}` reading `t('recap.poster.save')`. This is the only accent on the page.
  8. When `recap.poster.chosen.sentence || recap.poster.chosen.photo`: `Button variant="ghost"` reading `t('recap.poster.reset')`.
  9. `Button variant="secondary"` (`watchAgain`) and `Button variant="ghost"` (`backToList`).
  10. `p data-testid="poster-error" role="alert" aria-live="assertive" className="text-small text-status-danger"`, shown only with an error (`saveFailedRender`, `saveFailedWrite`, `choiceFailed`).
- **Export copy:** `createPortal(<div aria-hidden="true" data-testid="poster-export" className="pointer-events-none fixed left-[-10000px] top-0" style={groupScopeStyle(serviceGroupId(service))}><PosterView ref={exportRef} …same props… /></div>, document.body)`. It is not transformed, it carries the group's variables, and it is mounted while the page is.
- **Keyboard:** a window `keydown` listener: `Escape` with no `[aria-modal="true"]` in the document calls `onBack()` (and logs `close`). Every control is a native button or switch, so Tab, Enter and Space work.
- **Reduced motion:** the page adds no animation. The primitives' transitions already carry `motion-reduce:`.
- **Forced colours:** the primitives handle their own states (`Pill`'s `aria-pressed` ring, `Switch`, `Button`). The preview wrapper gets `forced-colors:outline forced-colors:outline-1`, so its edge stays visible. Before using it, check that `outline` passes the guard; if it does not, follow `core/media/MediaGalleryModal.tsx`'s use of `forced-colors:` variants.

**State machine** (the core of decisions §2):

```ts
interface Draft { photo: RecapPhoto | null; sentence: RecapSentence | null }   // null = the app's pick

const fromPayload = (r: RecapPayload): Draft => {
    const s = slideSentence(r);
    return {
        photo: r.poster!.chosen.photo ? s.photo : null,
        sentence: r.poster!.chosen.sentence && s.sentence.message_id !== null ? (s.sentence as RecapSentence) : null,
    };
};

// state
const [draft, setDraft] = useState<Draft>(() => fromPayload(recap));
const [override, setOverride] = useState<{ photo?: RecapPhoto; sentence?: PosterSentence } | null>(null); // only between press and answer
const [awaiting, setAwaiting] = useState<RecapPhoto | null>(null);  // a picked photo not yet in the payload
const seq = useRef(0);          // latest press wins
const timer = useRef<ReturnType<typeof setTimeout>>();
const inflight = useRef<AbortController | null>(null);

// what is shown
const base = slideSentence(recap);
const shownSentence = override?.sentence ?? base.sentence;
const shownPhoto = override?.photo
    ?? (recap.poster!.chosen.photo ? base.photo : openingPhotoMemo);   // decisions §2 "What the page shows"

function commit(next: Draft, show: { photo?: RecapPhoto; sentence?: PosterSentence }) {
    setDraft(next);
    setOverride((o) => ({ ...o, ...show }));
    const mine = ++seq.current;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void send(next, mine), CHOICE_DEBOUNCE_MS);
}

async function send(next: Draft, mine: number) {
    inflight.current?.abort();
    const ctl = new AbortController();
    inflight.current = ctl;
    try {
        if (next.photo === null && next.sentence === null) await deleteRecapChoice(service, recap.year, memberPath, ctl.signal);
        else await putRecapChoice(service, recap.year, memberPath, choiceBody(next.photo, next.sentence), ctl.signal);
        if (mine !== seq.current) return;                         // unmounted or superseded: never refetch (see "On unmount")
        const res = await fetchMemberRecap(service, recap.year, memberPath, ctl.signal);
        if (mine !== seq.current) return;                         // a newer press owns the screen
        if (res.status === 'ok') { onRecap(res.data); setOverride(null); setDraft(fromPayload(res.data)); }
        // a skipped / failed refetch keeps the override: the choice is stored, the next open shows it
    } catch (e) {
        if (ctl.signal.aborted || mine !== seq.current) return;
        const code = e instanceof MemoriesFetchError ? (e.code ?? String(e.httpStatus)) : 'network';
        logRecapPoster('choice_failed', { error_code: code, member_id: memberId });
        setError('choice'); setOverride(null); setAwaiting(null); setDraft(fromPayload(recap));
    }
}
```

- **Another sentence:** `const n = nextSentence(recap.poster!.sentences, shownSentence); if (n) { logRecapPoster('swap', { reason: 'sentence', member_id }); commit({ ...draft, sentence: n }, { sentence: n }); }`.
- **Another photo:** the same with `nextPhoto(recap.poster!.photos, shownPhoto)` and `reason: 'photo'`.
- **Reset:** `logRecapPoster('reset')`, then `commit({ photo: null, sentence: null }, {})` with the override cleared (`setOverride(null)`), so the screen returns to the payload's base until the refetch.
- `awaiting` is set by Task 8's photo pick. While it is set, the old photo stays and the inline `StatusBlock` shows. An effect on `recap` decides (amendment 9), with `shown = slideSentence(recap).photo`:
  - `samePhoto(shown, awaiting)` and (`shown.face !== null` or `recap.faces !== 'partial'`): the payload is final for this photo, so clear `awaiting` (the photo shows).
  - `samePhoto(shown, awaiting)`, `shown.face === null` and `recap.faces === 'partial'`: its analysis is still pending (the backend did not cache that recap). Keep `awaiting` and refetch after `AWAIT_RETRY_MS = 1500` (exported constant), through the same refetch path as `send` (same `seq` check, same `onRecap`), at most `AWAIT_RETRIES = 4` times per pick; after the last one clear `awaiting` and show the photo as it is.
  - not the awaited photo (the choice went stale, or a newer press won): clear `awaiting`.
  - The retry timer is cleared on unmount and by any newer press. A retry never sends a `PUT`.
  - Tests (fake timers): pending then ready → one retry, the photo shows with its face; four `partial` answers → the photo shows after the fourth retry and no fifth request is made; `faces: 'unavailable'` with `face: null` → shows at once, no retry; unmount during a retry wait → no request after unmount.
- On unmount: `clearTimeout(timer.current)`. If a send is pending, **send its `PUT` / `DELETE` immediately** (fire and forget, not aborted), so a press made just before leaving is not lost, but **never refetch after unmount**. `fetchMemberRecap` polls under the key `recap_member` with `replace: true`, the same key `RecapEntry` uses for the next member it opens: a late refetch from this page would supersede that load, which then resolves `aborted`, and `RecapEntry` ignores an `aborted` result (`outcomeOf` returns null), so the next member would wait forever. So the unmount cleanup does `seq.current++` first, then, if a press is pending, calls `putRecapChoice` / `deleteRecapChoice` directly (not `send`) with a fresh `AbortController` it never aborts, catching and ignoring a failure. `send` checks `mine !== seq.current` again **between** the `PUT` / `DELETE` and `fetchMemberRecap` (the line in the code above), so a send already in flight finishes its write and stops before the refetch. Keep the pending draft in a ref (`pendingRef`) so the cleanup can read it.

**Fits:**

```ts
const shownNick = showNick ? nickname : '';
const measure = useMeasure(shownNick);
const columns = useMemo(() => vsplit(shownSentence.text, shownNick).lines, [shownSentence.text, shownNick]);
const fitOf = useCallback((p: RecapPhoto) => fitPoster(p, columns, (s) => packRows(columns, s, shownNick), measure), [columns, measure, shownNick]);
const fit = useMemo(() => fitOf(shownPhoto), [fitOf, shownPhoto]);
const paper = useMemo(() => fitPaper(shownPhoto, columns, measure), [shownPhoto, columns, measure]);
const [layout, setLayout] = useState<PosterLayout>(() => (fitOf(openingPhoto(recap, fitOf)).coversFace ? 'paper' : 'full'));
```

`openingPhotoMemo` is computed once on mount with the app's sentence: `useState(() => openingPhoto(recap, fitOf))`. It does not change while the fan swaps the sentence, so the photo does not jump on its own.

**Logging** (ids, codes, counts only):
- `open` on mount: `{ surface, member_id }`.
- `close` on Back, Esc and Watch again.
- `layout` when `(layout, reason, size)` changes: `{ reason: layout === 'paper' ? 'paper' : fitReason(fit), size: layout === 'paper' ? paper.size : fit.size }`.
- `swap`, `pick`, `reset` and `choice_failed` as above.
- `save` with `{ outcome, member_id }`.
- `save_failed` with `{ reason, error_code? }`.
- `font_fallback` once per code, with `count` / `dropped` for `font_truncated`.

`member_id` is `recap.member.id` passed through the same safety check `RecapEntry` uses. `safeMemberId` is a private `const` in `RecapEntry.tsx` (`/^[a-z0-9_]{1,40}$/`), and `RecapEntry` will import `PosterPage`, so move it to a small shared module, `R/safeMemberId.ts` (export `safeMemberId`), and import it in both files rather than exporting it from `RecapEntry.tsx` (that would make an import cycle). Add `R/safeMemberId.ts` to this task's files.

**Save:**

```ts
async function save() {
    if (!exportRef.current) return;
    setSaving(true); setError(null);
    try {
        let canvas: HTMLCanvasElement;
        try {
            const r = await renderToCanvas(exportRef.current, { width: POSTER_EXPORT_WIDTH });
            for (const f of r.fontFallbacks) {
                logRecapPoster('font_fallback', {
                    fallback: f, member_id: memberId,
                    ...(f === 'font_truncated' && r.fontTruncation ? { count: r.fontTruncation.needed, dropped: r.fontTruncation.truncated } : {}),
                });
            }
            canvas = r.canvas;
        } catch { logRecapPoster('save_failed', { reason: 'render_failed', member_id: memberId }); setError('render'); return; }
        let blob: Blob;
        try { blob = await canvasToPng(canvas); }
        catch { logRecapPoster('save_failed', { reason: 'encode_failed', member_id: memberId }); setError('render'); return; }
        try {
            const { outcome } = await savePng(blob, `SakaDesk ${recap.year} ${recap.member.name}.png`);
            logRecapPoster('save', { outcome, member_id: memberId });
        } catch (e) {
            const code = e instanceof SaveError ? e.code : 'export_network';
            if (code === 'export_cancelled') return;
            logRecapPoster('save_failed', { reason: 'write_failed', error_code: code, member_id: memberId });
            setError('write');
        }
    } finally { setSaving(false); }
}
```

Before the render, wait for the export image to load (`img.decode()` on `exportRef.current.querySelector('img')`, ignoring a rejection). That way the canvas never captures an empty box.

**Strings** (new keys; the four footer keys move into Task 5's commit):

| Key | zh-TW (reference) | ja | zh-CN | yue | en |
|---|---|---|---|---|---|
| `recap.cover.poster` | 海報 | ポスター | 海报 | 海報 | Poster |
| `recap.poster.heading` | 年度海報 | 年間ポスター | 年度海报 | 年度海報 | Year poster |
| `recap.poster.previewLabel` | 海報預覽 | ポスターのプレビュー | 海报预览 | 海報預覽 | Poster preview |
| `recap.poster.layoutLabel` | 版型 | レイアウト | 版式 | 版面 | Layout |
| `recap.poster.layoutFull` | 滿版 | 全面 | 满版 | 全版 | Full-bleed |
| `recap.poster.layoutFullCaption` | 字會自動避開她的臉 | 文字は彼女の顔を自動でよけます | 文字会自动避开她的脸 | 啲字會自動避開佢塊面 | The words move out of the way of her face |
| `recap.poster.layoutPaper` | 留白 | 余白 | 留白 | 留白 | Paper |
| `recap.poster.layoutPaperCaption` | 字不壓在照片上 | 文字を写真に重ねません | 文字不压在照片上 | 啲字唔會壓住張相 | The words never sit on the photo |
| `recap.poster.anotherSentence` | 換一句 | 別のひとこと | 换一句 | 換一句 | Another sentence |
| `recap.poster.anotherPhoto` | 換一張照片 | 別の写真 | 换一张照片 | 換一張相 | Another photo |
| `recap.poster.noOtherSentence` | 沒有其他句子可以換 | ほかに選べるひとことはありません | 没有其他句子可以换 | 冇其他句子可以換 | There is no other sentence to show |
| `recap.poster.noOtherPhoto` | 沒有其他照片可以換 | ほかに選べる写真はありません | 没有其他照片可以换 | 冇其他相可以換 | There is no other photo to show |
| `recap.poster.counter` | {{photo}} ・ {{sentence}} | {{photo}} ・ {{sentence}} | {{photo}} ・ {{sentence}} | {{photo}} ・ {{sentence}} | {{photo}} · {{sentence}} |
| `recap.poster.counterPhoto` | 照片 {{index}} / {{total}} | 写真 {{index}} / {{total}} | 照片 {{index}} / {{total}} | 相 {{index}} / {{total}} | Photo {{index}} / {{total}} |
| `recap.poster.counterPhotoPick` | 照片：你選的 | 写真：あなたが選んだもの | 照片：你选的 | 相：你揀嘅 | Photo: your pick |
| `recap.poster.counterSentence` | 句子 {{index}} / {{total}} | ひとこと {{index}} / {{total}} | 句子 {{index}} / {{total}} | 句子 {{index}} / {{total}} | Sentence {{index}} / {{total}} |
| `recap.poster.counterSentencePick` | 句子：你選的 | ひとこと：あなたが選んだもの | 句子：你选的 | 句子：你揀嘅 | Sentence: your pick |
| `recap.poster.noteHorizontal` | 旁邊放不下直書，改成橫書放在下方 | 横に縦書きが収まらないため、下に横書きで置いています | 旁边放不下竖排，改成横排放在下方 | 旁邊擺唔落直書，改咗橫書擺喺下面 | No room beside her for vertical text, so it sits below |
| `recap.poster.noteCoversFace` | 這張照片放滿版會擋到臉，建議用留白版 | この写真は全面だと顔に文字がかかります。余白レイアウトがおすすめです | 这张照片用满版会挡到脸，建议用留白版 | 呢張相用全版會遮到塊面，建議用留白版 | On this photo the words would cover her face, so the paper layout works better |
| `recap.poster.usePaper` | 改用留白版 | 余白レイアウトにする | 改用留白版 | 改用留白版 | Use paper |
| `recap.poster.blur` | 模糊照片 | 写真をぼかす | 模糊照片 | 模糊張相 | Blur the photo |
| `recap.poster.showNickname` | 顯示暱稱 | ニックネームを表示 | 显示昵称 | 顯示暱稱 | Show my nickname |
| `recap.poster.shareVersion` | 分享版 | 共有用 | 分享版 | 分享版 | Share version |
| `recap.poster.shareVersionHint` | 照片模糊、不顯示暱稱，適合公開分享 | 写真をぼかし、ニックネームを隠します。公開で共有するときに | 照片模糊、不显示昵称，适合公开分享 | 張相會模糊、唔顯示暱稱，啱公開分享 | Blurs the photo and hides your nickname, for sharing in public |
| `recap.poster.originalNotice` | 這張圖含有她的原始照片，請留著自己收藏 | この画像には彼女の元の写真が含まれています。ご自身で大切に保管してください | 这张图含有她的原始照片，请留着自己收藏 | 呢張圖有佢嘅原相，請留返自己收藏 | This image contains her original photo. Keep it for yourself |
| `recap.poster.save` | 儲存圖片 | 画像を保存 | 保存图片 | 儲存圖片 | Save image |
| `recap.poster.reset` | 改回 App 的選擇 | アプリの選択に戻す | 改回 App 的选择 | 改返 App 揀嘅 | Reset to the app's pick |
| `recap.poster.watchAgain` | 再看一次 | もう一度見る | 再看一次 | 再睇一次 | Watch again |
| `recap.poster.backToList` | 回到列表 | 一覧に戻る | 返回列表 | 返回列表 | Back to the list |
| `recap.poster.preparingPhoto` | 正在準備這張照片… | この写真を準備しています… | 正在准备这张照片… | 準備緊呢張相… | Preparing this photo… |
| `recap.poster.saveFailedRender` | 圖片沒能做出來，請再試一次 | 画像を作れませんでした。もう一度お試しください | 图片没能生成，请再试一次 | 整唔到張圖，請再試一次 | The image could not be made. Try again |
| `recap.poster.saveFailedWrite` | 圖片沒能存下來，請再試一次 | 画像を保存できませんでした。もう一度お試しください | 图片没能保存，请再试一次 | 儲存唔到張圖，請再試一次 | The image could not be saved. Try again |
| `recap.poster.choiceFailed` | 沒能記住這個選擇，請再試一次 | 選択を保存できませんでした。もう一度お試しください | 没能记住这个选择，请再试一次 | 記唔低呢個選擇，請再試一次 | Your choice could not be saved. Try again |
| `recap.poster.footYear` (Task 5) | {{year}} ・ {{group}} | {{year}} ・ {{group}} | {{year}} ・ {{group}} | {{year}} ・ {{group}} | {{year}} · {{group}} |
| `recap.poster.withNickname` (Task 5) | 和 {{nickname}} | {{nickname}}と | 和 {{nickname}} | 同 {{nickname}} | with {{nickname}} |
| `recap.poster.saidTimes` (Task 5) | 說了 {{count, number}} 次 | {{count, number}}回くり返した | 说了 {{count, number}} 次 | 講咗 {{count, number}} 次 | said {{count, number}} time / `_other`: said {{count, number}} times |
| `recap.poster.tagline` (Task 5) | 同じ坂道を歩いた一年 | 同じ坂道を歩いた一年 | 同じ坂道を歩いた一年 | 同じ坂道を歩いた一年 | 同じ坂道を歩いた一年 |

Amendment 1 fixes the tagline: the one Japanese line 「同じ坂道を歩いた一年」 in all five locale files, zh-TW and en included (it replaces the zh-TW and en wordings of decisions §4). It stays a key so a locale can take its own line later, and `PosterView` draws it in a `span lang="ja"`. Add `recap.poster.saidTimes` to `COUNTED_KEYS`. Add `POSTER_KEYS` (every `recap.poster.*` key above) and `'recap.cover.poster'` to `RECAP_KEYS`. Add one test: "no poster string has an exclamation mark" (`/[!！]/` over every poster key in every locale).

**Amendment 11 (after Task 5's review; governs where the text of this task differs):**
- **Fits.** The page never calls `vsplit`, `packRows`, `fitPoster` or `fitPaper` itself. `fitOf(p)` is `posterFits({ photo: p, text: shownSentence.text, nickname, showNickname }, measure).fit`, and the shown photo's `{ fit, paper }` come from one `posterFits` call (memoised on the photo, the text, the nickname as drawn and the measurer). `measure = useMeasure(posterNickname({ nickname, showNickname }))`: one measurer for the page.
- **Frost.** `const frost = useFrosted(shownPhoto.media_url, blur)` is called once by the page; `frost.url` goes to **both** `PosterView` copies (the scaled preview and the export copy) as `frosted`. In tests `vi.mock('./useFrosted')` returns `{ url, status }` objects.
  - While `blur && frost.status === 'pending'`: Save is disabled with `disabledReason={t('recap.poster.preparingBlur')}`.
  - When `blur && frost.status === 'failed'`: the poster shows no photo (the view's rule), Save is disabled with `disabledReason={t('recap.poster.blurUnavailable')}`, and `logRecapPoster('blur_failed', { member_id })` is logged once per photo. The original is never shown or saved in place of the blurred one.
  - Log vocabulary: `RECAP_POSTER_PHASES` gains `'blur_failed'` (frontend list, `T/fixtures/memories_log_codes.json`, the backend allowlist test).
  - Strings (five locales): `recap.poster.preparingBlur` — 正在模糊照片… / 写真をぼかしています… / 正在模糊照片… / 模糊緊張相… / Blurring the photo…; `recap.poster.blurUnavailable` — 這張照片無法模糊，請關閉模糊或換一張 / この写真はぼかせません。ぼかしをオフにするか、別の写真を選んでください / 这张照片无法模糊，请关闭模糊或换一张 / 呢張相模糊唔到，請關閉模糊或者換一張 / This photo cannot be blurred. Turn blur off or choose another photo.
  - Tests: Save is disabled while the frost is pending and enabled once it is ready; a failed frost disables Save, logs `blur_failed` once, and no `img` with the original URL exists in either copy; both copies receive the same `frosted` value.
- **`R/share/sharePhotos.ts`:** its comments that speak of "the share renderer" now name the poster export (Task 3's review).

- [ ] **Step 1: Failing tests.**

`R/poster/posterSelect.test.ts` covers:
- `nextSentence` wraps around, skips phrases, and returns null for a phrase-only list;
- a shown item that is not in the list starts from the first entry;
- `nextPhoto` wraps around and matches on `message_id` and `member_path`;
- `openingPhoto` returns the slide photo when `chosen.photo`, else the first vertical non-covering photo, else the first non-covering one, else `photos[0]` (fits built with `estimateMeasure`);
- `slideSentence` falls back to `sentences[0]` / `photos[0]` when a hand-built payload has no sentence slide;
- `counterIndex` returns a 1-based index, or null when the item is outside the list;
- `choiceBody` maps the two parts and nulls.

`R/poster/PosterPage.test.tsx` (msw; `vi.mock('../../../../utils/clientLog')`; `vi.mock('../posterImage', …)` with `renderToCanvas`, `canvasToPng` and `savePng` as `vi.fn`; `vi.mock('./useFrosted')`). The payload is `recapCase('full_final')`.

```tsx
it('focuses its heading on open, logs open with the surface, and Esc goes back', async () => {
    const onBack = vi.fn();
    renderPage({ onBack, surface: 'cover' });
    expect(screen.getByRole('heading', { name: '年間ポスター' })).toHaveFocus();
    expect(posterLogs()).toContainEqual(['recap_poster', expect.objectContaining({ phase: 'open', surface: 'cover' })]);
    await userEvent.keyboard('{Escape}');
    expect(onBack).toHaveBeenCalled();
});

it('shows a swapped sentence at once, sends one PUT for presses within 400 ms, then refetches', async () => {
    vi.useFakeTimers();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const puts: unknown[] = [];
    server.use(
        http.put('/api/memories/:service/recap/:year/choice', async ({ request }) => { puts.push(await request.json()); return new HttpResponse(null, { status: 204 }); }),
        http.get('/api/memories/:service/recap/:year', () => HttpResponse.json(withChosenSentence(recap, second))),
    );
    const onRecap = vi.fn();
    renderPage({ onRecap });
    const before = screen.getByTestId('poster-text').textContent;
    await user.click(screen.getByRole('button', { name: '別のひとこと' }));
    expect(screen.getByTestId('poster-text').textContent).not.toBe(before);       // at once
    await user.click(screen.getByRole('button', { name: '別のひとこと' }));
    await act(async () => { vi.advanceTimersByTime(400); });
    await waitFor(() => expect(onRecap).toHaveBeenCalledTimes(1));
    expect(puts).toHaveLength(1);                                                   // latest press only
    expect((puts[0] as { sentence: { text: string } }).sentence.text).toBe(third.text);
    vi.useRealTimers();
});

it('disables Another sentence in phrase mode with a single entry, with its reason', ...);   // recapCase('phrase_fallback'): its poster already holds one sentence, a phrase
it('reverts and says so when the PUT fails, logging the code only', ...);                   // 503 store_unavailable → role=alert text, choice_failed error_code=store_unavailable
it('Reset sends DELETE and is shown only with a choice', ...);                               // recapCase('full_chosen')
it('opens in Paper when the opening photo would cover her face', ...);                        // payload whose photos all carry a frame-filling face
it('the layout switch and the toggles have names and pressed / checked states', ...);        // getByRole('button', { name: '全面', pressed: true }), getByRole('switch', { name: '写真をぼかす', checked: false })
it('the share version sets blur on and the nickname off, and hides the original-photo line', ...);
it('saves the export copy at 1080 wide with the member file name and logs the outcome', async () => {
    await user.click(screen.getByRole('button', { name: '画像を保存' }));
    expect(renderToCanvas).toHaveBeenCalledWith(screen.getByTestId('poster-export').firstElementChild, { width: 1080 });
    expect(savePng).toHaveBeenCalledWith(expect.any(Blob), 'SakaDesk 2026 空野 ひかり.png');
    expect(posterLogs()).toContainEqual(['recap_poster', expect.objectContaining({ phase: 'save', outcome: 'handed_off' })]);
    expect(JSON.stringify(posterLogs())).not.toContain('空野');                    // never a name or a file name
});
it('a failed render keeps the page and shows one line; a font fallback is only logged', ...);
it('the export copy is outside any transformed ancestor and aria-hidden', () => {
    const exp = screen.getByTestId('poster-export');
    expect(exp.parentElement).toBe(document.body);
    expect(exp).toHaveAttribute('aria-hidden', 'true');
});
```

`R/RecapEntry.test.tsx`:
- The test `'returns to the member list after the last slide, with no poster, and logs the end'` keeps its name and its assertions. Its `serve()` default is `recapCase('standard')`, whose `poster` is already `null` in the contract fixture, so it needs no change; the poster tests below serve `recapCase('full_final')` (it has a poster) through `serve({ recap })`.
- Add `'opens the poster page after the last slide when there is a poster'`: the heading `年間ポスター` is focused, `recap_poster open surface=end` is logged, and "一覧に戻る" returns to the list with focus on her row (the fix round's behaviour).
- Add `'Watch again restarts the player at the cover'`.
- Add `'the cover offers Poster only with a poster'`. The fake gate gains a "poster" button when `onPoster` is given: update `fakeGate` in `fakeSlides.tsx` to render `<button onClick={props.onPoster}>poster</button>` only when `props.onPoster` is defined, and add `onPoster && 'poster'` to `data-callbacks`.

`R/RecapPlayer.test.tsx`: `onPoster` reaches the gate only (`data-callbacks` contains `poster` on the cover and not on later slides), and only when given.

`R/slides/Cover.test.tsx` (this file runs in zh-TW, `i18n.changeLanguage('zh-TW')` in its `beforeEach`):
- With `onPoster`, a button named `海報` follows ▶ in the tab order and calls it.
- Without `onPoster`, there is no such button.
- ▶ stays the first focusable control.

`memoriesLog.test.ts`: `emitted()` gains `'recap_poster.surface': [...RECAP_POSTER_SURFACES]` and `'recap_poster.reason': [...RECAP_POSTER_REASONS]`, and `'recap_poster.phase'` follows the new list.

`T/test_client_log_api.py`:
- Rewrite `test_recap_poster_events_are_allowlisted` with the R4 vocabulary: `open` with `surface: "end"`, `layout` with `reason: "vertical_left", size: 24`, `swap` with `reason: "photo"`, `choice_failed` with `error_code: "store_unavailable"`, `save_failed` with `reason: "write_failed", error_code: "export_too_large"`, and `font_fallback`.
- Keep `test_recap_poster_rejects_file_names`.

- [ ] **Step 2: Run, expect failures.** `npx vitest run src/features/memories/recap src/features/memories/memoriesLog.test.ts src/i18n/recap.test.ts`.

- [ ] **Step 3: Implement.**
  - **Client:** add `putRecapChoice` and `deleteRecapChoice` to `features/memories/api.ts`, next to `putAlbumCover`: `sendJson('PUT', url(service, \`/recap/${year}/choice\`, { member }), body, signal)`.
  - **Logs:** apply the `memoriesLog.ts` lists and `logRecapPoster`'s doc comment, rewritten to the new vocabulary (the `skip` / `replay` phases are removed). Update `T/fixtures/memories_log_codes.json` (`"recap_poster.phase"` replaced, `"recap_poster.surface"` and `"recap_poster.reason"` added). Check `utils/clientLog.ts` for `size` in `ClientLogFieldKey`: it is already there, so no change.
  - **Player:** `SlideProps.onPoster` with its doc comment. In `RecapPlayer`, the prop and `onPoster={gate ? onPoster : undefined}`.
  - **Cover:** in the action row, after the hint paragraph, add `{onPoster && <Button variant="ghost" size="sm" onClick={onPoster} data-testid="cover-poster" className="pointer-events-auto ml-auto text-stage-14">{t('recap.cover.poster')}</Button>}`. It is visually apart from ▶ (pushed right by `ml-auto`), carries less emphasis, and stays visible under forced colours because it is a native button with text.
  - **Entry:**

```tsx
type View = { kind: 'player' } | { kind: 'poster'; surface: PosterSurface };
const [view, setView] = useState<View>({ kind: 'player' });
// openMember(...) also does setView({ kind: 'player' })
...
if (view.kind === 'poster' && data.poster) {
    return (
        <PosterPage
            key={selected}
            recap={data}
            service={service}
            memberPath={selected}
            nickname={nickname?.trim() ?? ''}
            surface={view.surface}
            onRecap={(next) => setMemberLoad({ path: selected, load: { status: 'ok', data: next } })}
            onWatchAgain={() => { setRun((n) => n + 1); setView({ kind: 'player' }); }}
            onBack={backToRow}
        />
    );
}
return (
    <RecapPlayer
        key={`${selected}:${run}`}
        recap={data}
        nickname={resolvedNickname}
        serviceId={service}
        onClose={backToRow}
        onEnd={data.poster ? () => setView({ kind: 'poster', surface: 'end' }) : backToRow}
        onPoster={data.poster ? () => setView({ kind: 'poster', surface: 'cover' }) : undefined}
    />
);
```

    Replace the comment "the poster arrives in a later wave" with what the code does. Update the component's JSDoc: "The end of the story opens the poster page when the recap has one, else returns to the member list."
  - **Page:** implement `posterSelect.ts`, `usePosterScale.ts` (the `useStageScale` pattern for 448 × 560: `Math.min(width / 448, height / 560, 1)`, 1 without `ResizeObserver`) and `PosterPage.tsx` as specified above.
  - **Gallery page (amendment 8):** the page must be lookable without a backend. Write the tests first.
    - `gallery.test.ts`: `galleryPosterPageCase('?view=design&posterPage=full_final')` gives `'full_final'`; `posterPage=phrase_fallback` gives `'phrase_fallback'`; `posterPage=standard` (a case with no poster) and a search with no `posterPage` give `null`.
    - `shootRecapGallery.test.ts`:

```ts
    it('shoots the poster page with --poster-page', () => {
        const opts = parseArgs(['--poster-page', 'full_final', '--viewport', '960x640', '--lang', 'en', '--forced-colors']);
        expect(posterPageUrl(opts)).toBe('http://localhost:5173/?view=design&lang=en&posterPage=full_final');
        expect(posterPageName(opts)).toBe('poster-page-full_final@960x640.en.fc.png');
        expect(posterPageName(parseArgs(['--poster-page', 'phrase_fallback']))).toBe('poster-page-phrase_fallback.png');
        expect(posterPageName(parseArgs(['--poster-page', 'full_final', '--keys', 'Tab,Tab,Enter']))).toBe('poster-page-full_final-TabTabEnter.png');
        expect(() => parseArgs(['--poster-page', 'standard'])).toThrow('--poster-page is one of full_final, phrase_fallback');
        expect(() => parseArgs(['--poster-page', 'full_final', '--poster', 'full'])).toThrow('--poster-page takes no --poster, --player, --slide, --entry or --case');
        expect(() => parseArgs(['--poster-page', 'full_final', '--keys', 'Tab,F5'])).toThrow('--keys takes Tab, Shift+Tab, Enter, Space, Escape');
        expect(() => parseArgs(['--keys', 'Tab'])).toThrow('--keys needs --poster-page');
    });
```

      (If the existing URL or name helpers order their parts differently from these literals, follow the helpers and correct the literals: `entryUrl` / `entryName` are the model. `.fc` comes after `.rm`.)
    - `gallery.ts`: `export const POSTER_PAGE_CASES = ['full_final', 'phrase_fallback'] as const;`, `export type PosterPageCase = (typeof POSTER_PAGE_CASES)[number];` and `galleryPosterPageCase(search: string): PosterPageCase | null`, written like `galleryEntryStage`.
    - `SlideGallery.tsx`: `export const PosterPageShot: React.FC<{ recapCase: PosterPageCase; serviceId: string }>`. It takes the case's payload through `payloadOf` and `galleryRecap` (as `SlideGalleryPage` does) and keeps it in state, so `onRecap` can replace it. It renders the real `PosterPage` with `service={serviceId}`, `memberPath` = the member path the fixture's poster photos carry, `nickname={galleryNickname(recapCase, GALLERY_NICKNAME)}`, `surface="end"`, `onRecap={setRecap}`, and no-op `onWatchAgain` / `onBack`. The wrapper is `div data-testid="recap-gallery-poster-page" data-ready="true"` filling the window (`flex h-screen w-screen`), with the group scope (`groupScopeStyle(serviceGroupId(serviceId))`) and the same surface class the page sits on in the app (read where `RecapEntry` is mounted in the Memories feature for it; do not invent a colour). Add its line to the file's header comment, next to `recapEntry`.
      No backend answers on the design page, so a swap ends in the inline `choiceFailed` line after the debounce. That is the error state's real look, and Step 4 shoots it once.
    - `DesignPage.tsx`: next to the `galleryEntryStage` early return add `const posterPageCase = galleryPosterPageCase(window.location.search); if (posterPageCase) return <PosterPageShot recapCase={posterPageCase} serviceId={serviceId} />;` and extend the two imports.
    - `shoot-recap-gallery.mjs` and its `.d.mts`:
      - `opts.posterPage = null`, `opts.forcedColors = false`, `opts.keys = []`.
      - `--poster-page <case>` is validated against `POSTER_PAGE_CASES` (a constant in the script, like `ENTRY_STAGES`); it takes no `--poster`, `--player`, `--slide`, `--entry` or `--case`.
      - `--forced-colors` works with every mode: the page is emulated with `page.emulateMedia({ forcedColors: 'active' })` before the first `goto`, and every `…Name` helper appends `.fc` after `.rm`.
      - `--keys <list>` (comma-separated, each one of `Tab`, `Shift+Tab`, `Enter`, `Space`, `Escape`) needs `--poster-page`; the name gains `-` and the keys joined with nothing between them (`Shift+Tab` written `ShiftTab`).
      - `posterPageUrl(opts)` and `posterPageName(opts)` follow `entryUrl` / `entryName`.
      - In `main`: `if (opts.posterPage !== null) { await shootPosterPage(page, opts, outDir); return; }`. `shootPosterPage` goes to the URL, waits for `[data-testid="recap-gallery-poster-page"][data-ready="true"]`, calls `settle(page)`, presses the keys in order with `page.keyboard.press` (`Space` is `' '`), waits 700 ms when any key was pressed (longer than the 400 ms debounce), and saves the whole window.
      - Update the usage comment at the top of the script.
  - **Spec §8.4:** add an "as built" sentence: the page, its controls, the 400 ms debounce, the export copy in a portal and the file name.

- [ ] **Step 4: Run.**
  - Frontend: `npx tsc --noEmit`, `npm run lint`, `npx vitest run` (whole) and `npm run build`.
  - Backend: `uv run pytest -q -p no:cacheprovider` (whole).
  - Then the dev server (`npm run dev -- --port 5173 --strictPort` in the background; never a backend, and never a real archive: amendment 4). Shoot, with `npm run shoot:recap -- …`:
    - `--poster-page full_final` (default window) and `--poster-page full_final --viewport 960x640` (the narrow layout: one column, nothing cut off, the page scrolls);
    - `--poster-page phrase_fallback` (one sentence: "Another sentence" is disabled with its reason);
    - `--poster-page full_final --lang en` and `--lang ja` (the control labels fit);
    - `--poster-page full_final --forced-colors`;
    - `--poster-page full_final --keys Tab,Tab,Tab` (a focus ring on a control), then one more `--keys` run that ends with `Enter` on "Another photo" (count the Tabs on the first shot): the poster shows the next photo at once and the inline error line appears, because no backend answers;
    - `--player --slide cover` on `full_final` (the cover's Poster shortcut on the gate).
  - **Open every PNG** with the Read tool and say in the report what is on each: the preview's size and edge, the controls' order and wrapping, the one accent (Save), the focus ring, the error line's place, and anything cut off or overlapping. Fix what is wrong and shoot again. Stop the server.
  - Focus return to her row after Back is covered by `RecapEntry.test.tsx`; the design page has no member list to return to.

- [ ] **Step 5: Commit** (two commits if the diff is large: first the log vocabulary, client and player props; then the page and the entry).

```bash
uv run git commit -F - <<'EOF'
feat(memories): open the year poster page after the recap

The end of the story, or Poster on the cover, opens a page with the
poster preview and its controls: layout, swap, blur, nickname, the
share version and Save. Each swap is stored with a PUT and the page
refetches the recap, so the payload stays the only source of truth.
Save renders an unscaled copy to a 1080 x 1350 PNG.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
```

---

### Task 7: The picker lists (backend)

**Files:**
- Modify: `M/recap_text.py`, `M/recap_choice.py`, `M/recap_slides_base.py`, `M/recap_inputs.py`, `M/recap.py`, `backend/api/memories.py`, `T/test_memories_recap_choice.py`, `T/test_memories_recap_text.py`, `T/test_memories_recap_rules_version.py`, `R/api.ts`, spec §8.3 / §9

**Interfaces:**
- Consumes (verified): `recap_text._read_message` (the `scored.score <= 0: continue` branch), `YearText`; `recap_photos.base_score(p)` and the private `recap_photos._is_her(p)` (the same rule as the served `is_her`: `faces.her >= faces.her_min`; `Photo` itself has no `is_her` field); `recap_inputs._photo`, `attach_faces(extra=)` (Task 2), `build_inputs`; `recap._room_indexes`, `_faces_token`, `_token_failed`, `_face_worker`, `_data_hash`, `phase_flags`; API helpers.
- Produces:

```python
# recap_text.YearText
starred_low: list[Line] = field(default_factory=list)   # ★ sentences scoring <= 0 (not rejected), message order

# recap_slides_base.SlideInputs
extra_photos: tuple[Photo, ...] = ()   # the period's other pictures with stored faces (picker builds only)

# recap_inputs.build_inputs(..., more_photos: bool = False)

# recap_choice
PHOTO_PAGE = 48
SENTENCE_PAGE = 50
FILTER_MAX = 40
def picker_photos(inp: SlideInputs) -> list[Photo]: ...
def picker_sentences(inp: SlideInputs) -> list[Line]: ...
def filter_sentences(lines: Sequence[Line], q: str) -> list[Line]: ...
def page(items: Sequence[T], offset: int, size: int) -> tuple[list[T], int | None]: ...

# recap
@dataclass(frozen=True)
class PickerLists:
    photos: tuple[dict[str, Any], ...]      # photo_json
    sentences: tuple[Line, ...]             # filtered per request, then line_json
    inp_paths: Mapping[str, str]            # for line_json at serve time
async def build_picker_lists(service, service_data_dir, summary, year, *, now) -> PickerLists: ...
```

```
GET /api/memories/{service}/recap/{year}/photos?member=&offset=0
  → {"items": [Photo], "total": int, "next_offset": int | null}         (page 48)
GET /api/memories/{service}/recap/{year}/sentences?member=&q=&offset=0
  → {"items": [Sentence], "total": int, "next_offset": int | null}      (page 50; total after the filter)
  offset: 0–100000 else 400; q: ≤ 40 chars after strip else 400 (`bad_query`); q never logged (its length is)
```

Order rules (in `recap_choice`):
- **Photos:** every picture item of the period with a media file, from the pool (`inp.photos`, sized and faced) and `inp.extra_photos` (rows only, no file opened). Sort key: group 0 for ★ (date descending, then `message_id` descending); group 1 for `is_her` (`base_score` descending, then date descending, then `message_id` descending); group 2 for the rest (date descending, then `message_id` descending).
- **Sentences:** `year_text.candidates` plus `year_text.starred_low`, without the lines whose `sig` is longer than `recap_text.POSTER_SIG_MAX` (amendment 10; the app's own pick in `recap_text` uses the same constant instead of its literal `64`), de-duplicated on `(key, text)`. Sort key `(not favorited, -score, -date.toordinal(), -key[1], text)`.
  - Tests: a candidate whose `sig` has exactly `POSTER_SIG_MAX` characters is listed and one with one more is not (both for a scored candidate and for a ★ line of `starred_low`); the app's own sentence picks are unchanged by the rename (the existing tests of the pick still pass untouched).
- **Filter:** `unicodedata.normalize("NFKC", q.strip()).casefold()` is a substring of the same normal form of the line's text. An empty `q` keeps everything.

- [ ] **Step 1: Failing tests.**
  - In `test_memories_recap_text.py`: a ★ message whose sentence scores ≤ 0 (a plain greeting, invented) lands in `starred_low`, not in `candidates`. Every pre-existing assertion still holds, so `candidates`, `sentences`, phrases and notes are unchanged by construction.
  - In `test_memories_recap_choice.py`:
    - the photo order (★ first, then her photos by score, then newest first);
    - every picture of the period is listed, `total` included;
    - a photo outside the pool carries `w` / `h` / `face` from a stored row and null without one;
    - no image file is opened for extras (monkeypatch `recap_photos.image_size` to count calls during `build_picker_lists` and assert the count equals the pool's size);
    - the sentence order and de-duplication;
    - the filter (NFKC: `ＡＢＣ` matches `abc`; casefold);
    - paging (`next_offset` null on the last page; offset past the end gives empty items);
    - route errors (offset −1 and 100001 → 400; `q` of 41 characters → 400; unknown member → 404);
    - the cache: a second call does not rebuild (count `build_inputs` calls), a data change (a new message in the room) rebuilds, and a stored choice does not (the picker build passes no choice and hashes `"-"`, so its lists never depend on the row);
    - `q` never appears in any log, while `q_len` does.

- [ ] **Step 2: Run, expect failures.**

- [ ] **Step 3: Implement.**
  - `recap_text._read_message`: replace `if scored.score <= 0: continue` with:

```python
        if scored.score <= 0:
            if msg.favorited:
                yt.starred_low.append(
                    Line(text=sen.strip(), date=msg.jst_date, key=msg.key, score=scored.score,
                         tags=scored.tags, sig=key, favorited=True)
                )
            continue
```

    Add the field to `YearText` with a comment: "★ sentences scoring <= 0, for the sentence picker only (never a slide)".
  - `recap_inputs.build_inputs(..., more_photos=False)`: when true, every picture item of the period that is not in the pool and not the chosen extra is appended to `extra` unsized (`_photo(item)`). The resulting faced extras (beyond the chosen one) go to `SlideInputs.extra_photos`.
  - `recap.build_picker_lists`:
    1. Resolve the person and rooms as `build_member_recap` does.
    2. Compute `data_hash = _data_hash(..., token, "-")` when the build is cacheable.
    3. Look up `_PICKER_CACHE[(service, person, year)]`, an `OrderedDict` capped at 4 entries and keyed by that hash.
    4. On a miss, run in a worker thread the `_build_sync` preamble (window, own, period) and `ri.build_inputs(..., faces_model=model, faces_settled=True, more_photos=True)`, with no face jobs queued and no wait.
    5. Return `PickerLists`.

    A member-year without a period gives empty lists. Log `recap.picker_built member_id year photos sentences elapsed_ms` and `recap.picker_cache outcome=hit|miss`.
  - Routes in `api/memories.py`, after the choice routes. The house style for a bad query value is a logged 400 (`_check_year`, `_check_month`: `logger.warning("memories.api.reject", reason=…)` then `HTTPException(400)`), and Step 1's tests expect 400, so validate by hand: `offset: int = Query(0)`, then a helper `_check_offset(offset)` that rejects outside 0–100000 with `reason="bad_offset"`, and `q: str = Query("")` with `len(q.strip()) <= recap_choice.FILTER_MAX` else `reason="bad_query"` (detail `bad_query`). A non-integer `offset` is still FastAPI's 422; that is fine. There is no `_bad_query()` helper today. They log `memories.api.picker kind=photos|sentences member_id offset q_len total`.
  - `RULES_VERSION = 30`, then re-pin as in Task 2 Step 9: `uv run ruff format backend` first, then the ratchet test, which prints `PINNED = (30, '…')` because 30 is above the pinned 29. Pin after the last edit to any rule module (`recap_text.py`, `recap_slides_base.py`, `recap_inputs.py`, `recap.py` and `recap_choice.py` all change in this task).
  - Frontend types in `R/api.ts`: `export interface RecapPickerPage<T> { items: T[]; total: number; next_offset: number | null }`.
  - Spec §8.3 / §9: the two routes "as built" (page sizes, order, filter, cache).

- [ ] **Step 4: Run.** `uv run pytest -q -p no:cacheprovider` (whole; 100 % on the recap modules), the ruff/mypy trio, then `cd frontend && npx tsc --noEmit && cd ..`. If the contract fixture changes (it should not: `starred_low` is not served), stop and investigate.

- [ ] **Step 5: Commit.**

```bash
uv run git commit -F - <<'EOF'
feat(memories): list her photos and sentences for the poster picker

Two paged routes serve every picture of her period (starred first,
then hers by score, then newest) and every candidate sentence plus
the starred ones, with an NFKC filter. Faces come from the store
without opening files; both lists are cached per member-year and
data state. RULES_VERSION 30.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
```

---

### Task 8: `PosterPicker` (frontend)

**Files:**
- Create: `R/poster/PosterPicker.tsx`, `R/poster/PosterPicker.test.tsx`
- Modify: `frontend/src/features/memories/api.ts`, `R/poster/PosterPage.tsx`, `R/poster/PosterPage.test.tsx`, the five locale files, `frontend/src/i18n/recap.test.ts`

**Interfaces:**
- Consumes (verified): `Modal` (`isOpen`, `onClose`, `title`, `closeLabel`, `toolbar`, `header`), `Pill`, `Input` (`D/primitives/Field.tsx`), `StatusBlock` (`kind` `loading` / `empty` / `error`, `variant="dialog"`), `Button`; `MemoryThumb` (`message: {type, media_url}`, `px`, `className`) from `features/memories/shared/MemoryThumb.tsx`; Task 7's routes and `RecapPickerPage<T>`.
- Produces:

```ts
// features/memories/api.ts
export function fetchRecapPhotos(service: string, year: number, member: string, offset: number, signal: AbortSignal): Promise<RecapPickerPage<RecapPhoto>>;
export function fetchRecapSentences(service: string, year: number, member: string, q: string, offset: number, signal: AbortSignal): Promise<RecapPickerPage<RecapSentence>>;

// R/poster/PosterPicker.tsx
export interface PosterPickerProps {
    isOpen: boolean;
    service: string; year: number; memberPath: string; nickname: string;
    onClose: () => void;                       // focus returns to "Pick…" (the Modal restores focus to its opener)
    onPickPhoto: (photo: RecapPhoto) => void;
    onPickSentence: (sentence: RecapSentence) => void;
}
export const PosterPicker: React.FC<PosterPickerProps>;
export const FILTER_DEBOUNCE_MS = 250;
```

**Markup:**
- A `Modal` titled `t('recap.picker.title')`, `closeLabel={t('common.close')}`, `header="plain"`.
- The `toolbar` holds the two tabs, Photos and Sentences, following the tab pattern of `core/media/MediaGalleryModal.tsx` (amendment 2, open point 9), not `Pill`: `Pill` sets `aria-pressed={selected}` before spreading `...rest`, but a tab must not carry `aria-pressed`. So: a `div role="tablist" aria-label={t('recap.picker.title')} onKeyDown` (← / → move and select, as `onTabsKeyDown` there), each tab a native `button type="button" role="tab" id aria-selected tabIndex={selected ? 0 : -1}`, and the panel a `div role="tabpanel" aria-labelledby` the selected tab's id. The tabs carry visible text (`recap.picker.tabPhotos` / `tabSentences`), so no `aria-label`.
- **Photos tab:**
  - `ul className="grid grid-cols-4 gap-2"`. Each item is a `button aria-label={t('recap.picker.photoLabel', { date })}` holding `MemoryThumb message={{ type: 'picture', media_url }} px={96} className="aspect-square w-full rounded-sm object-cover"`. A ★ photo has a `Star` icon in `text-semantic-star` and an sr-only `t('recap.picker.starred')`.
  - "Load more" (`Button variant="secondary"`) is shown while `next_offset !== null`.
  - First load: `StatusBlock kind="loading" variant="dialog" surface="recap_picker"`. An error gives `StatusBlock kind="error" onRetry`.
- **Sentences tab:**
  - `Input type="search" aria-label={t('recap.picker.filter')}` with a 250 ms debounce. A new query resets to offset 0 and aborts the previous request.
  - `ul` of `button` rows. Each row is her text through `HerText` (`text`, `nickname`, `as`, `className`; it has no `lang` prop, so wrap it in a `span lang="ja"`; a blank nickname shows the mask) plus its date in `text-caption text-secondary`, and ★ as above.
  - An empty result gives `StatusBlock kind="empty" title={t('recap.picker.empty')}`.
- **Choosing** closes the dialog and calls `onPickPhoto` / `onPickSentence`. In `PosterPage`:
  - a sentence goes through `commit({ ...draft, sentence }, { sentence })` and logs `pick` with `reason: 'sentence'`;
  - a photo sets `awaiting = photo` and calls `commit({ ...draft, photo }, {})`, logging `pick` with `reason: 'photo'`. There is no override for the photo: it shows once the payload carries it as final (Task 6's `awaiting` effect and amendment 9: while the payload carries it with `face: null` and `faces === 'partial'`, the page retries on its own).
- `PosterPage` renders `Button variant="secondary" size="sm"` "Pick…" (`t('recap.poster.pick')`) after Another photo, with a ref that the `Modal` returns focus to.

**Strings:**

| Key | zh-TW | ja | zh-CN | yue | en |
|---|---|---|---|---|---|
| `recap.poster.pick` | 自選… | 自分で選ぶ… | 自选… | 自己揀… | Pick… |
| `recap.picker.title` | 自選 | 自分で選ぶ | 自选 | 自己揀 | Pick |
| `recap.picker.tabPhotos` | 照片 | 写真 | 照片 | 相 | Photos |
| `recap.picker.tabSentences` | 句子 | ひとこと | 句子 | 句子 | Sentences |
| `recap.picker.loadMore` | 載入更多 | さらに読み込む | 加载更多 | 載入更多 | Load more |
| `recap.picker.filter` | 篩選句子 | ひとことを絞り込む | 筛选句子 | 篩選句子 | Filter sentences |
| `recap.picker.empty` | 沒有符合的句子 | 当てはまるひとことはありません | 没有符合的句子 | 冇符合嘅句子 | No sentence matches |
| `recap.picker.starred` | 你收藏的 | お気に入り | 你收藏的 | 你收藏嘅 | Starred |
| `recap.picker.photoLabel` | {{date}} 的照片 | {{date}}の写真 | {{date}} 的照片 | {{date}} 嘅相 | Photo from {{date}} |
| `recap.picker.loadFailed` | 清單沒能載入 | 一覧を読み込めませんでした | 列表没能加载 | 載入唔到清單 | The list could not be loaded |

**Amendment 12 (after Task 6's review; governs where the text of this task differs):**
- **No choice logic in the page.** `PosterPage` already holds `const choice = usePosterChoice(…)`. The picker's `onPickSentence` is `choice.pickSentence` and its `onPickPhoto` is `choice.pickPhoto`: they show a sentence at once, hold a picked photo until the payload carries it, store the pick, log `pick` and run the wait (`photo_wait`). The "Choosing" bullet's `commit(…)` / `awaiting = photo` text describes what the hook does; this task writes none of it.
- **Remove the test seam.** `pickRef` and `PosterPickHandle` leave `PosterPage`. The page tests that used them drive their pick through the dialog (msw serves the two list routes); a test that needs only the machine may use `renderHook(usePosterChoice)` instead. No test-only prop remains on the page.
- **Names.** Where the test list says `MediaTile`, it means `MemoryThumb` (the Markup section governs).
- **A list that fails to load leaves a breadcrumb.** If the picker loads through `useMemoriesQuery`, its `memories_load` line is the breadcrumb. Otherwise log a new `recap_poster` phase `picker_failed` with `reason: 'photo' | 'sentence'` and `error_code` (vocabulary in `memoriesLog.ts`, `T/fixtures/memories_log_codes.json` and the backend allowlist test). Never the query text; its length may be logged as `count`.
- **Layout.** "Pick…" joins the wrap row after Another photo. The page is two columns from `md`: at 960 × 640 every control down to "back to the list" must still be on screen without scrolling (shoot it).
- **Shots.** The gallery's poster page has no backend. The shot script answers the picker's two list routes from the fixture case's `poster.photos` / `poster.sentences` with Playwright's `page.route` (the shot tool only; no product code knows about it), behind a flag `--picker photos|sentences`, and gives the thumbnails the gallery's placeholder picture the same way. Shoot both tabs, the dialog in forced colours, and one keyboard run (← / → between the tabs, Enter on a row). If routing the thumbnails needs more than a small addition to the script, shoot the Sentences tab and the loading, empty and error states only and say so in the report: the photo grid is then checked on the Windows build (Task 9).

- [ ] **Step 1: Failing tests** (msw for the two routes):
  - the dialog opens on "Pick…" with the Photos tab selected;
  - the thumbnails use the thumbnail route (`MediaTile` with `px`), never the original file;
  - ★ shows `text-semantic-star`;
  - Load more appends;
  - the Sentences filter waits 250 ms (fake timers), sends `q`, and an empty result shows the empty state;
  - choosing a sentence closes the dialog, shows the sentence at once and sends one PUT;
  - choosing a photo closes the dialog, keeps the old photo with "この写真を準備しています…" until the refetched payload carries the new one, then shows it;
  - Esc closes the dialog only, not the page (the page's Esc handler ignores it while `[aria-modal="true"]` exists);
  - focus returns to "Pick…";
  - the picker never logs `q`.
- [ ] **Step 2: Run, expect failures.**
- [ ] **Step 3: Implement** as specified.
- [ ] **Step 4: Run** `npx tsc --noEmit`, `npm run lint`, `npx vitest run` (whole), `npm run build`, and the backend suite (whole). Do one dev-server pass on the picker with real fixture data, and open the screenshots.
- [ ] **Step 5: Commit.**

```bash
uv run git commit -F - <<'EOF'
feat(memories): pick any photo or sentence for the poster

Pick... opens a dialog with her photos as thumbnails and a filterable
list of her sentences, starred ones first. A picked sentence shows at
once; a picked photo shows once the refetched recap carries it, with
a short preparing line until then.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
```

---

### Task 9: Wave verification (controller)

Commands and checks only; no code.

1. Run the whole backend suite with coverage: `uv run pytest -q -p no:cacheprovider --cov=backend/services/memories --cov-report=term-missing`. `recap*.py`, `recap_choice.py`, `faces/*` and `user_store.py` must be at 100 %. Then `uv run ruff check backend`, `uv run ruff format --check backend` and `uv run mypy backend`.
2. Frontend: `cd frontend && npx tsc --noEmit && npm run lint && npx vitest run && npm run build && cd ..`.
3. Ratchet and fixture: `test_memories_recap_rules_version.py` passes at `(30, …)`, and `git diff --stat` of `recap_v7.json` shows only `chosen` keys and the `full_chosen` case since R3b.
4. Run a log scan over the wave's new code: `timeout 60 grep -rnE "logger\.(info|warning)\(|logRecapPoster\(" backend/services/memories/recap_choice.py backend/api/memories.py frontend/src/features/memories/recap/poster`. Read every call. None may carry a text, a name, a nickname, a person key, a path, a file name or `q`.
5. Gallery shots: `--poster full`, `--poster paper`, one `--lang` each of ja / en / yue, and `--reduced-motion`. Open every PNG.
6. Windows verify build on real data, reusing the Windows login and closing the installed app first. Build from this branch the way the earlier rc builds were made (`C:\D\saka-verify`). On two members (one with a portrait-heavy year, one with a phrase-mode sentence), check:
   - the end opens the poster;
   - the cover's Poster opens it;
   - swapping is instant and survives a reopen;
   - Reset works;
   - Pick… → photo shows after "Preparing this photo…";
   - the sentence slide shows the choice on the next play;
   - blur and the share version produce a file with no recoverable photo;
   - Save writes `SakaDesk {year} {name}.png` at 1080 × 1350;
   - keyboard-only operation works, and so do Esc and focus return;
   - Narrator reads the toggles, the layout switch and the status line;
   - high contrast works;
   - 125 % / 150 % scaling works.

   Read the log file afterwards from the verify copy's data folder, `C:\D\saka-verify\appdata\logs` (amendment 4; never the live `AppData\Local\SakaDesk`), by exact path only, never by a scan under `/mnt/c`. It must have no text, name or path in `recap_poster`, `recap.choice_*`, `memories_user_store` or `memories.api.picker` lines.

## Out of scope

- A poster on the members list, a poster per member without a recap, and posters for other years than the one opened.
- Sharing to a network or a clipboard. Save writes a local file only.
- Editing the sentence text, fonts or colours. Choosing among more than two layouts.
- A face check for a photo that has no stored row when faces are off (it shows with the no-face crop).
- `word-break: auto-phrase` and any phrase library for horizontal rows.
- Re-ranking the app's own pick from the fan's choices.
- CHANGELOG: the recap 2.0 entry is written once, at the branch's PR.

## Self-review

**Spec coverage**
- §7.11: the passive slide (Task 6 keeps `Sentence.test.tsx`'s "nothing focusable" assertion untouched) and the rewritten bullet 3 (Task 2).
- §8.1: layouts and footer (Tasks 4 and 5).
- §8.2: placement (Task 4).
- §8.3: swap (Task 6), pick (Tasks 7 and 8), storage (Task 1), resolve and apply (Task 2).
- §8.4: toggles, share version, frost, notice and Save (Tasks 5 and 6); removals (Task 3).
- §9: `poster.chosen`, the choice routes (Task 2), the picker routes (Task 7), `/photo-face` dropped (Task 2).
- §10: the cache digest and "thirteen" (Task 2).
- §12: logs (Tasks 2, 6 and 7), i18n (Tasks 5, 6 and 8), design system (Task 4).
- §13: verification (Task 9).

**Placeholder scan**
- The two fix-round look-ups are resolved: `backToRow` and `R/slides/kit/stage.ts` (amendment 7).
- Task 2's bad-body table uses `<own>`, `<other room>` and `<401 chars>`, with an instruction to build them in the test.
- Task 2's phrase test uses message 1 of `phrase_rows()`, with a one-time check that it splits into that one sentence inside the period.
- Task 4's hand-computed comments and table rows were checked against Step 5's code on 2026-12-18 (one row corrected); the instruction to re-verify stays for any row an implementer adds.
- There is no "TBD" anywhere.

**Type and name consistency**
- `RecapChoice` (Task 1) is used by `recap_choice.token`, `photo_item` and `sentence_line` (Task 2).
- `SlideInputs.chosen_photo` / `chosen_line` are produced by `build_inputs` and read by `apply`.
- `poster.chosen` ↔ `RecapPosterChosen` ↔ `contract.test.ts`.
- `PosterFit` / `PaperFit` / `Measure` are shared by `fitPoster.ts`, `PosterView`, `useMeasure` and `PosterPage`.
- `RECAP_POSTER_*` lists ↔ the fixture keys ↔ `test_client_log_api.py`.
- `putRecapChoice` / `deleteRecapChoice` ↔ the routes' body.
- `RecapPickerPage<T>` ↔ the picker routes.

**Inherited points (11)**
1. Poster as a page → Decision 1, Task 6.
2. Passive slide → Decision 1, Task 6.
3. One source of truth → Decision 2, Task 6 state machine.
4. Late apply → Decision 3, Task 2.
5. Storage → Decision 4, Task 1.
6. Resolving / stale → Decision 5, Task 2.
7. Faces of a chosen photo → Decision 6, Task 2.
8. No `/photo-face` → Decision 7, Task 2 spec edit.
9. Cache digest → Decision 8, Task 2.
10. Fit-size utility, no ladder steps → Decision 10, Task 4.
11. Removal and export kinds → Decisions 15–16, Task 3.

**Code-map questions (16)**
- Where the choice is read (`build_member_recap`, before the cache read).
- How a member path maps to a room (`inp.paths` inverted).
- Which splitter validates a sentence (`heart.sentence_spans` on `normalise_newlines`).
- How the chosen photo gets faces without changing the pool's identity (separate `xrows`, pool `ident`).
- Where its job joins (`face_jobs_for`).
- Where `apply` runs (end of `build_slides`).
- What `poster_block` returns (`chosen` default).
- Where `_data_hash` gains the token.
- How routes validate (`_read_capped`, `_store_guard`, `bad_body`).
- What `ExportKind` callers exist (Task 3 Step 1).
- Where the cover gets its shortcut (`SlideProps.onPoster`, gate only).
- How `RecapEntry` switches views (`view` state).
- Which measurer runs in jsdom (the estimate).
- How the export avoids transforms and keeps the group colours (body portal with `groupScopeStyle`).
- Where logs codes are mirrored (three places).
- How the picker gets faces without opening files (`attach_faces(extra=)` with rows only, `more_photos`).

## Open points for the controller

1. **Real member names in tests.** `T/test_memories_export.py` and `R/posterImage.test.ts` carry a real member's name in file-name cases. Task 3 replaces them with invented names because it edits both files. *Recommendation:* keep that in Task 3, and grep the rest of the repo once in Task 9: `timeout 60 grep -rn "<the real surname>" backend frontend/src` with the name the controller knows.
2. **`overlap` unit.** Decisions §3 says "intersection area". The prototype divided it by the grown face's area. The two give the same choice within one photo. *Recommendation:* keep the area (as decided). Revisit only if the opening-photo rule ever compares across photos.
3. **`rowsAt(size)` instead of fixed rows** (Decision 11). The horizontal rows depend on the size, so a fixed list cannot be right at all three sizes. *Recommendation:* accept it as a refinement of decisions §3.
4. **Export kinds become 422, not 400** for `kind=gif` (Decision 16). *Recommendation:* accept: FastAPI's `Literal` validation is the existing mechanism, and no caller sends another kind.
5. **The picker build opens the pool's files for sizes**, as every recap build does. Only the extras use rows alone. *Recommendation:* accept: the result is cached per member-year, and a picker open follows a recap build that did the same.
6. **Unmount with a pending press** sends it at once instead of dropping it. *Recommendation:* keep: losing a press the fan made just before Back would contradict "remembered".
7. **zh-CN and yue tagline in Japanese** (decisions §4 wording). *Settled by amendment 1:* one Japanese line in all five locales, zh-TW and en included; the tables in Task 6 follow it.
8. **`style` client-log field** may become unused after `recap_share` goes. *Recommendation:* remove it only if the grep in Task 3 finds no other sender. Otherwise leave it.
9. **Picker tabs pattern.** `Pill` forces `aria-pressed`. *Recommendation:* follow `MediaGalleryModal`'s tabs (it has a tabs test) rather than bending `Pill`.
10. **No surface shows `PosterPage` for the Task 6 look (amendment 5).** Task 6 Step 4 asked to reach the page on the design page by playing past the end of `?view=design&recap=full_final&player=sentence`. At HEAD `3ee91d24` that cannot work: `GalleryPlayer` in `SlideGallery.tsx` mounts `RecapPlayer` with `onClose={noop}` and no `onEnd`, and the design page never mounts `RecapEntry`. Task 5's `?poster=<layout>` gallery draws `PosterView` only, not the page with its controls. Implementers must not point a dev backend at real data (amendment 4). *Recommendation:* in Task 6, add one more gallery page, `?view=design&posterPage=<case>`, that renders `PosterPage` on a fixture case (choice calls fail without a backend and show the inline error, which is itself worth a shot), and a `--poster-page <case>` flag to the shot script, so the default-size, 960 × 640, keyboard-focus and `forced-colors` shots have a surface. *Settled by amendment 8:* Task 6 builds that page and the flags (its "Gallery page" bullet and Step 4).

## Verification against the code (2026-12-18, HEAD 3ee91d24)

The plan's code and references were read against the worktree at HEAD `3ee91d24` (branch `feat/recap-2`). Nothing was run: no tests, builds, formatters or dev servers. One line per correction: task, what was wrong, what it says now.

**Global and amendments**
- Global working rules: `<leaveToRow>` / `<kit constants>` were to be looked up with a grep; now resolved to `backToRow` (`RecapEntry.tsx`) and `R/slides/kit/stage.ts`, and the look-up instruction is gone.
- Amendment 6 (11): pointed at `<kit constants>`; now names `R/slides/kit/stage.ts`.
- Amendment 7: said the controller would resolve the look-ups; now records them as done against `3ee91d24`.
- File structure: lacked `R/safeMemberId.ts` and `R/recapCopy.ts`, and the locale files were not listed for Task 5; now listed.
- Self-review: the placeholder scan still listed the two look-ups, the phrase-test placeholder and unverified Task 4 comments; now updated. Open point 7 is marked settled by amendment 1.

**Task 1**
- The store tests called `user_store.…`; the test module imports it as `us`, so they now call `us.…`.
- "Extend `test_sqlite_error_is_logged_and_reraised` with a row": that test is a single `add_note` case, not a table; now a concrete `test_recap_choice_read_error_is_logged_and_reraised` (drops the table, expects `OperationalError` and `op="choice_read"`).
- The docstring edit's wording did not fit the real first sentence ("The only module that touches …"); now quotes the sentence and its rewrite.

**Task 2**
- Test imports: `member_index as mi` does not exist (the module is `index`); `json`, `sqlite3`, `ri`, `CONTRACT`, `m`, `phrase_rows`, `SVC_NAME`, the face fakes, `photo_result` and `_fast_face_polls` were missing; now a complete import block, with `svc` / `full` redefined locally and the autouse fixture imported with `# noqa: F401`.
- The phrase test had `...` / `<its message id>` placeholders; now message 1 of `phrase_rows()` with a one-time check.
- The stale table's "outside the period" row used message 1, which is inside the period (subscription 2024-07-24, so the period starts 2026-01-01); now a separate test with a 2025 message (id 3701).
- `test_a_poster_implies_…` was `async` with nothing to await; now a plain test.
- Faces test: `extra_id = 3600` collides with a ★ text of `full_rows`; `faces_engine(photos=…)` raises `TypeError` (it fills `photos` itself); `her_face()` needs a seed; one extra picture would land in `face_pool` (10 best + 20 others per month + favourites); the `face_jobs_for(…, ...)` call was incomplete. Now id 3700, `engine.photos[...] = photo_result(...)`, `her_face(extra_id)`, and `ri.face_pool` wrapped to keep the extra out.
- Route tests used an `api_full` fixture that does not exist in `test_memories_api.py`; now a concrete fixture (patched `get_output_dir`, clock at `FINAL`, images written).
- `_parse_choice_body`: `p["member_path"] not in own` raised `TypeError` (a 500) on a list; now `_own_path` checks `isinstance(…, str)` first, with two more bad-body rows.
- `test_memories_recap.py` lacked `heart`, `people` and `user_store` imports for `full_chosen` and `LETTER_SENTENCE`; now stated.
- `recap.py`: the plan did not say that `_data_hash`, `_face_todo` and `_build_sync` are called through `asyncio.to_thread` positionally, nor which imports to add; now both are stated (`RecapChoice` under `TYPE_CHECKING`).
- `recap_inputs.build_inputs`: an `assert` / ruff hedge; now `cast(Photo, …)` (ruff runs default rules; no ruff section in `pyproject.toml`).
- API imports: "the way this module imports its other services"; now "add `recap_choice` and `user_store` to the existing `from backend.services.memories import (…)` list", with the docstring change.
- Ratchet: "run the test and paste the pair" did not say to pin after `ruff format` and after the last rule-module edit, nor how to recover a stale pin; now both (with the R3 pair written out).
- `contract.test.ts`: the new test used `recapCase` / `slideOf` / `RECAP_CASES`, which the file does not import (it reads the JSON directly); now the import line is given, plus `RecapPosterChosen` in the type import.

**Task 3**
- The plan spelled a real member surname in the `posterImage.test.ts` step; removed, and the names are now located by test name only (five places in `test_memories_export.py`, two in `posterImage.test.ts`).
- `test_magic_mismatch_is_rejected`: the plan kept a `post(PNG, "gif")` line and did not drop `post(GIF, "mp4")`; both become 422 once `ExportKind` is PNG only. Now only `post(GIF, "png")` and `post(b"not an image", "png")` remain (400), and `GIF` is kept.
- `test_memories_api.py`: "drop `json` if unused" (it is used elsewhere) and "post GIF bytes" (the file has no `GIF` constant); now keeps `json`, drops only `base64` / `io` / the two helpers, and adds a `GIF` constant.
- `export_store`'s docstring "(PNG, GIF, WebM, MP4)" was not updated; now it is.
- The current `POSTER_EXPORT_WIDTH` and `markFrosted` comments are quoted so the edit is unambiguous.

**Task 4**
- Table row "face at the top, square": with `face(0.3, 0.05, 0.4, 0.6)` the grown face reaches y ≈ 404 and also covers the horizontal block, so the row would come out `covers_face`; now `face(0.35, 0.02, 0.3, 0.3)`, checked by hand for every vertical and the first horizontal placement.
- The "largest vertical size" comment was wrong ("389.6 > 392? no"); now 417.3 skipped at 30, 389.5 taken at 28, and the 44 % comment is confirmed.
- `cssVars.ts`: "skip `recap.poster` if a generic loop picks it up"; there is no generic loop, so now it says no skip is needed, and which loops already use `kebab`.

**Task 5**
- The footer date: "look up the formatter, e.g. `sentenceDate`"; now `sentenceDate(date, t): string | null`, private today, to be exported, with `recapCopy.ts` in the commit.
- "SakaDesk": "use an `app.name` key if one exists"; none exists, so now a literal, as `AboutModal.tsx` does. The tagline is drawn in `span lang="ja"` (amendment 1), not in the UI language.
- `pictureFor({ … })` was described as producing the photos; it returns an SVG data URI, so the variants now build full `RecapPhoto`s with `media_url: pictureFor(photo)`.
- The bars line wrote `gap-[2px]` then corrected it; now `gap-0.5`, with the `poster-bars` / `poster-bar` / `poster-date` test ids in the markup.
- `DesignPage.tsx`: now notes the existing early returns after the hooks and the two imports to extend.
- The commit's `git add` lacked the five locale files and `recap.test.ts` that this task now changes; added.

**Task 6**
- Entry code: `onClose={backToList}` / `onEnd={… : backToList}` / `onBack={<leaveToRow>}`; there is no `backToList` function, so all three are now `backToRow` (also in the Interfaces).
- Tagline row: zh-TW and en still had their own wordings, and the paragraph cited decisions §4; now 「同じ坂道を歩いた一年」 in all five locales (amendment 1).
- Unmount: "send the pending press, let the in-flight send finish" would refetch after unmount; `fetchMemberRecap` uses the poll key `recap_member` with `replace: true`, so that refetch would abort `RecapEntry`'s load of the next member, which ignores `aborted` and would wait forever. Now the cleanup sends only the `PUT` / `DELETE`, and `send` re-checks `seq` before refetching (code line added).
- `safeMemberId`: "export it from `RecapEntry.tsx` or move it"; exporting would create an import cycle (`RecapEntry` imports `PosterPage`), so now it moves to `R/safeMemberId.ts`.
- `Cover.test.tsx` runs in zh-TW, so the button name is `海報`, not `ポスター`.
- `RecapEntry.test.tsx`: `recapCase('standard')` already has `poster: null`, and `phrase_fallback`'s poster already holds one sentence; the notes now say so instead of asking to set or trim them.
- Step 4 asked to reach the page from the design-page player, which has no `onEnd`; now points to new open point 10.

**Task 7**
- Photo order used `is_her`, which `Photo` does not carry; now names `recap_photos._is_her(p)` (the served rule).
- Routes: "`Query(ge, le)` gives 422, or 400 by hand with `_bad_query()`"; the tests expect 400 and `_bad_query` does not exist, so now a hand check with `reason="bad_offset"` / `"bad_query"` in the `_check_month` style.
- The cache test said "a choice change rebuilds"; the picker build hashes `"-"` for the choice, so now a data change rebuilds and a choice does not.
- Re-pin: now "pin last, after `ruff format`", as in Task 2.

**Task 8**
- Tabs: a hedge between `Pill` with `aria-pressed={undefined}` and the `MediaGalleryModal` pattern; `Pill` sets `aria-pressed` before spreading `rest`, and amendment 2 accepted open point 9, so now the `MediaGalleryModal` tab pattern only, with the tablist's label.
- `HerText` has no `lang` prop; now wrapped in `span lang="ja"`.

**Task 9**
- Step 6 read the logs from `AppData/Local/SakaDesk/logs`; amendment 4 says the verify copy's `C:\D\saka-verify\appdata\logs`, by exact path.

**Checked and found to hold** (no change): the migration-test literals (`== 2` → 3, `missing == 3`), `_step2` style, `_REQUIRED_SCHEMA`; `recap_text._read_message`'s branch and `Line` fields; `Fact` fields (`id`, `type`, `media_file`, `jst_date`, `favorited`, `caption_id`); `MemberSummary.member_dirs` / `member_ids`; `attach_faces`, `_with_faces`, `_stamps`, `face_jobs`, `FaceJob` fields; `poster_block` / `build_slides` and the poster ⇒ sentence-slide invariant; the API helpers (`_read_capped`, `_join_body`, `_store_guard`, `_bad_body`, `_check_year`, `_person`); `RULE_MODULES` order; `stage.ts` exports; `LADDER` (19 steps) and `recap.type`; the tailwind sections and `TW_MERGE_CLASS_GROUPS` keys the tests read; the "recap classes resolve" and "documents %s" tests; `Button` / `Pill` / `Switch` / `StatusBlock` / `Modal` props; `renderToCanvas` / `canvasToPng` / `savePng` / `SaveError` / `POSTER_EXPORT_WIDTH`; `groupScopeStyle`, `serviceGroupId`, `getServiceDisplayName`, `frostImage`; `MemoriesFetchError`; `PollResult`; `RecapEntry` state names (`selected`, `run`, `setMemberLoad`, `openMember`); the contract cases (`full_final` member 空野 ひかり, year 2026, 8 sentences, 12 photos); `client_log.py` (`size` already allowed, `style` sent only by the removed `recap_share`); the shot script's `parseArgs` / `entryName` / `settle`; commit subjects ≤ 72 characters and bodies ≤ 72 columns.

**Could not be verified**
- Nothing was executed, so test outcomes, coverage, `tsc`, lint and the ratchet digests are unconfirmed.
- The remaining `fitPoster` table rows were checked by hand arithmetic only (all but the corrected one hold); the new "long text, face at the bottom" row is left to the implementer.
- What `heart.sentence_spans` makes of the invented texts (「今年もよろしくお願いします」, 「冬の空がきれいだったね」) and the `phrase_fallback` period start; each test now carries a one-time check.
- That ruff honours `# noqa: F401` on one alias line of a multi-line import, and that pytest collects an imported autouse fixture (both are standard behaviour, not run here).
- `docs/design/DESIGN_SYSTEM.md`, `memoriesLog.test.ts`'s `emitted()` body, `test_logout_race.py`, `auth_service.py`, `galleryVariants.test.ts` and `shootRecapGallery.test.ts` were read only as far as the names above; `.superpowers/sdd/r3-wave-review-frontend.md` was not reread.
- Visual results (poster shots, forced colours, Windows verify build) are by nature for the implementers and the controller.
