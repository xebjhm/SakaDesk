# Recap 3A — the personal year poster Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One poster per group and year that belongs to the fan rather than to one member: the year drawn as a rising line, with up to nine of the fan's own moments along it. These are the first message of the year, the day a member's messages began, anniversaries, the fan's letters, and milestones of what came from the members. Each moment comes from a deterministic rule over the fan's own data. Members are never ranked against each other. The fan reaches it from a quiet card above the member list and from a button on the last slide of the multi-member opening. They can hide their nickname and save the poster as a 1080 × 1350 PNG.

**Architecture:**
- **Backend.** One new rule module, `M/recap_personal.py`, holds pure rules (`collect_events`, `merge_events`, `pick_events`, `build_personal`) and one loader, `build_personal_poster`. The loader:
  - reuses the members overview (the fan's `people`, the year's first message, the good-night total);
  - evaluates each person's cards with `cards.evaluate` and reads the fan's letters;
  - builds in a worker thread and caches in the recap's in-process scan cache.

  A new route, `GET /api/memories/{service}/recap/{year}/personal`, serves it. `RULES_VERSION` goes 32 → 33 once, because the module joins `RULE_MODULES`.
- **Frontend.** A feature folder, `R/personal/`, holds:
  - the api client;
  - a copy builder, which turns entries into localized lines with the names kept apart so they can be drawn `lang="ja"`. It also exports `personalTitle`, the one title function: "…a year on the same slope" for the three 坂 groups, "…a year walked together" for any other group.
  - the rising line's geometry;
  - a pure fit with a deterministic ladder;
  - the poster view, the page and the gallery variants.

  `R/RecapEntry.tsx` loads the payload beside the overview, draws the entry card and shows the page as a view of its own. `R/Opening.tsx` hands an "open my year" action, and the title, to the last opening slide through a context.
- **Logging.** One new client-log event, `recap_personal`, with no new fields.

**Tech Stack:**
- Backend: Python (uv), FastAPI, structlog, pytest + time-machine.
- Frontend: React 18 + TypeScript, Vite, Tailwind with design tokens (`frontend/src/design/`), i18next (five locales), vitest + Testing Library + msw.
- Gallery shots: Playwright's headless Chromium.

## Global Constraints

Standing rules (as in R5, updated for this wave). Where they differ, `.superpowers/sdd/r6-decisions.md` and the controller's amendments bind:

- `uv` only (`uv run pytest`, never pip / bare python). Commits with `uv run git commit`, Conventional
  Commits per `docs/DOC_FORMATS.md` (subject ≤ 72 chars, body wrapped at 72). Stage files by name.
- Backend suite is run without a path argument (`uv run pytest -q -p no:cacheprovider`); the frontend's
  whole vitest suite runs once before a commit that touches tokens, locales or shared primitives.
- UI: tokens and primitives of `D/` only; `D/guard.test.ts` must pass with no new baseline entry; read
  `docs/design/DESIGN_SYSTEM.md` before touching UI. Group colour only for identity, state and the
  one primary action; ★ and danger keep their semantic colours.
- Every user-facing string is a key in all five locales (parity test). Logs carry ids, codes, counts and
  durations only — never text, names or paths. All file I/O `encoding="utf-8"`, `pathlib.Path`.
- Tests and fixtures use invented text and names only: no real message, member name or nickname.
- WSL filesystem safety (MANDATORY): never run `find /` or any recursive search / scan starting at `/`
  or anywhere under `/mnt/c` (or any `/mnt/<drive>`) — this covers `find`, `bfs`, `grep -r`, `rg`, `fd`,
  `du`, `ls -R`, `tree` and `**` globs. Locate Python packages with `uv pip show -f <pkg>` or
  `uv run python -c "import pkg, os; print(os.path.dirname(pkg.__file__))"` or the project `.venv`.
  Limit any `find` to the project directory with `-xdev`, wrapped in `timeout`. Do not read under
  `/mnt/c` at all.

Working rules for this wave:

- **Where.** Worktree `/home/xtorker/repos/Project-Saka/SakaDesk-recap2`, branch `feat/recap-posters`. Start every shell command with `cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2`. Nothing is pushed. No task pushes, opens a PR or releases. Never use `git stash`.
- **Order.** This plan (A) runs in full before Plan B (`docs/superpowers/plans/2026-12-18-recap-3b-poster-styles.md`).
- **Commands.**
  - Backend, from the worktree root: `uv run pytest -q -p no:cacheprovider` (whole suite), `uv run ruff check backend tests tooling`, `uv run ruff format --check backend tests tooling`, `uv run mypy backend`.
  - Frontend, from `frontend/`: `npx vitest run <paths>` while working, then `npx tsc --noEmit`, `npm run lint`, `npx vitest run` and `npm run build`. Return to the worktree root afterwards.
- **Commits.** One commit per task. Commit from the root with `uv run git commit -F - <<'EOF' … EOF`. The commit blocks below end before the attribution trailer: add, after a blank line, the trailer your own session's instructions give (this branch's history has `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`).
- **Rule modules.** The list is `RULE_MODULES` in `T/test_memories_recap_rules_version.py`, and `RULES_VERSION` is 32 when this plan starts.
  - Task 1 creates the module before it joins the list, so Task 1 needs no bump.
  - Task 2 adds `recap_personal.py` to `RULE_MODULES`, bumps `RULES_VERSION` once to 33, and pins `PINNED` last, after `uv run ruff format`.
  - A later fix of this round that touches a rule module re-pins at 33 and does not bump. Plan B also re-pins at 33.
- **Seams with Plan B** (decisions §2).
  - Only this plan edits `R/RecapEntry.tsx`, `R/Opening.tsx`, `R/slides/OpeningSlides.tsx`, `R/openingSlides.ts`, everything under `R/personal/` and `M/recap_personal.py`.
  - This plan only **adds** to the shared files, never changing or removing an entry: the five locale files, `frontend/src/i18n/recap.test.ts`, `memoriesLog.ts`, `T/fixtures/memories_log_codes.json`, `backend/api/client_log.py`, `frontend/src/utils/clientLog.ts`, `R/gallery.ts`, the shooter (`frontend/scripts/shoot-recap-gallery.mjs` and `R/shootRecapGallery.test.ts`), `backend/api/memories.py` and `CHANGELOG.md`.
  - It does not edit `R/poster/*`, `M/recap.py`'s poster block, `R/slides/*` other than `OpeningSlides.tsx`, `R/SlideGallery.tsx`, `R/posterImage.ts` or `M/exports.py`. It imports from `R/poster/usePosterScale.ts` and `R/posterImage.ts` without changing them.
  - Two additions fall outside the lists: one dispatch line in `frontend/src/design/DesignPage.tsx`, and one default handler in `frontend/src/__tests__/mocks/handlers.ts`. `.superpowers/sdd/r6-plan-a-notes.md` names them for the controller's approval.
- **Design guard.** New and changed files have zero hits in `D/guard.test.ts`:
  - no hex / `rgb()` / `hsl()` outside token files;
  - no arbitrary `text-[…]`, `rounded-[…]`, `shadow-[…]`, `p-[…]`, `m-[…]`, `gap-[…]` or `leading-[…]`;
  - no named palette classes;
  - no `z-40` / `z-50`.

  An inline `style` may carry geometry (position, size, rotation, line height) and the `--ds-recap-poster-fit-size` variable, never a colour. The poster never writes an inline `font-size`: it sets the variable and uses `text-recap-poster-fit` (the R4 rule in `DESIGN_SYSTEM.md`).
- **Logging codes** go to three places in one commit:
  - the `as const` lists in `frontend/src/features/memories/memoriesLog.ts`, with their doc comments;
  - `T/fixtures/memories_log_codes.json`, keyed `event.field`;
  - the event name, in `backend/api/client_log.py` (the event list) and in `ClientLogEvent` (`frontend/src/utils/clientLog.ts`).

  No new field is added: `index`, `count`, `dropped`, `surface`, `outcome`, `reason`, `error_code`, `fallback` and `nickname_shown` are already in `ALLOWED_FIELDS`.
- **Strings** go to the five locale files and to `RECAP_KEYS` in `frontend/src/i18n/recap.test.ts` in the same commit. zh-TW is the reference.
  - Japanese never calls the member 彼女 and keeps one politeness level (です / ます).
  - Cantonese is written Cantonese.
  - No exclamation marks.
  - Names and her words (「大好き」) are never translated.
  - "Most" is said only about the fan's own letters (`line.letterLongest`, `note.letterMonth`).
  - The "slope" title is used only for the three 坂 groups.
- **Invented data only.** Tests, fixtures and examples use `空野 ひかり`, `海辺 しずく`, `月丘 みのり`, `雲井 つばさ`, `森川 つむぎ`, the nickname `ゆき`, and invented 10-character names built from them (`空野ひかりのそらいろ`, `海辺しずくのなみおと`). Never copy from older fixtures.
- **No AI.** Every statement on the poster comes from a rule in `M/recap_personal.py` over the fan's own data. No rule compares members with each other.
- **Zero drift.** The spec, `DESIGN_SYSTEM.md`, module docstrings and code comments change in the commit that changes what they describe.
- **A stable base.** Re-read every file you edit before you edit it. This plan names symbols, never line numbers. If a symbol named here is gone, stop and report `NEEDS_CONTEXT` with the `grep` that shows it.
- **Editing.** Edit files with your Edit / Write tools, or with `uv run python` for a script. Never bare `python3`, `python`, `pytest` or `pip`.

**Sources:**
- Scope and binding choices: `.superpowers/sdd/r6-decisions.md` (§2 seams, §3.1 the personal poster). The controller's amendment of 2026-12-18 adds the two titles, which are chosen by group.
- Spec: `docs/superpowers/specs/2026-12-18-recap-posters-personal-design.md` (§4 the personal poster, §5 payload and API, §6 architecture, §7 logging / i18n / design system, §8 verification).
- What this plan maps or drops, and the open questions: `.superpowers/sdd/r6-plan-a-notes.md`.
- House rules: `docs/DOC_FORMATS.md`, `docs/design/DESIGN_SYSTEM.md`, the worktree's `CLAUDE.md`.

Path shorthands: `R/` = `frontend/src/features/memories/recap/`, `D/` = `frontend/src/design/`, `M/` = `backend/services/memories/`, `T/` = `backend/tests/`, `L/` = `frontend/src/i18n/locales/`.

## State the plan was drafted against

- `feat/recap-posters` at `7fd545d0` (2026-12-18). The tree is clean apart from Plan B's plan (`docs/superpowers/plans/2026-12-18-recap-3b-poster-styles.md`, untracked) and this plan. Run `git log --oneline -1` first.
- `RULES_VERSION = 32`, `PAYLOAD_VERSION = 7`, `PINNED = (32, "f1cf9af1…")`. `RULE_MODULES` has 13 names, ending with `recap.py`. The `recap.py` docstring says "thirteen" in two places: the cache paragraph and the comment over `RULES_VERSION`.
- `cards.CARDS_VERSION = 8`. The card ids read here are:
  - `first.message`;
  - `anniv.d100`, `anniv.d500`, `anniv.d1000`, `anniv.y1` … `anniv.y5`, and `anniv.y6+` once reached;
  - `count.messages.{100,1000,5000,10000}`, `count.pictures.{100,1000}`, `count.voice_hour`, `count.nicknames.100`;
  - `special.birthday`, a yearly stack: the date of year Y is `years[i].date` where `years[i].year == Y`;
  - `moment.oyasumi.100`, `moment.daisuki.100`;
  - `you.letter.{1,10,50}`.
- Groups: `serviceGroupId(serviceId)` (`frontend/src/config/serviceGroup.ts`) returns `nogizaka`, `sakurazaka`, `hinatazaka`, `yodel` or `default`. The services are `nogizaka46`, `sakurazaka46`, `hinatazaka46` and `yodel` (`frontend/src/data/services.ts`).
- Nothing in this plan was run. It was drafted from reads of the files named below, and one existing test file (`T/test_memories_recap.py`) was read to learn its shape. No suite was run.

## Controller amendments (applied 2026-12-18)

- The kind and key `met` became `began` everywhere (rules, payload, types, copy, variants, tests, spec as-built); the line is `recap.personal.line.began` ("Messages from {{who}} began"). No guard has a MET exception.
- en `line.letterN` is "Letter {{n, number}} to {{who}}".
- `SLOPE_GROUPS` and `walksTheSlope` live in a new `R/slopeGroups.ts` (+ test); `personalCopy.ts` imports them and still exports `personalTitle`.
- The poster's foot draws the wordmark only: no `recap.poster.tagline`, for any group.
- The ladder gained a 0.58 step (8 sizes, 16 steps, 0–15); a `widest` variant carries the widest line the rules can make.
- The footnote is part of the fit (it scales with the poster and steps it down when too wide).
- The "My {year}" card is drawn above the list whenever the poster is offered, also above `NotYet` when no member has a recap.
- Review B-1: the pick tests use fillers of different kinds, so the kind cap does not decide them.
- Review B-2 / B-3: `countedDate` uses `{{year}}.{{month}}.{{day}}`; the formatted-date key list in `recap.test.ts` gains the three personal keys.
- Review S-1: the nine-entry wrap test now reaches the wrapped-height rule.
- Review M-1: the no-text test plants a marker in a message and a letter (Task 2); the partial-year test has an anniversary between the two dates; a new test gives the rules the same year in another order.
- Review M-2: a partial year's stretch is drawn as 3 × 2.5 round dashes along the line.
- Review M-6: the gallery draws each variant in its service's group scope.
- Review M-8: the opening's button lives on the last slide only (the card on the list stays); the deep-link test claim is dropped.

## Code map (what exists today)

**Backend.**
- `M/recap.py`:
  - `build_members_overview(service, service_data_dir, year, *, now)` is cached. It returns `{year, phase, members:[{member_path, member_id (str), name, tier, oshi, title_key}], opening:{star_order, first_message:{member_id, ts}|None, oyasumi_total:int|None}}`. `members` lists every person with at least one own non-promo, non-welcome message in the year's facts window, which is the spec's `people`.
  - `_scan_key(kind, sdir, summaries, now, *extra)` is async and returns `None` when a room has no index. `_scan_get` and `_scan_put` share one in-process LRU of 16 entries.
  - `_stat(path)` returns `"size:mtime_ns"` or `"-"`.
- `M/cards.py`: `CardInputs(facts, today, subscription_start, birthday, graduated, letters, avatar_changes, keyword_hits={})` and `evaluate(inputs) -> list[Card]`. `subscription_day_date` and `anniversary_date` are public.
- `M/binder.py`: `subscription_start(summary)` is the one start date every anniversary reads.
- `M/people.py`: `letters_of` returns `(room, letter_id, JST date)` without text. Its reader `_letters_sync` calls `read_local_letters(sdir.parent, sdir / room, service, room.split("/"))` and logs `memories_skip` (`view=letters`, `reason=invalid`).
- `M/facts.py`: `get_person_facts(sdir, summary)`.
- `M/recap_slides_base.py`: `own_chars(text)`.
- `backend/api/memories.py`: `_canonical(service) -> (id, dir)`, `_check_year(year, now)`, and the routes `/recap/years`, `/{year}/members` and `/{year}`.
- `backend/api/client_log.py`: the event list and `ALLOWED_FIELDS`.
- `M/exports.py`: `ExportKind = Literal["png"]` is the file format, not the purpose. Nothing changes there.

**Frontend.**
- `R/RecapEntry.tsx`:
  - props: `service, year, memberPath?, nickname?, years?, onBack`;
  - state and refs: `Load<T>`, `View` (`player` | `poster`), `openingSeen`, `returnFocus`, `listRef`, `afterOpening`;
  - `fan.word` is the nickname or `t('recap.youFallback')`, with `fan.fallback` set when there is no nickname;
  - helpers `outcomeOf(PollResult)` and `logRecapLoad('members', …)`;
  - the list is `<section className="mx-auto flex w-full max-w-md flex-col gap-3">`.
- `R/Opening.tsx` plays `openingSlides(overview)` through `RecapPlayer`; `finish(how)` logs `recap_opening`. `RecapPlayer` hands `onStart` and `onPoster` to the gate slide only.
- `R/slides/OpeningSlides.tsx`: `OpeningStars` (`o1_stars`) and `OpeningTitles` (`o2_titles`) inside `COLUMN`. `o2_titles` exists only when `titledMembers(overview).length` is non-zero.
- `R/poster/PosterPage.tsx` holds the page pattern this plan mirrors:
  - heading focus on mount;
  - `open` and `close` logged once each;
  - `saveRun` with an `AbortController`, and Esc via `keyIsOurs`;
  - the save path `renderToCanvas` → `canvasToPng` → `savePng`, with font fallbacks logged once per code;
  - the export copy portaled with `groupScopeStyle(serviceGroupId(service))`.
- `R/poster/usePosterScale.ts`: `usePosterScale(ref)`, sized for 448 × 560.
- `R/posterImage.ts`: `POSTER_EXPORT_WIDTH = 1080`, `renderToCanvas`, `canvasToPng`, `savePng`, `SaveError`, `SaveOutcome = 'handed_off'`.
- `R/slides/kit/text.ts`: `dlen(text, nickname)`.
- Tokens:
  - `bg-recap-warm` gives the accent wash upper right and a peach wash lower left, on paper;
  - `bg-recap-heat-2` and `border-recap-heat-2` are a soft accent;
  - `text-accent-strong`, `text-muted`, `bg-memories-paper` and `bg-accent-strong` are colours;
  - `tracking-stage-eyebrow`, `tracking-recap-poster-foot` and `tracking-recap-poster-mark` are letter spacings;
  - `text-recap-poster-fit` reads `--ds-recap-poster-fit-size`.
- `memoriesLog.ts`: `RECAP_LOAD_TARGETS = ['members','member','years']`, `RECAP_OPENING_PHASES = ['show','skip','end','close']`. `memoriesLog.test.ts` `emitted()` must equal the fixture.
- Gallery and shooter: the `R/gallery.ts` query parsers; `D/DesignPage.tsx` dispatches on the query; the shooter has `parseArgs`, the `*Url` / `*Name` helpers and `main()`.
- Tests: msw runs with `onUnhandledRequest: 'error'` (`frontend/src/__tests__/setup.ts`). `R/RecapEntry.test.tsx` mounts `RecapEntry`; `features/memories/MemoriesFeature.deepLink.test.tsx` mocks it.
- `RecapEntry.tsx` draws `<NotYet>` when no member has a recap (`members.length === 0`) and the member `<section>` only when one does.

## File map

| File | Task | What |
|---|---|---|
| `M/recap_personal.py` (new) | 1, 2 | Rules (Task 1), loader (Task 2) |
| `T/test_memories_recap_personal.py` (new) | 1, 2 | Rule tests, loader and route tests |
| `M/recap.py` | 2 | `RULES_VERSION` 33, "fourteen" |
| `T/test_memories_recap_rules_version.py` | 2 | `RULE_MODULES` + `recap_personal.py`, `PINNED` |
| `backend/api/memories.py` | 2 | Route `/{service}/recap/{year}/personal` |
| `R/slopeGroups.ts` (+ test, new) | 3 | `SLOPE_GROUPS`, `walksTheSlope` (shared with Plan B) |
| `R/personal/api.ts` (new) | 3 | Types, `fetchPersonal` |
| `R/personal/personalCopy.ts` (+ test) | 3 | `personalTitle`, lines, notes, dates, footnote, signature |
| `R/personal/slope.ts` (+ test) | 3 | Geometry in 1080 units |
| `R/personal/fitPersonal.ts` (+ test) | 3 | The ladder |
| `R/personal/PersonalPoster.tsx` (+ test) | 3 | The view |
| `R/personal/personalVariants.ts` (new) | 3 | Gallery and test fixtures |
| `R/personal/PersonalGallery.tsx` (new) | 3 | `?view=design&personal=<variant>` |
| `R/gallery.ts` | 3 | `galleryPersonalQuery` (added) |
| `D/DesignPage.tsx` | 3 | One dispatch line (see notes) |
| `L/*.json`, `frontend/src/i18n/recap.test.ts` | 3 | `recap.personal.*` |
| `R/personal/PersonalPosterPage.tsx` (+ test) | 4 | The page |
| `R/personal/OpeningPersonal.tsx` (new) | 4 | Context + the last slide's title and button |
| `R/RecapEntry.tsx` (+ test) | 4 | Load, card, view |
| `R/Opening.tsx`, `R/slides/OpeningSlides.tsx` | 4 | `onPersonal`, the button |
| `memoriesLog.ts` (+ test), `clientLog.ts`, `client_log.py`, `memories_log_codes.json` | 4 | `recap_personal`, `personal` target, `personal` opening phase |
| `frontend/src/__tests__/mocks/handlers.ts` | 4 | Default `personal` answer (see notes) |
| `frontend/scripts/shoot-recap-gallery.mjs`, `R/shootRecapGallery.test.ts` | 4 | `--personal` |
| `docs/design/DESIGN_SYSTEM.md`, spec, `CHANGELOG.md` | 4 | As built |

---

### Task 1: The rules, as pure functions

**Files:**
- Create: `M/recap_personal.py` (types, constants, `collect_events`, `merge_events`, `pick_events`, `build_personal`)
- Test: `T/test_memories_recap_personal.py` (new)

**Interfaces:**
- Consumes: `cards.Card` and `cards.CardYear` (`backend.services.memories.cards`), and `selection.JST`.
- Produces, in `backend.services.memories.recap_personal`:
  - `Member(member_id: str, name: str, oshi: bool)`.
  - `FanLetter(member_id: str, created: datetime, chars: int)`.
  - `FirstMessage(member_id: str, ts: datetime)`. Every datetime here is aware.
  - `PersonalInputs(year: int, phase: str, members: Sequence[Member], cards: Mapping[str, Sequence[Card]], starts: Mapping[str, date | None], letters: Sequence[FanLetter], first_message: FirstMessage | None, oyasumi: int)`.
  - `Event(kind: str, key: str, n: int | None, day: date, member_id: str | None, weight: int)`.
  - `Entry(kind: str, key: str, n: int | None, day: date, month_only: bool, member_ids: tuple[str, ...], weight: int, note: dict[str, str] | None)`.
  - `collect_events(inp: PersonalInputs) -> list[Event]`.
  - `merge_events(events: Sequence[Event], inp: PersonalInputs) -> list[Entry]`.
  - `pick_events(entries: Sequence[Entry], people: int) -> list[Entry]`, which returns the drawn entries in drawing order.
  - `build_personal(inp: PersonalInputs) -> dict[str, Any]`.
  - `_pick_key(e: Entry)`, the picking order, which the tests read.
  - Constants: `CAP_TOTAL = 9`, `CAP_MONTH = 2`, `CAP_KIND = 3`, `CAP_MEMBER = 2`, `MEMBER_CAP_FROM = 3`, `MIN_ENTRIES = 4`, `OSHI_BONUS = 10`, `LONGEST_MIN_CHARS = 200`, `MONTH_MIN_LETTERS = 10`, `MONTH_MIN_YEAR = 20`, `NEWYEAR_BEFORE_HOUR = 1`.

Event keys are the payload's `key`, and the frontend maps each one to a line. The spec's §4.2 rows are mapped to cards that exist. The notes file lists what was mapped or dropped, and why.

| `kind` | `key` | `n` | Source | Weight |
|---|---|---|---|---|
| `first_of_year` | `first_of_year.newyear` / `first_of_year.plain` | — | overview `first_message` | picked first |
| `began` | `began` | — | `first.message` dated in Y (her first message to the fan) | 90 |
| `anniv` | `anniv.years` | k (1, 2, …) | `anniv.y{k}` | 85 |
| `anniv` | `anniv.days` | 1000 / 500 / 100 | `anniv.d1000` / `d500` / `d100` | 85 / 80 / 70 |
| `letter_first` | `letter_first` | 1 | `you.letter.1` | 80 |
| `letter_n` | `letter_n` | 50 / 10 | `you.letter.50` / `you.letter.10` | 75 / 65 |
| `letter_longest` | `letter_longest` | chars | longest letter of Y, ≥ 200 chars | 70 |
| `letter_month` | `letter_month` | count | the month of Y with the most letters (≥ 10, year ≥ 20) | 60 |
| `voice_hour` | `voice_hour` | — | `count.voice_hour` | 60 |
| `count` | `count.messages` | 10000 / 5000 / 1000 | `count.messages.N` | 60 / 60 / 45 |
| `count` | `count.nicknames` | 100 | `count.nicknames.100` | 55 |
| `count` | `count.pictures` | 1000 | `count.pictures.1000` | 50 |
| `birthday` | `birthday` | — | `special.birthday`, the stack's year Y | 50 |
| `moment` | `moment.oyasumi` / `moment.daisuki` | 100 | `moment.oyasumi.100` / `moment.daisuki.100` | 40 |

Notes in the payload:
- `{"key": "counted_from", "date": "YYYY-MM-DD"}` goes on a merged anniversary whose members share one known start date.
- `{"key": "letter_longest"}`, `{"key": "letter_month"}` and `{"key": "birthday"}` go on the entries of those kinds.
- Every other entry's note is `None`.

- [ ] **Step 1: Write the failing tests**

Create `T/test_memories_recap_personal.py`:

```python
"""The personal year poster's rules (spec 2026-12-18 recap posters §4.2-§4.3)."""

from __future__ import annotations

from datetime import date, datetime
from zoneinfo import ZoneInfo

import pytest

from backend.services.memories import recap_personal as rp
from backend.services.memories.cards import Card, CardYear, MessageKey

JST = ZoneInfo("Asia/Tokyo")
HIKARI = rp.Member("58", "空野 ひかり", False)
SHIZUKU = rp.Member("64", "海辺 しずく", False)
MINORI = rp.Member("66", "月丘 みのり", False)
KEY = MessageKey("room", 1)


def at(day: str, hour: int = 21, minute: int = 0) -> datetime:
    y, m, d = (int(x) for x in day.split("-"))
    return datetime(y, m, d, hour, minute, tzinfo=JST)


def card(key: str, day: str, earned: bool = True) -> Card:
    return Card(key, "numbers", earned, date=date.fromisoformat(day), message=KEY)


def inputs(
    members=(HIKARI,),
    cards=None,
    starts=None,
    letters=(),
    first=None,
    oyasumi=0,
    year=2026,
    phase="final",
) -> rp.PersonalInputs:
    return rp.PersonalInputs(
        year=year,
        phase=phase,
        members=tuple(members),
        cards=cards or {},
        starts=starts or {},
        letters=tuple(letters),
        first_message=first,
        oyasumi=oyasumi,
    )


def keyed(entries) -> list[tuple[str, int | None, str, tuple[str, ...]]]:
    return [(e.key, e.n, e.day.isoformat(), e.member_ids) for e in entries]


def letter(member: rp.Member, day: str, chars: int = 40, hour: int = 22) -> rp.FanLetter:
    return rp.FanLetter(member.member_id, at(day, hour), chars)


# --- §4.2 each kind and its weight --------------------------------------------------

KIND_CASES = [
    ("first.message", "began", "began", None, 90),
    ("anniv.y1", "anniv", "anniv.years", 1, 85),
    ("anniv.y3", "anniv", "anniv.years", 3, 85),
    ("anniv.y6", "anniv", "anniv.years", 6, 85),
    ("anniv.d1000", "anniv", "anniv.days", 1000, 85),
    ("anniv.d500", "anniv", "anniv.days", 500, 80),
    ("anniv.d100", "anniv", "anniv.days", 100, 70),
    ("you.letter.1", "letter_first", "letter_first", 1, 80),
    ("you.letter.50", "letter_n", "letter_n", 50, 75),
    ("you.letter.10", "letter_n", "letter_n", 10, 65),
    ("count.voice_hour", "voice_hour", "voice_hour", None, 60),
    ("count.messages.10000", "count", "count.messages", 10000, 60),
    ("count.messages.5000", "count", "count.messages", 5000, 60),
    ("count.nicknames.100", "count", "count.nicknames", 100, 55),
    ("count.pictures.1000", "count", "count.pictures", 1000, 50),
    ("count.messages.1000", "count", "count.messages", 1000, 45),
    ("moment.oyasumi.100", "moment", "moment.oyasumi", 100, 40),
    ("moment.daisuki.100", "moment", "moment.daisuki", 100, 40),
]


@pytest.mark.parametrize(("card_key", "kind", "key", "n", "weight"), KIND_CASES)
def test_each_card_becomes_its_event_with_its_weight(card_key, kind, key, n, weight):
    events = rp.collect_events(inputs(cards={"58": [card(card_key, "2026-05-10")]}))
    assert events == [rp.Event(kind, key, n, date(2026, 5, 10), "58", weight)]


@pytest.mark.parametrize(
    "card_key",
    ["count.messages.100", "count.pictures.100", "moment.oyasumi.1", "record.longest", "special.newyear"],
)
def test_cards_the_poster_does_not_use_give_nothing(card_key):
    assert rp.collect_events(inputs(cards={"58": [card(card_key, "2026-05-10")]})) == []


def test_only_earned_cards_dated_in_the_year_count():
    cards = {
        "58": [
            card("anniv.y2", "2026-07-24", earned=False),
            card("anniv.y1", "2025-07-24"),
            card("count.voice_hour", "2027-01-01"),
        ]
    }
    assert rp.collect_events(inputs(cards=cards)) == []


def test_birthday_reads_the_stack_of_the_year():
    stack = Card(
        "special.birthday",
        "special",
        True,
        date=date(2027, 3, 3),
        years=(
            CardYear(2025, date(2025, 3, 3), KEY),
            CardYear(2026, date(2026, 3, 3), KEY),
            CardYear(2027, date(2027, 3, 3), KEY),
        ),
    )
    events = rp.collect_events(inputs(cards={"58": [stack]}))
    assert events == [rp.Event("birthday", "birthday", None, date(2026, 3, 3), "58", 50)]


def test_first_of_year_before_one_in_the_morning_of_new_years_day_is_newyear():
    first = rp.FirstMessage("58", at("2026-01-01", 0, 59))
    assert [e.key for e in rp.collect_events(inputs(first=first))] == ["first_of_year.newyear"]


@pytest.mark.parametrize("when", [at("2026-01-01", 1, 0), at("2026-01-02", 0, 10), at("2026-02-14", 9)])
def test_first_of_year_otherwise_is_plain(when):
    first = rp.FirstMessage("58", when)
    assert [e.key for e in rp.collect_events(inputs(first=first))] == ["first_of_year.plain"]


def test_first_of_year_is_read_in_jst():
    # 2025-12-31 15:30 UTC is 2026-01-01 00:30 JST.
    first = rp.FirstMessage("58", datetime.fromisoformat("2025-12-31T15:30:00+00:00"))
    events = rp.collect_events(inputs(first=first))
    assert [(e.key, e.day) for e in events] == [("first_of_year.newyear", date(2026, 1, 1))]


def test_the_longest_letter_needs_two_hundred_characters():
    short = rp.collect_events(inputs(letters=[letter(HIKARI, "2026-04-01", 199)]))
    assert short == []
    ok = rp.collect_events(
        inputs(letters=[letter(HIKARI, "2026-04-01", 199), letter(HIKARI, "2026-06-02", 200)])
    )
    assert ok == [rp.Event("letter_longest", "letter_longest", 200, date(2026, 6, 2), "58", 70)]


def test_the_longest_letter_tie_goes_to_the_earlier_letter():
    letters = [letter(SHIZUKU, "2026-08-01", 300), letter(HIKARI, "2026-03-01", 300)]
    events = rp.collect_events(inputs(members=(HIKARI, SHIZUKU), letters=letters))
    assert [(e.member_id, e.day) for e in events] == [("58", date(2026, 3, 1))]


def test_letters_of_another_year_never_count():
    assert rp.collect_events(inputs(letters=[letter(HIKARI, "2025-12-31", 900)])) == []


def _letters_in(month: int, count: int, member=HIKARI) -> list[rp.FanLetter]:
    return [letter(member, f"2026-{month:02d}-{1 + i % 28:02d}", 30) for i in range(count)]


def test_letter_month_needs_ten_in_the_month_and_twenty_in_the_year():
    assert rp.collect_events(inputs(letters=_letters_in(5, 10) + _letters_in(6, 9))) == []
    events = rp.collect_events(inputs(letters=_letters_in(5, 10) + _letters_in(6, 10)))
    # Ties between months go to the earlier month; the entry has no member.
    assert events == [rp.Event("letter_month", "letter_month", 10, date(2026, 5, 1), None, 60)]


def test_letter_month_takes_the_fans_busiest_month():
    events = rp.collect_events(inputs(letters=_letters_in(5, 10) + _letters_in(9, 12)))
    assert [(e.n, e.day) for e in events] == [(12, date(2026, 9, 1))]


# --- §4.3 step 1: merging -----------------------------------------------------------


def test_one_member_keeps_her_name():
    events = rp.collect_events(inputs(cards={"58": [card("anniv.y1", "2026-07-24")]}))
    entries = rp.merge_events(events, inputs())
    assert keyed(entries) == [("anniv.years", 1, "2026-07-24", ("58",))]


def test_two_members_on_one_day_merge_in_member_id_order():
    both = inputs(
        members=(SHIZUKU, HIKARI),
        cards={
            "64": [card("count.voice_hour", "2026-05-01")],
            "58": [card("count.voice_hour", "2026-05-01")],
        },
    )
    entries = rp.merge_events(rp.collect_events(both), both)
    assert keyed(entries) == [("voice_hour", None, "2026-05-01", ("58", "64"))]


def test_member_ids_sort_as_numbers():
    nine = rp.Member("9", "月丘 みのり", False)
    both = inputs(
        members=(HIKARI, nine),
        cards={
            "58": [card("count.voice_hour", "2026-05-01")],
            "9": [card("count.voice_hour", "2026-05-01")],
        },
    )
    assert rp.merge_events(rp.collect_events(both), both)[0].member_ids == ("9", "58")


def test_three_or_more_members_merge_into_one_entry():
    trio = inputs(
        members=(HIKARI, SHIZUKU, MINORI),
        cards={mid: [card("anniv.y1", "2026-07-24")] for mid in ("58", "64", "66")},
        starts={"58": date(2025, 7, 24), "64": date(2025, 7, 24), "66": date(2025, 7, 24)},
    )
    entries = rp.merge_events(rp.collect_events(trio), trio)
    assert keyed(entries) == [("anniv.years", 1, "2026-07-24", ("58", "64", "66"))]
    assert entries[0].note == {"key": "counted_from", "date": "2025-07-24"}


def test_different_kinds_keys_or_numbers_never_merge():
    both = inputs(
        members=(HIKARI, SHIZUKU),
        cards={
            "58": [card("anniv.y1", "2026-07-24"), card("count.messages.5000", "2026-07-24")],
            "64": [card("anniv.y2", "2026-07-24"), card("count.messages.10000", "2026-07-24")],
        },
    )
    entries = rp.merge_events(rp.collect_events(both), both)
    assert len(entries) == 4 and all(len(e.member_ids) == 1 for e in entries)


def test_a_leap_day_start_merges_without_the_counted_from_note():
    # Feb 29 becomes Feb 28 in a common year: both second anniversaries land on 2026-02-28.
    pair = inputs(
        members=(HIKARI, SHIZUKU),
        cards={"58": [card("anniv.y2", "2026-02-28")], "64": [card("anniv.y2", "2026-02-28")]},
        starts={"58": date(2024, 2, 29), "64": date(2024, 2, 28)},
    )
    entries = rp.merge_events(rp.collect_events(pair), pair)
    assert keyed(entries) == [("anniv.years", 2, "2026-02-28", ("58", "64"))]
    assert entries[0].note is None


def test_a_merged_anniversary_with_an_unknown_start_has_no_note():
    pair = inputs(
        members=(HIKARI, SHIZUKU),
        cards={"58": [card("anniv.d100", "2026-06-08")], "64": [card("anniv.d100", "2026-06-08")]},
        starts={"58": date(2026, 3, 1), "64": None},
    )
    assert rp.merge_events(rp.collect_events(pair), pair)[0].note is None


def test_a_single_anniversary_has_no_counted_from_note():
    one = inputs(cards={"58": [card("anniv.y1", "2026-07-24")]}, starts={"58": date(2025, 7, 24)})
    assert rp.merge_events(rp.collect_events(one), one)[0].note is None


@pytest.mark.parametrize(
    ("kind_note", "events"),
    [
        ("letter_longest", [rp.Event("letter_longest", "letter_longest", 250, date(2026, 6, 2), "58", 70)]),
        ("letter_month", [rp.Event("letter_month", "letter_month", 12, date(2026, 9, 1), None, 60)]),
        ("birthday", [rp.Event("birthday", "birthday", None, date(2026, 3, 3), "58", 50)]),
    ],
)
def test_the_fixed_notes(kind_note, events):
    assert rp.merge_events(events, inputs())[0].note == {"key": kind_note}


def test_letter_month_is_drawn_month_only():
    events = [rp.Event("letter_month", "letter_month", 12, date(2026, 9, 1), None, 60)]
    entry = rp.merge_events(events, inputs())[0]
    assert entry.month_only and entry.member_ids == ()


def test_the_oshi_bonus_goes_to_her_alone():
    oshi = rp.Member("64", "海辺 しずく", True)
    solo = inputs(members=(HIKARI, oshi), cards={"64": [card("count.pictures.1000", "2026-04-04")]})
    assert rp.merge_events(rp.collect_events(solo), solo)[0].weight == 50 + rp.OSHI_BONUS
    pair = inputs(
        members=(HIKARI, oshi),
        cards={
            "58": [card("count.pictures.1000", "2026-04-04")],
            "64": [card("count.pictures.1000", "2026-04-04")],
        },
    )
    assert rp.merge_events(rp.collect_events(pair), pair)[0].weight == 50


# --- §4.3 steps 2-4: picking, caps, order ----------------------------------------------


def entry(key: str, day: str, weight: int, *ids: str, kind: str | None = None, n: int | None = None) -> rp.Entry:
    kind = kind or key.split(".")[0]
    return rp.Entry(kind, key, n, date.fromisoformat(day), kind == "letter_month", tuple(ids), weight, None)


# One filler per kind in turn, so the kind cap (three) never decides a test that is about another cap.
KINDS = ("began", "anniv", "count", "moment", "letter_n", "voice_hour", "birthday", "letter_first", "letter_longest")


def filler(i: int, day: str, weight: int, *ids: str) -> rp.Entry:
    kind = KINDS[i % len(KINDS)]
    return entry(kind, day, weight, *ids, kind=kind)


def test_first_of_year_is_always_picked_first():
    first = entry("first_of_year.plain", "2026-01-03", 0, "58", kind="first_of_year")
    many = [filler(m, f"2026-{m:02d}-10", 90, str(100 + m)) for m in range(2, 13)]
    picked = rp.pick_events([*many, first], people=2)
    assert picked[0] == first and len(picked) == rp.CAP_TOTAL


def test_at_most_nine():
    many = [filler(i, f"2026-{1 + i // 2:02d}-{1 + i:02d}", 90, str(i)) for i in range(20)]
    assert len(rp.pick_events(many, people=2)) == 9


def test_at_most_two_per_calendar_month():
    may = [entry("began", f"2026-05-{d:02d}", 90 - d, str(d)) for d in (1, 2, 3, 4)]
    assert [e.day.day for e in rp.pick_events(may, people=2)] == [1, 2]


def test_at_most_three_per_kind():
    counts = [
        entry("count.messages", f"2026-{m:02d}-01", 60, str(m), kind="count", n=5000) for m in range(1, 7)
    ]
    assert len(rp.pick_events(counts, people=2)) == 3


def test_at_most_two_per_member_alone_once_there_are_three_people():
    hers = [filler(m, f"2026-{m:02d}-01", 90 - m, "58") for m in range(1, 6)]
    assert len(rp.pick_events(hers, people=3)) == 2
    assert len(rp.pick_events(hers, people=2)) == 5


def test_the_member_cap_ignores_merged_entries():
    hers = [entry("began", f"2026-{m:02d}-01", 90 - m, "58") for m in range(1, 3)]
    merged = [entry("count.messages", "2026-08-01", 60, "58", "64", kind="count", n=5000)]
    assert len(rp.pick_events(hers + merged, people=3)) == 3


def test_ties_go_to_the_earlier_date_then_the_lower_member_id():
    a = entry("began", "2026-06-01", 90, "64")
    b = entry("began", "2026-05-01", 90, "70")
    c = entry("began", "2026-05-01", 90, "58")
    # Same weight: the earlier date first, then the lower member id; drawn by date.
    order = sorted([a, b, c], key=rp._pick_key)
    assert [e.member_ids for e in order] == [("58",), ("70",), ("64",)]
    assert [e.member_ids for e in rp.pick_events([a, b, c], people=2)] == [("58",), ("70",), ("64",)]


def test_ties_decide_which_entry_a_cap_keeps():
    # Three entries of one month and one weight: the month cap keeps the two that sort first.
    x = entry("began", "2026-05-20", 90, "58")
    y = entry("began", "2026-05-03", 90, "70")
    z = entry("began", "2026-05-03", 90, "64")
    assert [e.member_ids for e in rp.pick_events([x, y, z], people=2)] == [("64",), ("70",)]


def test_an_entry_without_a_member_wins_a_full_tie():
    month = entry("letter_month", "2026-05-01", 60, kind="letter_month", n=12)
    hers = entry("voice_hour", "2026-05-01", 60, "58")
    assert sorted([hers, month], key=rp._pick_key)[0] is month


def test_the_poster_is_ordered_by_date():
    heavy = entry("began", "2026-11-01", 90, "58")
    light = entry("moment.oyasumi", "2026-02-01", 40, "64", kind="moment", n=100)
    assert [e.day.month for e in rp.pick_events([heavy, light], people=2)] == [2, 11]


# --- build_personal: the payload ------------------------------------------------------


def _year_of(members, **extra) -> rp.PersonalInputs:
    cards = {
        "58": [card("anniv.y2", "2026-07-24"), card("count.messages.5000", "2026-09-09")],
        "64": [card("first.message", "2026-03-02"), card("anniv.d100", "2026-06-08")],
    }
    return inputs(
        members=members,
        cards=cards,
        first=rp.FirstMessage("58", at("2026-01-01", 0, 30)),
        letters=[letter(HIKARI, "2026-05-05", 210)],
        oyasumi=120,
        **extra,
    )


def test_a_year_of_two_people():
    payload = rp.build_personal(_year_of((HIKARI, SHIZUKU)))
    assert payload["offered"] is True and payload["people"] == 2 and payload["single"] is None
    assert [(e["date"], e["key"]) for e in payload["entries"]] == [
        ("2026-01-01", "first_of_year.newyear"),
        ("2026-03-02", "began"),
        ("2026-05-05", "letter_longest"),
        ("2026-06-08", "anniv.days"),
        ("2026-07-24", "anniv.years"),
        ("2026-09-09", "count.messages"),
    ]
    assert payload["entries"][0] == {
        "date": "2026-01-01",
        "month_only": False,
        "kind": "first_of_year",
        "key": "first_of_year.newyear",
        "n": None,
        "members": [{"member_id": "58", "name": "空野 ひかり"}],
        "note": None,
    }
    assert payload["footer"] == {"people": 2, "letters": 1, "oyasumi": 120}


def test_one_person_is_single():
    payload = rp.build_personal(
        inputs(
            members=(HIKARI,),
            cards={
                "58": [
                    card("anniv.y2", "2026-07-24"),
                    card("count.messages.5000", "2026-09-09"),
                    card("count.voice_hour", "2026-10-10"),
                ]
            },
            first=rp.FirstMessage("58", at("2026-01-04")),
        )
    )
    assert payload["single"] == {"member_id": "58", "name": "空野 ひかり"}
    assert payload["people"] == 1 and payload["offered"] is True
    assert len(payload["entries"]) == 4


def test_fewer_than_four_entries_are_not_offered():
    payload = rp.build_personal(
        inputs(
            cards={"58": [card("anniv.y2", "2026-07-24"), card("count.voice_hour", "2026-10-10")]},
            first=rp.FirstMessage("58", at("2026-01-04")),
        )
    )
    assert payload["offered"] is False and payload["entries"] == []
    assert payload["footer"] == {"people": 1, "letters": 0, "oyasumi": 0}


@pytest.mark.parametrize("phase", ["partial", "final"])
def test_the_phase_is_passed_through(phase):
    assert rp.build_personal(_year_of((HIKARI, SHIZUKU), phase=phase))["phase"] == phase


def test_letters_to_people_outside_the_year_never_count():
    stranger = rp.FanLetter("99", at("2026-04-04"), 900)
    payload = rp.build_personal(
        inputs(members=(HIKARI, SHIZUKU), letters=[stranger, letter(HIKARI, "2026-04-05")])
    )
    assert payload["footer"]["letters"] == 1


def test_the_same_year_in_another_order_gives_the_same_poster():
    forward = _year_of((HIKARI, SHIZUKU))
    backward = rp.PersonalInputs(
        year=forward.year,
        phase=forward.phase,
        members=tuple(reversed(forward.members)),
        cards=dict(reversed(list(forward.cards.items()))),
        starts=forward.starts,
        letters=tuple(reversed(forward.letters)),
        first_message=forward.first_message,
        oyasumi=forward.oyasumi,
    )
    assert rp.build_personal(backward) == rp.build_personal(forward)
```

`partial` and `final` are checked at the rules level by `test_the_phase_is_passed_through`. That nothing past today is drawn in a partial year is the cards module's rule (no card is earned past `today`), and Task 2's `test_a_partial_year_holds_only_what_has_happened` checks it end to end. The rules take no text at all, so the no-text test is Task 2's (`test_the_payload_carries_no_message_or_letter_text`), where the archive has text to leak.

- [ ] **Step 2: Run the tests to see them fail**

```bash
cd /home/xtorker/repos/Project-Saka/SakaDesk-recap2
uv run pytest -q -p no:cacheprovider backend/tests/test_memories_recap_personal.py
```

Expected: collection error, `ModuleNotFoundError: No module named 'backend.services.memories.recap_personal'`.

- [ ] **Step 3: Write the rules**

Create `M/recap_personal.py`:

```python
"""The personal year poster (spec 2026-12-18 recap posters §4): its rules.

One poster per group and year that belongs to the fan. The year is drawn as
a rising line with up to nine of the fan's own moments on it. Every entry
comes from a deterministic rule over the fan's own data: the members' cards
as :mod:`cards` earns them, the fan's letters, and the opening's first
message of the year. No rule compares members with each other.

The rules run in four steps:

- ``collect_events`` turns the inputs into events (§4.2).
- ``merge_events`` joins the events of one kind, key, number and day (§4.3
  step 1). One member keeps her name, two keep both names, and three or more
  become "with n people". A merged anniversary whose members share one known
  start date carries the note ``counted_from``.
- ``pick_events`` puts ``first_of_year`` first, then takes by weight while
  the caps hold (§4.3 step 2). Ties go to the earlier date, then the lower
  member id. The caps are nine entries in all, two per calendar month, three
  per kind, and, once the year has three or more people, two per member
  alone. The chosen entries are drawn by date (§4.3 step 3), and
  ``letter_month`` sits on the first of its month, month only.
- ``build_personal`` makes the route's payload (§5). Fewer than four
  entries are not offered (§4.3 step 4).

These functions are pure: no I/O and no clock. The loader at the end of
the module gathers the inputs and caches the payload.
"""

from __future__ import annotations

import sys
from collections import Counter
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import date, datetime
from typing import Any

from backend.services.memories.cards import Card
from backend.services.memories.selection import JST

CAP_TOTAL = 9
CAP_MONTH = 2
CAP_KIND = 3
CAP_MEMBER = 2
MEMBER_CAP_FROM = 3  # the per-member cap applies once the year has this many people
MIN_ENTRIES = 4
OSHI_BONUS = 10
LONGEST_MIN_CHARS = 200
MONTH_MIN_LETTERS = 10
MONTH_MIN_YEAR = 20
NEWYEAR_BEFORE_HOUR = 1  # JST: a first message before 01:00 on Jan 1 is "as the year began"

# card key -> (kind, event key, n, weight); ``anniv.y{k}`` and the birthday
# stack are read by :func:`_card_event` itself.
_CARD_EVENTS: Mapping[str, tuple[str, str, int | None, int]] = {
    "first.message": ("began", "began", None, 90),
    "anniv.d1000": ("anniv", "anniv.days", 1000, 85),
    "anniv.d500": ("anniv", "anniv.days", 500, 80),
    "anniv.d100": ("anniv", "anniv.days", 100, 70),
    "you.letter.1": ("letter_first", "letter_first", 1, 80),
    "you.letter.50": ("letter_n", "letter_n", 50, 75),
    "you.letter.10": ("letter_n", "letter_n", 10, 65),
    "count.voice_hour": ("voice_hour", "voice_hour", None, 60),
    "count.messages.10000": ("count", "count.messages", 10000, 60),
    "count.messages.5000": ("count", "count.messages", 5000, 60),
    "count.nicknames.100": ("count", "count.nicknames", 100, 55),
    "count.pictures.1000": ("count", "count.pictures", 1000, 50),
    "count.messages.1000": ("count", "count.messages", 1000, 45),
    "moment.oyasumi.100": ("moment", "moment.oyasumi", 100, 40),
    "moment.daisuki.100": ("moment", "moment.daisuki", 100, 40),
}
_ANNIV_YEARS_WEIGHT = 85
_BIRTHDAY_WEIGHT = 50
_LONGEST_WEIGHT = 70
_MONTH_WEIGHT = 60
_FIRST_WEIGHT = 0  # never compared: first_of_year is picked before the rest
_FIXED_NOTES = frozenset({"letter_longest", "letter_month", "birthday"})


@dataclass(frozen=True)
class Member:
    """One of the year's people: a member who sent the fan a message in Y."""

    member_id: str
    name: str
    oshi: bool


@dataclass(frozen=True)
class FanLetter:
    """A letter the fan wrote: to whom, when (aware) and how long (own chars)."""

    member_id: str
    created: datetime
    chars: int


@dataclass(frozen=True)
class FirstMessage:
    """The year's first own message across the group (the opening's)."""

    member_id: str
    ts: datetime


@dataclass(frozen=True)
class PersonalInputs:
    year: int
    phase: str
    members: Sequence[Member]
    cards: Mapping[str, Sequence[Card]]
    starts: Mapping[str, date | None]
    letters: Sequence[FanLetter]
    first_message: FirstMessage | None
    oyasumi: int


@dataclass(frozen=True)
class Event:
    kind: str
    key: str
    n: int | None
    day: date
    member_id: str | None
    weight: int


@dataclass(frozen=True)
class Entry:
    kind: str
    key: str
    n: int | None
    day: date
    month_only: bool
    member_ids: tuple[str, ...]
    weight: int
    note: dict[str, str] | None


def _id_key(member_id: str) -> tuple[int, str]:
    """Member ids sort as numbers; a non-numeric id sorts after every number."""
    return (int(member_id), member_id) if member_id.isdigit() else (sys.maxsize, member_id)


def _card_event(card: Card, member_id: str, year: int) -> Event | None:
    if card.key == "special.birthday":
        day = next((y.date for y in card.years if y.year == year), None)
        if day is None:
            return None
        return Event("birthday", "birthday", None, day, member_id, _BIRTHDAY_WEIGHT)
    if not card.earned or card.date is None or card.date.year != year:
        return None
    fixed = _CARD_EVENTS.get(card.key)
    if fixed is not None:
        kind, key, n, weight = fixed
        return Event(kind, key, n, card.date, member_id, weight)
    tail = card.key.removeprefix("anniv.y")
    if card.key.startswith("anniv.y") and tail.isdigit():
        return Event("anniv", "anniv.years", int(tail), card.date, member_id, _ANNIV_YEARS_WEIGHT)
    return None


def _year_letters(inp: PersonalInputs) -> list[FanLetter]:
    people = {m.member_id for m in inp.members}
    return [
        lt
        for lt in inp.letters
        if lt.member_id in people and lt.created.astimezone(JST).year == inp.year
    ]


def _longest(letters: Sequence[FanLetter]) -> Event | None:
    if not letters:
        return None
    best = min(letters, key=lambda lt: (-lt.chars, lt.created, _id_key(lt.member_id)))
    if best.chars < LONGEST_MIN_CHARS:
        return None
    day = best.created.astimezone(JST).date()
    return Event("letter_longest", "letter_longest", best.chars, day, best.member_id, _LONGEST_WEIGHT)


def _letter_month(letters: Sequence[FanLetter], year: int) -> Event | None:
    if len(letters) < MONTH_MIN_YEAR:
        return None
    months = Counter(lt.created.astimezone(JST).month for lt in letters)
    month, count = min(months.items(), key=lambda kv: (-kv[1], kv[0]))
    if count < MONTH_MIN_LETTERS:
        return None
    return Event("letter_month", "letter_month", count, date(year, month, 1), None, _MONTH_WEIGHT)


def collect_events(inp: PersonalInputs) -> list[Event]:
    """Every event of year ``inp.year`` (§4.2), in a stable order."""
    people = {m.member_id for m in inp.members}
    out: list[Event] = []
    first = inp.first_message
    if first is not None and first.member_id in people:
        local = first.ts.astimezone(JST)
        if local.year == inp.year:
            newyear = local.month == 1 and local.day == 1 and local.hour < NEWYEAR_BEFORE_HOUR
            key = "first_of_year.newyear" if newyear else "first_of_year.plain"
            out.append(Event("first_of_year", key, None, local.date(), first.member_id, _FIRST_WEIGHT))
    for m in inp.members:
        for card in inp.cards.get(m.member_id, ()):
            event = _card_event(card, m.member_id, inp.year)
            if event is not None:
                out.append(event)
    letters = _year_letters(inp)
    for event in (_longest(letters), _letter_month(letters, inp.year)):
        if event is not None:
            out.append(event)
    return out


def _note(kind: str, ids: tuple[str, ...], starts: Mapping[str, date | None]) -> dict[str, str] | None:
    if kind in _FIXED_NOTES:
        return {"key": kind}
    if kind == "anniv" and len(ids) >= 2:
        shared = {starts.get(i) for i in ids}
        if len(shared) == 1:
            (start,) = shared
            if start is not None:
                return {"key": "counted_from", "date": start.isoformat()}
    return None


def merge_events(events: Sequence[Event], inp: PersonalInputs) -> list[Entry]:
    """Join the events of one kind, key, number and day (§4.3 step 1)."""
    oshi = {m.member_id for m in inp.members if m.oshi}
    groups: dict[tuple[str, str, int | None, date], list[Event]] = {}
    for event in events:
        groups.setdefault((event.kind, event.key, event.n, event.day), []).append(event)
    out: list[Entry] = []
    for (kind, key, n, day), group in groups.items():
        ids = tuple(sorted({e.member_id for e in group if e.member_id is not None}, key=_id_key))
        weight = max(e.weight for e in group)
        if len(ids) == 1 and ids[0] in oshi:
            weight += OSHI_BONUS  # an event about her alone
        out.append(Entry(kind, key, n, day, kind == "letter_month", ids, weight, _note(kind, ids, inp.starts)))
    return out


def _pick_key(e: Entry) -> tuple[Any, ...]:
    """Weight first; ties: the earlier date, then the lower member id (none first)."""
    who = _id_key(e.member_ids[0]) if e.member_ids else (-1, "")
    return (-e.weight, e.day, who, e.key, e.n or 0)


def pick_events(entries: Sequence[Entry], people: int) -> list[Entry]:
    """The entries drawn, by date (§4.3 steps 2-3)."""
    first = sorted((e for e in entries if e.kind == "first_of_year"), key=lambda e: e.day)
    rest = sorted((e for e in entries if e.kind != "first_of_year"), key=_pick_key)
    chosen: list[Entry] = []
    months: Counter[int] = Counter()
    kinds: Counter[str] = Counter()
    alone: Counter[str] = Counter()
    for e in [*first, *rest]:
        if len(chosen) >= CAP_TOTAL:
            break
        if months[e.day.month] >= CAP_MONTH or kinds[e.kind] >= CAP_KIND:
            continue
        solo = e.member_ids[0] if len(e.member_ids) == 1 else None
        if people >= MEMBER_CAP_FROM and solo is not None and alone[solo] >= CAP_MEMBER:
            continue
        chosen.append(e)
        months[e.day.month] += 1
        kinds[e.kind] += 1
        if solo is not None:
            alone[solo] += 1
    order = {id(e): i for i, e in enumerate(chosen)}
    return sorted(chosen, key=lambda e: (e.day, order[id(e)]))


def build_personal(inp: PersonalInputs) -> dict[str, Any]:
    """The payload of ``GET …/recap/{year}/personal`` (spec §5)."""
    people = len(inp.members)
    picked = pick_events(merge_events(collect_events(inp), inp), people)
    offered = len(picked) >= MIN_ENTRIES
    names = {m.member_id: m.name for m in inp.members}
    single = inp.members[0] if people == 1 else None
    return {
        "year": inp.year,
        "phase": inp.phase,
        "offered": offered,
        "people": people,
        "single": {"member_id": single.member_id, "name": single.name} if single else None,
        "entries": [
            {
                "date": e.day.isoformat(),
                "month_only": e.month_only,
                "kind": e.kind,
                "key": e.key,
                "n": e.n,
                "members": [{"member_id": i, "name": names[i]} for i in e.member_ids],
                "note": e.note,
            }
            for e in picked
        ]
        if offered
        else [],
        "footer": {"people": people, "letters": len(_year_letters(inp)), "oyasumi": inp.oyasumi},
    }
```

- [ ] **Step 4: Run the tests to see them pass**

```bash
uv run ruff format backend/services/memories/recap_personal.py backend/tests/test_memories_recap_personal.py
uv run pytest -q -p no:cacheprovider backend/tests/test_memories_recap_personal.py
uv run ruff check backend/services/memories/recap_personal.py backend/tests/test_memories_recap_personal.py
uv run mypy backend/services/memories/recap_personal.py
```

Expected: every test passes, and ruff and mypy are clean.
- `test_first_of_year_is_always_picked_first` passes with nine entries: the first, plus eight fillers of different kinds, one per month.
- `test_at_most_nine` picks 9 of 20 fillers (two per month, no kind three times); the member-cap test picks 2 with three people and 5 with two.
- `test_ties_decide_which_entry_a_cap_keeps` keeps `("64",)` and `("70",)`: both are dated May 3, and the month cap drops May 20.
- If `test_the_poster_is_ordered_by_date` fails, the final sort is wrong. Fix `pick_events`, not the test.

- [ ] **Step 5: Commit**

```bash
git add backend/services/memories/recap_personal.py backend/tests/test_memories_recap_personal.py
uv run git commit -F - <<'EOF'
feat(memories): add the rules of the personal year poster

Turn the fan's own year into at most nine moments: the first message of
the year, the day her messages began, anniversaries, letters and
milestones. Events
of one kind on one day are merged; weights, an oshi bonus and caps per
month, kind and member decide which are drawn, ordered by date. Pure
functions over the fan's own data; members are never compared.
EOF
```

---

### Task 2: Loader, cache, route and the rules version

**Files:**
- Modify: `M/recap_personal.py` (the loader, appended; imports and docstring updated)
- Modify: `M/recap.py` (`RULES_VERSION`, and "fourteen" in two places)
- Modify: `backend/api/memories.py` (the route)
- Modify: `T/test_memories_recap_rules_version.py` (`RULE_MODULES`, and `PINNED` last)
- Test: `T/test_memories_recap_personal.py` (loader and route tests appended)

**Interfaces:**
- Consumes:
  - Task 1's types and `build_personal`.
  - `recap.build_members_overview`, plus `recap._scan_key`, `recap._scan_get`, `recap._scan_put` and `recap._stat`.
  - `binder.subscription_start`.
  - `cards.CardInputs`, `cards.evaluate` and `cards.CARDS_VERSION`.
  - `facts.get_person_facts`, `index.list_members` and `oshi.oshi_names`.
  - `letters_local.read_local_letters`, `archive_urls.parse_iso` and `recap_slides_base.own_chars`.
- Produces:
  - `recap_personal.build_personal_poster(service: str, service_data_dir: Path, year: int, *, now: datetime) -> dict[str, Any]`.
  - The route `GET /api/memories/{service}/recap/{year}/personal`.
  - The log line `recap.personal`, with `outcome` (`hit` | `miss` | `uncacheable`), `year`, `people`, `entries`, `offered` and `elapsed_ms`.
  - `recap.RULES_VERSION = 33`.

DECISION (drafter): the loader lives in `M/recap_personal.py`, beside the rules. It imports `recap`'s private cache helpers instead of copying them.
- The scan cache's key already holds `PAYLOAD_VERSION`, `RULES_VERSION`, the JST day, every summary and every room's index hash.
- The loader adds the year, the oshi set, `CARDS_VERSION` and a stat token of every room's `letters.json`, because a new letter changes no index hash.
- The notes file asks whether the controller prefers public names for these helpers.

DECISION (drafter): the loader's own reader (`_fan_letters`) reads the letters once per person. It gives both what `CardInputs.letters` wants and each letter's length:
- `CardInputs.letters` gets `(room, id, JST day)`, sorted the way `people.letters_of` sorts it;
- each letter's length is `own_chars`; the letter text is never kept or logged.

For an invalid file it logs the same `memories_skip` line as `people.letters_of`.

DECISION (drafter): the route uses `_canonical`, as the member recap does, so every spelling of the service reads one cache entry. The `/members` route uses `_service_dir` only. That makes no difference to the overview the loader calls: the oshi lookup normalizes the service.

- [ ] **Step 1: Write the failing tests**

Add these imports to the top block of `T/test_memories_recap_personal.py`:

```python
from datetime import timezone
from unittest.mock import patch

import time_machine
from fastapi.testclient import TestClient
from structlog.testing import capture_logs

from backend.main import app
from backend.services import app_state
from backend.services.memories import cards as cards_mod
from backend.services.memories import index as mi
from backend.services.memories import oshi as oshi_mod
from backend.tests.test_memories_recap import FINAL, PARTIAL, SERVICE, SVC_NAME, m, write_room, write_subs
from backend.tests.test_memories_recap import HIKARI as HIKARI_ROOM
from backend.tests.test_memories_recap import SHIZUKU as SHIZUKU_ROOM
```

and append:

```python
# --- the loader and the route (Task 2) -------------------------------------------------

LONG_LETTER = "ゆき" * 105  # 210 own characters, invented
HIKARI_ROWS = [
    m(1, "2025-11-02 21:00", "こんばんは"),
    m(2, "2026-01-01 00:30", "あけましておめでとう"),
    m(3, "2026-08-01 21:00", "おやすみ"),
]


@pytest.fixture
def two(tmp_path, monkeypatch):
    """Two people in 2026: ひかり (since 2024-07-24) and しずく (since 2026-03-01)."""

    async def no_oshi(service):
        return set()

    monkeypatch.setattr(oshi_mod, "oshi_names", no_oshi)
    mi.set_db_path(tmp_path / "idx.db")
    app_state.set_db_path(tmp_path / "app.db")
    app_state.init_db()
    svc = tmp_path / "out" / SVC_NAME
    svc.mkdir(parents=True)
    write_room(
        svc,
        HIKARI_ROOM,
        HIKARI_ROWS,
        letters=[{"id": 7, "text": LONG_LETTER, "created_at": "2026-05-05T13:00:00Z"}],
    )
    write_room(
        svc,
        SHIZUKU_ROOM,
        [m(11, "2026-03-02 20:00", "はじめまして"), m(12, "2026-07-01 20:00", "またね")],
    )
    write_subs(svc, {"34": "2024-07-24", "40": "2026-03-01"})
    return svc


async def personal(svc, when):
    with time_machine.travel(when, tick=False):
        return await rp.build_personal_poster(SERVICE, svc, 2026, now=datetime.now(timezone.utc))


@pytest.mark.asyncio
async def test_the_loader_builds_the_year_from_the_archive(two):
    payload = await personal(two, FINAL)
    d100 = cards_mod.subscription_day_date(date(2026, 3, 1), 100).isoformat()
    y2 = cards_mod.anniversary_date(date(2024, 7, 24), 2).isoformat()
    got = [(e["date"], e["key"], [x["member_id"] for x in e["members"]]) for e in payload["entries"]]
    assert sorted(got) == sorted(
        [
            ("2026-01-01", "first_of_year.newyear", ["58"]),
            ("2026-03-02", "began", ["64"]),
            ("2026-05-05", "letter_first", ["58"]),
            ("2026-05-05", "letter_longest", ["58"]),
            (d100, "anniv.days", ["64"]),
            (y2, "anniv.years", ["58"]),
        ]
    )
    assert [e["date"] for e in payload["entries"]] == sorted(e["date"] for e in payload["entries"])
    assert payload["people"] == 2 and payload["offered"] is True
    assert payload["footer"]["letters"] == 1
    assert payload["phase"] == "final"


@pytest.mark.asyncio
async def test_a_partial_year_holds_only_what_has_happened(two):
    # しずく's first anniversary falls on 2026-12-20: after PARTIAL (12-10), before FINAL (2027-01-02).
    write_subs(two, {"34": "2024-07-24", "40": "2025-12-20"})
    later = (cards_mod.anniversary_date(date(2025, 12, 20), 1).isoformat(), "anniv.years")
    partial = await personal(two, PARTIAL)
    final = await personal(two, FINAL)
    assert partial["phase"] == "partial"
    assert all(e["date"] <= "2026-12-10" for e in partial["entries"])
    assert later not in {(e["date"], e["key"]) for e in partial["entries"]}
    assert later in {(e["date"], e["key"]) for e in final["entries"]}


@pytest.mark.asyncio
async def test_the_payload_carries_no_message_or_letter_text(two):
    write_room(
        two,
        HIKARI_ROOM,
        [*HIKARI_ROWS, m(4, "2026-09-01 21:00", "%%%ひみつ%%%")],
        letters=[{"id": 7, "text": LONG_LETTER + "%%%", "created_at": "2026-05-05T13:00:00Z"}],
    )
    blob = repr(await personal(two, FINAL))
    assert "空野 ひかり" in blob
    assert "%%%" not in blob and "ひみつ" not in blob and "ゆき" not in blob


@pytest.mark.asyncio
async def test_the_loader_caches_and_logs_counts_only(two):
    with capture_logs() as logs:
        first = await personal(two, FINAL)
        again = await personal(two, FINAL)
    lines = [e for e in logs if e["event"] == "recap.personal"]
    assert [e["outcome"] for e in lines] == ["miss", "hit"]
    assert again == first
    for line in lines:
        assert set(line) <= {"event", "log_level", "outcome", "year", "people", "entries", "offered", "elapsed_ms"}
        assert line["people"] == 2 and line["entries"] == len(first["entries"])


@pytest.mark.asyncio
async def test_a_new_letter_misses_the_cache(two):
    await personal(two, FINAL)
    write_room(
        two,
        HIKARI_ROOM,
        HIKARI_ROWS,
        letters=[
            {"id": 7, "text": LONG_LETTER, "created_at": "2026-05-05T13:00:00Z"},
            {"id": 8, "text": "ありがとう", "created_at": "2026-06-06T13:00:00Z"},
        ],
    )
    with capture_logs() as logs:
        payload = await personal(two, FINAL)
    assert [e["outcome"] for e in logs if e["event"] == "recap.personal"] == ["miss"]
    assert payload["footer"]["letters"] == 2


@pytest.mark.asyncio
async def test_the_cached_payload_is_a_copy(two):
    first = await personal(two, FINAL)
    first["entries"].clear()
    assert (await personal(two, FINAL))["entries"]


def test_the_route_serves_the_payload_and_checks_the_year(two):
    client = TestClient(app)
    with patch("backend.api.memories.get_output_dir", return_value=two.parent):
        with time_machine.travel(FINAL, tick=False):
            ok = client.get(f"/api/memories/{SERVICE}/recap/2026/personal")
            low = client.get(f"/api/memories/{SERVICE}/recap/2019/personal")
            bad = client.get("/api/memories/nowhere/recap/2026/personal")
    assert ok.status_code == 200 and ok.json()["offered"] is True
    assert low.status_code == 400 and bad.status_code == 400


def test_the_route_accepts_any_spelling_of_the_service(two):
    client = TestClient(app)
    with patch("backend.api.memories.get_output_dir", return_value=two.parent):
        with time_machine.travel(FINAL, tick=False):
            upper = client.get(f"/api/memories/{SERVICE.upper()}/recap/2026/personal")
    assert upper.status_code == 200
```

`write_room` rewrites the room's `letters.json` and its messages with the same rows, so the index hash stays the same while the letters' stat changes. If the archive helper also bumps the index (a new mtime of `messages.json` with the same content keeps `data_hash`), the outcome is still `miss`, which is what the test asks for.

In `T/test_memories_recap_rules_version.py`, add `"recap_personal.py",` to `RULE_MODULES` after `"recap.py",`.

- [ ] **Step 2: Run the tests to see them fail**

```bash
uv run pytest -q -p no:cacheprovider backend/tests/test_memories_recap_personal.py backend/tests/test_memories_recap_rules_version.py
```

Expected:
- The loader tests fail with `AttributeError: … has no attribute 'build_personal_poster'`.
- The route tests get 404.
- The ratchet fails with "a recap rule module changed: bump RULES_VERSION in recap.py (now 32), then run this test again for the pair to pin".

- [ ] **Step 3: Write the loader**

In `M/recap_personal.py`, the import block becomes:

```python
import asyncio
import copy
import sys
import time
from collections import Counter
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import date, datetime
from pathlib import Path
from typing import Any

import structlog

from backend.services.archive_urls import parse_iso
from backend.services.letters_local import read_local_letters
from backend.services.memories import binder, recap
from backend.services.memories import cards as cards_mod
from backend.services.memories import facts as mf
from backend.services.memories import index as mi
from backend.services.memories import oshi as oshi_mod
from backend.services.memories.cards import Card
from backend.services.memories.recap_slides_base import own_chars
from backend.services.memories.selection import JST

logger = structlog.get_logger(__name__)
```

Append at the end of the module:

```python
# --- the loader ---------------------------------------------------------------------


def _letters_token(service_data_dir: Path, summaries: Sequence[mi.MemberSummary]) -> str:
    """A stat of every room's ``letters.json``: a new letter changes no index hash."""
    return ";".join(
        f"{room}={recap._stat(service_data_dir / room / 'letters.json')}"
        for s in summaries
        for room in s.member_dirs
    )


def _fan_letters(
    service: str, service_data_dir: Path, summary: mi.MemberSummary, member_id: str
) -> tuple[list[tuple[str, int, date]], list[FanLetter]]:
    """The fan's letters to her: the cards' rows and the poster's lengths.

    The rows are ``(room, letter_id, JST date)`` sorted by ``(created, room,
    id)``, as :func:`people.letters_of` gives them. An ``invalid`` file gives
    nothing for that room and the same ``memories_skip`` line.
    """
    rows: list[tuple[datetime, str, int, int]] = []
    invalid = 0
    for room in summary.member_dirs:
        outcome, letters, _, _ = read_local_letters(
            service_data_dir.parent, service_data_dir / room, service, room.split("/")
        )
        if outcome == "invalid":
            invalid += 1
        for letter in letters:
            created = parse_iso(letter.created_at)
            if created is not None:
                rows.append((created, room, letter.id, own_chars(letter.text)))
    if invalid:
        logger.warning(
            "memories_skip", view="letters", reason="invalid", count=invalid, member_id=member_id
        )
    rows.sort()
    dated = [(room, lid, created.astimezone(JST).date()) for created, room, lid, _ in rows]
    fan = [FanLetter(member_id, created, chars) for created, _, _, chars in rows]
    return dated, fan


def _ms(started: float) -> int:
    return round((time.perf_counter() - started) * 1000)


async def build_personal_poster(
    service: str, service_data_dir: Path, year: int, *, now: datetime
) -> dict[str, Any]:
    """The personal year poster of ``year`` (spec §5), cached in process.

    ``people`` are the members of :func:`recap.build_members_overview`: every
    member with at least one own message in the year. Each person's cards
    are evaluated as of ``now`` with the binder's start date. Avatar changes
    and keyword hits play no part here. One ``recap.personal`` line per
    call: outcome, year, counts and milliseconds.
    """
    started = time.perf_counter()
    summaries = await mi.list_members(service_data_dir)
    oshi = await oshi_mod.oshi_names(service)
    token = await asyncio.to_thread(_letters_token, service_data_dir, summaries)
    key = await recap._scan_key(
        "personal",
        service_data_dir,
        summaries,
        now,
        year,
        sorted(oshi),
        cards_mod.CARDS_VERSION,
        token,
    )
    hit = recap._scan_get(key)
    if hit is not None:
        logger.info(
            "recap.personal",
            outcome="hit",
            year=year,
            people=hit["people"],
            entries=len(hit["entries"]),
            offered=hit["offered"],
            elapsed_ms=_ms(started),
        )
        return copy.deepcopy(hit)
    overview = await recap.build_members_overview(service, service_data_dir, year, now=now)
    by_id = {s.member_ids[0]: s for s in summaries if s.member_ids}
    today = now.astimezone(JST).date()
    members: list[Member] = []
    cards: dict[str, list[Card]] = {}
    starts: dict[str, date | None] = {}
    letters: list[FanLetter] = []
    for row in overview["members"]:
        summary = by_id.get(row["member_id"])
        if summary is None:
            continue
        mid = row["member_id"]
        members.append(Member(mid, row["name"], bool(row["oshi"])))
        dated, fan = await asyncio.to_thread(_fan_letters, service, service_data_dir, summary, mid)
        start = binder.subscription_start(summary)
        inputs = cards_mod.CardInputs(
            facts=await mf.get_person_facts(service_data_dir, summary),
            today=today,
            subscription_start=start,
            birthday=summary.birthday,
            graduated=summary.graduated,
            letters=dated,
            avatar_changes=(),
        )
        cards[mid] = await asyncio.to_thread(cards_mod.evaluate, inputs)
        starts[mid] = start
        letters.extend(fan)
    first = overview["opening"]["first_message"]
    first_ts = parse_iso(first["ts"]) if first else None
    personal_inputs = PersonalInputs(
        year=year,
        phase=overview["phase"],
        members=members,
        cards=cards,
        starts=starts,
        letters=letters,
        first_message=FirstMessage(first["member_id"], first_ts) if first and first_ts else None,
        oyasumi=overview["opening"]["oyasumi_total"] or 0,
    )
    payload = await asyncio.to_thread(build_personal, personal_inputs)
    recap._scan_put(key, copy.deepcopy(payload))
    logger.info(
        "recap.personal",
        outcome="miss" if key else "uncacheable",
        year=year,
        people=payload["people"],
        entries=len(payload["entries"]),
        offered=payload["offered"],
        elapsed_ms=_ms(started),
    )
    return payload
```

Replace the module docstring's last paragraph with:

```
These functions are pure: no I/O and no clock. ``build_personal_poster`` is
the loader. It takes the year's people from the members overview, evaluates
each person's cards as of ``now``, and reads the fan's letters (their
lengths, never their text). It builds in a worker thread and caches the
payload in the recap's in-process scan cache. The cache key is the
overview's, plus the oshi set, ``cards.CARDS_VERSION`` and a stat of every
room's ``letters.json``. Each call logs one ``recap.personal`` line with the
outcome (``hit``, ``miss`` or ``uncacheable``), year, people, entries,
offered and elapsed_ms. This is a rule module: ``recap.RULES_VERSION``
covers its source.
```

- [ ] **Step 4: Add the route**

In `backend/api/memories.py`, add `from backend.services.memories.recap_personal import build_personal_poster` beside the other `recap` imports. Then add this route directly after `recap_members`:

```python
@router.get("/{service}/recap/{year}/personal")
async def recap_personal(service: str, year: int) -> dict:
    """The personal year poster (``recap_personal.build_personal_poster``):
    ``year``, ``phase``, ``offered``, ``people``, ``single``, ``entries`` and
    ``footer``."""
    now = datetime.now(timezone.utc)
    service, service_data_dir = _canonical(service)
    _check_year(year, now)
    return await build_personal_poster(service, service_data_dir, year, now=now)
```

- [ ] **Step 5: Bump the rules version**

In `M/recap.py`, make three edits:
- `RULES_VERSION = 32` becomes `RULES_VERSION = 33`.
- In the module docstring, "thirteen rule modules' sources" becomes "fourteen rule modules' sources".
- In the comment over `RULES_VERSION`, "(any of the thirteen recap modules; …" becomes "(any of the fourteen recap modules; …".

Check:

```bash
grep -n "thirteen\|fourteen" backend/services/memories/*.py backend/tests/test_memories_recap_rules_version.py
```

Expected: the two "fourteen" lines in `recap.py` and nothing else.

- [ ] **Step 6: Run, format, pin last**

```bash
uv run ruff format backend tests tooling
uv run pytest -q -p no:cacheprovider backend/tests/test_memories_recap_personal.py
uv run pytest -q -p no:cacheprovider backend/tests/test_memories_recap_rules_version.py
```

Expected: the personal tests pass, and the ratchet fails with `RULES_VERSION was bumped: pin the new pair here: PINNED = (33, '<digest>')`. Paste that pair into `PINNED` and make no other edit after it. Then run:

```bash
uv run pytest -q -p no:cacheprovider
uv run ruff check backend tests tooling
uv run ruff format --check backend tests tooling
uv run mypy backend
```

Expected: all pass. `test_contract_fixture_for_the_frontend` does not change, because the member recap's payload is the same.

- [ ] **Step 7: Commit**

```bash
git add backend/services/memories/recap_personal.py backend/services/memories/recap.py \
  backend/api/memories.py backend/tests/test_memories_recap_personal.py \
  backend/tests/test_memories_recap_rules_version.py
uv run git commit -F - <<'EOF'
feat(memories): serve the personal year poster

GET /api/memories/{service}/recap/{year}/personal gathers the year's
people from the members overview, evaluates their cards, reads the
fan's letter lengths and builds the poster in a worker thread. Cached in
process with the letters in the key; one log line with counts and
milliseconds. The module joins the rule modules: RULES_VERSION 33.
EOF
```

---

### Task 3: The poster view, its title, its fit and its copy

**Files:**
- Create: `R/slopeGroups.ts` (+ `.test.ts`), `R/personal/api.ts`, `R/personal/personalCopy.ts` (+ `.test.ts`), `R/personal/slope.ts` (+ `.test.ts`), `R/personal/fitPersonal.ts` (+ `.test.ts`), `R/personal/PersonalPoster.tsx` (+ `.test.tsx`), `R/personal/personalVariants.ts`, `R/personal/PersonalGallery.tsx`
- Modify: `L/{en,ja,zh-TW,zh-CN,yue}.json` (add `recap.personal`), `frontend/src/i18n/recap.test.ts` (keys and one guard block), `R/gallery.ts` (add `galleryPersonalQuery`), `D/DesignPage.tsx` (one dispatch line)

**Interfaces:**
- Consumes: the Task 2 payload; `pollJson` (`frontend/src/utils/pollJson`); `RECAP_TIMEOUT_MS` and `RecapPhase` (`R/api.ts`); `dlen`; `getServiceDisplayName` (`data/services`); `serviceGroupId` (`config/serviceGroup`); the `recap` tokens.
- Produces, in `R/personal/api.ts`: `PersonalMember`, `PersonalNote`, `PersonalEntry`, `RecapPersonal`, and `fetchPersonal(service: string, year: number, signal?: AbortSignal): Promise<PollResult<RecapPersonal>>` (poll key `recap_personal`).
- Produces, in `R/slopeGroups.ts` (shared: Plan B's member poster foot imports it too): `SLOPE_GROUPS = ['nogizaka', 'sakurazaka', 'hinatazaka'] as const` and `walksTheSlope(serviceId: string): boolean`.
- Produces, in `R/personal/personalCopy.ts`:
  - types: `Tr = (key: string, options?: Record<string, unknown>) => string`, `Part { text: string; name?: true }`, `EntryCopy { date: string; line: Part[]; note: Part[] | null }`, and `PersonalCopy { eyebrow: string; title: Part[][]; entries: EntryCopy[]; dropped: number; foot: string | null }`;
  - `personalTitle(t: Tr, serviceId: string, people: number, single: PersonalMember | null): Part[][]`, the one title function: the card, the opening's last slide, the poster, and later the home page;
  - `personalCopy(data: RecapPersonal, t: Tr, serviceId: string): PersonalCopy`;
  - `signature(t: Tr, year: number, serviceId: string, nickname: string | null): string`;
  - `plain(parts: Part[]): string` and `fill(text: string, names: readonly string[]): Part[]`.
- Produces, in `R/personal/slope.ts`: `SLOPE`, `K`, `entryPoint(i, n)`, `roomAt(x)`, `tailEnd(n)`, `tailDots(n)` and `segment(a, b)`.
- Produces, in `R/personal/fitPersonal.ts`: `TextMeasure`, `estimateText`, `SCALES`, `FitInput` (title, lines, notes, dates, foot), `PersonalFit { step: number; scale: number; wrapped: boolean[]; fits: boolean }`, `fitInput(copy)` and `fitPersonal(input, measure?)`.
- Produces, in `R/personal/PersonalPoster.tsx`: `PersonalPoster` (`forwardRef<HTMLDivElement, PersonalPosterProps>`), with props `{ data; copy; fit; serviceId; nickname: string | null }`.
- Produces, in `R/personal/personalVariants.ts`: `PERSONAL_VARIANTS`, `PersonalVariant`, `PERSONAL_VARIANT_NAMES`, and `PERSONAL_VARIANT_SERVICE`, the service a variant is drawn for (`together` → `yodel`).
- Produces, in `R/gallery.ts`: `galleryPersonalQuery(search): { variant: PersonalVariant } | null`.
- Gallery ids: `data-testid="recap-gallery-personal"` and `data-personal-shot="<variant>"`.

DECISION (controller, amendment 2026-12-18): the title depends on the group.
- The three 坂 groups (`walksTheSlope` in `R/slopeGroups.ts`: `serviceGroupId` is `nogizaka`, `sakurazaka` or `hinatazaka`) use `title1` / `titleMany`, "…a year on the same slope".
- Every other group (`yodel`, `default`) uses `titleTogether1` / `titleTogetherMany`, "…a year walked together".
- The drawing is the same for every group.
- `personalTitle` is the one function the card, the opening's last slide and the poster use, and the home page will import it later.

DECISION (drafter): the names stay apart from the copy. Each line is translated with sentinel characters (`\u0001`, `\u0002`) in place of the names, then split into `Part`s. The view draws each name in its own `<span lang="ja">`, and the translator's word order holds. Two members go through `who2`, around the two sentinels. Three or more go through `whoMany`, which names no one.

DECISION (drafter): the fit estimates width with `dlen` (ems × size) and keeps 8 % room (`FILL = 0.92`), as the member poster's estimate does in jsdom. It does not measure the DOM. The shots of `long-names` and `long-merged` in five locales (Task 4, Step 9) are the check in the real fonts. The notes file raises a DOM measurer as an open question.

DECISION (drafter, extended by the controller): the ladder has eight sizes, `[1, 0.94, 0.88, 0.82, 0.76, 0.7, 0.64, 0.58]`.
- It tries one row per entry first. After that, a line may wrap to two rows, and a wrapped line drops its note.
- That gives 16 steps, 0–15: step `w * 8 + i` is scale `i`, with wrapping on when `w` is 1.
- The decisions' sketch stopped at 0.76. The widest line the rules can make (ja `count.messages` 10,000 with two 10-character names, about 40.3 em) fits two rows at the top of the slope only at 0.64, so 0.58 is one step of margin. The `widest` variant draws it.
- The footnote is measured too: it scales with the poster, and a footnote wider than the foot (920 × `FILL`) steps the poster down.
- When no step fits, the last step is drawn and `fits` is `false`, which the page logs as `text_unfit`.

Copy table. It lists every new key, with zh-TW as the reference. `{{n, number}}` and `{{count, number}}` are i18next's number format. For an en key marked `_other`, the plural variant shown next to it is added too.

| Key (`recap.personal.`) | zh-TW | zh-CN | yue | ja | en |
|---|---|---|---|---|---|
| `cardTitle` | 我的{{year}} | 我的{{year}} | 我嘅{{year}} | わたしの{{year}} | My {{year}} |
| `open` | 看看我的這一年 | 看看我的这一年 | 睇吓我嘅呢一年 | わたしの一年を見る | See my year |
| `heading` | 我的這一年 | 我的这一年 | 我嘅呢一年 | わたしの一年 | My year |
| `previewLabel` | 我的這一年・海報預覽 | 我的这一年・海报预览 | 我嘅呢一年・海報預覽 | わたしの一年・ポスターのプレビュー | My year, poster preview |
| `eyebrow` | {{group}} ・ MEMORIES | {{group}} ・ MEMORIES | {{group}} ・ MEMORIES | {{group}} ・ MEMORIES | {{group}} ・ MEMORIES |
| `title1` | 和 {{who}}，\n走在同一條坡道上的一年 | 和 {{who}}，\n走在同一条坡道上的一年 | 同 {{who}}，\n行喺同一條斜路上嘅一年 | {{who}}と、\n同じ坂道を歩いた一年 | With {{who}},\na year on the same slope |
| `titleMany` | 和 {{n, number}} 個人，\n走在同一條坡道上的一年 | 和 {{n, number}} 个人，\n走在同一条坡道上的一年 | 同 {{n, number}} 個人，\n行喺同一條斜路上嘅一年 | {{n, number}}人と、\n同じ坂道を歩いた一年 | With {{n, number}} people,\na year on the same slope |
| `titleTogether1` | 和 {{who}}，\n一起走過的一年 | 和 {{who}}，\n一起走过的一年 | 同 {{who}}，\n一齊行過嘅一年 | {{who}}と、\n一緒に歩いた一年 | With {{who}},\na year walked together |
| `titleTogetherMany` | 和 {{n, number}} 個人，\n一起走過的一年 | 和 {{n, number}} 个人，\n一起走过的一年 | 同 {{n, number}} 個人，\n一齊行過嘅一年 | {{n, number}}人と、\n一緒に歩いた一年 | With {{n, number}} people,\na year walked together |
| `who2` | {{a}}、{{b}} | {{a}}、{{b}} | {{a}}、{{b}} | {{a}}、{{b}} | {{a}} and {{b}} |
| `whoMany` | {{n, number}} 個人 | {{n, number}} 个人 | {{n, number}} 個人 | {{n, number}}人 | {{n, number}} people |
| `monthOnly` | {{month}}月 | {{month}}月 | {{month}}月 | {{month}}月 | {{date, datetime}} |
| `dateDay` | {{month}}.{{day}} | {{month}}.{{day}} | {{month}}.{{day}} | {{month}}.{{day}} | {{date, datetime}} |
| `countedDate` | {{year}}.{{month}}.{{day}} | {{year}}.{{month}}.{{day}} | {{year}}.{{month}}.{{day}} | {{year}}.{{month}}.{{day}} | {{date, datetime}} |
| `line.firstNewyear` | 新年一到，{{who}} 傳來今年的第一封 | 新年一到，{{who}} 传来今年的第一封 | 新年一到，{{who}} 就傳嚟今年第一封 | 年が明けてすぐ、{{who}}から今年最初の一通が届きました | The year had just begun when the first message came from {{who}} |
| `line.firstPlain` | 今年的第一封，來自 {{who}} | 今年的第一封，来自 {{who}} | 今年第一封，係 {{who}} 傳嚟嘅 | 今年最初の一通は、{{who}}から届きました | The year's first message came from {{who}} |
| `line.began` | {{who}} 的訊息，從這一天開始 | {{who}} 的消息，从这一天开始 | {{who}} 嘅訊息，由呢日開始 | {{who}}のメッセージが届きはじめました | Messages from {{who}} began |
| `line.annivYears` | 和 {{who}} 的 {{count, number}} 週年 | 和 {{who}} 的 {{count, number}} 周年 | 同 {{who}} 嘅 {{count, number}} 週年 | {{who}}と{{count, number}}周年を迎えました | A year with {{who}} · `_other`: {{count, number}} years with {{who}} |
| `line.annivDays` | 和 {{who}} 的第 {{n, number}} 天 | 和 {{who}} 的第 {{n, number}} 天 | 同 {{who}} 嘅第 {{n, number}} 日 | {{who}}と{{n, number}}日目を迎えました | Day {{n, number}} with {{who}} |
| `line.letterFirst` | 第一次寫信給 {{who}} | 第一次写信给 {{who}} | 第一次寫信畀 {{who}} | {{who}}へ、はじめて手紙を書きました | My first letter to {{who}} |
| `line.letterN` | 寫給 {{who}} 的第 {{n, number}} 封信 | 写给 {{who}} 的第 {{n, number}} 封信 | 寫畀 {{who}} 嘅第 {{n, number}} 封信 | {{who}}へ、{{n, number}}通目の手紙を書きました | Letter {{n, number}} to {{who}} |
| `line.letterLongest` | 寫了今年最長的一封信 | 写了今年最长的一封信 | 寫咗今年最長嘅一封信 | 今年いちばん長い手紙を書きました | My longest letter of the year |
| `line.letterMonth` | 這個月寫了 {{n, number}} 封信 | 这个月写了 {{n, number}} 封信 | 呢個月寫咗 {{n, number}} 封信 | この月は{{n, number}}通の手紙を書きました | {{n, number}} letters this month |
| `line.voiceHour` | {{who}} 的聲音，累計滿一小時 | {{who}} 的声音，累计满一小时 | {{who}} 嘅聲音，加埋夠一個鐘 | {{who}}の声が、あわせて一時間になりました | An hour of {{who}}'s voice, all told |
| `line.countMessages` | {{who}} 的第 {{n, number}} 則訊息 | {{who}} 的第 {{n, number}} 条消息 | {{who}} 嘅第 {{n, number}} 則訊息 | {{who}}から{{n, number}}通目のメッセージが届きました | Message {{n, number}} from {{who}} |
| `line.countNicknames` | {{who}} 第 {{n, number}} 次叫你的名字 | {{who}} 第 {{n, number}} 次叫你的名字 | {{who}} 第 {{n, number}} 次叫你個名 | {{who}}が{{n, number}}回目、名前を呼んでくれました | {{who}} called you by name {{n, number}} times |
| `line.countPictures` | {{who}} 的第 {{n, number}} 張照片 | {{who}} 的第 {{n, number}} 张照片 | {{who}} 嘅第 {{n, number}} 張相 | {{who}}から{{n, number}}枚目の写真が届きました | Photo {{n, number}} from {{who}} |
| `line.birthday` | {{who}} 的生日 | {{who}} 的生日 | {{who}} 嘅生日 | {{who}}の誕生日 | {{who}}'s birthday |
| `line.oyasumi` | {{who}} 的第 {{n, number}} 次晚安 | {{who}} 的第 {{n, number}} 次晚安 | {{who}} 嘅第 {{n, number}} 次早唞 | {{who}}から{{n, number}}回目のおやすみが届きました | Good night from {{who}}, {{n, number}} times |
| `line.daisuki` | {{who}} 的第 {{n, number}} 次「大好き」 | {{who}} 的第 {{n, number}} 次「大好き」 | {{who}} 嘅第 {{n, number}} 次「大好き」 | {{who}}から{{n, number}}回目の「大好き」が届きました | “大好き” from {{who}}, {{n, number}} times |
| `note.countedFrom` | 從 {{date}} 算起 | 从 {{date}} 算起 | 由 {{date}} 計起 | {{date}}から数えて | Counted from {{date}} |
| `note.letterLongest` | {{n, number}} 個字，給 {{who}} | {{n, number}} 个字，给 {{who}} | {{n, number}} 個字，畀 {{who}} | {{n, number}}文字、{{who}}へ | {{n, number}} characters, to {{who}} |
| `note.letterMonth` | 今年寫得最多的一個月 | 今年写得最多的一个月 | 今年寫得最多嘅一個月 | 今年いちばん多く手紙を書いた月です | The month I wrote the most |
| `note.birthday` | 這天也收到了訊息 | 这天也收到了消息 | 嗰日都收到訊息 | この日もメッセージが届きました | A message came that day too |
| `foot` | 這一年 ・ {{parts}} | 这一年 ・ {{parts}} | 呢一年 ・ {{parts}} | この一年 ・ {{parts}} | This year ・ {{parts}} |
| `footSep` | ␣・␣ | ␣・␣ | ␣・␣ | ␣・␣ | ␣・␣ |
| `footPeople` | 和 {{n, number}} 個人 | 和 {{n, number}} 个人 | 同 {{n, number}} 個人 | {{n, number}}人と | with {{n, number}} people |
| `footLetters` | 寫了 {{count, number}} 封信 | 写了 {{count, number}} 封信 | 寫咗 {{count, number}} 封信 | 手紙を{{count, number}}通 | {{count, number}} letter written · `_other`: {{count, number}} letters written |
| `footOyasumi` | 收到 {{count, number}} 次晚安 | 收到 {{count, number}} 次晚安 | 收到 {{count, number}} 次早唞 | おやすみを{{count, number}}回 | {{count, number}} good night received · `_other`: {{count, number}} good nights received |
| `signature` | {{year}} ・ {{group}} ・ {{nickname}} | (same) | (same) | (same) | (same) |
| `signatureBare` | {{year}} ・ {{group}} | (same) | (same) | (same) | (same) |

Notes on the table:
- `␣・␣` is a space, `・` and a space.
- "(same)" means the zh-TW value.
- In JSON, `\n` is a JSON newline escape, as in the existing title keys.
- That makes 41 keys.
- The page reuses, unchanged, `recap.poster.save`, `showNickname`, `backToList`, `heldSaving`, `saveFailedRender` and `saveFailedWrite`. The poster does not use `recap.poster.tagline` (it speaks of a slope, and the title already carries the year's phrase).
- en plurals follow the house convention: the bare key is the singular, `_other` the plural.

- [ ] **Step 1: Write the failing tests**

`R/slopeGroups.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { SLOPE_GROUPS, walksTheSlope } from './slopeGroups';

describe('slopeGroups', () => {
    it('names the three 坂 groups', () => {
        expect([...SLOPE_GROUPS]).toEqual(['nogizaka', 'sakurazaka', 'hinatazaka']);
    });

    it.each([['nogizaka46', true], ['sakurazaka46', true], ['hinatazaka46', true], ['yodel', false], ['', false]])('%s walks the slope: %s', (service, slope) => {
        expect(walksTheSlope(service)).toBe(slope);
    });
});
```

`R/personal/slope.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { K, SLOPE, entryPoint, roomAt, segment, tailDots, tailEnd } from './slope';

describe('slope', () => {
    it('is drawn at 448 × 560 for an export of 1080 × 1350', () => {
        expect(K).toBeCloseTo(448 / 1080, 10);
        expect(SLOPE.H * K).toBeCloseTo(560, 6);
    });

    it('spaces the entries evenly from the bottom-left end to the top-right end', () => {
        expect(entryPoint(0, 9)).toEqual({ x: 196, y: 1086 });
        expect(entryPoint(8, 9)).toEqual({ x: 452, y: 424 });
        const mid = entryPoint(4, 9);
        expect(mid.x).toBeCloseTo(324, 6);
        expect(mid.y).toBeCloseTo(755, 6);
    });

    it('leaves 770 px right of the first dot and 514 px right of the last', () => {
        expect(roomAt(entryPoint(0, 4).x)).toBe(770);
        expect(roomAt(entryPoint(3, 4).x)).toBe(514);
    });

    it('carries a partial year on for 16 % of the slope past the last dot', () => {
        const end = tailEnd(4);
        expect(end.x).toBeCloseTo(452 + 0.16 * 256, 6);
        expect(end.y).toBeCloseTo(424 - 0.16 * 662, 6);
        const dots = tailDots(4);
        expect(dots.length).toBeGreaterThan(5);
        // Dash 3, gap 9: one dash every 12 px along the line.
        expect(Math.hypot(dots[1].x - dots[0].x, dots[1].y - dots[0].y)).toBeCloseTo(12, 6);
    });

    it('measures a segment for a rotated line', () => {
        const s = segment({ x: 0, y: 10 }, { x: 10, y: 0 });
        expect(s.length).toBeCloseTo(Math.SQRT2 * 10, 6);
        expect(s.angle).toBeCloseTo(-45, 6);
    });
});
```

`R/personal/fitPersonal.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import i18n from '../../../../i18n';
import { SCALES, estimateText, fitInput, fitPersonal, type FitInput, type TextMeasure } from './fitPersonal';
import { personalCopy } from './personalCopy';
import { PERSONAL_VARIANTS, PERSONAL_VARIANT_SERVICE, type PersonalVariant } from './personalVariants';

/** One unit per character: the tests reason in characters × size. */
const chars: TextMeasure = (text, size) => [...text].length * size;

function input(lines: string[], extra: Partial<FitInput> = {}): FitInput {
    return { title: ['ab', 'cd'], lines, notes: lines.map(() => null), dates: lines.map(() => '3.1'), foot: null, ...extra };
}

describe('fitPersonal', () => {
    it('keeps the full size when every line fits on one row', () => {
        expect(fitPersonal(input(['aaaa', 'aaaa', 'aaaa', 'aaaa']), chars)).toEqual({
            step: 0, scale: 1, wrapped: [false, false, false, false], fits: true,
        });
    });

    it('steps the whole poster down before any line wraps', () => {
        // 15 chars × 33 = 495 > 514 × 0.92 at the top entry; × 0.94 it is 465.
        expect(fitPersonal(input(['a', 'a', 'a', 'a'.repeat(15)]), chars))
            .toEqual({ step: 1, scale: 0.94, wrapped: [false, false, false, false], fits: true });
    });

    it('then lets a line wrap to two rows', () => {
        // 30 chars fit no single row even at 0.58 (574.2 > 472.88); on two rows they fit at 0.82.
        const fit = fitPersonal(input(['a', 'a', 'a', 'a'.repeat(30)], { notes: [null, null, null, 'note'] }), chars);
        expect(fit).toEqual({ step: SCALES.length + 3, scale: 0.82, wrapped: [false, false, false, true], fits: true });
    });

    it('says when nothing fits and draws the last step', () => {
        expect(fitPersonal(input(['a', 'a', 'a', 'a'.repeat(60)]), chars))
            .toMatchObject({ step: 2 * SCALES.length - 1, scale: 0.58, fits: false });
    });

    it('steps down for a title row that is too wide', () => {
        // 494 × 0.92 = 454.5; 12 × 40 = 480 is too wide; × 0.94 = 451 fits.
        expect(fitPersonal(input(['a', 'a', 'a', 'a'], { title: ['a'.repeat(12)] }), chars).step).toBe(1);
    });

    it('steps down when a wrapped line is too tall for nine entries', () => {
        // Entry 4 of 9 has 642 × 0.92 = 590.6 px of room. 31 chars fit no single row even at 0.58
        // (593.3). Wrapped at full size the block is 82.5 tall, more than the 78.75 free before the
        // next entry (82.75 apart, less half a row and the 4 px gap); at 0.94 it is 77.55.
        const nine = Array.from({ length: 9 }, () => 'a');
        nine[4] = 'a'.repeat(31);
        const fit = fitPersonal(input(nine), chars);
        expect(fit).toMatchObject({ step: SCALES.length + 1, scale: 0.94, fits: true });
        expect(fit.wrapped[4]).toBe(true);
    });

    it('steps down for a footnote wider than the foot', () => {
        // 920 × 0.92 = 846.4; 37 × 23 = 851 is too wide; × 0.94 = 800 fits.
        expect(fitPersonal(input(['a', 'a', 'a', 'a'], { foot: 'a'.repeat(37) }), chars).step).toBe(1);
    });

    it('is deterministic', () => {
        expect(fitPersonal(input(['a'.repeat(30), 'b', 'c', 'd']), chars)).toEqual(fitPersonal(input(['a'.repeat(30), 'b', 'c', 'd']), chars));
    });

    it('estimates with display width × size', () => {
        expect(estimateText('ひかり', 10)).toBe(30);
    });
});

describe('fitPersonal in five locales, with the longest lines and 10-character names', () => {
    const WORST: PersonalVariant[] = ['long-names', 'long-merged', 'widest', 'nine', 'single-long', 'together'];
    it('ja: the widest line the rules can make fits at the top of the slope, with a step to spare', async () => {
        await i18n.changeLanguage('ja');
        const copy = personalCopy(PERSONAL_VARIANTS.widest(), i18n.t, 'hinatazaka46');
        const fit = fitPersonal(fitInput(copy), estimateText);
        expect(fit.fits).toBe(true);
        expect(fit.scale).toBeGreaterThan(SCALES[SCALES.length - 1]);
    });
    it.each(['zh-TW', 'en', 'ja', 'zh-CN', 'yue'])('%s: every line is whole and nothing overflows', async (lang) => {
        await i18n.changeLanguage(lang);
        for (const name of WORST) {
            const copy = personalCopy(PERSONAL_VARIANTS[name](), i18n.t, PERSONAL_VARIANT_SERVICE[name] ?? 'hinatazaka46');
            const fit = fitPersonal(fitInput(copy), estimateText);
            expect(fit.fits, `${lang} ${name} step ${fit.step}`).toBe(true);
        }
    });
});
```

`R/personal/personalCopy.test.ts`:

```ts
import { describe, it, expect, beforeEach } from 'vitest';
import i18n from '../../../../i18n';
import type { PersonalEntry, RecapPersonal } from './api';
import { fill, personalCopy, personalTitle, plain, signature } from './personalCopy';
import { PERSONAL_VARIANTS, PERSONAL_VARIANT_SERVICE } from './personalVariants';

const HIKARI = { member_id: '58', name: '空野 ひかり' };
const SHIZUKU = { member_id: '64', name: '海辺 しずく' };
const MINORI = { member_id: '66', name: '月丘 みのり' };

function entry(over: Partial<PersonalEntry>): PersonalEntry {
    return { date: '2026-05-05', month_only: false, kind: 'began', key: 'began', n: null, members: [HIKARI], note: null, ...over };
}

function year(entries: PersonalEntry[], over: Partial<RecapPersonal> = {}): RecapPersonal {
    return { year: 2026, phase: 'final', offered: true, people: 3, single: null, entries, footer: { people: 3, letters: 42, oyasumi: 120 }, ...over };
}

describe('personalTitle: the slope only for the 坂 groups', () => {
    beforeEach(async () => { await i18n.changeLanguage('zh-TW'); });

    it('a 坂 group: the same slope, by count or by name', () => {
        expect(personalTitle(i18n.t, 'hinatazaka46', 3, null).map(plain)).toEqual(['和 3 個人，', '走在同一條坡道上的一年']);
        const one = personalTitle(i18n.t, 'sakurazaka46', 1, HIKARI);
        expect(one.map(plain)).toEqual(['和 空野 ひかり，', '走在同一條坡道上的一年']);
        expect(one[0].find((p) => p.name)?.text).toBe('空野 ひかり');
    });

    it('any other group: a year walked together, by count or by name', () => {
        expect(personalTitle(i18n.t, 'yodel', 3, null).map(plain)).toEqual(['和 3 個人，', '一起走過的一年']);
        expect(personalTitle(i18n.t, 'yodel', 1, HIKARI).map(plain)).toEqual(['和 空野 ひかり，', '一起走過的一年']);
    });

    it('the poster\'s copy uses the same title', () => {
        expect(personalCopy(year([entry({})]), i18n.t, 'yodel').title).toEqual(personalTitle(i18n.t, 'yodel', 3, null));
        expect(personalCopy(year([entry({})]), i18n.t, 'nogizaka46').title).toEqual(personalTitle(i18n.t, 'nogizaka46', 3, null));
    });
});

describe('personalCopy (zh-TW)', () => {
    beforeEach(async () => { await i18n.changeLanguage('zh-TW'); });

    it('keeps a name apart from the line, in the translator\'s order', () => {
        const copy = personalCopy(year([entry({})]), i18n.t, 'hinatazaka46');
        expect(copy.entries[0].line).toEqual([{ text: '空野 ひかり', name: true }, { text: ' 的訊息，從這一天開始' }]);
        expect(copy.entries[0].date).toBe('5.5');
    });

    it('names two members and counts three or more', () => {
        const two = personalCopy(year([entry({ kind: 'voice_hour', key: 'voice_hour', members: [HIKARI, SHIZUKU] })]), i18n.t, 'hinatazaka46');
        expect(plain(two.entries[0].line)).toBe('空野 ひかり、海辺 しずく 的聲音，累計滿一小時');
        expect(two.entries[0].line.filter((p) => p.name).map((p) => p.text)).toEqual(['空野 ひかり', '海辺 しずく']);
        const three = personalCopy(year([entry({ kind: 'anniv', key: 'anniv.years', n: 1, members: [HIKARI, SHIZUKU, MINORI] })]), i18n.t, 'hinatazaka46');
        expect(plain(three.entries[0].line)).toBe('和 3 個人 的 1 週年');
        expect(three.entries[0].line.some((p) => p.name)).toBe(false);
    });

    it('writes counted from under a merged anniversary', () => {
        const copy = personalCopy(year([entry({ kind: 'anniv', key: 'anniv.days', n: 1000, members: [HIKARI, SHIZUKU], note: { key: 'counted_from', date: '2023-09-14' } })]), i18n.t, 'hinatazaka46');
        expect(plain(copy.entries[0].line)).toBe('和 空野 ひかり、海辺 しずく 的第 1,000 天');
        expect(plain(copy.entries[0].note!)).toBe('從 2023.9.14 算起');
    });

    it('draws letter_month on its month only, with its note', () => {
        const copy = personalCopy(year([entry({ kind: 'letter_month', key: 'letter_month', n: 12, members: [], month_only: true, date: '2026-09-01', note: { key: 'letter_month' } })]), i18n.t, 'hinatazaka46');
        expect(copy.entries[0].date).toBe('9月');
        expect(plain(copy.entries[0].line)).toBe('這個月寫了 12 封信');
        expect(plain(copy.entries[0].note!)).toBe('今年寫得最多的一個月');
    });

    it('puts the name of the longest letter in its note', () => {
        const copy = personalCopy(year([entry({ kind: 'letter_longest', key: 'letter_longest', n: 1234, note: { key: 'letter_longest' } })]), i18n.t, 'hinatazaka46');
        expect(plain(copy.entries[0].line)).toBe('寫了今年最長的一封信');
        expect(copy.entries[0].note).toEqual([{ text: '1,234 個字，給 ' }, { text: '空野 ひかり', name: true }]);
    });

    it('drops an entry whose key it does not know, and counts it', () => {
        const copy = personalCopy(year([entry({}), entry({ key: 'record.longest' })]), i18n.t, 'hinatazaka46');
        expect(copy.entries).toHaveLength(1);
        expect(copy.dropped).toBe(1);
    });

    it('writes the footnote from the parts above zero, people only from two', () => {
        expect(personalCopy(year([]), i18n.t, 'hinatazaka46').foot).toBe('這一年 ・ 和 3 個人 ・ 寫了 42 封信 ・ 收到 120 次晚安');
        const one = personalCopy(year([], { people: 1, single: HIKARI, footer: { people: 1, letters: 0, oyasumi: 5 } }), i18n.t, 'hinatazaka46');
        expect(one.foot).toBe('這一年 ・ 收到 5 次晚安');
        const none = personalCopy(year([], { people: 1, single: HIKARI, footer: { people: 1, letters: 0, oyasumi: 0 } }), i18n.t, 'hinatazaka46');
        expect(none.foot).toBeNull();
    });

    it('signs with the nickname, or without it', () => {
        expect(signature(i18n.t, 2026, 'hinatazaka46', 'ゆき')).toBe('2026 ・ 日向坂46 ・ ゆき');
        expect(signature(i18n.t, 2026, 'hinatazaka46', null)).toBe('2026 ・ 日向坂46');
    });
});

describe('personalCopy (en)', () => {
    beforeEach(async () => { await i18n.changeLanguage('en'); });

    it('uses short month names and plurals, and the group\'s title', () => {
        const copy = personalCopy(year([
            entry({ kind: 'anniv', key: 'anniv.years', n: 1, date: '2026-03-14' }),
            entry({ kind: 'anniv', key: 'anniv.years', n: 2, date: '2026-04-14' }),
            entry({ kind: 'letter_month', key: 'letter_month', n: 12, members: [], month_only: true, date: '2026-09-01', note: { key: 'letter_month' } }),
        ]), i18n.t, 'yodel');
        expect(copy.entries.map((e) => e.date)).toEqual(['Mar 14', 'Apr 14', 'Sep']);
        expect(plain(copy.entries[0].line)).toBe('A year with 空野 ひかり');
        expect(plain(copy.entries[1].line)).toBe('2 years with 空野 ひかり');
        expect(copy.title.map(plain)).toEqual(['With 3 people,', 'a year walked together']);
    });
});

describe('fill', () => {
    it('splits on the sentinels and keeps the rest as text', () => {
        expect(fill('a\u0001b\u0002c', ['X', 'Y'])).toEqual([{ text: 'a' }, { text: 'X', name: true }, { text: 'b' }, { text: 'Y', name: true }, { text: 'c' }]);
        expect(fill('plain', [])).toEqual([{ text: 'plain' }]);
    });
});

describe('every variant has copy in every locale', () => {
    it.each(['zh-TW', 'en', 'ja', 'zh-CN', 'yue'])('%s', async (lang) => {
        await i18n.changeLanguage(lang);
        for (const [name, make] of Object.entries(PERSONAL_VARIANTS)) {
            const copy = personalCopy(make(), i18n.t, PERSONAL_VARIANT_SERVICE[name as keyof typeof PERSONAL_VARIANTS] ?? 'hinatazaka46');
            for (const row of copy.title) expect(plain(row)).not.toMatch(/recap\.personal|\{\{|\u0001|\u0002/);
            for (const e of copy.entries) {
                expect(plain(e.line)).not.toMatch(/recap\.personal|\{\{|\u0001|\u0002/);
                expect(e.date).not.toMatch(/recap\.personal|\{\{/);
            }
        }
    });
});
```

`R/personal/PersonalPoster.test.tsx`:

```tsx
import { describe, it, expect, beforeAll } from 'vitest';
import { render, screen } from '@testing-library/react';
import i18n from '../../../../i18n';
import { PersonalPoster } from './PersonalPoster';
import { fitInput, fitPersonal } from './fitPersonal';
import { personalCopy } from './personalCopy';
import { PERSONAL_VARIANTS, PERSONAL_VARIANT_SERVICE } from './personalVariants';

beforeAll(async () => { await i18n.changeLanguage('zh-TW'); });

function props(name: keyof typeof PERSONAL_VARIANTS, nickname: string | null = 'ゆき') {
    const data = PERSONAL_VARIANTS[name]();
    const serviceId = PERSONAL_VARIANT_SERVICE[name] ?? 'hinatazaka46';
    const copy = personalCopy(data, i18n.t, serviceId);
    return { data, copy, fit: fitPersonal(fitInput(copy)), serviceId, nickname };
}

describe('PersonalPoster', () => {
    it('draws 448 × 560 with its fit step on the root', () => {
        render(<PersonalPoster {...props('nine')} />);
        const root = screen.getByTestId('personal-poster');
        expect(root.style.width).toBe('448px');
        expect(root.style.height).toBe('560px');
        expect(root).toHaveAttribute('data-step');
        expect(root).toHaveAttribute('data-fits', 'true');
    });

    it('draws one entry per moment, each one higher than the last', () => {
        render(<PersonalPoster {...props('nine')} />);
        const tops = screen.getAllByTestId('personal-entry').map((el) => parseFloat(el.style.top));
        expect(tops).toHaveLength(9);
        expect([...tops].sort((a, b) => b - a)).toEqual(tops);
    });

    it('draws every name in Japanese, apart from the copy', () => {
        render(<PersonalPoster {...props('two-four')} />);
        const names = screen.getAllByTestId('personal-name');
        expect(names.length).toBeGreaterThan(0);
        for (const n of names) expect(n).toHaveAttribute('lang', 'ja');
    });

    it('draws the title of its group', () => {
        const { unmount } = render(<PersonalPoster {...props('two-four')} />);
        expect(screen.getByTestId('personal-title')).toHaveTextContent('走在同一條坡道上的一年');
        unmount();
        render(<PersonalPoster {...props('together')} />);
        expect(screen.getByTestId('personal-title')).toHaveTextContent('一起走過的一年');
    });

    it('continues a partial year with a dotted stretch, and ends a final year at the last dot', () => {
        const { unmount } = render(<PersonalPoster {...props('nine')} />);
        expect(screen.getAllByTestId('personal-tail-dot').length).toBeGreaterThan(0);
        unmount();
        render(<PersonalPoster {...props('two-four')} />);
        expect(screen.queryAllByTestId('personal-tail-dot')).toHaveLength(0);
    });

    it('signs with the nickname, or leaves it out', () => {
        const { rerender } = render(<PersonalPoster {...props('two-four')} />);
        expect(screen.getByTestId('personal-signature')).toHaveTextContent('2026 ・ 日向坂46 ・ ゆき');
        rerender(<PersonalPoster {...props('two-four', null)} />);
        expect(screen.getByTestId('personal-signature')).not.toHaveTextContent('ゆき');
    });

    it('drops the note of a wrapped line', () => {
        const p = props('nine');
        render(<PersonalPoster {...p} fit={{ ...p.fit, wrapped: p.fit.wrapped.map(() => true) }} />);
        expect(screen.queryAllByTestId('personal-note')).toHaveLength(0);
    });

    it('ends with the wordmark only: no tagline, no slope, for any group', () => {
        const { unmount } = render(<PersonalPoster {...props('together')} />);
        const foot = screen.getByTestId('personal-foot');
        expect(foot).toHaveTextContent('SakaDesk');
        expect(foot.textContent).not.toMatch(/坂|坡|斜路|slope/i);
        expect(foot).not.toHaveTextContent(i18n.t('recap.poster.tagline'));
        unmount();
        render(<PersonalPoster {...props('two-four')} />);
        expect(screen.getByTestId('personal-foot')).not.toHaveTextContent(i18n.t('recap.poster.tagline'));
    });

    it('sets type through the fit variable, never an inline font size', () => {
        const { container } = render(<PersonalPoster {...props('nine')} />);
        for (const el of container.querySelectorAll<HTMLElement>('[style]')) expect(el.style.fontSize).toBe('');
        expect(screen.getByTestId('personal-year')).toHaveTextContent('2026');
    });
});
```

In `frontend/src/i18n/recap.test.ts`:
- Add the 41 keys of the copy table to `RECAP_KEYS`, each prefixed `recap.personal.` (`line.*` and `note.*` keep their dots, as in `'recap.personal.line.began'`).
- In the existing test "lets a whole formatted date stand for the parts only where one side formats it", add `'recap.personal.countedDate'`, `'recap.personal.dateDay'` and `'recap.personal.monthOnly'` to the expected list of en keys with `{{date, datetime}}`, in sorted order (after `recap.months.label`, before `recap.sentence.date`). Change nothing else in it.
- Add this block inside `describe('five-locale parity', …)`, after `no Japanese recap string calls the member 彼女`:

```ts
        describe('the personal poster', () => {
            const P = (k: string) => `recap.personal.${k}`;
            const ALL = [...RECAP_KEYS].filter((k) => k.startsWith('recap.personal.'));
            const MET = /出会|出逢|巡り会|めぐりあ|邂逅|\bmet\b|\bmeet|encounter|遇見|遇见|相遇|相識|相识|認識|认识|識咗|识咗|結識|结识/i;
            const MOST = /most|最多|最長|最长|いちばん|一番/i;
            const SLOPE = /坡|坂|斜路|slope/i;
            it.each(Object.entries(locales))('%s: every number is a parameter', (code, data) => {
                for (const dotted of ALL) {
                    const text = String(lookup(data, dotted)).replace(/\{\{[^}]*\}\}/g, '');
                    expect(text, `${code} ${dotted}`).not.toMatch(/[0-9０-９!！]/);
                }
            });
            it.each(Object.entries(locales))('%s: never speaks of meeting; "most" only about the fan\'s letters', (code, data) => {
                for (const dotted of ALL) {
                    const text = String(lookup(data, dotted));
                    expect(text, `${code} ${dotted}`).not.toMatch(MET);
                    if (![P('line.letterLongest'), P('note.letterMonth')].includes(dotted)) expect(text, `${code} ${dotted}`).not.toMatch(MOST);
                }
            });
            it.each(Object.entries(locales))('%s: only the 坂 titles speak of a slope', (code, data) => {
                for (const dotted of ALL) {
                    const text = String(lookup(data, dotted));
                    if ([P('title1'), P('titleMany')].includes(dotted)) expect(text, `${code} ${dotted}`).toMatch(SLOPE);
                    else expect(text, `${code} ${dotted}`).not.toMatch(SLOPE);
                }
            });
            it('her words stay hers: 「大好き」 in every locale', () => {
                for (const [code, data] of Object.entries(locales)) expect(String(lookup(data, P('line.daisuki'))), code).toMatch(/大好き/);
            });
        });
```

- [ ] **Step 2: Run the tests to see them fail**

```bash
cd frontend && npx vitest run src/features/memories/recap/personal src/features/memories/recap/slopeGroups.test.ts src/i18n/recap.test.ts; cd ..
```

Expected: the personal tests fail to import their modules. `recap.test.ts` fails "the key list above names every recap string" and the parity test.

- [ ] **Step 3: Write `R/personal/api.ts`**

```ts
/**
 * The personal year poster's payload (`GET /api/memories/{service}/recap/{year}/personal`,
 * `backend/services/memories/recap_personal.py`). Dates are JST calendar dates `YYYY-MM-DD`.
 * Member ids are strings, as in the members overview.
 */
import { pollJson, type PollResult } from '../../../../utils/pollJson';
import { RECAP_TIMEOUT_MS, type RecapPhase } from '../api';

export type PersonalKind =
    | 'first_of_year' | 'began' | 'anniv' | 'letter_first' | 'letter_n' | 'letter_longest' | 'letter_month'
    | 'voice_hour' | 'count' | 'birthday' | 'moment';

export interface PersonalMember {
    member_id: string;
    name: string;
}

export interface PersonalNote {
    key: 'counted_from' | 'letter_longest' | 'letter_month' | 'birthday';
    /** `counted_from` only: the members' shared start date. */
    date?: string;
}

export interface PersonalEntry {
    date: string;
    /** `letter_month`: drawn as its month (the date is the 1st). */
    month_only: boolean;
    kind: PersonalKind;
    /** The line's key: `first_of_year.newyear`, `began`, `anniv.years`, `count.messages`, … */
    key: string;
    n: number | null;
    /** Ascending member id; empty for `letter_month`. */
    members: PersonalMember[];
    note: PersonalNote | null;
}

export interface RecapPersonal {
    year: number;
    phase: RecapPhase;
    /** At least four entries: the card and the opening's button are drawn only then. */
    offered: boolean;
    /** Members who sent the fan at least one message in the year. */
    people: number;
    single: PersonalMember | null;
    /** In date order; empty when not offered. */
    entries: PersonalEntry[];
    footer: { people: number; letters: number; oyasumi: number };
}

/** The personal year poster of one service and year (latest call wins). */
export function fetchPersonal(service: string, year: number, signal?: AbortSignal): Promise<PollResult<RecapPersonal>> {
    const url = `/api/memories/${encodeURIComponent(service)}/recap/${year}/personal`;
    return pollJson<RecapPersonal>('recap_personal', url, { timeoutMs: RECAP_TIMEOUT_MS, signal, replace: true });
}
```

- [ ] **Step 4: Write `R/slopeGroups.ts` and `R/personal/slope.ts`**

`R/slopeGroups.ts`:

```ts
/**
 * The groups whose name is a 坂 ("slope"). Only their copy may speak of a slope: the personal
 * poster's title (`personal/personalCopy.ts` `personalTitle`) and the member poster's foot.
 * Every other group (`yodel`, `default`) is drawn the same, in other words. Pure.
 */
import { serviceGroupId } from '../../../config/serviceGroup';

export const SLOPE_GROUPS = ['nogizaka', 'sakurazaka', 'hinatazaka'] as const;

/** Whether the service's group is one of {@link SLOPE_GROUPS}. */
export function walksTheSlope(serviceId: string): boolean {
    return (SLOPE_GROUPS as readonly string[]).includes(serviceGroupId(serviceId));
}
```

`R/personal/slope.ts`:

```ts
/**
 * The rising line's geometry (decisions §3.1), in export units: 1080 × 1350. The poster is drawn
 * at 448 × 560, so every number is multiplied by {@link K} when drawn. Pure.
 */
import { recap } from '../../../../design/tokens/recap';

export const SLOPE = {
    W: 1080,
    H: 1350,
    /** The line runs from A (the first entry, bottom-left) to B (the last, top-right). */
    A: { x: 196, y: 1086 },
    B: { x: 452, y: 424 },
    /** Text right of the dot ends this far from the poster's right edge. */
    RIGHT: 80,
    DOT: 14,
    RING: 5,
    /** The date: right-aligned in a box this wide, ending this far left of the dot. */
    DATE_W: 132,
    DATE_GAP: 28,
    /** The line of text starts this far right of the dot. */
    LINE_GAP: 34,
    LINE_W: 2.5,
    /** A partial year's dotted stretch: dash 3, gap 9, for 16 % of the line past the last dot. */
    DASH: 3,
    GAP: 9,
    TAIL: 0.16,
    /** The foot's top: an entry block never reaches below it. */
    FOOT_TOP: 1160,
    EYEBROW: { x: 80, y: 78 },
    YEAR: { x: 72, y: 96 },
    TITLE: { x: 506, y: 150, w: 494 },
    FOOT: { side: 80, bottom: 64 },
    SIZE: { eyebrow: 23, year: 176, title: 40, date: 33, line: 33, note: 21, foot: 23, sign: 22 },
    LH: { line: 1.25, note: 1.375, title: 1.25 },
} as const;

/** Poster px per export px (448 / 1080). */
export const K = recap.poster.width / SLOPE.W;

export interface Point { x: number; y: number }

/** Entry `i` of `n`, spaced evenly by index along the line. */
export function entryPoint(i: number, n: number): Point {
    const t = n > 1 ? i / (n - 1) : 0;
    return { x: SLOPE.A.x + (SLOPE.B.x - SLOPE.A.x) * t, y: SLOPE.A.y + (SLOPE.B.y - SLOPE.A.y) * t };
}

/** The width a line of text has right of a dot at `x`. */
export function roomAt(x: number): number {
    return SLOPE.W - SLOPE.RIGHT - SLOPE.LINE_GAP - x;
}

/** Where a partial year's dotted stretch ends: 16 % of the line's vector past the last dot. */
export function tailEnd(n: number): Point {
    const last = entryPoint(n - 1, n);
    return { x: last.x + SLOPE.TAIL * (SLOPE.B.x - SLOPE.A.x), y: last.y + SLOPE.TAIL * (SLOPE.B.y - SLOPE.A.y) };
}

/** The centres of the stretch's dashes: one every dash + gap, the first a gap past the last dot. */
export function tailDots(n: number): Point[] {
    const from = entryPoint(n - 1, n);
    const to = tailEnd(n);
    const len = Math.hypot(to.x - from.x, to.y - from.y);
    const ux = (to.x - from.x) / len;
    const uy = (to.y - from.y) / len;
    const out: Point[] = [];
    for (let d = SLOPE.GAP + SLOPE.DASH / 2; d <= len; d += SLOPE.DASH + SLOPE.GAP) {
        out.push({ x: from.x + ux * d, y: from.y + uy * d });
    }
    return out;
}

/** A straight line from `a` to `b`, as a box rotated about its left end. */
export function segment(a: Point, b: Point): { left: number; top: number; length: number; angle: number } {
    return {
        left: a.x,
        top: a.y,
        length: Math.hypot(b.x - a.x, b.y - a.y),
        angle: (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI,
    };
}
```

- [ ] **Step 5: Write `R/personal/personalCopy.ts`**

```ts
/**
 * The personal poster's words (spec §4.1-§4.2): the title, every line, note and date, the
 * footnote and the signature, in the UI language. Names never pass through the translation:
 * each line is translated with sentinel characters where the names go and split into parts, so
 * every name is drawn `lang="ja"` in the translator's word order. Pure.
 *
 * `personalTitle` is the one title function (the entry card, the opening's last slide, the
 * poster; the home page later): "…a year on the same slope" for the three 坂 groups, "…a year
 * walked together" for any other group (controller amendment, 2026-12-18).
 */
import { getServiceDisplayName } from '../../../../data/services';
import { walksTheSlope } from '../slopeGroups';
import type { PersonalEntry, PersonalMember, RecapPersonal } from './api';

/** `i18n.t` or the hook's `t`, as this module calls it. */
export type Tr = (key: string, options?: Record<string, unknown>) => string;

export interface Part {
    text: string;
    /** A member's name: drawn `lang="ja"`, never translated. */
    name?: true;
}

export interface EntryCopy {
    date: string;
    line: Part[];
    note: Part[] | null;
}

export interface PersonalCopy {
    eyebrow: string;
    /** The title's rows (two), each as parts. */
    title: Part[][];
    entries: EntryCopy[];
    /** Entries left out because no line is known for their key (logged by the page). */
    dropped: number;
    foot: string | null;
}

const SENT = ['\u0001', '\u0002'] as const;

const LINE: Record<string, string> = {
    'first_of_year.newyear': 'firstNewyear',
    'first_of_year.plain': 'firstPlain',
    began: 'began',
    'anniv.years': 'annivYears',
    'anniv.days': 'annivDays',
    letter_first: 'letterFirst',
    letter_n: 'letterN',
    letter_longest: 'letterLongest',
    letter_month: 'letterMonth',
    voice_hour: 'voiceHour',
    'count.messages': 'countMessages',
    'count.nicknames': 'countNicknames',
    'count.pictures': 'countPictures',
    birthday: 'birthday',
    'moment.oyasumi': 'oyasumi',
    'moment.daisuki': 'daisuki',
};

/** `text` split on the name sentinels; a sentinel with no name stays out. */
export function fill(text: string, names: readonly string[]): Part[] {
    const out: Part[] = [];
    let buf = '';
    for (const ch of text) {
        const i = (SENT as readonly string[]).indexOf(ch);
        if (i < 0) {
            buf += ch;
            continue;
        }
        if (buf) out.push({ text: buf });
        buf = '';
        if (i < names.length) out.push({ text: names[i], name: true });
    }
    if (buf) out.push({ text: buf });
    return out;
}

/** The parts as one string (measuring, tests, an accessible name). */
export function plain(parts: Part[]): string {
    return parts.map((p) => p.text).join('');
}

/** The poster's title, two rows: by her name when the year has one person, else by the count. */
export function personalTitle(t: Tr, serviceId: string, people: number, single: PersonalMember | null): Part[][] {
    const slope = walksTheSlope(serviceId);
    const text = single
        ? t(slope ? 'recap.personal.title1' : 'recap.personal.titleTogether1', { who: SENT[0] })
        : t(slope ? 'recap.personal.titleMany' : 'recap.personal.titleTogetherMany', { n: people });
    const names = single ? [single.name] : [];
    return text.split('\n').map((row) => fill(row, names));
}

/** "Who" of an entry: the sentinel(s) and the names they stand for. */
function who(entry: PersonalEntry, t: Tr): { text: string; names: string[] } {
    const names = entry.members.map((m) => m.name);
    if (names.length === 1) return { text: SENT[0], names };
    if (names.length === 2) return { text: t('recap.personal.who2', { a: SENT[0], b: SENT[1] }), names };
    return { text: t('recap.personal.whoMany', { n: names.length }), names: [] };
}

function day(iso: string) {
    const [y, m, d] = iso.split('-').map(Number);
    return { y, m, d, date: new Date(Date.UTC(y, m - 1, d)) };
}

function dateLabel(entry: PersonalEntry, t: Tr): string {
    const { m, d, date } = day(entry.date);
    if (entry.month_only) {
        return t('recap.personal.monthOnly', { month: m, date, formatParams: { date: { month: 'short', timeZone: 'UTC' } } });
    }
    return t('recap.personal.dateDay', { month: m, day: d, date, formatParams: { date: { month: 'short', day: 'numeric', timeZone: 'UTC' } } });
}

function countedDate(iso: string, t: Tr): string {
    const { y, m, d, date } = day(iso);
    return t('recap.personal.countedDate', { year: y, month: m, day: d, date, formatParams: { date: { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' } } });
}

function entryCopy(entry: PersonalEntry, t: Tr): EntryCopy | null {
    const line = LINE[entry.key];
    if (!line) return null;
    const w = who(entry, t);
    const params = entry.key === 'anniv.years' ? { who: w.text, count: entry.n ?? 0 } : { who: w.text, n: entry.n ?? 0 };
    let note: Part[] | null = null;
    switch (entry.note?.key) {
        case 'counted_from':
            note = entry.note.date ? fill(t('recap.personal.note.countedFrom', { date: countedDate(entry.note.date, t) }), []) : null;
            break;
        case 'letter_longest':
            note = fill(t('recap.personal.note.letterLongest', { n: entry.n ?? 0, who: w.text }), w.names);
            break;
        case 'letter_month':
            note = fill(t('recap.personal.note.letterMonth'), []);
            break;
        case 'birthday':
            note = fill(t('recap.personal.note.birthday'), []);
            break;
        default:
            note = null;
    }
    return { date: dateLabel(entry, t), line: fill(t(`recap.personal.line.${line}`, params), w.names), note };
}

/** Every word of the poster but the signature (which follows the nickname switch). */
export function personalCopy(data: RecapPersonal, t: Tr, serviceId: string): PersonalCopy {
    const built = data.entries.map((e) => entryCopy(e, t));
    const entries = built.filter((e): e is EntryCopy => e !== null);
    const { people, letters, oyasumi } = data.footer;
    const parts = [
        people >= 2 ? t('recap.personal.footPeople', { n: people }) : null,
        letters > 0 ? t('recap.personal.footLetters', { count: letters }) : null,
        oyasumi > 0 ? t('recap.personal.footOyasumi', { count: oyasumi }) : null,
    ].filter((p): p is string => p !== null);
    return {
        eyebrow: t('recap.personal.eyebrow', { group: getServiceDisplayName(serviceId) }),
        title: personalTitle(t, serviceId, data.people, data.single),
        entries,
        dropped: built.length - entries.length,
        foot: parts.length ? t('recap.personal.foot', { parts: parts.join(t('recap.personal.footSep')) }) : null,
    };
}

/** "{year} ・ {group} ・ {nickname}", or without the nickname when it is hidden or absent. */
export function signature(t: Tr, year: number, serviceId: string, nickname: string | null): string {
    const group = getServiceDisplayName(serviceId);
    return nickname ? t('recap.personal.signature', { year, group, nickname }) : t('recap.personal.signatureBare', { year, group });
}
```

Callers pass `i18n.t` or the hook's `t`. If `tsc` refuses to assign `TFunction` to `Tr` at a call site, wrap it there: `const tr: Tr = (k, o) => t(k, o as never);`.

- [ ] **Step 6: Write `R/personal/fitPersonal.ts`**

```ts
/**
 * The personal poster's fit (decisions §3.1). No line is cut and nothing overflows: the ladder
 * steps the type down for the whole poster first, then lets a line wrap to two rows (dropping
 * that entry's note). The step is a number the page logs. Pure; widths are measured by an
 * injected function in export units (1080 wide).
 */
import { dlen } from '../slides/kit/text';
import { plain, type PersonalCopy } from './personalCopy';
import { SLOPE, entryPoint, roomAt } from './slope';

export type TextMeasure = (text: string, size: number) => number;

/** Display width (ems, `dlen`) × size: the estimate the member poster uses too. */
export const estimateText: TextMeasure = (text, size) => dlen(text, '') * size;

export const SCALES = [1, 0.94, 0.88, 0.82, 0.76, 0.7, 0.64, 0.58] as const;
/** The estimate keeps 8 % of each width free; a wrapped line fills its two rows to 90 %. */
const FILL = 0.92;
const WRAP_FILL = 0.9;
/** Free space between one entry's block and the next entry's line. */
const ROW_GAP = 4;

export interface FitInput {
    title: string[];
    lines: string[];
    notes: (string | null)[];
    dates: string[];
    /** The footnote: one line across the foot (920 wide), scaled with the poster. */
    foot: string | null;
}

export interface PersonalFit {
    /** `w * SCALES.length + i` (0-15): scale `i`, wrapping allowed when `w` is 1. */
    step: number;
    scale: number;
    /** Per entry: drawn on two rows (its note dropped). */
    wrapped: boolean[];
    fits: boolean;
}

export function fitInput(copy: PersonalCopy): FitInput {
    return {
        title: copy.title.map(plain),
        lines: copy.entries.map((e) => plain(e.line)),
        notes: copy.entries.map((e) => (e.note ? plain(e.note) : null)),
        dates: copy.entries.map((e) => e.date),
        foot: copy.foot,
    };
}

function tryStep(input: FitInput, scale: number, wrap: boolean, measure: TextMeasure): boolean[] | null {
    const { SIZE, LH, TITLE } = SLOPE;
    if (input.title.some((row) => measure(row, SIZE.title * scale) > TITLE.w * FILL)) return null;
    if (input.foot !== null && measure(input.foot, SIZE.foot * scale) > (SLOPE.W - 2 * SLOPE.FOOT.side) * FILL) return null;
    const n = input.lines.length;
    const line = SIZE.line * scale;
    const note = SIZE.note * scale;
    const rowH = line * LH.line;
    const wrapped: boolean[] = [];
    for (let i = 0; i < n; i += 1) {
        const p = entryPoint(i, n);
        const room = roomAt(p.x) * FILL;
        const w = measure(input.lines[i], line);
        const two = w > room;
        if (two && (!wrap || w > 2 * room * WRAP_FILL)) return null;
        if (measure(input.dates[i], SIZE.date * scale) > SLOPE.DATE_W) return null;
        const hasNote = !two && input.notes[i] !== null;
        if (hasNote && measure(input.notes[i]!, note) > room) return null;
        const h = (two ? 2 : 1) * rowH + (hasNote ? note * LH.note : 0);
        const bottom = p.y - rowH / 2 + h;
        const limit = i === 0 ? SLOPE.FOOT_TOP : entryPoint(i - 1, n).y - rowH / 2 - ROW_GAP;
        if (bottom > limit) return null;
        wrapped.push(two);
    }
    return wrapped;
}

export function fitPersonal(input: FitInput, measure: TextMeasure = estimateText): PersonalFit {
    for (const wrap of [false, true]) {
        for (let i = 0; i < SCALES.length; i += 1) {
            const wrapped = tryStep(input, SCALES[i], wrap, measure);
            if (wrapped) return { step: (wrap ? SCALES.length : 0) + i, scale: SCALES[i], wrapped, fits: true };
        }
    }
    // Nothing fits: the last step, every line that is too wide on two rows.
    const scale = SCALES[SCALES.length - 1];
    const n = input.lines.length;
    const wrapped = input.lines.map((l, i) => measure(l, SLOPE.SIZE.line * scale) > roomAt(entryPoint(i, n).x) * FILL);
    return { step: 2 * SCALES.length - 1, scale, wrapped, fits: false };
}
```

The unit tests' numbers against this code:
- **One row, stepped down.** 15 × 33 = 495 is more than 514 × 0.92 = 472.88, so step 0 fails. At step 1, 15 × 31.02 = 465.3, which fits.
- **Wrapping.** 30 × 19.14 = 574.2, so no single row fits even at 0.58. With wrapping the limit is 2 × 472.88 × 0.9 = 851.2. Scales 1, 0.94 and 0.88 give 990, 930.6 and 871.2, all too wide. Scale 0.82 gives 811.8, which fits. That is step 8 + 3 = 11.
- **Footnote.** 37 × 23 = 851 is more than 920 × 0.92 = 846.4; at 0.94 it is 800.
- **Nine entries.** Entry 4's room is 642 × 0.92 = 590.6. Its line of 31 chars is 593.3 even at 0.58, so it must wrap. Wrapped at full size its block is 82.5 tall and its bottom (`y − 20.6 + 82.5`) passes the limit (`y + 82.75 − 20.6 − 4`); at 0.94 the block is 77.55, which fits: step 8 + 1 = 9.

- [ ] **Step 7: Write `R/personal/personalVariants.ts`**

```ts
/**
 * Invented personal posters for the gallery and the tests (names from the house list; the
 * 10-character names are built from them). Never real data.
 */
import type { PersonalEntry, PersonalMember, RecapPersonal } from './api';

const HIKARI: PersonalMember = { member_id: '58', name: '空野 ひかり' };
const SHIZUKU: PersonalMember = { member_id: '64', name: '海辺 しずく' };
const MINORI: PersonalMember = { member_id: '66', name: '月丘 みのり' };
const TSUBASA: PersonalMember = { member_id: '68', name: '雲井 つばさ' };
const TSUMUGI: PersonalMember = { member_id: '70', name: '森川 つむぎ' };
const LONG_A: PersonalMember = { member_id: '72', name: '空野ひかりのそらいろ' };
const LONG_B: PersonalMember = { member_id: '74', name: '海辺しずくのなみおと' };

const e = (date: string, key: string, kind: PersonalEntry['kind'], members: PersonalMember[], n: number | null = null, note: PersonalEntry['note'] = null): PersonalEntry =>
    ({ date, month_only: kind === 'letter_month', kind, key, n, members, note });

const base = (entries: PersonalEntry[], people: number, over: Partial<RecapPersonal> = {}): RecapPersonal => ({
    year: 2026, phase: 'final', offered: true, people, single: null, entries,
    footer: { people, letters: 42, oyasumi: 120 }, ...over,
});

export const PERSONAL_VARIANTS = {
    /** Two people, four entries, a final year. */
    'two-four': () => base([
        e('2026-01-01', 'first_of_year.newyear', 'first_of_year', [HIKARI]),
        e('2026-03-02', 'began', 'began', [SHIZUKU]),
        e('2026-05-05', 'letter_first', 'letter_first', [HIKARI], 1),
        e('2026-07-24', 'anniv.years', 'anniv', [HIKARI], 2),
    ], 2),
    /** Four people, nine entries, a partial year. */
    nine: () => base([
        e('2026-01-04', 'first_of_year.plain', 'first_of_year', [MINORI]),
        e('2026-02-14', 'birthday', 'birthday', [TSUBASA], null, { key: 'birthday' }),
        e('2026-03-02', 'began', 'began', [SHIZUKU]),
        e('2026-04-10', 'letter_longest', 'letter_longest', [HIKARI], 1234, { key: 'letter_longest' }),
        e('2026-05-01', 'letter_month', 'letter_month', [], 12, { key: 'letter_month' }),
        e('2026-06-08', 'anniv.days', 'anniv', [SHIZUKU, MINORI], 100, { key: 'counted_from', date: '2026-03-01' }),
        e('2026-07-24', 'anniv.years', 'anniv', [HIKARI], 2),
        e('2026-09-09', 'count.messages', 'count', [HIKARI, SHIZUKU, TSUBASA], 5000),
        e('2026-11-11', 'moment.oyasumi', 'moment', [MINORI], 100),
    ], 4, { phase: 'partial' }),
    /** One person: the title names her. */
    single: () => base([
        e('2026-01-01', 'first_of_year.newyear', 'first_of_year', [HIKARI]),
        e('2026-04-04', 'count.pictures', 'count', [HIKARI], 1000),
        e('2026-07-24', 'anniv.years', 'anniv', [HIKARI], 3),
        e('2026-10-10', 'voice_hour', 'voice_hour', [HIKARI]),
        e('2026-12-01', 'count.nicknames', 'count', [HIKARI], 100),
    ], 1, { single: HIKARI, footer: { people: 1, letters: 3, oyasumi: 40 } }),
    /** Ten-character names, the longest single-name line of each kind, nine entries. */
    'long-names': () => base([
        e('2026-01-01', 'first_of_year.newyear', 'first_of_year', [LONG_A]),
        e('2026-02-01', 'count.nicknames', 'count', [LONG_B], 100),
        e('2026-03-01', 'voice_hour', 'voice_hour', [LONG_A]),
        e('2026-04-01', 'letter_n', 'letter_n', [LONG_B], 50),
        e('2026-05-01', 'count.pictures', 'count', [LONG_A], 1000),
        e('2026-06-01', 'letter_longest', 'letter_longest', [LONG_B], 12345, { key: 'letter_longest' }),
        e('2026-07-01', 'count.messages', 'count', [LONG_A], 10000),
        e('2026-08-01', 'moment.oyasumi', 'moment', [LONG_B], 100),
        e('2026-09-01', 'moment.daisuki', 'moment', [LONG_A], 100),
    ], 2),
    /** Two ten-character names on the longest merged lines; the last sits at the top of the slope. */
    'long-merged': () => base([
        e('2026-01-02', 'first_of_year.plain', 'first_of_year', [LONG_A]),
        e('2026-03-03', 'birthday', 'birthday', [LONG_A, LONG_B], null, { key: 'birthday' }),
        e('2026-06-06', 'anniv.days', 'anniv', [LONG_A, LONG_B], 1000, { key: 'counted_from', date: '2023-09-11' }),
        e('2026-09-09', 'moment.daisuki', 'moment', [LONG_A, LONG_B], 100),
    ], 2),
    /** The widest line the rules can make (ja: about 40.3 em) at the top of the slope. */
    widest: () => base([
        e('2026-01-02', 'first_of_year.plain', 'first_of_year', [LONG_A]),
        e('2026-03-03', 'moment.daisuki', 'moment', [LONG_A, LONG_B], 100),
        e('2026-06-06', 'count.nicknames', 'count', [LONG_A, LONG_B], 100),
        e('2026-09-09', 'count.messages', 'count', [LONG_A, LONG_B], 10000),
    ], 2),
    /** One person with a long name: the title steps the poster down. */
    'single-long': () => base([
        e('2026-01-01', 'first_of_year.newyear', 'first_of_year', [LONG_A]),
        e('2026-04-04', 'count.pictures', 'count', [LONG_A], 1000),
        e('2026-07-24', 'anniv.years', 'anniv', [LONG_A], 3),
        e('2026-10-10', 'voice_hour', 'voice_hour', [LONG_A]),
    ], 1, { single: LONG_A }),
    /** A group that is not a 坂: "a year walked together" (drawn for `yodel`). */
    together: () => base([
        e('2026-01-03', 'first_of_year.plain', 'first_of_year', [TSUMUGI]),
        e('2026-04-01', 'began', 'began', [TSUBASA]),
        e('2026-06-12', 'letter_first', 'letter_first', [TSUMUGI], 1),
        e('2026-10-20', 'count.pictures', 'count', [TSUBASA], 1000),
    ], 2),
} satisfies Record<string, () => RecapPersonal>;

export type PersonalVariant = keyof typeof PERSONAL_VARIANTS;
export const PERSONAL_VARIANT_NAMES = Object.keys(PERSONAL_VARIANTS) as PersonalVariant[];

/** The service a variant is drawn for, when not the gallery's own group. */
export const PERSONAL_VARIANT_SERVICE: Partial<Record<PersonalVariant, string>> = { together: 'yodel' };
```

- [ ] **Step 8: Write `R/personal/PersonalPoster.tsx`**

```tsx
/**
 * The personal year poster (spec §4.1, decisions §3.1): the year as a rising line, the fan's
 * moments on it in date order. 448 × 560 poster px; exported at 1080 × 1350. Geometry is in
 * export units (`slope.ts`) scaled by `K`; type sizes go through `--ds-recap-poster-fit-size` and
 * `text-recap-poster-fit`, never an inline font size. Names are drawn `lang="ja"`. The drawing is
 * the same for every group; only the title's words follow the group (`personalTitle`). The foot
 * ends with the wordmark alone: no tagline, for any group.
 */
import React, { forwardRef } from 'react';
import { useTranslation } from '../../../../i18n';
import { recap } from '../../../../design/tokens/recap';
import { cn } from '../../../../utils/classnames';
import type { RecapPersonal } from './api';
import type { PersonalFit } from './fitPersonal';
import { signature, type Part, type PersonalCopy } from './personalCopy';
import { K, SLOPE, entryPoint, segment, tailDots } from './slope';

export interface PersonalPosterProps {
    data: RecapPersonal;
    copy: PersonalCopy;
    fit: PersonalFit;
    serviceId: string;
    /** The nickname drawn in the signature; null when hidden or absent. */
    nickname: string | null;
}

const u = (v: number) => v * K;
const size = (v: number): React.CSSProperties => ({ ['--ds-recap-poster-fit-size' as string]: `${u(v)}px` });

export const Parts: React.FC<{ parts: Part[] }> = ({ parts }) => (
    <>
        {parts.map((p, i) => (p.name
            ? <span key={i} lang="ja" data-testid="personal-name">{p.text}</span>
            : <React.Fragment key={i}>{p.text}</React.Fragment>))}
    </>
);

export const PersonalPoster = forwardRef<HTMLDivElement, PersonalPosterProps>(({ data, copy, fit, serviceId, nickname }, ref) => {
    const { t } = useTranslation();
    const n = copy.entries.length;
    const s = fit.scale;
    const { SIZE, LH } = SLOPE;
    const line = segment(entryPoint(0, n), entryPoint(Math.max(n - 1, 0), n));
    const tail = data.phase === 'partial' && n > 0 ? tailDots(n) : [];
    const rowH = SIZE.line * s * LH.line;
    const ring = SLOPE.DOT + 2 * SLOPE.RING;
    return (
        <div
            ref={ref}
            data-testid="personal-poster"
            data-step={fit.step}
            data-fits={String(fit.fits)}
            data-phase={data.phase}
            className="relative overflow-hidden bg-recap-warm text-primary [forced-color-adjust:none]"
            style={{ width: recap.poster.width, height: recap.poster.height }}
        >
            <p
                className="absolute font-sans text-recap-poster-fit font-semibold tracking-stage-eyebrow text-accent-strong"
                style={{ left: u(SLOPE.EYEBROW.x), top: u(SLOPE.EYEBROW.y), ...size(SIZE.eyebrow) }}
            >
                <span lang="ja">{copy.eyebrow}</span>
            </p>
            <p
                data-testid="personal-year"
                className="absolute font-display text-recap-poster-fit leading-none text-accent-strong"
                style={{ left: u(SLOPE.YEAR.x), top: u(SLOPE.YEAR.y), ...size(SIZE.year) }}
            >
                {data.year}
            </p>
            <h3
                data-testid="personal-title"
                className="absolute font-display text-recap-poster-fit font-semibold"
                style={{ left: u(SLOPE.TITLE.x), top: u(SLOPE.TITLE.y), width: u(SLOPE.TITLE.w), lineHeight: LH.title, ...size(SIZE.title * s) }}
            >
                {copy.title.map((row, i) => <span key={i} className="block"><Parts parts={row} /></span>)}
            </h3>

            {/* The rising line, then a partial year's dotted stretch. */}
            <span
                aria-hidden="true"
                className="absolute rounded-full bg-recap-heat-2"
                style={{
                    left: u(line.left), top: u(line.top - SLOPE.LINE_W / 2), width: u(line.length), height: u(SLOPE.LINE_W),
                    transform: `rotate(${line.angle}deg)`, transformOrigin: `0 ${u(SLOPE.LINE_W / 2)}px`,
                }}
            />
            {tail.map((p, i) => (
                // A round-capped dash, 3 long and as thick as the line, along the line's angle.
                <span
                    key={i}
                    aria-hidden="true"
                    data-testid="personal-tail-dot"
                    className="absolute rounded-full bg-recap-heat-2"
                    style={{
                        left: u(p.x - SLOPE.DASH / 2), top: u(p.y - SLOPE.LINE_W / 2), width: u(SLOPE.DASH), height: u(SLOPE.LINE_W),
                        transform: `rotate(${line.angle}deg)`,
                    }}
                />
            ))}

            <ol>
                {copy.entries.map((entry, i) => {
                    const p = entryPoint(i, n);
                    const wrapped = fit.wrapped[i] ?? false;
                    return (
                        <li key={i} data-testid="personal-entry" className="absolute" style={{ left: 0, top: u(p.y - rowH / 2), width: u(SLOPE.W) }}>
                            <span
                                aria-hidden="true"
                                className="absolute flex items-center justify-center rounded-full bg-memories-paper"
                                style={{ left: u(p.x - ring / 2), top: u(rowH / 2 - ring / 2), width: u(ring), height: u(ring) }}
                            >
                                <span className="block rounded-full bg-accent-strong" style={{ width: u(SLOPE.DOT), height: u(SLOPE.DOT) }} />
                            </span>
                            <span
                                className="absolute whitespace-nowrap text-right font-display text-recap-poster-fit text-accent-strong"
                                style={{ left: u(p.x - SLOPE.DATE_GAP - SLOPE.DATE_W), width: u(SLOPE.DATE_W), lineHeight: `${u(rowH)}px`, ...size(SIZE.date * s) }}
                            >
                                {entry.date}
                            </span>
                            <span className="absolute flex flex-col" style={{ left: u(p.x + SLOPE.LINE_GAP), width: u(SLOPE.W - SLOPE.RIGHT - SLOPE.LINE_GAP - p.x) }}>
                                <span
                                    data-testid="personal-line"
                                    className={cn('font-sans text-recap-poster-fit font-semibold', !wrapped && 'whitespace-nowrap')}
                                    style={{ lineHeight: `${u(rowH)}px`, ...size(SIZE.line * s) }}
                                >
                                    <Parts parts={entry.line} />
                                </span>
                                {entry.note && !wrapped && (
                                    <span
                                        data-testid="personal-note"
                                        className="whitespace-nowrap font-sans text-recap-poster-fit text-muted"
                                        style={{ lineHeight: LH.note, ...size(SIZE.note * s) }}
                                    >
                                        <Parts parts={entry.note} />
                                    </span>
                                )}
                            </span>
                        </li>
                    );
                })}
            </ol>

            <div data-testid="personal-foot" className="absolute flex flex-col" style={{ left: u(SLOPE.FOOT.side), right: u(SLOPE.FOOT.side), bottom: u(SLOPE.FOOT.bottom) }}>
                {copy.foot && <p className="whitespace-nowrap font-sans text-recap-poster-fit text-muted" style={{ lineHeight: LH.note, ...size(SIZE.foot * s) }}>{copy.foot}</p>}
                <span aria-hidden="true" className="block border-t border-dashed border-recap-heat-2" style={{ marginTop: u(14), marginBottom: u(14) }} />
                <div className="flex items-baseline justify-between gap-2">
                    <p
                        data-testid="personal-signature"
                        className="min-w-0 truncate font-sans text-recap-poster-fit font-semibold tracking-recap-poster-foot text-accent-strong"
                        style={size(SIZE.sign)}
                    >
                        <span lang="ja">{signature(t, data.year, serviceId, nickname)}</span>
                    </p>
                    <p className="shrink-0 font-sans text-stage-11 tracking-recap-poster-mark text-secondary">
                        <span lang="en">SakaDesk</span>
                    </p>
                </div>
            </div>
        </div>
    );
});
PersonalPoster.displayName = 'PersonalPoster';
```

Guard check:
- `leading-none`, `rounded-full`, `border-dashed`, `text-stage-11` and `shrink-0` are named utilities.
- The inline styles carry only geometry (positions, sizes, rotation, line heights, the rule's margins in poster px) and the fit variable.

Run `npx vitest run src/design/guard.test.ts` after this step. If the guard counts `style={{ marginTop }}`, place the rule absolutely with `top` offsets instead. The foot draws the wordmark alone, with no `recap.poster.tagline`, for every group: the title already carries the year's phrase, and the tagline speaks of a slope.

- [ ] **Step 9: The gallery page and its wiring**

`R/personal/PersonalGallery.tsx`:

```tsx
/** Dev-only: one personal poster variant (`?view=design&personal=<variant>[&lang=…]`), no page chrome. */
import React, { useMemo } from 'react';
import { useTranslation } from '../../../../i18n';
import { groupScopeStyle } from '../../../../design/groupScope';
import { serviceGroupId } from '../../../../config/serviceGroup';
import { fitInput, fitPersonal } from './fitPersonal';
import { personalCopy } from './personalCopy';
import { PersonalPoster } from './PersonalPoster';
import { PERSONAL_VARIANTS, PERSONAL_VARIANT_SERVICE, type PersonalVariant } from './personalVariants';

export const PersonalGallery: React.FC<{ variant: PersonalVariant; serviceId: string }> = ({ variant, serviceId }) => {
    const { t, i18n } = useTranslation();
    const service = PERSONAL_VARIANT_SERVICE[variant] ?? serviceId;
    const data = useMemo(() => PERSONAL_VARIANTS[variant](), [variant]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const copy = useMemo(() => personalCopy(data, t, service), [data, t, service, i18n.language]);
    const fit = useMemo(() => fitPersonal(fitInput(copy)), [copy]);
    return (
        // Drawn in its own service's group scope (`together` is yodel's), as SlideGallery does.
        <div data-testid="recap-gallery-personal" data-personal-shot={variant} className="inline-block bg-sunken p-6" style={groupScopeStyle(serviceGroupId(service))}>
            <PersonalPoster data={data} copy={copy} fit={fit} serviceId={service} nickname="ゆき" />
        </div>
    );
};
```

In `R/gallery.ts`, import `PERSONAL_VARIANT_NAMES` and `type PersonalVariant` from `'./personal/personalVariants'`, then add this after `galleryPosterHref`:

```ts
/** The personal poster gallery's variant from `?view=design&personal=<variant>`; null when absent or unknown. */
export function galleryPersonalQuery(search: string): { variant: PersonalVariant } | null {
    const name = new URLSearchParams(search).get('personal');
    return (PERSONAL_VARIANT_NAMES as readonly string[]).includes(name ?? '') ? { variant: name as PersonalVariant } : null;
}
```

In `D/DesignPage.tsx`:
- add `galleryPersonalQuery` to the existing `gallery` import;
- add `import { PersonalGallery } from '../features/memories/recap/personal/PersonalGallery';`;
- add these lines directly after the `posterQuery` line:

```tsx
    // `&personal=<variant>`: the personal year poster on one invented variant, no page chrome.
    const personalQuery = galleryPersonalQuery(window.location.search);
    if (personalQuery) return <PersonalGallery variant={personalQuery.variant} serviceId={serviceId} />;
```

- [ ] **Step 10: The strings**

Add the `personal` object under `recap` in each of `L/en.json`, `L/ja.json`, `L/zh-TW.json`, `L/zh-CN.json` and `L/yue.json`. Use exactly the values of the copy table, with `line` and `note` as nested objects.
- In `L/en.json` only, add `annivYears_other`, `footLetters_other` and `footOyasumi_other` beside their singulars (`annivYears_other` goes inside `line`).
- Put `personal` after `poster` in each file.

Validate:

```bash
cd frontend && for f in en ja zh-TW zh-CN yue; do node -e "JSON.parse(require('fs').readFileSync('src/i18n/locales/$f.json','utf8'))" || echo "bad $f"; done; cd ..
```

Expected: no output.

- [ ] **Step 11: Run the tests to see them pass**

```bash
cd frontend
npx vitest run src/features/memories/recap/personal src/features/memories/recap/slopeGroups.test.ts src/i18n/recap.test.ts src/design/guard.test.ts
npx tsc --noEmit
npm run lint
cd ..
```

Expected: all pass. If the five-locale fit test fails for a variant, stop and report the variant, the locale, its step and the failing line. Never shorten a string or add a scale to make the test pass.

- [ ] **Step 12: Run the whole frontend suite once (locales changed)**

```bash
cd frontend && npx vitest run && cd ..
```

Expected: all pass.

- [ ] **Step 13: Commit**

```bash
git add frontend/src/features/memories/recap/personal frontend/src/features/memories/recap/slopeGroups.ts \
  frontend/src/features/memories/recap/slopeGroups.test.ts frontend/src/features/memories/recap/gallery.ts \
  frontend/src/design/DesignPage.tsx frontend/src/i18n/locales/en.json frontend/src/i18n/locales/ja.json \
  frontend/src/i18n/locales/zh-TW.json frontend/src/i18n/locales/zh-CN.json frontend/src/i18n/locales/yue.json \
  frontend/src/i18n/recap.test.ts
uv run git commit -F - <<'EOF'
feat(memories): draw the personal year poster

The year as a rising line, the fan's moments on it in date order: a dot,
the date, the line and a quiet note. The 坂 groups are titled "a year on
the same slope", other groups "a year walked together". A pure fit steps
the type down for the whole poster, then lets a line wrap and drops its
note, so nothing is cut in any locale. Gallery variants for the shots.
EOF
```

---

### Task 4: The page, the entry, the opening's button and the logs

**Files:**
- Create: `R/personal/PersonalPosterPage.tsx` (+ `.test.tsx`), `R/personal/OpeningPersonal.tsx`
- Modify, the feature: `R/RecapEntry.tsx`, `R/RecapEntry.test.tsx`, `R/Opening.tsx`, `R/slides/OpeningSlides.tsx`
- Modify, the logs: `frontend/src/features/memories/memoriesLog.ts`, `frontend/src/features/memories/memoriesLog.test.ts` (`emitted()`, added keys), `frontend/src/utils/clientLog.ts`, `backend/api/client_log.py`, `T/fixtures/memories_log_codes.json`
- Modify, the tests' default answer: `frontend/src/__tests__/mocks/handlers.ts`
- Modify, the shooter: `frontend/scripts/shoot-recap-gallery.mjs`, `R/shootRecapGallery.test.ts`
- Modify, the docs: `docs/design/DESIGN_SYSTEM.md`, `docs/superpowers/specs/2026-12-18-recap-posters-personal-design.md`, `CHANGELOG.md`

**Interfaces:**
- Consumes:
  - Task 3's exports.
  - From `R/posterImage.ts`: `renderToCanvas`, `canvasToPng`, `savePng`, `SaveError` and `POSTER_EXPORT_WIDTH`.
  - `usePosterScale` and `keyIsOurs`.
  - `groupScopeStyle` and `serviceGroupId`.
  - The primitives `Button`, `Card` and `Switch`.
- Produces:
  - `PersonalPosterPage`, with props `{ data: RecapPersonal; service: string; nickname: string | null; surface: PersonalSurface; onBack: () => void }`, and `PersonalSurface = 'list' | 'opening'`.
  - `OpeningPersonalContext` (`{ lastKey: string | null; onPersonal: (() => void) | null; title: Part[][] | null }`) and `OpeningPersonalButton({ slideKey })`.
  - `OpeningDone` gains `'personal'`.
  - `RECAP_LOAD_TARGETS` gains `'personal'`, and `RECAP_OPENING_PHASES` gains `'personal'`.
  - New code lists: `RECAP_PERSONAL_PHASES`, `RECAP_PERSONAL_SURFACES`, `RECAP_PERSONAL_REASONS` and `RECAP_PERSONAL_OUTCOMES`.
  - `logRecapPersonal`, and the event `recap_personal`.
  - The shooter's `--personal <variant>`, with `personalUrl` and `personalName`.

DECISION (drafter): the page is a view of `RecapEntry`, not a new `MemoriesRoute`. It lives inside the year's list: Back returns to the list, with focus on the card's button. It needs the entry's year state. No deep link opens it.

DECISION (drafter): the button lives on the last slide only. When the slide ends on its own, the opening returns to the list, where the card still offers the poster; this is intended.

DECISION (drafter): the opening's last slide gets the action and the title through a React context that `Opening` provides. `RecapPlayer` hands callbacks only to the gate slide, and `RecapPlayer.tsx` is in neither plan's list. The slide shows the title (`personalTitle`, the same function as the card) above a "See my year" button. The button stops the click from bubbling into the player's step zones. A keyboard test (Enter on the focused button) checks that the player's key guard leaves the key alone. If it does not, stop and report: the fix would be in `RecapPlayer.tsx`.

DECISION (drafter): the export uses the existing `savePng`. Its `kind` `png` is the file format (`M/exports.py`), so no export kind is added. The file name is `SakaDesk {year} {group}.png`, with the group's display name.

Log lines (counts and codes only; no names):
- `recap_load`, `target=personal`. On success: `ok` when offered or `empty` when not, with `count`. On failure: the failure outcome, with `error_code` when the request was rejected. A failure is logged and never shown.
- `recap_opening`, `phase=personal`, with `count` (slides).
- `recap_personal`:
  - `open`, with `surface` and `count`;
  - `close`, once per visit;
  - `layout`, with `index` (the fit step), `count`, `dropped` (when above zero) and `reason: 'text_unfit'` (when no step fits);
  - `save`, with `outcome` and `nickname_shown`;
  - `save_failed`, with `reason`, `error_code` (when there is one) and `nickname_shown`;
  - `font_fallback`, with `fallback`, once per code per visit.

- [ ] **Step 1: Write the failing tests**

`R/personal/PersonalPosterPage.test.tsx`:

```tsx
import React from 'react';
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '../../../../i18n';

vi.mock('../../../../utils/clientLog', () => ({ clientLog: vi.fn() }));
import { clientLog } from '../../../../utils/clientLog';
vi.mock('../posterImage', async (importOriginal) => {
    const real = await importOriginal<typeof import('../posterImage')>();
    return { ...real, renderToCanvas: vi.fn(), canvasToPng: vi.fn(), savePng: vi.fn() };
});
import { SaveError, canvasToPng, renderToCanvas, savePng } from '../posterImage';
import { PersonalPosterPage } from './PersonalPosterPage';
import { PERSONAL_VARIANTS } from './personalVariants';

const logs = () => vi.mocked(clientLog).mock.calls.filter(([e]) => e === 'recap_personal').map(([, f]) => f as Record<string, unknown>);
const phase = (p: string) => logs().filter((f) => f.phase === p);

function page(over: Partial<React.ComponentProps<typeof PersonalPosterPage>> = {}) {
    const onBack = vi.fn();
    const r = render(<PersonalPosterPage data={PERSONAL_VARIANTS.nine()} service="hinatazaka46" nickname="ゆき" surface="list" onBack={onBack} {...over} />);
    return { ...r, onBack };
}

beforeAll(async () => { await i18n.changeLanguage('zh-TW'); });
beforeEach(() => {
    vi.mocked(clientLog).mockClear();
    vi.mocked(renderToCanvas).mockResolvedValue({ canvas: document.createElement('canvas'), fontFallbacks: [], fontTruncation: null });
    vi.mocked(canvasToPng).mockResolvedValue(new Blob(['png'], { type: 'image/png' }));
    vi.mocked(savePng).mockResolvedValue({ outcome: 'handed_off' });
});

describe('PersonalPosterPage', () => {
    it('focuses its heading and logs open once, with the layout step', () => {
        page();
        expect(screen.getByRole('heading', { level: 2 })).toHaveFocus();
        expect(phase('open')).toEqual([{ phase: 'open', surface: 'list', count: 9 }]);
        expect(phase('layout')).toHaveLength(1);
        expect(typeof phase('layout')[0].index).toBe('number');
    });

    it('shows the switch only when there is a nickname, and hides the nickname when off', async () => {
        const { unmount } = page();
        expect(screen.getAllByTestId('personal-signature')[0]).toHaveTextContent('ゆき');
        await userEvent.click(screen.getByRole('switch', { name: '顯示暱稱' }));
        expect(screen.getAllByTestId('personal-signature')[0]).not.toHaveTextContent('ゆき');
        unmount();
        page({ nickname: null });
        expect(screen.queryByRole('switch')).toBeNull();
    });

    it('saves a PNG named for the year and the group, and logs the outcome', async () => {
        page();
        await userEvent.click(screen.getByRole('button', { name: '儲存圖片' }));
        await waitFor(() => expect(savePng).toHaveBeenCalled());
        expect(vi.mocked(savePng).mock.calls[0][1]).toBe('SakaDesk 2026 日向坂46.png');
        expect(vi.mocked(renderToCanvas).mock.calls[0][1]).toEqual({ width: 1080 });
        await waitFor(() => expect(phase('save')).toEqual([{ phase: 'save', outcome: 'handed_off', nickname_shown: true }]));
    });

    it('holds Save while it runs and says why', async () => {
        let release!: () => void;
        vi.mocked(savePng).mockReturnValue(new Promise((r) => { release = () => r({ outcome: 'handed_off' }); }));
        page();
        await userEvent.click(screen.getByRole('button', { name: '儲存圖片' }));
        expect(await screen.findByTestId('personal-save-held')).toHaveTextContent(i18n.t('recap.poster.heldSaving'));
        await act(async () => { release(); });
    });

    it('says a failed write, and logs its code', async () => {
        vi.mocked(savePng).mockRejectedValue(new SaveError('export_rejected'));
        page();
        await userEvent.click(screen.getByRole('button', { name: '儲存圖片' }));
        expect(await screen.findByRole('alert')).toHaveTextContent(i18n.t('recap.poster.saveFailedWrite'));
        expect(phase('save_failed')).toEqual([{ phase: 'save_failed', reason: 'write_failed', error_code: 'export_rejected', nickname_shown: true }]);
    });

    it('says a failed render', async () => {
        vi.mocked(renderToCanvas).mockRejectedValue(new Error('boom'));
        page();
        await userEvent.click(screen.getByRole('button', { name: '儲存圖片' }));
        expect(await screen.findByRole('alert')).toHaveTextContent(i18n.t('recap.poster.saveFailedRender'));
        expect(phase('save_failed')[0]).toMatchObject({ reason: 'render_failed' });
    });

    it('logs a font fallback once per code', async () => {
        vi.mocked(renderToCanvas).mockResolvedValue({ canvas: document.createElement('canvas'), fontFallbacks: ['font_partial'], fontTruncation: null });
        page();
        const save = screen.getByRole('button', { name: '儲存圖片' });
        await userEvent.click(save);
        await waitFor(() => expect(phase('save')).toHaveLength(1));
        await userEvent.click(save);
        await waitFor(() => expect(phase('save')).toHaveLength(2));
        expect(phase('font_fallback')).toEqual([{ phase: 'font_fallback', fallback: 'font_partial' }]);
    });

    it('goes back with Esc and logs close once', () => {
        const { onBack } = page();
        fireEvent.keyDown(window, { key: 'Escape' });
        expect(onBack).toHaveBeenCalledTimes(1);
        expect(phase('close')).toHaveLength(1);
    });

    it('logs a save that the page ended as cancelled', async () => {
        vi.mocked(savePng).mockReturnValue(new Promise(() => {}));
        const { unmount } = page();
        await userEvent.click(screen.getByRole('button', { name: '儲存圖片' }));
        await waitFor(() => expect(savePng).toHaveBeenCalled());
        unmount();
        await act(async () => { await Promise.resolve(); });
        expect(phase('save')).toEqual([{ phase: 'save', outcome: 'cancelled', nickname_shown: true }]);
        expect(phase('close')).toHaveLength(1);
    });

    it('logs text_unfit when no step fits', () => {
        const wide = PERSONAL_VARIANTS['long-merged']();
        page({ data: { ...wide, entries: wide.entries.map((e) => ({ ...e, members: [{ member_id: '72', name: 'あ'.repeat(60) }] })) } });
        expect(phase('layout')[0]).toMatchObject({ reason: 'text_unfit' });
    });

    it('labels the preview and keeps a live status line', () => {
        page();
        expect(screen.getByRole('figure', { name: i18n.t('recap.personal.previewLabel') })).toBeInTheDocument();
        expect(screen.getByTestId('personal-save-held')).toHaveAttribute('aria-live', 'polite');
    });
});
```

In `R/RecapEntry.test.tsx`:
- Import `PERSONAL_VARIANTS` from `'./personal/personalVariants'`.
- Add a `personalHandler(body)` beside the file's other msw helpers:

```tsx
const personalHandler = (body: object) =>
    http.get('/api/memories/:service/recap/:year/personal', ({ params }) => HttpResponse.json({ ...body, year: Number(params.year) }));
```

Add a `describe('the personal poster', …)` block at the end of the file. It uses the file's own helpers for the overview and the render. Read the file's top first and use its names, adapting a call only where the helper differs and keeping the assertions. Two of its tests need a list with two members with a recap: one for the list and one for the opening.

```tsx
describe('the personal poster', () => {
    it('draws the card above the members when offered, with the title, and opens the page', async () => {
        server.use(personalHandler(PERSONAL_VARIANTS['two-four']()));
        /* render the entry on its list (no opening: `memberPath`-free with the opening already seen, as the file's list tests do) */
        const open = await screen.findByTestId('recap-personal-open');
        expect(screen.getByTestId('recap-personal-card')).toHaveTextContent('我的2026');
        expect(screen.getByTestId('recap-personal-card')).toHaveTextContent('走在同一條坡道上的一年');
        await userEvent.click(open);
        expect(await screen.findByRole('heading', { name: '我的這一年' })).toHaveFocus();
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('recap_personal', { phase: 'open', surface: 'list', count: 4 });
    });

    it('returns to the list with focus on the card\'s button', async () => {
        server.use(personalHandler(PERSONAL_VARIANTS['two-four']()));
        /* render the entry on its list */
        await userEvent.click(await screen.findByTestId('recap-personal-open'));
        await userEvent.click(await screen.findByRole('button', { name: i18n.t('recap.poster.backToList') }));
        expect(await screen.findByTestId('recap-personal-open')).toHaveFocus();
    });

    it('draws the card above the empty state when no member has a recap', async () => {
        server.use(personalHandler(PERSONAL_VARIANTS['two-four']()));
        /* render the entry for a year whose overview members all have no recap (the file's quiet / `none` members) */
        const card = await screen.findByTestId('recap-personal-card');
        const notYet = await screen.findByText(i18n.t('recap.entry.emptyBody'));
        expect(card.compareDocumentPosition(notYet) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('draws no card when not offered, and logs empty', async () => {
        /* render the entry on its list (the default handler answers not offered) */
        await waitFor(() => expect(vi.mocked(clientLog)).toHaveBeenCalledWith('recap_load', expect.objectContaining({ target: 'personal', outcome: 'empty', count: 0 })));
        expect(screen.queryByTestId('recap-personal-card')).toBeNull();
    });

    it('draws no card and says nothing when the request fails; the failure is logged', async () => {
        server.use(http.get('/api/memories/:service/recap/:year/personal', () => new HttpResponse(null, { status: 503 })));
        /* render the entry on its list */
        await waitFor(() => expect(vi.mocked(clientLog)).toHaveBeenCalledWith('recap_load', expect.objectContaining({ target: 'personal', outcome: 'rejected', error_code: 503 })));
        expect(screen.queryByTestId('recap-personal-card')).toBeNull();
        expect(screen.queryByRole('alert')).toBeNull();
    });

    it('offers the poster on the last opening slide, with its title, by Enter', async () => {
        server.use(personalHandler(PERSONAL_VARIANTS['two-four']()));
        /* render the entry so the opening plays: two members with a recap, none titled (so o1_stars is the last slide) */
        const button = await screen.findByTestId('opening-personal');
        expect(screen.getByTestId('opening-personal-title')).toHaveTextContent('走在同一條坡道上的一年');
        button.focus();
        await userEvent.keyboard('{Enter}');
        expect(await screen.findByRole('heading', { name: '我的這一年' })).toBeInTheDocument();
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('recap_opening', expect.objectContaining({ phase: 'personal' }));
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('recap_personal', expect.objectContaining({ phase: 'open', surface: 'opening' }));
    });
});
```

Each `/* render … */` comment stands for the file's own render call, written out. It is not a placeholder for logic. If the file has no helper that renders the list without the opening, render with the opening and close it with Esc first, as the file's existing list tests do.

`frontend/src/features/memories/memoriesLog.test.ts`: in `emitted()`, add after `'recap_opening.phase'`:

```ts
        'recap_personal.phase': [...RECAP_PERSONAL_PHASES],
        'recap_personal.surface': [...RECAP_PERSONAL_SURFACES],
        'recap_personal.reason': [...RECAP_PERSONAL_REASONS],
        'recap_personal.outcome': [...RECAP_PERSONAL_OUTCOMES],
```

and import the four lists.

`R/shootRecapGallery.test.ts`: import `personalName`, `personalUrl` and `PERSONAL_VARIANTS as SCRIPT_PERSONAL_VARIANTS` from the script, plus `PERSONAL_VARIANT_NAMES` from `'./personal/personalVariants'`, and add:

```ts
    it('shoots a personal poster variant', () => {
        const opts = parseArgs(['--personal', 'nine', '--lang', 'en']);
        expect(personalUrl(opts)).toBe('http://localhost:5173/?view=design&lang=en&personal=nine');
        expect(personalName(opts)).toBe('personal-nine.en.png');
        expect(personalName(parseArgs(['--personal', 'together']))).toBe('personal-together.png');
        expect(() => parseArgs(['--personal', 'nope'])).toThrow('--personal is one of');
        expect(() => parseArgs(['--personal', 'nine', '--poster', 'full'])).toThrow('--personal takes no');
    });

    it('knows the same personal variants as the gallery', () => {
        expect([...SCRIPT_PERSONAL_VARIANTS]).toEqual([...PERSONAL_VARIANT_NAMES]);
    });
```

- [ ] **Step 2: Run the tests to see them fail**

```bash
cd frontend && npx vitest run src/features/memories/recap/personal src/features/memories/recap/RecapEntry.test.tsx src/features/memories/memoriesLog.test.ts src/features/memories/recap/shootRecapGallery.test.ts; cd ..
```

Expected:
- `PersonalPosterPage` cannot be resolved.
- The RecapEntry personal tests find no `recap-personal-open`.
- `memoriesLog.test.ts` cannot import the new lists.
- The shooter test fails with `unknown option --personal`.

- [ ] **Step 3: Logging codes**

`frontend/src/features/memories/memoriesLog.ts`:
- `RECAP_LOAD_TARGETS` becomes `['members', 'member', 'years', 'personal']`. Its doc comment gains: "`personal`: the personal year poster (`empty` when not offered; a failure is logged, never shown)."
- `RECAP_OPENING_PHASES` becomes `['show', 'skip', 'end', 'close', 'personal']`. The doc comment over `logRecapOpening` gains: "`personal`: the last slide's button opened the personal poster (`count`: slides)."
- After `logRecapOpening`, add:

```ts
export const RECAP_PERSONAL_PHASES = ['open', 'close', 'layout', 'save', 'save_failed', 'font_fallback'] as const;
export type RecapPersonalPhase = (typeof RECAP_PERSONAL_PHASES)[number];
/** Where the personal poster was opened from: the card above the member list, or the opening's last slide. */
export const RECAP_PERSONAL_SURFACES = ['list', 'opening'] as const;
export type RecapPersonalSurface = (typeof RECAP_PERSONAL_SURFACES)[number];
/** Why a save failed (`render_failed`, `encode_failed`, `write_failed`), or that no fit step held every line (`text_unfit`). */
export const RECAP_PERSONAL_REASONS = ['render_failed', 'encode_failed', 'write_failed', 'text_unfit'] as const;
export type RecapPersonalReason = (typeof RECAP_PERSONAL_REASONS)[number];
/** Save's outcome: `handed_off`, or `cancelled` when the page ended while it ran. */
export const RECAP_PERSONAL_OUTCOMES = ['handed_off', 'cancelled'] as const;
export type RecapPersonalOutcome = (typeof RECAP_PERSONAL_OUTCOMES)[number];

/**
 * `recap_personal`: the personal year poster page. `open` carries `surface` and `count` (entries
 * drawn); `close` once per visit; `layout` `index` (the fit step, 0-15), `count`, `dropped` (entries
 * with no known line) and `reason` `text_unfit` when no step held every line; `save` `outcome` and
 * `nickname_shown`; `save_failed` `reason`, `error_code` and `nickname_shown`; `font_fallback`
 * `fallback`, once per code per visit. Counts and codes only.
 */
export function logRecapPersonal(
    phase: RecapPersonalPhase,
    extra: {
        count?: number; dropped?: number; index?: number; reason?: RecapPersonalReason; outcome?: RecapPersonalOutcome;
        surface?: RecapPersonalSurface; error_code?: string; fallback?: string; nickname_shown?: boolean;
    } = {},
): void {
    clientLog('recap_personal', { phase, ...extra });
}
```

Other files:
- `frontend/src/utils/clientLog.ts`: add `| 'recap_personal'` to `ClientLogEvent`, after `'recap_opening'`.
- `backend/api/client_log.py`: add `"recap_personal",` after `"recap_opening",`.
- `T/fixtures/memories_log_codes.json`: append `"personal"` to `"recap_load.target"` and to `"recap_opening.phase"`. After `"recap_opening.phase"`, add `"recap_personal.phase"`, `"recap_personal.surface"`, `"recap_personal.reason"` and `"recap_personal.outcome"`, with the values of the four lists above, one value per line as the file writes them.

```bash
uv run pytest -q -p no:cacheprovider backend/tests/test_client_log_api.py
```

Expected: pass.

- [ ] **Step 4: Write `R/personal/PersonalPosterPage.tsx`**

```tsx
/**
 * The personal year poster page (spec §4.4, decisions §3.1): a heading, the preview, the Show my
 * nickname switch (only when the fan has one), Save and Back to the list. As the member poster
 * page: the heading takes focus on open, Save holds the page and says why in a live line, a
 * failure is said in an alert, Esc goes back unless something else owns it, and the export copy
 * is drawn off screen at 448 × 560 and saved at 1080 × 1350. No notice line, no soft focus.
 */
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from '../../../../i18n';
import { Button, Switch } from '../../../../design/primitives';
import { groupScopeStyle } from '../../../../design/groupScope';
import { recap as recapTokens } from '../../../../design/tokens/recap';
import { serviceGroupId } from '../../../../config/serviceGroup';
import { getServiceDisplayName } from '../../../../data/services';
import { logRecapPersonal, type RecapPersonalSurface } from '../../memoriesLog';
import { POSTER_EXPORT_WIDTH, SaveError, canvasToPng, renderToCanvas, savePng } from '../posterImage';
import { keyIsOurs } from '../recapKeys';
import { usePosterScale } from '../poster/usePosterScale';
import type { RecapPersonal } from './api';
import { fitInput, fitPersonal } from './fitPersonal';
import { personalCopy } from './personalCopy';
import { PersonalPoster } from './PersonalPoster';

export type PersonalSurface = RecapPersonalSurface;

export interface PersonalPosterPageProps {
    data: RecapPersonal;
    service: string;
    /** The fan's nickname; null when they set none (the switch is then not drawn). */
    nickname: string | null;
    surface: PersonalSurface;
    onBack: () => void;
}

type PageError = 'render' | 'write';
const ERROR_KEY: Record<PageError, string> = { render: 'recap.poster.saveFailedRender', write: 'recap.poster.saveFailedWrite' };

export const PersonalPosterPage: React.FC<PersonalPosterPageProps> = ({ data, service, nickname, surface, onBack }) => {
    const { t, i18n } = useTranslation();
    const headingId = useId();
    const sectionRef = useRef<HTMLElement>(null);
    const headingRef = useRef<HTMLHeadingElement>(null);
    const previewBox = useRef<HTMLDivElement>(null);
    const exportRef = useRef<HTMLDivElement>(null);
    const scale = usePosterScale(previewBox);

    const [showNick, setShowNick] = useState(true);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<PageError | null>(null);

    // eslint-disable-next-line react-hooks/exhaustive-deps
    const copy = useMemo(() => personalCopy(data, t, service), [data, t, service, i18n.language]);
    const fit = useMemo(() => fitPersonal(fitInput(copy)), [copy]);
    const drawnNickname = nickname && showNick ? nickname : null;
    const nicknameShown = drawnNickname !== null;

    const live = useRef({ onBack });
    live.current = { onBack };
    const closed = useRef(false);
    const unmounting = useRef(false);
    const saveRun = useRef<{ controller: AbortController; nickname_shown: boolean } | null>(null);
    const logClose = () => {
        if (closed.current) return;
        closed.current = true;
        const run = saveRun.current;
        if (run) {
            run.controller.abort();
            logRecapPersonal('save', { outcome: 'cancelled', nickname_shown: run.nickname_shown });
        }
        logRecapPersonal('close');
    };

    // Mount: the heading takes focus; `open` once (StrictMode runs effects twice).
    const opened = useRef(false);
    useEffect(() => {
        unmounting.current = false;
        headingRef.current?.focus();
        if (!opened.current) {
            opened.current = true;
            logRecapPersonal('open', { surface, count: copy.entries.length });
        }
        return () => {
            unmounting.current = true;
            queueMicrotask(() => { if (unmounting.current) logClose(); });
        };
    // On mount only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // `layout` whenever the fit's step changes (the first one included).
    const loggedLayout = useRef('');
    useEffect(() => {
        const key = `${fit.step}:${copy.entries.length}:${fit.fits}`;
        if (loggedLayout.current === key) return;
        loggedLayout.current = key;
        logRecapPersonal('layout', {
            index: fit.step,
            count: copy.entries.length,
            ...(copy.dropped ? { dropped: copy.dropped } : {}),
            ...(fit.fits ? {} : { reason: 'text_unfit' as const }),
        });
    }, [fit.step, fit.fits, copy.entries.length, copy.dropped]);

    // Esc goes back, unless something else owns it (a dialog, a menu, a field, a held key).
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== 'Escape' || !keyIsOurs(e, sectionRef.current)) return;
            e.preventDefault();
            logClose();
            live.current.onBack();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const fontLogged = useRef(new Set<string>());
    async function save() {
        setError(null);
        const node = exportRef.current;
        if (!node) {
            logRecapPersonal('save_failed', { reason: 'render_failed', error_code: 'no_node', nickname_shown: nicknameShown });
            setError('render');
            return;
        }
        const run = { controller: new AbortController(), nickname_shown: nicknameShown };
        saveRun.current = run;
        const ended = () => run.controller.signal.aborted;
        setSaving(true);
        try {
            let canvas: HTMLCanvasElement;
            try {
                const r = await renderToCanvas(node, { width: POSTER_EXPORT_WIDTH });
                if (ended()) return;
                for (const f of r.fontFallbacks) {
                    if (fontLogged.current.has(f)) continue;
                    fontLogged.current.add(f);
                    logRecapPersonal('font_fallback', { fallback: f });
                }
                canvas = r.canvas;
            } catch {
                if (ended()) return;
                logRecapPersonal('save_failed', { reason: 'render_failed', nickname_shown: run.nickname_shown });
                setError('render');
                return;
            }
            let blob: Blob;
            try {
                blob = await canvasToPng(canvas);
            } catch {
                if (ended()) return;
                logRecapPersonal('save_failed', { reason: 'encode_failed', nickname_shown: run.nickname_shown });
                setError('render');
                return;
            }
            if (ended()) return;
            try {
                const { outcome } = await savePng(blob, `SakaDesk ${data.year} ${getServiceDisplayName(service)}.png`, undefined, run.controller.signal);
                logRecapPersonal('save', { outcome, nickname_shown: run.nickname_shown });
            } catch (e) {
                if (ended()) return;
                const code = e instanceof SaveError ? e.code : 'export_network';
                logRecapPersonal('save_failed', { reason: 'write_failed', error_code: code, nickname_shown: run.nickname_shown });
                setError('write');
            }
        } finally {
            if (saveRun.current === run) saveRun.current = null;
            setSaving(false);
        }
    }

    const held = saving ? t('recap.poster.heldSaving') : undefined;
    const view = { data, copy, fit, serviceId: service, nickname: drawnNickname };

    return (
        <section ref={sectionRef} aria-labelledby={headingId} data-testid="personal-page" className="flex min-h-0 flex-1 flex-col overflow-y-auto p-6">
            <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 md:min-h-0 md:flex-1">
                <h2 id={headingId} tabIndex={-1} ref={headingRef} className="font-display text-heading text-primary outline-none">
                    {t('recap.personal.heading')}
                </h2>
                <div className="flex flex-col gap-6 md:min-h-0 md:flex-1 md:flex-row">
                    <div ref={previewBox} className="relative flex shrink-0 items-start justify-center md:min-h-0 md:flex-1">
                        <figure aria-label={t('recap.personal.previewLabel')} className="relative">
                            <div
                                data-testid="personal-preview"
                                className="overflow-hidden rounded-recap-poster shadow-recap-card forced-colors:outline forced-colors:outline-1"
                                style={{ width: recapTokens.poster.width * scale, height: recapTokens.poster.height * scale }}
                            >
                                <div style={{ transform: `scale(${scale})`, transformOrigin: 'top left' }}>
                                    <PersonalPoster {...view} />
                                </div>
                            </div>
                        </figure>
                    </div>

                    <div className="flex w-full max-w-sm flex-col gap-4">
                        {nickname && (
                            <label className="flex items-center justify-between gap-3">
                                <span aria-hidden="true" className="text-body text-primary">{t('recap.poster.showNickname')}</span>
                                <Switch aria-label={t('recap.poster.showNickname')} disabledReason={held} checked={showNick} onCheckedChange={setShowNick} />
                            </label>
                        )}
                        <div className="flex flex-wrap gap-2">
                            <Button variant="primary" loading={saving} disabledReason={held} onClick={() => { void save(); }}>
                                {t('recap.poster.save')}
                            </Button>
                            <Button variant="ghost" onClick={() => { logClose(); onBack(); }}>{t('recap.poster.backToList')}</Button>
                        </div>
                        <p data-testid="personal-save-held" role="status" aria-live="polite" className="text-small text-secondary">{held ?? ''}</p>
                        {error && (
                            <p data-testid="personal-error" role="alert" aria-live="assertive" className="text-small text-status-danger">{t(ERROR_KEY[error])}</p>
                        )}
                    </div>
                </div>
            </div>

            {createPortal(
                <div
                    aria-hidden="true"
                    data-testid="personal-export"
                    className="pointer-events-none fixed left-[-10000px] top-0"
                    style={groupScopeStyle(serviceGroupId(service))}
                >
                    <PersonalPoster ref={exportRef} {...view} />
                </div>,
                document.body,
            )}
        </section>
    );
};
```

Check the primitives first with `grep -n "loading\|disabledReason\|variant" frontend/src/design/primitives/Button.tsx | head`. `Button` takes `variant`, `loading` and `disabledReason`, as `PosterPage` uses them. The export holds no `<img>`, so `requireImages` is not passed.

- [ ] **Step 5: The opening's title and button**

`R/personal/OpeningPersonal.tsx`:

```tsx
/**
 * The last opening slide's way to the personal year poster (decisions §3.1). `Opening` provides
 * the context: the key of its last slide, the action (null when the poster is not offered) and the
 * poster's title (`personalTitle`, as the entry card draws it). The story player hands callbacks
 * only to the gate slide, so the slide reads them here.
 */
import React, { createContext, useContext } from 'react';
import { useTranslation } from '../../../../i18n';
import { Button } from '../../../../design/primitives';
import type { Part } from './personalCopy';

export interface OpeningPersonalValue {
    lastKey: string | null;
    onPersonal: (() => void) | null;
    title: Part[][] | null;
}

export const OpeningPersonalContext = createContext<OpeningPersonalValue>({ lastKey: null, onPersonal: null, title: null });

/** Drawn only on the last slide and only when the poster is offered: its title, then the button. */
export const OpeningPersonalButton: React.FC<{ slideKey: string }> = ({ slideKey }) => {
    const { t } = useTranslation();
    const { lastKey, onPersonal, title } = useContext(OpeningPersonalContext);
    if (!onPersonal || lastKey !== slideKey) return null;
    return (
        <div className="mt-6 flex flex-col items-center gap-3">
            {title && (
                <p data-testid="opening-personal-title" className="font-display text-stage-16 text-secondary">
                    {title.map((row, i) => (
                        <span key={i} className="block">
                            {row.map((p, j) => (p.name ? <span key={j} lang="ja">{p.text}</span> : <React.Fragment key={j}>{p.text}</React.Fragment>))}
                        </span>
                    ))}
                </p>
            )}
            <Button
                variant="secondary"
                data-testid="opening-personal"
                className="pointer-events-auto"
                // The player's step zones must not take the press as a step.
                onClick={(e) => { e.stopPropagation(); onPersonal(); }}
            >
                {t('recap.personal.open')}
            </Button>
        </div>
    );
};
```

`R/slides/OpeningSlides.tsx`:
- Import `OpeningPersonalButton` from `'../personal/OpeningPersonal'`.
- In `OpeningStars`, add `<OpeningPersonalButton slideKey="o1_stars" />` after its `SlideSub`.
- In `OpeningTitles`, add `<OpeningPersonalButton slideKey="o2_titles" />` after its `SlideSub`.
- Add to the header comment: "The last slide carries the personal poster's title and button when it is offered (`personal/OpeningPersonal.tsx`)."

`R/Opening.tsx`:
- `export type OpeningDone = 'end' | 'close' | 'personal';`.
- `OpeningProps` gains `/** Opens the personal year poster from the last slide; absent when it is not offered. */ onPersonal?: () => void;` and `/** The poster's title (`personalTitle`), drawn above the button. */ personalTitle?: Part[][];`.
- The component computes `const lastKey = slides[slides.length - 1]?.key ?? null;`.
- `finish`'s parameter type becomes `OpeningDone`.
- The return wraps `RecapPlayer` in the provider:

```tsx
    const personal = useMemo<OpeningPersonalValue>(() => ({
        lastKey,
        title: personalTitle ?? null,
        onPersonal: onPersonal ? () => { finish('personal', { count: slides.length }); onPersonal(); } : null,
    // finish reads refs only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }), [lastKey, onPersonal, personalTitle, slides.length]);

    return (
        <OpeningPersonalContext.Provider value={personal}>
            <RecapPlayer /* the existing props, unchanged */ />
        </OpeningPersonalContext.Provider>
    );
```

Imports: `OpeningPersonalContext` and `type OpeningPersonalValue` from `'./personal/OpeningPersonal'`, and `type Part` from `'./personal/personalCopy'`. The component's doc comment gains: "The last slide offers the personal year poster, with its title, when `onPersonal` is given."

- [ ] **Step 6: `RecapEntry` loads, offers and shows it**

In `R/RecapEntry.tsx`:

1. Imports: `fetchPersonal` and `type RecapPersonal` from `'./personal/api'`; `PersonalPosterPage` and `type PersonalSurface` from `'./personal/PersonalPosterPage'`; `personalTitle` from `'./personal/personalCopy'`.

2. State, beside `overview`:

```tsx
    // The personal year poster of this year: never shown when it failed (logged only).
    const [personal, setPersonal] = useState<Load<RecapPersonal>>({ status: 'loading' });
    const [personalOpen, setPersonalOpen] = useState<PersonalSurface | null>(null);
    // Back from the personal page: focus returns to the card's button.
    const personalBack = useRef(false);
```

3. Load it, after the overview effect:

```tsx
    useEffect(() => {
        const controller = new AbortController();
        setPersonal({ status: 'loading' });
        setPersonalOpen(null);
        void fetchPersonal(service, year, controller.signal).then((res) => {
            const outcome = outcomeOf(res);
            if (outcome === null) return;
            if (res.status === 'ok') {
                logRecapLoad('personal', res.data.offered ? 'ok' : 'empty', { count: res.data.entries.length });
                setPersonal({ status: 'ok', data: res.data });
            } else {
                logRecapLoad('personal', outcome, res.status === 'rejected' ? { error_code: res.httpStatus } : {});
                setPersonal({ status: 'error', failure: outcome === 'timeout' ? 'timeout' : 'error' });
            }
        });
        return () => controller.abort();
    }, [service, year, attempt]);

    const offered = personal.status === 'ok' && personal.data.year === year && personal.data.offered ? personal.data : null;
    const offeredTitle = useMemo(
        () => (offered ? personalTitle(t, service, offered.people, offered.single) : undefined),
        [offered, t, service],
    );

    useEffect(() => {
        if (personalOpen !== null || !personalBack.current) return;
        personalBack.current = false;
        listRef.current?.querySelector<HTMLElement>('[data-testid="recap-personal-open"]')?.focus();
    }, [personalOpen]);
```

4. The page, directly after the `if (selected) { … }` block and before the `Opening` check:

```tsx
    if (personalOpen !== null && offered) {
        return (
            <PersonalPosterPage
                key={year}
                data={offered}
                service={service}
                nickname={fan.fallback ? null : fan.word}
                surface={personalOpen}
                onBack={() => {
                    personalBack.current = true;
                    setPersonalOpen(null);
                }}
            />
        );
    }
```

5. On the `<Opening …>` element, add `onPersonal={offered ? () => setPersonalOpen('opening') : undefined}` and `personalTitle={offeredTitle}`. Its `onDone` stays as it is.

6. The card, in its own wrapper directly before the `NotYet` line (`overview.status === 'ok' && members.length === 0 && <NotYet …/>`), so it sits above the empty state and above the member `<section>` alike. The poster is offered on the fan's own data (`MIN_ENTRIES` events), not on any member's tier, so a year in which no member has a recap can still have it:

```tsx
            {offered && offeredTitle && (
                <div className="mx-auto w-full max-w-md">
                    <PersonalCard title={offeredTitle} year={year} onOpen={() => setPersonalOpen('list')} />
                </div>
            )}
```

Add the component beside `MemberRow`:

```tsx
/** The quiet card above the member list: "My {year}", the poster's title (`personalTitle`) and one button. */
const PersonalCard: React.FC<{ title: Part[][]; year: number; onOpen: () => void }> = ({ title, year, onOpen }) => {
    const { t } = useTranslation();
    return (
        <Card data-testid="recap-personal-card" className="flex flex-col items-center gap-2 px-4 py-4 text-center">
            <p className="text-small text-secondary">{t('recap.personal.cardTitle', { year })}</p>
            <p className="font-display text-title text-primary">
                {title.map((row, i) => (
                    <span key={i} className="block">
                        {row.map((p, j) => (p.name ? <span key={j} lang="ja">{p.text}</span> : <React.Fragment key={j}>{p.text}</React.Fragment>))}
                    </span>
                ))}
            </p>
            <Button variant="secondary" size="sm" data-testid="recap-personal-open" onClick={onOpen}>{t('recap.personal.open')}</Button>
        </Card>
    );
};
```

Also import `type Part` from `'./personal/personalCopy'`.

7. The component's doc comment gains: "When the year's personal poster is offered, a quiet card above the list and the opening's last slide open it as a page of its own (Back returns to the list, focus on the card's button); a failed load is logged and never shown."

8. `frontend/src/__tests__/mocks/handlers.ts`: add one default handler that answers "not offered" (add-only; see the notes file):

```ts
    http.get('/api/memories/:service/recap/:year/personal', ({ params }) => HttpResponse.json({
        year: Number(params.year), phase: 'final', offered: false, people: 0, single: null, entries: [],
        footer: { people: 0, letters: 0, oyasumi: 0 },
    })),
```

Some existing `RecapEntry` test asserts the exact list of `recap_load` calls. In each such assertion, add `{ target: 'personal', outcome: 'empty', count: 0 }` and change nothing else.

- [ ] **Step 7: The shooter**

In `frontend/scripts/shoot-recap-gallery.mjs`:
- After `POSTER_PAGE_CASES`, add `export const PERSONAL_VARIANTS = ['two-four', 'nine', 'single', 'long-names', 'long-merged', 'widest', 'single-long', 'together'];`.
- Add `personal: null` to the defaults in `parseArgs`.
- Add the option before `--keys`:

```js
        } else if (arg === '--personal') {
            const v = value();
            if (!PERSONAL_VARIANTS.includes(v)) throw new Error(`--personal is one of ${PERSONAL_VARIANTS.join(', ')}`);
            opts.personal = v;
```

- After the `--poster-page` checks, add:

```js
    if (opts.personal !== null && (opts.poster !== null || opts.posterPage !== null || opts.opening !== null || opts.player || opts.slide !== null || opts.entry !== null || opts.case !== null)) {
        throw new Error('--personal takes no --poster, --poster-page, --opening, --player, --slide, --entry or --case');
    }
```

- After `posterPageName`, add:

```js
/** The personal poster gallery on one invented variant. */
export function personalUrl(opts) {
    return `${opts.base}/?${new URLSearchParams({ view: 'design', lang: opts.lang, personal: opts.personal })}`;
}

/** `personal-<variant>[@<W>x<H>][.<lang>][.rm][.fc].png`, by the same rules as `posterName`. */
export function personalName(opts) {
    const { width, height } = opts.viewport;
    const sized = width !== DEFAULT_VIEWPORT.width || height !== DEFAULT_VIEWPORT.height;
    const lang = opts.lang === DEFAULT_LANG ? '' : `.${opts.lang}`;
    return `personal-${opts.personal}${sized ? `@${width}x${height}` : ''}${lang}${emulated(opts)}.png`;
}

/** Shoot the poster alone (its 448 × 560 node). */
async function shootPersonal(page, opts, outDir) {
    await page.goto(personalUrl(opts), { waitUntil: 'domcontentloaded' });
    const poster = page.locator('[data-testid="personal-poster"]');
    await poster.waitFor({ state: 'attached' });
    await settle(page);
    const file = path.join(outDir, personalName(opts));
    await poster.screenshot({ path: file });
    console.info(file);
}
```

- In `main()`, as the first thing in the `try` after `page.setDefaultTimeout(TIMEOUT_MS);`, add:

```js
        if (opts.personal !== null) {
            await shootPersonal(page, opts, outDir);
            return;
        }
```

- Add one usage line to the header comment, `npm run shoot:recap -- --personal <variant> [--lang <code>] [--forced-colors]`, and the sentence "--personal <variant> shoots the personal year poster (`&personal=<variant>`) alone; it takes no other page option; saved as personal-<variant>[@<W>x<H>][.<lang>][.rm][.fc].png."

- [ ] **Step 8: Docs, spec and changelog**

`docs/design/DESIGN_SYSTEM.md`: after the "Poster (R4)" section, add:

```markdown
### Personal poster (R6)

The personal year poster (`R/personal/`) is drawn on `bg-recap-warm` at 448 × 560 and exported at
1080 × 1350. Its geometry is written in export units (`slope.ts`) and scaled by 448 / 1080 when drawn;
an inline `style` carries positions, sizes, the line's rotation and line heights only. Type sizes
follow the poster rule: the variable `--ds-recap-poster-fit-size` with `text-recap-poster-fit`, never
an inline font size. The rising line and its dotted stretch are `bg-recap-heat-2`; a dot is
`bg-accent-strong` in a `bg-memories-paper` ring; dates and the signature are `text-accent-strong`,
notes and the footnote `text-muted`. A pure fit (`fitPersonal.ts`) steps the type down for the whole
poster, then lets a line wrap to two rows and drops its note; its step is logged. Names are drawn
`lang="ja"`. The drawing is the same for every group; the title's words come from `personalTitle`
(`R/slopeGroups.ts` `walksTheSlope`; the 坂 groups: "a year on the same slope"; others: "a year walked
together"). The foot ends with the wordmark alone: no tagline, for any group. The page reuses the
member poster page's pattern (focus, held Save, live status, Esc). Preview:
`?view=design&personal=<variant>`.
```

`docs/superpowers/specs/2026-12-18-recap-posters-personal-design.md`: at the end of §4, add a short "§4.5 As built (Plan A)" paragraph. It states:
- the event keys of Task 1's table;
- that `count.messages.100`, `count.pictures.100` and the `record.*` family are not used;
- that `anniv.years` covers every `anniv.y{k}`;
- that member ids are strings;
- that the fit's ladder has 16 steps (down to 0.58) and measures the footnote too;
- that the kind of a member's first message is `began` ("Messages from {name} began"), and that §4.2's row for it is corrected to say so, with no wording of meeting;
- that the foot draws the wordmark only, with no tagline, for every group;
- that the card is drawn whenever the poster is offered, also above the empty state;
- that a partial year's stretch is drawn as round dashes 3 long and 2.5 thick;
- that the title follows the group (`personalTitle`, the controller's amendment);
- that `people` and the footer's letters count only members with a message in the year.

In §4.1, after the title line, add: "For a group that is not a 坂 (`yodel`), the title is 'with {n} people, a year walked together' / 'with {name}, a year walked together'." In §5, change the example's `"member_id": 12` to `"member_id": "12"`.

`CHANGELOG.md`, under `[Unreleased]` → `### Added`:

```markdown
- **A poster of your own year.** The year recap now draws your year with
  every member as one rising line: the first message of the year,
  anniversaries, your letters and the milestones you reached, in date
  order. Save it as an image, with or without your nickname.
```

- [ ] **Step 9: Run everything and shoot**

```bash
cd frontend
npx vitest run src/features/memories src/i18n src/design/guard.test.ts src/design/forcedColors.test.ts
npx tsc --noEmit
npm run lint
npx vitest run
npm run build
cd ..
uv run pytest -q -p no:cacheprovider
uv run ruff check backend tests tooling
uv run ruff format --check backend tests tooling
uv run mypy backend
```

Expected: all pass.

Shots for the owner. Start the dev server in its own shell (`cd frontend && npm run dev`), then run:

```bash
cd frontend
for v in two-four nine single long-names long-merged widest single-long together; do
  for l in zh-TW en ja zh-CN yue; do npm run shoot:recap -- --personal "$v" --lang "$l"; done
done
npm run shoot:recap -- --personal nine --forced-colors
npm run shoot:recap -- --personal long-names --forced-colors
cd ..
```

Expected: 42 files in `frontend/.recap-shots/`.
- Look at every `long-names`, `long-merged` and `single-long` shot. Check that no line is cut or reaches the right edge, that no note overlaps the next entry, and that the foot does not touch the lowest entry.
- The `together` shots carry the "walked together" title in all five locales, in yodel's colours, and no foot speaks of a slope.
- `bg-recap-warm` is sized in stage px (900 × 600 washes): check that on the 448 poster the washes sit as softly as on the member poster. If they look too large, report it; do not change the token in this plan.
- If a shot fails a check, report it with the file name and the poster's `data-step`, and do not commit until it is fixed.

- [ ] **Step 10: Commit**

```bash
git add frontend/src/features/memories/recap/personal frontend/src/features/memories/recap/RecapEntry.tsx \
  frontend/src/features/memories/recap/RecapEntry.test.tsx frontend/src/features/memories/recap/Opening.tsx \
  frontend/src/features/memories/recap/slides/OpeningSlides.tsx frontend/src/features/memories/memoriesLog.ts \
  frontend/src/features/memories/memoriesLog.test.ts frontend/src/utils/clientLog.ts backend/api/client_log.py \
  backend/tests/fixtures/memories_log_codes.json frontend/src/__tests__/mocks/handlers.ts \
  frontend/scripts/shoot-recap-gallery.mjs frontend/src/features/memories/recap/shootRecapGallery.test.ts \
  docs/design/DESIGN_SYSTEM.md docs/superpowers/specs/2026-12-18-recap-posters-personal-design.md CHANGELOG.md
uv run git commit -F - <<'EOF'
feat(memories): open and save the personal year poster

A quiet card above the member list and the last opening slide show the
poster's title and open the fan's own year as a page: the poster, the
nickname switch, Save and Back. Save renders 1080 x 1350 and hands the
PNG over as the member poster does; every step is logged with codes and
counts. A failed load is logged and never shown.
EOF
```

- [ ] **Step 11: Reviewer gate**

One reviewer covers all four commits. Check these points:
- **Rule tests.** `T/test_memories_recap_personal.py` has a test for every rule of spec §4.2–§4.3 (no `met` left anywhere: `grep -n "\bmet\b"` finds only the MET regex):
  - each kind and its weight, and the oshi bonus;
  - merging of one, two and three or more members, and the "counted from" note;
  - each cap, ties, and the order;
  - `letter_month` on the 1st of its month;
  - fewer than four entries, and `single`;
  - the leap day, partial / final, the same year in another order, and no text in the payload.
- **No comparing members.** Weights are fixed per kind. The only member-specific number is the oshi bonus, on an event about her alone.
- **No text in the payload.** It holds no text but names.
- **Rules version.** `RULES_VERSION` is 33, and `PINNED` was taken after the last edit. "fourteen" appears twice in `recap.py`.
- **Loader logs.** The loader logs counts and milliseconds only.
- **Titles.**
  - `personalTitle` is the only source of the title: on the card, on the opening's last slide and on the poster. `walksTheSlope` lives in `R/slopeGroups.ts` only.
  - No string of `recap.personal.*` speaks of meeting (no MET exception); the foot has no tagline.
  - The 坂 groups get "slope", and `yodel` and `default` get "walked together".
  - Its test covers every group id.
- **Copy.**
  - The five locales hold all 41 keys.
  - There is no 彼女, no exclamation mark, and no digit outside parameters.
  - 「大好き」 is kept, and "most" appears only about the fan's own letters.
  - Only the 坂 titles speak of a slope.
- **Design guard.** `D/guard.test.ts` passes with no new baseline entry, and the poster sets no inline font size.
- **Shared files.** They gained entries and lost none: `git diff 7fd545d0 -- <file>` shows only added lines for each, apart from the two arrays that each gain one value.
- **Page logs.** The page's log lines match the fixture, and `close` is logged once per visit.
- **Shots.** The 42 shots show no cut line.
