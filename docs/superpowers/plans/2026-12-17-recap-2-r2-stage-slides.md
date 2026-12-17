# Recap 2.0 — R2 Stage and Slides (frontend) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the recap 1.0 player (9:16, thirteen statistic slides) with the recap 2.0 stage (16:10 landscape, a cover gate and up to eleven slides led by her own words), reading payload v7.

**Architecture:** The player keeps its job (sequence, timer, keys, pause, still frames, reduced motion) and gains a scaled stage: every slide is composed in design pixels on a fixed 1280 × 800 layer that one `transform: scale()` fits to the content pane. Slides are pure renderers of `slides[].data`; all picking stays in the backend. Shared text algorithms (display width, vertical line breaking, letter fitting, photo focus) are small pure modules with unit tests. Styling goes through new named `recap` design tokens only.

**Tech Stack:** React 18 + TypeScript, Vite, Tailwind (design-system tokens under `frontend/src/design/`), i18next (five locales), vitest + Testing Library, lucide-react, Playwright's headless Chromium for dev screenshots.

**Sources:**
- Spec: `docs/superpowers/specs/2026-12-17-recap-2-design.md` (§3 stage and player, §7 slides, §9 payload and its Semantics list, §12 logging / i18n / design system).
- Slide reference: `docs/superpowers/specs/2026-12-17-recap-2-slide-reference.md` — the approved previews written down slide by slide (composition in design px, typography, the zh-TW narration strings with their keys, data mapping, states, thin-data variants). Sections are cited as **Ref §B.n**. Its "Decisions" preface overrides its own later sections where they differ.
- Contract fixture (real backend output on synthetic archives): `frontend/src/features/memories/recap/__fixtures__/contract/recap_v7.json`.

## Global Constraints

- **Design grid.** Slides are laid out in design px on a 1280 × 800 layer (`STAGE_W`, `STAGE_H`). Positions and sizes use Tailwind arbitrary position / size utilities (`left-[72px] top-[118px] w-[500px]`), which the design guard allows. Type sizes, radii, shadows, colours, gradients, letter-spacing, blur and animations use named tokens only (Task 2). Text inside the scaled layer uses the stage ladder (`text-stage-N`), never the app's text roles (`text-body`, `text-title`…): those are sized for the app chrome, the ladder is in design px. Line height comes with the ladder step; override it only with Tailwind's named `leading-*` utilities. Paddings, margins and gaps use the default spacing scale; snap a reference value to the nearest step (≤ 2 px drift).
- **Design guard.** Every new or changed file has **zero** hits in the three ratchets of `frontend/src/design/guard.test.ts` (style, loading, drift): no hex / `rgb()` / `hsl()` literals, no arbitrary `text-[…]` / `rounded-[…]` / `shadow-[…]` / `p-[…]` / `m-[…]` / `gap-[…]`, no named palette classes (`text-white`, `bg-black/40`…), no Tailwind default font sizes, no `z-40` / `z-50` / `z-[…]`, no arbitrary leading / tracking / duration / blur, no inline `style` carrying a colour. No baseline file gains an entry.
- **Colour.** Group colour (`*-accent-*`, the new group-scoped recap variables) only for identity (eyebrow, year numeral, her forms of address), data state (the year map's heat cells, the current progress segment) and the one primary action (the cover's ▶). ★ uses `text-semantic-star`; decline / answer use the status colours. Topic icons come from lucide-react, never emoji.
- **Her words.** Every string that comes from her (`text`, `caption`, `quote`, phrases, forms of address) renders with `lang="ja"` in the reading serif, is never translated, and has the nickname substituted through the kit's `HerText` / `HerVertical` (Task 4), which mark the substituted nickname. Her text can carry either placeholder form (`%%%` or the full-width `％％％`, as she typed it); both are substituted, through the app's one placeholder helper (`features/messages/utils/nickname.ts`), never a second copy of the pattern. Narration never carries `lang="ja"`.
- **i18n.** No hard-coded user-facing string. Each key exists in `en`, `ja`, `zh-TW`, `zh-CN` and `yue` (`frontend/src/i18n/locales/*.json`); zh-TW is the reference wording (Ref §B, quoted exactly). Other locales are written in the same register: warm, plain, no exclamation marks added, never implying she saw, read or knows the fan personally beyond what the data says. Years, counts and dates are always parameters. Line breaks are `\n` in the string, rendered with `whitespace-pre-line`.
- **Thresholds live in the backend.** A slide shows a line exactly when its field is non-null / non-empty (spec §9 Semantics). The frontend never re-implements a selection rule.
- **Motion.** Every animation passes through `playState(paused)` / `heldReveal(…)` (`slides/style.ts`) so Pause holds it; `still` and reduced motion render the final state; new keyframes use `var(--ds-ease-standard)` and are registered in `utils/classnames.ts`.
- **Logging.** Frontend decisions go through `memoriesLog` (codes only, `^[a-z0-9_]{1,40}$`); a new code is added to `backend/tests/fixtures/memories_log_codes.json` and to the whitelist in `frontend/src/utils/clientLog.ts` in the same commit. Never log her text, names or nicknames.
- **Tests.** vitest + Testing Library; each slide is tested from the contract fixture cases (through the typed loader of Task 1) including its thinnest valid data; text assertions use synthetic CJK + emoji from the fixture only. No real member names, real message text or real nicknames anywhere in the repository.
- **Commands** (from `frontend/`; return to the worktree root afterwards): `npx vitest run <paths>`, `npx tsc --noEmit`, `npm run lint`, `npx vitest run src/design/guard.test.ts`. Commits: `uv run git commit` from the worktree root, Conventional Commits per `docs/DOC_FORMATS.md`, files staged by name.
- **WSL filesystem safety (mandatory):** never run `find /`, or any recursive search or scan (`find`, `grep -r`, `rg`, `fd`, `du`, `ls -R`, `tree`, `**` globs) that starts at `/` or under `/mnt/c` or another `/mnt/<drive>`; searches stay inside the worktree and exclude `node_modules`.
- **Zero drift.** `docs/design/DESIGN_SYSTEM.md`, the spec and code comments are updated in the commit that changes what they describe.

## Decisions taken for this wave

1. **Scaling:** one fixed 1280 × 800 layer scaled with `transform: scale(var(--recap-scale))`, the factor measured by a `ResizeObserver` on the fit box (`min(W / 1280, H / 800)`; 1 where `ResizeObserver` is missing, as in jsdom). No `will-change` on the layer. The stage never scrolls; in a small window it simply gets smaller, like a video. The progress bar and the player's buttons stay outside the scaled layer: the bar keeps the previews' place and proportions by reading the scale (`calc(<px> * var(--recap-scale))`), with a floor of 2 px height and 3 px gap so it stays legible in a small window.
2. **Type ladder.** The stage has its own named sizes (`text-stage-11 … 170`, Task 2); reference sizes snap to the ladder as listed in the slide reference's Decisions. Fitted text picks a ladder step, never an inline font size.
3. **Ink.** Text on paper uses the app's `text-primary` / `text-secondary` / `text-muted`; no parallel recap neutrals.
4. **Poster hand-over.** The 1.0 poster and share UI are removed in this wave (they cannot compile against payload v7). Until the poster wave (R4), the end of the player returns to the member list. `posterImage.ts` (export pipeline) and `frostImage` are kept for R4.
5. **`sentence` chips.** R2 shows the "★ you starred this one" label only; "another sentence" / "another photo" arrive with the pickers in R4.
6. **`months`.** Playing: one month at a time (Ref §B.4 "playing state"); paused, `still` or reduced motion: the grid.
7. **`reminders` with three cards:** the third card spans both columns.
8. **Durations:** default 8 s; `letter` 14 s in letter mode, 8 s in notes mode; `months` 1.5 s per cell + 2 s; `voice` 8 s unless answered, then it waits for the audio; `cover` waits for ▶.
9. **Letter fitting:** ladder steps 16 / 15 / 14 / 13 (no smaller). A letter that does not fit at 13 in two columns renders in one scrollable column (`overflow-y-auto`, pointer events on) — rare, never clipped silently.
10. **Opening slides** (`o1_stars`, `o2_titles`) keep working inside the new stage; their re-layout is R5.
11. **Dev gallery.** `?view=design` gains a recap section that renders every slide of every fixture case on the stage, and a script shoots it headlessly, so each slide task ends with screenshots that are looked at.

## File structure

All paths under `frontend/src/` unless they start with another top folder. `R/` = `features/memories/recap/`.

| File | Responsibility |
|---|---|
| `R/api.ts` (rewrite types) | payload v7 types, fetchers (unchanged URLs) |
| `R/contract.test.ts` (rewrite) | TS types ⇄ `recap_v7.json`, coverage of slide keys and variants |
| `R/__fixtures__/v7.ts` (new) | typed loader: `recapCase(name)`, `slideOf(case, key)`, `withSlide(case, key, patch)` |
| `R/slideRegistry.ts` (rewrite) | `SLIDE_REGISTRY` for the twelve keys, `SlideEntry` (`component`, `durationMs`, `dark`, `gate`), `slideDurationMs()` |
| `R/RecapStage.tsx`, `R/useStageScale.ts` (new) | the 16:10 fit box, the scaled 1280 × 800 layer, `--recap-scale` |
| `R/RecapPlayer.tsx` (modify) | cover gate, per-slide duration, segments after the cover, `still`, media hold on demand |
| `R/slides/common.tsx`, `R/slides/style.ts` (modify) | `SlideProps`, shared reveal helpers |
| `R/slides/kit/` (new): `text.ts`, `vsplit.ts`, `fitLetter.ts`, `objpos.ts`, `HerText.tsx`, `SlideFrame.tsx`, `StagePhoto.tsx`, `chrome.tsx` | pure text / photo helpers and the shared slide chrome |
| `R/slides/Cover.tsx`, `FirstWords.tsx`, `HerDay.tsx`, `YearMap.tsx`, `Months.tsx`, `You.tsx`, `Reminders.tsx`, `ForYou.tsx`, `Voice.tsx`, `Letter.tsx`, `Stars.tsx`, `Sentence.tsx` (new, each with a test) | one component per slide key |
| `R/recapCopy.ts` (rewrite) | formatters (`monthDay`, `clockOfMinutes`, `durationOfSeconds`, `hourLabel`) and per-slide copy selectors returning `{ key, params }` |
| `R/RecapEntry.tsx`, `R/openingSlides.ts`, `R/Opening.tsx` (modify) | quiet card rule, end of play, opening payload in the v7 shape |
| `R/SlideGallery.tsx` (new, dev only) + `design/DesignPage.tsx` | the recap section of `?view=design` |
| `frontend/scripts/shoot-recap-gallery.mjs` (new) | headless screenshots of the gallery |
| `design/tokens/recap.ts` (new), `design/cssVars.ts`, `frontend/tailwind.config.js`, `utils/classnames.ts`, design tests, `docs/design/DESIGN_SYSTEM.md` | the recap stage tokens |
| `i18n/locales/{en,ja,zh-TW,zh-CN,yue}.json`, `i18n/recap.test.ts` | new `recap.*` keys, removal of 1.0 keys, parity test |
| Deleted | `R/slides/S01First.tsx … S13Oyasumi.tsx`, `StarDial.tsx` and their tests, `R/slides/pauseHold.test.tsx`, `titles.test.tsx`, `R/PosterView.tsx`, `R/posterCopy.ts`, `R/share/ShareDialog.tsx`, `ShareRenderer.ts`, `shareExport.ts`, `shareModel.ts` (with tests), `R/__fixtures__/payload.ts`, `recordingCanvas.ts` (if unused), `R/__fixtures__/contract/recap_payloads.json` |

Task order: 1 → 2 → 3 → 4 form a chain. 5 – 12 each need 4 and are independent of each other (run them one at a time: they share the locale files and the registry). 13 needs 5 – 12. 14 closes the wave.

---

### Task 1: Read payload v7 and remove recap 1.0

**Files:**
- Modify: `R/api.ts`, `R/contract.test.ts`, `R/slideRegistry.ts`, `R/RecapPlayer.tsx` (types only), `R/RecapPlayer.test.tsx`, `R/RecapEntry.tsx`, `R/RecapEntry.test.tsx`, `R/openingSlides.ts`, `R/Opening.test.tsx`, `R/recapCopy.ts`, `R/api.test.ts`, `R/share/sharePhotos.ts` (+ test), `features/memories/memoriesLog.ts` (+ test), `utils/clientLog.ts`, `backend/tests/fixtures/memories_log_codes.json`, the five locale files, `i18n/recap.test.ts`, `i18n/loadingUx.test.ts`, `i18n/memoriesCore.test.ts`, `i18n/memoriesNotify.test.ts`, `features/memories/MemoriesFeature.test.tsx`, `features/messages/MessagesFeature.tsx` (comment at ~127), `core/dialogs.style.test.ts`, `design/memoriesTokens.test.ts`, `design/tailwindTokens.test.ts`, `frontend/tailwind.config.js`, `utils/classnames.ts`, `docs/design/DESIGN_SYSTEM.md`
- Create: `R/__fixtures__/v7.ts`
- Delete: the files listed as deleted in the file structure

**Interfaces:**
- Consumes: `recap_v7.json` (`member_recaps.<case>`, `overview`, `years`); spec §9.
- Produces (`R/api.ts`): `RecapPayload` (`year`, `phase`, `tier`, `version: 7`, `member`, `period: RecapPeriod | null`, `faces`, `slides: RecapSlide[]`, `poster: RecapPoster | null`), `RecapPeriod`, `RecapPhoto`, `RecapSentence`, `RecapPoster`, the discriminated union `RecapSlide = { key: 'cover'; data: CoverData } | { key: 'first_words'; data: FirstWordsData } | … | { key: 'sentence'; data: SentenceData }` with one exported `…Data` type per key (`CoverData`, `FirstWordsData`, `HerDayData`, `YearMapData`, `MonthsData`, `YouData`, `RemindersData`, `ForYouData`, `VoiceData`, `LetterData` (a union on `mode`), `StarsData`, `SentenceData`), `RecapSlideKey`, `SlideDataOf<K>`. Field names and nullability exactly as the fixture and spec §9 (its Semantics list says which fields may be null). Mode- and kind-specific fields are modelled as unions, not optional keys: `YouData` on `mode` (`shift_month` exists only in `shift`), `SentenceData` on `mode` (`phrase_count` only in `phrase`, where the sentence's `date`, `message_id` and `member_path` are null), `LetterData` on `mode`, and `YearMapPin` on `kind` (`top_day` has `n`, `latest` has `time`, `letter` has `chars`; `thousandth`, `birthday`, `quiet`, `first` have neither). `RecapOverview` loses `christmas_open`.
- Produces (`R/__fixtures__/v7.ts`): `recapCase(name: RecapCaseName): RecapPayload` (a deep clone), `RECAP_CASES: RecapCaseName[]`, `slideOf<K>(recap, key): SlideDataOf<K>` (throws when absent), `withSlide<K>(recap, key, patch: Partial<SlideDataOf<K>>): RecapPayload`, `overviewFixture()`, `yearsFixture()`.
- Produces (`R/slideRegistry.ts`): `SLIDE_KEYS: RecapSlideKey[]` in slide order, `SLIDE_REGISTRY` typed for v7 keys and **empty** in this task (slides are registered by Tasks 5 – 12).

- [ ] **Step 1:** Write the new `contract.test.ts` first: it imports `recap_v7.json`, checks each member recap, the overview and the years list against the TS types with the existing `satisfies Shape<T>` technique (exact keys at run time), asserts that the slide keys seen across all cases equal `SLIDE_KEYS`, and that the variants the slides depend on are present (at least: every `you.mode`, every pin kind, both `letter` modes, both `sentence` modes, an `only_name` with a null `text`, a `cover` with a null `photo`, a member that is `final` and not `ended`, tiers `short` and `none`). Run it: it fails to compile against the 1.0 types.
- [ ] **Step 2:** Rewrite the types in `api.ts`; add `__fixtures__/v7.ts`; make the contract test pass.
- [ ] **Step 3:** Delete the 1.0 slides, `StarDial`, `PosterView`, `posterCopy`, the share dialog / renderer / export / model, their tests and the 1.0 fixtures. `slides/OpeningSlides.tsx`, `slides/common.tsx` and `slides/style.ts` stay (trim from the last two only what nothing imports any more). Reduce `share/sharePhotos.ts` to `frostImage` and what it needs (keep its tests for that part). Keep `posterImage.ts` and its test, `__fixtures__/fakeAudio.ts`, `logRecapPoster`.
- [ ] **Step 4:** `RecapEntry`: a member has a recap exactly when `slides.length > 0` (the quiet-member card otherwise — spec §9 Semantics); `playable()` no longer filters through the registry; the end of play returns to the member list and logs `recap_play` phase `end` as today (no poster view, no poster icon on the member row). `openingSlides.ts` builds its opening payload in the v7 shape. `RecapPlayer.tsx` changes types only; port `RecapPlayer.test.tsx` to fake slides passed through the `registry` prop with v7-shaped payloads, keeping every behaviour assertion (Task 3 changes behaviour).
- [ ] **Step 5:** `recapCopy.ts`: delete the `s01Copy … s13Copy` selectors and helpers only they used; keep the generic formatters still imported elsewhere.
- [ ] **Step 6:** i18n: delete `recap.s01 … s13`, `recap.share.*` and the 1.0 poster keys from all five locales and from the tests that pin them; rewrite `memories.home.recapDesc` in the five locales so it no longer mentions Christmas (zh-TW reference: 「她這一年對你說過的話，整理成一段回顧。」) and update `memoriesNotify.test.ts`; fix the stale comment in `MessagesFeature.tsx` and the mocked overview in `MemoriesFeature.test.tsx`.
- [ ] **Step 7:** Remove what the deletions orphan: log codes of the share dialog (`memoriesLog.ts`, `clientLog.ts`, `memories_log_codes.json`, and the backend test that reads it — run `uv run pytest -q -p no:cacheprovider backend/tests/test_client_log_api.py`), the `ShareDialog.tsx` entry of `core/dialogs.style.test.ts`, Tailwind animations and utilities that nothing uses any more (check each with a search in `frontend/src`; `fan-in` stays for Task 9 and whatever `slides/OpeningSlides.tsx` uses stays), their pins in `tailwindTokens.test.ts` / `classnames.ts`, the S08 mention in `memoriesTokens.test.ts`, and the paragraphs of `DESIGN_SYSTEM.md` that describe deleted 1.0 recap pieces.
- [ ] **Step 8:** Run `npx tsc --noEmit`, `npm run lint`, `npx vitest run` (whole frontend suite), `npx vitest run src/design/guard.test.ts`. All green; the suite shrinks by the deleted tests only.
- [ ] **Step 9:** Commit: `refactor(memories)!: read the recap 2.0 payload and drop the 1.0 slides`.

### Task 2: Recap stage tokens

**Files:**
- Create: `design/tokens/recap.ts`
- Modify: `design/tokens/index.ts`, `design/cssVars.ts` (static and group-scoped vars), `frontend/tailwind.config.js`, `utils/classnames.ts`, `design/tailwindTokens.test.ts`, `design/tokens/tokens.test.ts` (or a new `design/recapTokens.test.ts`), `design/DesignPage.tsx` (+ test), `docs/design/DESIGN_SYSTEM.md` (new section "Recap stage")

**Interfaces — Produces (Tailwind utilities, all backed by `--ds-recap-*` variables):**
- Type ladder, in px (design px: the layer is scaled) with a default line height: `text-stage-11` (1.5), `text-stage-12` (1.7), `text-stage-13` (1.6), `text-stage-14` (1.7), `text-stage-15` (1.8), `text-stage-16` (1.8), `text-stage-18` (1.9), `text-stage-22` (1.6), `text-stage-25` (1.6), `text-stage-30` (1.5), `text-stage-34` (1.42), `text-stage-38` (1.42), `text-stage-42` (1.42), `text-stage-46` (1.4), `text-stage-60` (1.1), `text-stage-72` (1.2), `text-stage-84` (1.05), `text-stage-132` (1), `text-stage-170` (1). Fixed px values, not the app's `--ds-font-*` variables.
- Letter-spacing: `tracking-stage-eyebrow` (.32em), `tracking-stage-meta` (.14em), `tracking-stage-tight` (−.02em).
- Group-scoped colours (from the active group's scale, through `groupTokenVars`): `bg-recap-tint` / `from-recap-tint` (step 100), `bg-recap-heat-1 … 4` (steps 200 / 300 / 500 / 700), also usable as `border-recap-heat-2`.
- Global colours: `recap-black` (#111111), `recap-highlight` (#ffe08a), `recap-cell-line` (#c9d3e4), `recap-letter-ink` (#33302b), `recap-on-dark-faint` / `-soft` / `-mid` / `-strong` (white at .12 / .28 / .55 / .75).
- Backgrounds: `bg-recap-warm`, `bg-recap-you`, `bg-recap-day`, `bg-recap-night`, `bg-recap-letter`, `bg-recap-scrim-side`, `bg-recap-scrim-bottom`, `bg-recap-scrim-top`, `bg-recap-hatch`, `bg-recap-mark` (the letter highlight band) — values as Ref §A.7 and §B (the group-coloured ones use `var(--ds-recap-tint)` / `var(--ds-accent)`).
- Radii: `rounded-recap-bubble` (30 30 30 8), `rounded-recap-ask` (20 20 20 6), `rounded-recap-bar` (10 10 4 4), `rounded-recap-card` (20).
- Shadows: `shadow-recap-card` (white cards and bubbles), `shadow-recap-print` (photos, tiles, notes, the letter sheet), `shadow-recap-ask` (accent-tinted), `shadow-recap-ring` (avatar and pinned-cell rings) — at most these four; map every reference shadow to the nearest one.
- Effects: `blur-recap-hero` (40px), plugin utilities `.text-shadow-recap` and `.mask-recap-fade`, animations `animate-recap-ring` (2.6 s, infinite) and `animate-recap-pulse` (1.8 s, infinite), both on `var(--ds-ease-standard)`.

- [ ] **Step 1:** Read `docs/design/DESIGN_SYSTEM.md` (token pipeline, "Memories keepsake surfaces") and how `design/tokens/memories.ts` reaches `cssVars.ts`, `tailwind.config.js`, `classnames.ts`, the token tests and `DesignPage.tsx`.
- [ ] **Step 2:** Write the failing tests: every utility above resolves to its `--ds-recap-*` variable with the stated value (pattern of `memoriesTokens.test.ts` / `tailwindTokens.test.ts`); the group-scoped variables change with the group; `cn()` keeps `text-stage-30` next to a colour utility (the `classnames` registry test).
- [ ] **Step 3:** Implement tokens, variables, Tailwind entries, `classnames` groups and plugin utilities. Colour literals live only in `design/tokens/recap.ts`.
- [ ] **Step 4:** Add the "Recap stage" block to `DesignPage` (type ladder, colours, backgrounds, radii, shadows) and the section to `DESIGN_SYSTEM.md` (what each token is for, the colour rule of this plan's Global Constraints, the 1280 × 800 grid).
- [ ] **Step 5:** `npx vitest run src/design src/utils`, `npx tsc --noEmit`, `npm run lint`. Commit: `feat(design): add the recap stage tokens`.

### Task 3: Landscape stage and the player's new rules

**Files:**
- Create: `R/RecapStage.tsx`, `R/useStageScale.ts`, `R/RecapStage.test.tsx`
- Modify: `R/RecapPlayer.tsx`, `R/RecapPlayer.test.tsx`, `R/slideRegistry.ts`, `R/slides/common.tsx`, `R/Opening.tsx` (+ test), `R/openingSlides.ts`

**Interfaces:**
- Produces: `STAGE_W = 1280`, `STAGE_H = 800`; `useStageScale(ref: RefObject<HTMLElement>): number`; `<RecapStage dark? slideKey paused reducedMotion>{layer}</RecapStage>` rendering `section[data-testid="recap-stage"]` (the 16:10 fit box, `rounded-xl`, clipped) and inside it `div[data-testid="recap-layer"]` (1280 × 800, centred, `transform: translate(-50%, -50%) scale(var(--recap-scale))`).
- Produces (`slideRegistry.ts`): `interface SlideEntry<D> { component: ComponentType<SlideProps<D>>; durationMs?: number | ((data: D) => number); dark?: boolean | ((data: D) => boolean); gate?: boolean }`, `DEFAULT_SLIDE_MS = 8000`, `slideDurationMs(slide, registry): number | null` (`null` for a gate).
- Produces (`slides/common.tsx`): `interface SlideProps<D> { data: D; recap: RecapPayload; nickname: string; serviceId: string; reducedMotion: boolean; paused: boolean; still: boolean; onStart?: () => void; onHoldForMedia?: () => void; onMediaEnd?: () => void }`. `RecapPlayer` gains the prop `serviceId: string` (passed by `RecapEntry` and `Opening`).

**Behaviour (spec §3):**
- The stage is as large as fits the pane at 16:10; the layer is scaled uniformly; `Atmosphere` stays behind it.
- A `gate` slide (the cover): no timer, no progress bar, no pointer zones; `onStart`, Space and → go to the next slide; ← does nothing; Esc closes as today.
- Timer per slide from `slideDurationMs`; the pause bank and the progress segment use that slide's duration.
- Progress: one segment per slide after the gate, drawn off the layer in the stage's chrome at `top 22`, `inset 40`, height 3, gap 6 (Ref §A.5) times `--recap-scale` (height at least 2 px, gap at least 3 px), above the slide; the light / dark variant follows the entry's `dark`. It keeps `role="progressbar"` semantics as today. The Pause / Close buttons stay outside the scaled layer.
- `still` is passed to slides (true when a slide was stepped to while paused); `paused` and `reducedMotion` as today.
- Media: the timer runs until the slide calls `onHoldForMedia()`; from then the player waits for `onMediaEnd()` (the existing `mediaHeld` handling when paused stays). `waitsForMedia` is removed from the registry.
- Opening slides keep working through `OPENING_REGISTRY` with the same entry type.

- [ ] **Step 1:** Rewrite the player tests for the rules above with fake slides through the `registry` prop: gate (no timer after any time; ▶ callback, Space and → advance; ← ignored; no progressbar role), per-slide durations (a 3 s and a 14 s fake slide), segment count = slides − gates, dark variant flag, `still` prop on a manual step while paused, hold-on-demand (timer suppressed only after `onHoldForMedia`, advance on `onMediaEnd`, held while paused), every existing key-guard / focus / reduced-motion / skip-log assertion kept. `RecapStage.test.tsx`: layer is 1280 × 800, scale variable is 1 without `ResizeObserver` and `min(W / 1280, H / 800)` with a stubbed observer. Run: they fail.
- [ ] **Step 2:** Implement `useStageScale`, `RecapStage`, the registry entry type and `slideDurationMs`, then the player changes. Remove `AUTO_ADVANCE_MS`.
- [ ] **Step 3:** `npx vitest run src/features/memories/recap`, `npx tsc --noEmit`, `npm run lint`, the guard test. Commit: `feat(memories)!: play the recap on a landscape stage with a cover gate`.

### Task 4: Slide kit, dev gallery and screenshots

**Files:**
- Create: `R/slides/kit/text.ts`, `vsplit.ts`, `fitLetter.ts`, `objpos.ts` (each with a `.test.ts`), `R/slides/kit/HerText.tsx`, `SlideFrame.tsx`, `StagePhoto.tsx`, `chrome.tsx` (with tests), `R/SlideGallery.tsx`, `frontend/scripts/shoot-recap-gallery.mjs`
- Modify: `R/recapCopy.ts` (+ test), `features/messages/utils/nickname.ts` (+ test), `features/memories/shared/MemoryText.tsx`, `design/DesignPage.tsx`, the five locale files (shared keys only), `frontend/package.json` (script `shoot:recap`), `frontend/.gitignore`

**Interfaces — Produces:**
- `features/messages/utils/nickname.ts`: new export `splitNickname(text: string): Array<{ text: string; placeholder: boolean }>` (both placeholder forms, empty parts dropped), built on the module's existing pattern; `shared/MemoryText.tsx` switches to it instead of its own copy of the pattern (behaviour unchanged, its tests keep passing).
- `text.ts`: `dlen(text: string, nickname: string): number` (Ref §B "Shared text helpers": ASCII 0.55, U+FE0F / U+200D / U+1F3FB–1F3FF 0, a nickname placeholder = the nickname's own width, else 1); `tokens(text): string[]` (a placeholder of either form as one token, else code points) — both on `splitNickname`.
- `vsplit.ts`: `vsplit(text: string, nickname: string): { lines: string[]; size: 25 | 30 | 34 | 38 | 42 | 46 }` — the algorithm of Ref §B.11.2 exactly (column count thresholds 9 / 20 / 34 / 50, target width, the no-break rules, STRONG / PARTICLE preferences, the deviation limit .45), the computed size floored to the ladder; `uprightDigits(line): Array<string | { tcy: string }>` (1–2 digit runs not next to alphanumerics).
- `fitLetter.ts`: `fitLetter(text: string, nickname: string): { columns: 1 | 2 | 'scroll'; size: 16 | 15 | 14 | 13 }` — Ref §B.9.2's `estLines` / `rows` with one column tried at 16 / 15 / 14, then two balanced columns at 15 / 14 / 13, else `'scroll'` at 14.
- `objpos.ts`: `objectPosition(photo: RecapPhoto, boxW: number, boxH: number, fx?: number, fy?: number): string` (Ref §B "objpos"; `'50% 25%'` when `face`, `w` or `h` is null), `isLandscape(photo): boolean` (`w ≥ h × 1.15`; unknown size counts as landscape).
- `HerText.tsx`: `<HerText text nickname as? className? />` — a thin wrapper over the existing `shared/MemoryText` (`lang="ja"`, both placeholder forms, `underlineNickname`) that adds the reading serif; `<HerVertical lines nickname size />` for vertical text (upright digits, the vertical nickname mark; it tokenises with `tokens`, because `MemoryText` cannot set digits upright).
- `SlideFrame.tsx`: `<SlideFrame variant="paper" | "warm" | "you" | "day" | "night" | "letter" | "black" slideKey>` — the absolute 1280 × 800 root with the background token and the dark text context.
- `chrome.tsx`: `<Eyebrow>`, `<SlideTitle size>`, `<SlideSub>`, `<Stamp>` (dates / meta) — the shared typography of Ref §A.4 on the ladder.
- `StagePhoto.tsx`: `<StagePhoto photo boxW boxH fx? fy? className? />` — an `img` with `object-fit: cover`, the focus from `objectPosition`, a paper placeholder with the `ImageOff` icon on error or when `photo` is null.
- `recapCopy.ts`: `monthDay(date, t)`, `monthDaySlash(date)`, `clockOfMinutes(min)` (mod 24 h, `H:MM`), `clockOfTime(hhmm)` (a served `HH:MM` shown as `H:MM`), `durationOfSeconds(s, t)`, `hourLabel(h, t)`; shared keys `recap.common.*` in five locales.
- `SlideGallery.tsx` (dev only, rendered by `DesignPage` under `?view=design`, section id `recap-gallery`): for each fixture case and each of its slides whose key is registered, a labelled 1280 × 800 stage (still, not paused) with fixture media URLs replaced by generated SVG data-URI pictures (pattern of `memoir/PostcardPreview.tsx`: no files, no colour literals — use the token exports); query `?view=design&recap=<case>&slide=<key>` renders that one slide alone at 1280 × 800 with no page chrome.
- `scripts/shoot-recap-gallery.mjs`: starts nothing itself; given `--base http://localhost:5173` and optional `--case` / `--slide`, uses `@playwright/test`'s `chromium` headless to save `frontend/.recap-shots/<case>-<key>.png` (viewport 1280 × 800). Add `frontend/.recap-shots/` to `.gitignore`.

- [ ] **Step 1:** Failing unit tests for `dlen`, `tokens`, `vsplit` (one case per column count; a break never before a small kana or closing bracket, never inside an ASCII word, never splitting the placeholder; preference for 、 and particles; size per ladder), `uprightDigits`, `fitLetter` (short → one column at 16; medium → two columns; a text beyond capacity → `'scroll'`), `objectPosition` (null face; face left / right / centre; no overflow → 0 %), `isLandscape`, the formatters in the five locales.
- [ ] **Step 2:** Implement the pure modules; tests pass.
- [ ] **Step 3:** Failing component tests: `HerText` (lang, serif class, nickname marked once per placeholder, both placeholder forms, an emoji-only text), `HerVertical` (one block per line, a two-digit number wrapped upright), `SlideFrame` variants (background class per variant, dark flag), `StagePhoto` (focus style, placeholder on error and on null).
- [ ] **Step 4:** Implement the components; add the gallery section and the script; run the script once against `npm run dev` (background, port 5173) to prove it writes a PNG of the empty gallery, then stop the dev server.
- [ ] **Step 5:** `npx vitest run src/features/memories/recap src/design`, `npx tsc --noEmit`, `npm run lint`, the guard test. Commit: `feat(memories): add the recap slide kit and a dev gallery`.

---

### Slide tasks 5 – 12: common procedure

Each slide task builds the components named in its heading. For every slide:

1. Read its section of the slide reference (composition, typography, strings, data, states, thin data) and the Decisions preface.
2. Write the failing test file `R/slides/<Name>.test.tsx`: renders from `recapCase(…)` through `slideOf`; asserts her words (with `lang="ja"` and the nickname substituted), each narration variant by its key's zh-TW text **and** that the variant is selected by the documented condition (use `withSlide` to flip one field), numbers and dates as formatted, nothing rendered for a null field, the thinnest valid data, `still` / reduced motion / paused states where the slide has motion, and that no element carries a hard-coded string (render under `ja` or `en` once and assert the narration changed while her words did not).
3. Implement the component in `R/slides/<Name>.tsx` with the kit, tokens and design px of the reference; add its copy selector to `recapCopy.ts` (returning `{ key, params }`) with tests for every branch.
4. Add the keys to all five locales and to the key list of `i18n/recap.test.ts`.
5. Register the slide in `SLIDE_REGISTRY` (`durationMs`, `dark`, `gate` as stated).
6. Start `npm run dev` in the background, run `npm run shoot:recap -- --slide <key>`, **open each PNG** (Read tool) for every fixture case that has the slide and compare with the reference section: nothing overflows or overlaps, text sizes follow the fit rules, thin cases look intentional. Fix what is off; stop the dev server. List the screenshots you looked at in your report.
7. `npx vitest run src/features/memories/recap src/i18n`, `npx tsc --noEmit`, `npm run lint`, the guard test. Commit with the subject given in the task.

### Task 5: `cover` and `first_words`

**Files:** Create `R/slides/Cover.tsx`, `Cover.test.tsx`, `FirstWords.tsx`, `FirstWords.test.tsx`. Modify `R/slideRegistry.ts`, `R/recapCopy.ts` (+ test), locales, `i18n/recap.test.ts`.

**Interfaces:** Consumes `SlideProps<CoverData>` / `SlideProps<FirstWordsData>`, kit, tokens. Registers `cover: { component: Cover, gate: true }`, `first_words: { component: FirstWords }`.

- `Cover` (Ref §B.0): photo column 560 × 800 (a tinted panel when `photo` is null), year numeral `text-stage-132`, title, the period line (the "subscribed" variant when `period.days_subscribed` is smaller than the number of days from `period.start` to `period.end`, i.e. some days were not subscribed), the tail line chosen from `period.ended` and `phase` (ended → "until"; not ended and `partial` → "keeps growing"; not ended and `final` → no tail), the primary ▶ button calling `onStart`, the hint, the film strip of `film` (omitted when empty). Group name from `getServiceDisplayName(serviceId)`. `video` is ignored in R2 (always null).
- `FirstWords` (Ref §B.1): date numeral and time, the title variant by `new_year`, the sub-line with `period.end` and `count_from`, the bubble with her text sized by its substituted code-point length (≤ 12 → 46, ≤ 30 → 38, ≤ 56 → 30, else 22), avatar and name.
- Commit: `feat(memories): add the recap cover and first-words slides`.

### Task 6: `her_day` and `year_map`

**Files:** Create `R/slides/HerDay.tsx`, `YearMap.tsx` and tests. Modify registry, copy, locales, key list.

**Interfaces:** Registers `her_day: { component: HerDay }`, `year_map: { component: YearMap }`.

- `HerDay` (Ref §B.2): the day-sky background, the 24 columns in the order 5 … 23, 0 … 4 with heights from `hours` (min 3, peak 250), marked bars for the peak and each phrase hour, the title from `hourLabel(peak_hour)`, the range / around sentence from the two medians (range when ≥ 90 min apart; no sentence when they are null), one greeting sentence chosen from which of `ohayo_days` / `oyasumi_days` are non-null (keys `greetBoth`, `greetMorningOnly`, `greetNightOnly`), the また明日 sentence when `mata_ashita_days` is non-null (her phrase inside it carries `lang="ja"` through `Trans`), up to three phrase cards, the no-phrase sentence when `phrases` is empty.
- `YearMap` (Ref §B.3): one row per month `month_from … month_to`, 31 cells (large cells when ≤ 8 rows), cell state from `counts`, `quartiles`, `off`, `star_days`, the period and `phase` (level 1 – 4, no message, not subscribed, before the period, not yet, day does not exist, pinned with its number, ★ mark), the foot line (the "subscribed" variant when `off` is non-empty), the legend items that apply, and the pin cards: pins sharing a date merge into one card (labels joined, first non-null quote); the `quiet` pin shows the narration note instead of a quote; a pin with `quote: null` shows its label only. Cells are not focusable; the grid has one accessible summary (`aria-label` from the foot line).
- Commit: `feat(memories): add the recap day and year-map slides`.

### Task 7: `months`

**Files:** Create `R/slides/Months.tsx`, `Months.test.tsx`. Modify registry, copy, locales, key list.

**Interfaces:** Registers `months: { component: Months, durationMs: (d) => 1500 * d.cells.length + 2000 }`.

- Grid state (Ref §B.4): 6 columns above six cells, else one row; photo or tinted tile, month numeral, her line (two lines, clamped); figure width capped at 180.
- Playing state: one cell at a time for 1.5 s each (photo left 560 × 800, numeral `text-stage-132`, her line `text-stage-30`, the thumbnail strip with past / current / future states), then the grid for the last 2 s. The slide runs its own clock from mount. While `paused` the clock stops and the grid is shown (so every month can be read); resuming continues with the month it stopped at. With `still` or `reducedMotion` the clock never starts and the grid is shown at once. Test the clock with fake timers: cell index over time, grid and held clock on pause, the same month after resume, grid at the end, grid immediately when `still`.
- Commit: `feat(memories): add the recap months slide`.

### Task 8: `you` and `reminders`

**Files:** Create `R/slides/You.tsx`, `Reminders.tsx` and tests. Modify registry, copy, locales, key list.

**Interfaces:** Registers `you: { component: You }`, `reminders: { component: Reminders }`.

- `You` (Ref §B.5): the big call from `mode` and `forms` (one / two / shift with the arrow icon), sized on the ladder as the largest of 72 / 60 / 46 / 42 / 38 not above `floor(430 / bigLen)` (38 when none is), where `bigLen` is the forms' `dlen` after nickname substitution plus 2 for one form, 4 for two, 5 for a shift; the title by mode — nickname modes use the **form's own count** `form_counts[0]`, and the three nickname variants (honorific suffix / other suffix / bare name) as in the reference; `shift` uses `shift_month`; `two` and `pronoun` choose the "never" / "rarely" variant from `nickname_count`; the asks sentence and topic pills when `asks` is non-null (pills only with ≥ 2 topics, lucide icons per Ref §D.3), else the sub-line; the only-name sentence when `only_name` is non-null; up to six bubbles in date order with the alternating tilt, the `only_name` example merged in by date as a dashed bubble when fewer than six and its `text` is non-null. Counts of forms are occurrences: the copy says "times" and never relates them to `you_sentences`.
- `Reminders` (Ref §B.6): two columns of cards (topic icon, label, count, her line sized 25 / 22 / 18 by `dlen`, date); with three cards the third spans both columns.
- Commit: `feat(memories): add the recap you and reminders slides`.

### Task 9: `for_you` and `stars`

**Files:** Create `R/slides/ForYou.tsx`, `Stars.tsx` and tests. Modify registry, copy, locales, key list.

**Interfaces:** Registers `for_you: { component: ForYou }`, `stars: { component: Stars }`.

- `ForYou` (Ref §B.7): two or three tilted prints (photo 304 × 380, her caption clamped to three lines, date), the existing `fan-in` entrance.
- `Stars` (Ref §B.10): the total with a ★, the by-type line (only types present, in the order picture, video, voice, text), up to six tiles (photos then her texts); three tiles form one row with capped height.
- Commit: `feat(memories): add the recap for-you and stars slides`.

### Task 10: `voice`

**Files:** Create `R/slides/Voice.tsx`, `Voice.test.tsx`. Modify registry, copy, locales, key list, `features/memories/memoriesLog.ts` if a code is new (with the fixture JSON and whitelist).

**Interfaces:** Registers `voice: { component: Voice, dark: true }`. Consumes `onHoldForMedia`, `onMediaEnd`, `createAudioElement`, `useVoicePlayback`, `logRecapPlay`, `__fixtures__/fakeAudio.ts`.

- Ref §B.8: the minutes numeral `text-stage-170`, the title, the night sentence when `night_count` is non-null, the longest call, the call card (avatar with rings, name, the status line with `pick.date`, `pick.time` and its duration, decline and answer buttons, the hint by `pick.why`).
- Behaviour: answer starts the audio of `pick.media_url`, calls `onHoldForMedia()`, toggles to pause; the audio's end (or decline, or an error) calls `onMediaEnd()` once; the player's Pause pauses the audio and resume continues it; the buttons are `pointer-events-auto`, disabled while the player is paused; no `media_url` → answer disabled and the slide plays its 8 s; leaving the slide stops the audio and releases the voice-playback claim. Rings and pulse stop when paused, `still` or reduced motion. Logs `voice_start` / `voice_end` / `voice_error` as the 1.0 voice slide did.
- Tests with `fakeAudio`: every transition above, single `onMediaEnd`, claim released on unmount.
- Commit: `feat(memories): add the recap voice slide`.

### Task 11: `letter`

**Files:** Create `R/slides/Letter.tsx`, `Letter.test.tsx`. Modify registry, copy, locales, key list.

**Interfaces:** Registers `letter: { component: Letter, durationMs: (d) => (d.mode === 'letter' ? 14000 : 8000) }`.

- Letter mode (Ref §B.9): date numeral, the title with `chars`, the ★ line when `favorited`, the sheet with her text in the columns and size from `fitLetter`, highlights cut at the UTF-16 offsets of `highlights` **before** nickname substitution (each piece then goes through `HerText`), `（中略）` muted and never highlighted, the polaroid with `photo` and its own month when present. `'scroll'` renders one scrollable column with pointer events on.
- Notes mode: two or three tilted notes with dates and the notes title.
- Tests: offsets with an emoji outside the BMP before a highlight (fixture case), a highlight containing the nickname, no polaroid, each fit outcome, both modes' durations through `slideDurationMs`.
- Commit: `feat(memories): add the recap letter slide`.

### Task 12: `sentence`

**Files:** Create `R/slides/Sentence.tsx`, `Sentence.test.tsx`. Modify registry, copy, locales, key list.

**Interfaces:** Registers `sentence: { component: Sentence, dark: true }`.

- Ref §B.11: landscape hero full-bleed with the side and bottom scrims, or a portrait hero beside a blurred copy of itself (`isLandscape`); her sentence vertical through `vsplit` / `HerVertical` on the right (R2 never flips: `face` is null); the member name and the date (`sentence` mode) or the "said {n} times" line (`phrase` mode, `phrase_count`); the "★ you starred this one" label when `sentence.favorited` in `sentence` mode. No action chips in R2.
- Tests: both modes, landscape and portrait heroes (fixture cases), one to five columns by length, the ★ label rule, a hero with unknown size.
- Commit: `feat(memories): add the recap closing sentence slide`.

---

### Task 13: Entry, parity and docs

**Files:** Modify `R/RecapEntry.tsx` (+ test), `R/contract.test.ts`, `i18n/recap.test.ts`, `features/memories/memoriesLog.test.ts`, `docs/design/DESIGN_SYSTEM.md`, the spec (§10 frontend paragraph), `R/SlideGallery.tsx`.

- [ ] **Step 1:** Failing tests: a contract test that every key of `SLIDE_KEYS` is registered and that every fixture case renders every one of its slides without a console error (mount each through `RecapStage` at scale 1); a locale parity test — the set of keys under `recap.` is identical in the five locales and no value is empty; `RecapEntry`: playing a member whose payload has slides shows the cover gate first; a payload with `slides: []` shows the quiet-member card for tiers `short`, `none` and for a `full` member under the four-slide floor; the end of play returns to the list.
- [ ] **Step 2:** Fix whatever the tests expose; remove dead exports left in `recapCopy.ts`, `slides/common.tsx` and `slides/style.ts`.
- [ ] **Step 3:** Update `DESIGN_SYSTEM.md` (recap type roles now point at the kit; the slide list) and the spec's §10 frontend paragraph to the files that exist.
- [ ] **Step 4:** Whole frontend: `npx tsc --noEmit`, `npm run lint`, `npx vitest run`, `npm run build`. Commit: `test(memories): pin the recap slide registry and locale parity`.

### Task 14: Wave verification (controller)

- [ ] Whole frontend suite, `tsc`, lint, `npm run build`; backend suite untouched since the last R1 run except the log-codes fixture (`uv run pytest -q -p no:cacheprovider backend/tests/test_client_log_api.py`).
- [ ] Shoot the whole gallery and look at every slide of every fixture case.
- [ ] Real data, Windows side, read-only on the archive: serve this branch's backend and built frontend against the verify data copy, open the recap for at least four members (the fullest, a pronoun-shift member, a phrase-fallback member, a thin one), screenshot every slide through CDP and compare with the approved previews; repeat the cover, `letter` and `sentence` slides at the minimum window (960 × 640) and at device scale 1.25 and 1.5. Record the result in the ledger.
- [ ] Final whole-branch review of the wave's range on the most capable model, one fix round, then continue with the next wave on the same branch (no push or PR without the owner).
