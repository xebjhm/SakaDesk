# Recap 2.0 — R3b: what the faces data shows on screen (frontend) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show on screen what wave R3 puts in the payload. The entry screen says that photos are being chosen while one member's recap is built (up to 12 s on a first open). The cover plays the fan's ★ video when `cover.video` is served. The closing sentence moves to the side of the hero photo away from her face, by the same rule the backend used to pick that photo.

**Architecture:** No payload change and no new API. (a) The member wait in `RecapEntry` becomes `RecapPreparing`: a `StatusBlock` with recap copy on the design system's own wait timing (`motion.loading`). The finished payload is held for `settleDelay` (`design/loading.ts`), so a revealed wait never flashes. (b) A new `CoverVideo` plays the clip over the cover photo. It uses the app's media-element helpers (`core/media/mediaElement.ts`) and the existing `/api/content/media/…` route, and it carries its own pause control. (c) A pure kit module, `slides/kit/textSide.ts`, ports R3's `recap_photos.text_overlap` geometry. Both copies are pinned by one table of cases, `backend/tests/fixtures/recap_text_side.json`, which a frontend test and a backend test both read. `Sentence.tsx` uses the module to flip its text, its two scrims and its meta block. Wave R4's poster can import the same module.

**Tech Stack:** React 18 + TypeScript, Vite, Tailwind (design tokens under `frontend/src/design/`), i18next (five locales), vitest + Testing Library + msw, lucide-react, Playwright's headless Chromium for the dev screenshots. One backend test file (pytest) reads the shared side table.

**Sources:**
- Spec: `docs/superpowers/specs/2026-12-17-recap-2-design.md`: §6.3 (hero: text overlap), §6.4 (cover video), §6.5 (store, worker, the "choosing photos" stage, the 12 s budget), §7 table, §7.11 (`sentence`: "on the side of the hero photo away from her face"), §8.1 / §8.2 (poster placement, for R4), §9 (payload; `faces`, `cover.video`, `Photo.face`), §12 (logging, i18n, design system), §13 (verification).
- Slide reference: `docs/superpowers/specs/2026-12-17-recap-2-slide-reference.md`, **Ref §B.0** (cover: the optional video, the `.live` badge, `recap.cover.live`) and **Ref §B.11** (sentence: `flip`: text at left 84, scrim mirrored, meta at right 56; face aim `.66`).
- R2 plan (format, conventions): `docs/superpowers/plans/2026-12-17-recap-2-r2-stage-slides.md`.
- R3 plan (backend, the data this wave reads): `docs/superpowers/plans/2026-12-17-recap-2-r3-faces.md`: Decision 2 (face boxes in fractions), Controller amendment 9 (this wave sits between R3 Task 9 and Task 10), Task 5 (`text_overlap`, `TEXT_SIDES`, `FACE_HALF`, `SIDE_MARGIN`, `Video`, `pick_video`, `photo_json`), Task 7 (`faces` state, the 12 s wait, contract case `faces_ready`).

**Depends on R3 (not built when this plan was written; marked ⟂R3 where used):**
- ⟂R3 Task 5: `backend/services/memories/recap_photos.py` `text_overlap(p: Photo) -> float`, with `STAGE_W, STAGE_H = 1280, 800`, `TEXT_SIDES = ((0.34, (0.64, 1.0)), (0.66, (0.0, 0.36)))`, `FACE_HALF = 0.68`, `SIDE_MARGIN = 0.05`, and the right side tried first and kept unless the left overlaps at least `SIDE_MARGIN` less. `photo_json` serves `face` as `{x, y, w, h}` in fractions of the picture (her box, else the largest counted face), rounded to four places, and `null` without a box or a size.
- ⟂R3 Task 5: `cover.video` = `{media_url, start, end, focus: {x, y}}` (seconds of the clip; focus in fractions of the frame) or `null`.
- ⟂R3 Task 7: the payload's `faces` is `"ready" | "partial" | "unavailable"`. `build_member_recap` may wait up to `FACE_WAIT_S = 12.0` s, counted from the request's start. `recap_v7.json` gains the case `faces_ready`, whose `cover.video` is not null.
- If R3 is not yet merged into the branch when a task starts, stop and report: do not stub R3's names.

## Global Constraints

- **Design grid.** Slides are laid out in design px on the 1280 × 800 layer (`STAGE_W`, `STAGE_H` in `R/useStageScale.ts`). Positions and sizes use Tailwind's arbitrary position and size utilities (`left-[18px] bottom-[18px]`), which the design guard allows. Type sizes, radii, shadows, colours, gradients, letter-spacing, blur, durations and animations use named tokens only. Text inside the scaled layer uses the stage ladder (`text-stage-N`). Paddings, margins and gaps use the default spacing scale.
- **Design guard.** Every new or changed file has **zero** hits in the three ratchets of `frontend/src/design/guard.test.ts` (style, loading, drift). That means no hex / `rgb()` / `hsl()` literals; no arbitrary `text-[…]`, `rounded-[…]`, `shadow-[…]`, `p-[…]`, `m-[…]` or `gap-[…]`; no named palette classes; no Tailwind default font sizes; no `z-40` / `z-50` / `z-[…]`; no arbitrary leading, tracking, duration or blur; no inline `style` that carries a colour. No baseline file gains an entry. No hand-built loading indicator: waits go through `StatusBlock`.
- **Colour.** Group colour only for identity, data state and the one primary action (the cover's ▶). The video badge uses `bg-recap-badge` (the scrim navy at .7, a recap token) with `text-viewer`, and carries an `overlay` button (after review: the viewer-control glass, white at .2, cannot be read on a white photo). Scrims keep their navy tokens.
- **Her words** keep `lang="ja"`, the reading serif and nickname substitution through the kit (`HerText` / `HerVertical`). Narration never carries `lang="ja"`.
- **i18n.** No hard-coded user-facing string. Each new key exists in `en`, `ja`, `zh-TW`, `zh-CN` and `yue` (`frontend/src/i18n/locales/*.json`) and in the key lists of `frontend/src/i18n/recap.test.ts`. zh-TW is the reference wording, and Ref §B.0's `你收藏的影片` is quoted exactly. Every locale uses the same register: warm and plain, no added exclamation marks, and never claiming more than the app knows. In particular, the wait copy never says that faces were found, that she was recognised, or that the photos are good. It says only that photos are being chosen, which every build does.
- **No new npm package.** Media through `core/media/mediaElement.ts` (`useMediaSource`, which releases on unmount); waits through `StatusBlock` and `design/loading.ts`.
- **Invented data only** in tests, fixtures and gallery variants: no real member name, nickname or message text, and nothing about the owner's archive. The shared side table holds geometry only.
- **Logging.** Frontend decisions go through the recap log helpers in `features/memories/memoriesLog.ts` (`logRecapLoad`, `logRecapPlay`). They carry codes, ids and numbers only, never her text, a URL or a name. A new code value is added to its `as const` list in `memoriesLog.ts`, to `backend/tests/fixtures/memories_log_codes.json` (keyed `event.field`) and to `emitted()` in `memoriesLog.test.ts`, all in the same commit. The commit then runs `uv run pytest -q -p no:cacheprovider backend/tests/test_client_log_api.py`. Field names stay inside `ClientLogFieldKey` (`utils/clientLog.ts`). This wave uses `kind` and `wait_ms`, which already exist, so `clientLog.ts` does not change.
- **Motion.** Nothing autoplays under reduced motion or `still`. Slide animations keep going through `heldAt` / `heldReveal` (`slides/style.ts`). The video fades in with `transition-opacity duration-glide ease-standard motion-reduce:transition-none`.
- **Keyboard and screen reader.** The cover's ▶ stays the first focusable control on the cover: the video's button comes after it in the DOM. Space on a focused button presses that button (`keyIsOurs` in `RecapPlayer.tsx` already leaves it alone). The video element is `aria-hidden` and `tabIndex={-1}`. The wait is a `role="status"` region whose label, slow line and very-slow line are announced, as `StatusBlock` already does.
- **Tests.** vitest + Testing Library. The fixture loader `R/__fixtures__/v7.ts` (`recapCase`, `slideOf`, `withSlide`). jsdom's media methods are mocked globally in `src/__tests__/setup.ts` (`load`, `play` resolves, `pause`).
- **Commands** (from `frontend/`; return to the worktree root afterwards): `npx vitest run <paths>`, `npx tsc --noEmit`, `npm run lint`, `npx vitest run src/design/guard.test.ts`. Backend: `uv run pytest -q -p no:cacheprovider <paths>` from the worktree root. Commits: `uv run git commit` from the worktree root (a bare `git commit` fails: pre-commit is not on PATH), Conventional Commits per `docs/DOC_FORMATS.md` (subject ≤ 72 characters, imperative, no trailing period), files staged by name, the `Co-Authored-By:` line of the implementer's attribution reminder. No CHANGELOG edit in this wave: the recap 2.0 entry is rewritten once, at the branch's PR.
- **Dev server and shots** (slide and entry tasks): `npm run dev -- --port 5173 --strictPort` in the background, then the `npm run shoot:recap -- …` commands of the task. **Open every PNG** with the Read tool, fix what is off, and stop the dev server. List the screenshots looked at in the report. Shots land in `frontend/.recap-shots/` (git-ignored).
- **WSL filesystem safety (mandatory):** never run `find /`, or any recursive search or scan (`find`, `bfs`, `grep -r`, `rg`, `fd`, `du`, `ls -R`, `tree`, `**` globs), that starts at `/` or under `/mnt/c` or another `/mnt/<drive>`. Searches stay inside the worktree (`/home/xtorker/repos/Project-Saka/SakaDesk-recap2`), exclude `node_modules`, use `-xdev` on `find` and `timeout 60` on anything that may run long. Never read or write under `/mnt/c` in these tasks.
- **Zero drift.** `docs/design/DESIGN_SYSTEM.md`, the slide reference, the spec and code comments change in the commit that changes what they describe. That includes the R2 comments that say "never flips", "always null until R3" and "ignored in R2".

## Decisions taken for this wave

1. **(a) No progress API.** The spec (§6.5) asks for a "choosing photos" stage, not for progress. The frontend cannot tell a 12 s face wait from a slow text build, and nothing serves that difference. So the stage says only what every build does: it chooses photos. Timing is the design system's (`motion.loading`: nothing for 200 ms, a visible label from `reveal`, a slow line from 3 s, from 10 s an explanation and a way back to the list). There is no recap-only timer. The R3 plan's "about a second" is met by the label being on screen from 200 ms. The `minVisible` hold (`settleDelay`) is new for this wait: it keeps a wait that has been revealed from flashing away under 400 ms. A load under 200 ms shows nothing at all. `RECAP_TIMEOUT_MS` (30 s) already covers 12 s plus the build.
2. **(a) A way out at 10 s.** `RecapPreparing` passes `onCancel` (the list), so the very-slow stage shows a ghost "Back" button instead of an indeterminate bar. Leaving aborts the request (the effect's cleanup), and `StatusBlock` logs `ui_wait` `cancelled`.
3. **(b) Media route.** `cover.video.media_url` is the `/api/content/media/<service>/<rest>` route (`archive_urls.media_url`, `MEDIA_PREFIX = "/api/content/media/"`). That route answers a `<video>`'s `Range` request with a bounded `206` (at most `MEDIA_RANGE_CAP` = 2 MiB per response, so a paused clip never holds one of WebView2's six connections). It answers a request without `Range` with the whole file (`200`). `.mp4` is served as `video/mp4`, `.mov` as `video/quicktime`, `.webm` as `video/webm` (`passive_media.INLINE_MEDIA_TYPES`), with `nosniff`. The CSP allows `media-src 'self'`. So seeking to `start` works. A clip that WebView2 cannot decode (HEVC in a `.mov`, for example) fires `error`, and the cover keeps its photo.
4. **(b) Looping `[start, end]`.** The element has no `loop` attribute. On `loadedmetadata` it seeks to `start`. On `timeupdate` at or past `end`, and on `ended`, it seeks back to `start`. The wrap is as fine as `timeupdate` (about 4 Hz), which is enough for a muted ambient clip. The source is bound through `useMediaSource`, which releases it on unmount: leaving the cover stops the download.
5. **(b) Who may play it.** The clip autoplays only when the cover is shown normally: no reduced motion, not `still`, not paused, and the window visible. Reduced motion and `still` draw the photo and the badge, and the badge's button lets the fan start the clip on purpose. The clip is ambient motion that lasts more than 5 s, so it always has a pause control (WCAG 2.2.2): the badge's button. A hidden window (`visibilitychange`) pauses it, and showing the window again resumes it if the fan had not paused it. The cover never shows the player paused (it is a gate), but a `paused` cover (the gallery's player page) holds the clip.
6. **(b) Fade.** Ref §B.0 asks for opacity 0 → 1 in 0.6 s on `playing`. The nearest named duration is `glide` (400 ms). No new token.
7. **(c) One source of truth for the side: the frontend recomputes R3's geometry.** The table below compares the two options. A backend-served side would also need a contract change: `contract.test.ts` checks exact keys, and `recap.py` says a changed contract bumps `PAYLOAD_VERSION`. That means `version: 8`, renaming `recap_v7.json` and `v7.ts`, and editing every test that names them, plus a `RULES_VERSION` bump. The frontend must measure sides anyway: R4's pickers put the sentence on photos the backend did not place ("another photo"), and the poster has its own layout. So the geometry lives in `slides/kit/textSide.ts`, and a shared table of cases is tested by `textSide.test.ts` and by a new backend test against `text_overlap`.

   | | Frontend recomputes (chosen) | Backend serves `text_side` |
   |---|---|---|
   | Payload | none | new field: `PAYLOAD_VERSION` 7 → 8, fixture and loader renamed, `version` literal, spec §9 |
   | Backend | one test reading a JSON table | `recap_slides.py` change, `RULES_VERSION` + 1, ratchet re-pin |
   | Drift risk | two ports of ~25 lines, held equal by one table both test suites read | none for the slide; the R4 picker and poster still need a frontend copy |
   | R4 | imports `textPlacement` / `TEXT_SIDES` | must still compute for "another photo" and the poster |
8. **(c) When the side applies.** Only to a landscape hero as the slide draws it (`isLandscape`: `w ≥ 1.15 h`, unknown size counts as landscape). A portrait hero stands at the left with the text over its blurred copy on the right, so it never flips. Without a face box, or without a size, the text stays right, as in R2. The 4-decimal rounding of served fractions can move the result only when a photo's two overlaps differ by `SIDE_MARGIN` within about 10⁻⁴. That is accepted.
9. **(c) Mirroring the scrims.** Both scrims are mirrored with `-scale-x-100` on their own boxes. The column box sits at `left-0` instead of `right-0`, and the corner box keeps `inset-0`. The gradients, their contrast proofs (`recapTokens.test.ts`) and the tokens stay as they are, with no new background token. The meta block moves to `right-[56px]`, right-aligned.

## Controller amendments (2026-12-17, after reviewing the draft)

Each item is binding and is repeated in the dispatch of the task it touches. They settle the eight open points at the end of this plan.

1. **One source of truth for the side (open point 1): accepted as drafted.** The frontend recomputes; `backend/tests/fixtures/recap_text_side.json` pins both ports.
2. **The hero pick and the slide use one landscape test (open point 2).** R3 Task 5 is amended (R3 plan, controller amendment 10): `_hero_score` gives the landscape bonus and the text-overlap penalty only to a photo that fills the stage, `w >= HERO_FILL_RATIO * h` with `HERO_FILL_RATIO = 1.15`, the same test as `isLandscape` in `slides/kit/objpos.ts`. Task 3 of this plan adds the pin: the shared table gains a case `near_square` (`w` 1100, `h` 1000, a face under the right text zone), for which the frontend test expects `sentenceLayout(...).layout === 'portrait'` and the backend test expects `_hero_score` to equal `base_score + nearness` (no bonus, no penalty). If Task 3 finds R3 built without the amendment, stop and report.
3. **Wait timing (open point 3): the design system's 200 ms / 3 s / 10 s.** No recap-only timer.
4. **Back at 10 s (open point 4): accepted.**
5. **Cover clip controls (open point 5): accepted.** The pause / play control and "no autoplay under reduced motion or `still`" go into spec §6.4 as Task 2 writes them.
6. **A clip WebView2 cannot decode (open point 6): accepted as drafted.** The cover keeps the photo and logs `media_error`; R3 Task 10 counts that code on real data. A backend skip rule is written only if the count is not zero.
7. **Fade (open point 7): `duration-glide`.** Ref §B.0 is updated to say so (Task 2 already does).
8. **Poster (open point 8): recorded for the R4 plan.** R4 imports `TEXT_SIDES` from `kit/textSide.ts` and keeps §8.2's own acceptance test; the R4 plan must not call the two "the same rule".
9. **★ wording follows the app.** Before writing `recap.cover.live`, look up how each locale already names the ★ list (the favourites keys in the five locale files) and use that word; the table's wording stands where it already matches. zh-TW stays `你收藏的影片` (Ref §B.0).
10. **A real clip is never checked on the dev server.** The gallery draws the cover still and with an empty URL, so playback, the seek to `start`, the loop and the crop are checked on the Windows verify build in R3 Task 10 (Task 5 of this plan hands that over). Do not add a video file to the repository for a test.

## File structure

All paths under `frontend/src/` unless they start with another top folder. `R/` = `features/memories/recap/`.

| File | Task | Responsibility |
|---|---|---|
| `R/RecapPreparing.tsx` (new, + test) | 1 | the member wait: recap label, slow and very-slow lines, Back |
| `R/RecapEntry.tsx` (+ test) | 1 | uses `RecapPreparing`, holds a revealed wait (`settleDelay`), logs `faces` and the wait |
| `R/api.ts` | 1, 2 | `RECAP_FACES` (the `RecapFaces` values as a list); `RecapCoverVideo` |
| `features/memories/memoriesLog.ts` (+ test), `backend/tests/fixtures/memories_log_codes.json` | 1, 2, 4 | `recap_load.kind`; phases `cover_video`, `layout` and their reason lists |
| `R/gallery.ts`, `R/SlideGallery.tsx`, `design/DesignPage.tsx`, `frontend/scripts/shoot-recap-gallery.mjs`, `R/shootRecapGallery.test.ts`, `R/gallery.test.ts` | 1 | `?view=design&recapEntry=<stage>` and `--entry <stage>` |
| `R/slides/kit/objpos.ts` (+ test) | 2 | `objectPositionAt` (a focus point instead of a face box) |
| `R/slides/kit/useDocumentVisible.ts` (new, + test) | 2 | the window's visibility as state |
| `R/slides/CoverVideo.tsx` (new), `R/slides/Cover.tsx`, `R/slides/Cover.test.tsx` | 2 | the cover clip and its badge |
| `R/slides/kit/textSide.ts` (new, + test), `backend/tests/fixtures/recap_text_side.json` (new), `backend/tests/test_memories_recap_photos.py` | 3 | the side rule and its shared pin |
| `R/slides/Sentence.tsx` (+ test) | 4 | flip text, scrims, meta; log the side |
| `R/__fixtures__/galleryVariants.ts` | 2, 4 | cover video and face-side variants |
| `i18n/locales/{en,ja,zh-TW,zh-CN,yue}.json`, `i18n/recap.test.ts` | 1, 2 | new keys |
| `docs/design/DESIGN_SYSTEM.md`, the slide reference, the spec | 1, 2, 3, 4 | as built |

Task order: 1 and 2 are independent. 3 comes before 4. Run them one at a time, because they share the locale files, `memoriesLog.ts`, the log-codes fixture and `galleryVariants.ts`. 5 closes the wave.

---

### Task 1: The "choosing photos" wait on the entry screen

**Files:**
- Create: `R/RecapPreparing.tsx`, `R/RecapPreparing.test.tsx`
- Modify: `R/RecapEntry.tsx`, `R/RecapEntry.test.tsx`, `R/api.ts`, `features/memories/memoriesLog.ts`, `features/memories/memoriesLog.test.ts`, `backend/tests/fixtures/memories_log_codes.json`, `R/gallery.ts`, `R/gallery.test.ts`, `R/SlideGallery.tsx`, `design/DesignPage.tsx`, `frontend/scripts/shoot-recap-gallery.mjs`, `R/shootRecapGallery.test.ts`, the five locale files, `i18n/recap.test.ts`, spec §6.5 (one "as built" sentence)

**Interfaces:**
- Consumes (verified): `StatusBlock` (`design/primitives/StatusBlock.tsx`; loading props `label`, `labelVisibility`, `slowHint`, `verySlowHint`, `onCancel`, `cancelLabel`, `stage`), `LoadingStage` and `settleDelay(elapsedMs: number): number` (`design/loading.ts`), `motion.loading = { reveal: 200, slow: 3000, verySlow: 10000, minVisible: 400 }` (`design/tokens/motion.ts`), `fetchMemberRecap(service, year, memberPath, signal): Promise<PollResult<RecapPayload>>` and `RECAP_TIMEOUT_MS = 30000` (`R/api.ts`), `logRecapLoad(target, outcome, extra)` (`memoriesLog.ts`), `RecapPayload.faces: RecapFaces` (v7; values filled ⟂R3 Task 7), `Atmosphere` (`design/primitives`).
- Produces:

```ts
// R/api.ts
export const RECAP_FACES = ['ready', 'partial', 'unavailable'] as const;
/** How far the face data has come (spec §6.5): `partial` payloads are never cached. */
export type RecapFaces = (typeof RECAP_FACES)[number];

// R/RecapPreparing.tsx
export interface RecapPreparingProps { onCancel?: () => void; stage?: LoadingStage }
export const RecapPreparing: React.FC<RecapPreparingProps>;
/** `ui_wait` surface of the member wait (the overview keeps `memories_recap`). */
export const RECAP_PREPARING_SURFACE = 'memories_recap_member';

// features/memories/memoriesLog.ts
export function logRecapLoad(
    target: RecapLoadTarget,
    outcome: RecapLoadOutcome,
    extra: { count?: number; error_code?: number; member_id?: string; fallback?: string; kind?: RecapFaces; wait_ms?: number } = {},
): void;

// R/gallery.ts
export const ENTRY_SHOT_STAGES = ['shown', 'slow', 'verySlow'] as const;
export type EntryShotStage = (typeof ENTRY_SHOT_STAGES)[number];
export function galleryEntryStage(search: string): EntryShotStage | null;   // `recapEntry=<stage>`

// R/SlideGallery.tsx
export const RecapEntryShot: React.FC<{ stage: EntryShotStage }>;          // data-testid="recap-gallery-entry" data-ready="true"

// scripts/shoot-recap-gallery.mjs
export const ENTRY_STAGES = ['shown', 'slow', 'verySlow'];
export function entryUrl(opts): string;   // `${base}/?view=design&lang=<lang>&recapEntry=<stage>`
export function entryName(opts): string;  // `entry-<stage>[@<W>x<H>][.<lang>][.rm].png`
```

**Copy (new keys, `recap.entry.*`):**

| Key | zh-TW (reference) | en | ja | zh-CN | yue |
|---|---|---|---|---|---|
| `preparing` (visible label, from 200 ms) | 正在為這份回顧挑選照片… | Choosing photos for your recap… | 振り返りに使う写真を選んでいます… | 正在为这份回顾挑选照片… | 揀緊呢份回顧用嘅相… |
| `preparingSlow` (from 3 s) | 挑選照片有時會多花幾秒，請稍等。 | Choosing photos can take a few more seconds. | 写真選びに少し時間がかかることがあります。 | 挑选照片有时会多花几秒，请稍等。 | 揀相有時要多幾秒，請等陣。 |
| `preparingVerySlow` (from 10 s, with Back) | 還在挑選照片。可以在這裡等，或先返回，稍後再打開。 | Still choosing photos. You can wait here, or go back and open it again later. | まだ写真を選んでいます。このまま待つか、いったん戻ってあとで開いてください。 | 还在挑选照片。可以在这里等，或先返回，稍后再打开。 | 仲揀緊相。可以喺度等，或者先返回，遲啲再打開。 |

The Back button reuses `recap.entry.back`. (Amended after review, `.superpowers/sdd/r3b-task-1-fix.md`: the very-slow line no longer promises that the recap appears, because the 30 s timeout card can follow it; yue's slow line reads more naturally.)

- [ ] **Step 1: Failing tests.**

`R/RecapPreparing.test.tsx`:

```tsx
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import i18n from '../../../i18n';
import { RecapPreparing } from './RecapPreparing';

vi.mock('../../../utils/clientLog', () => ({ clientLog: vi.fn() }));

beforeAll(async () => { await i18n.changeLanguage('zh-TW'); });

describe('RecapPreparing', () => {
    it('says that photos are being chosen, in words on screen, from the reveal', () => {
        render(<RecapPreparing stage="shown" />);
        const label = screen.getByText('正在為這份回顧挑選照片…');
        expect(label).not.toHaveClass('sr-only');
        expect(screen.getByRole('status', { name: '正在為這份回顧挑選照片…' })).toBeInTheDocument();
        expect(screen.queryByText('挑選照片有時會多花幾秒，請稍等。')).toBeNull();
    });

    it('adds the slow line at slow, and the very-slow line with a way back at very slow', () => {
        const back = vi.fn();
        const { rerender } = render(<RecapPreparing stage="slow" onCancel={back} />);
        expect(screen.getByText('挑選照片有時會多花幾秒，請稍等。')).toBeInTheDocument();
        expect(screen.queryByRole('button')).toBeNull();
        rerender(<RecapPreparing stage="verySlow" onCancel={back} />);
        expect(screen.getByText('還在挑選照片。可以在這裡等，或先返回，稍後再打開。')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: '返回' }));
        expect(back).toHaveBeenCalledTimes(1);
    });
});
```

Append to `R/RecapEntry.test.tsx` (new imports: `act`, `fireEvent` from `@testing-library/react`; `type PollResult` from `'../../../utils/pollJson'`):

```tsx
describe('RecapEntry: choosing photos (spec §6.5)', () => {
    /** Timers and the monotonic clock faked too: these tests drive the wait's stages by hand, without msw. */
    const fakeAll = () => {
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'performance'] });
        vi.setSystemTime(new Date('2026-12-10T12:00:00+09:00'));
        // Once: the overview is fetched once per mount (Back to the list does not refetch it).
        vi.mocked(fetchRecapMembers).mockResolvedValueOnce({ status: 'ok', data: overview({ year: 2026 }) });
    };
    const pending = () => {
        let resolve!: (r: PollResult<RecapPayload>) => void;
        let signal: AbortSignal | undefined;
        vi.mocked(fetchMemberRecap).mockImplementationOnce((_s, _y, _m, sig) => {
            signal = sig;
            return new Promise((r) => { resolve = r; });
        });
        return { resolve: (r: PollResult<RecapPayload>) => resolve(r), aborted: () => signal?.aborted };
    };
    const advance = (ms: number) => act(async () => { vi.advanceTimersByTime(ms); });

    it('shows nothing for a load under the reveal, and opens at once', async () => {
        fakeAll();
        const load = pending();
        render(<RecapEntry service="hinatazaka46" year={2026} memberPath={MEMBER_PATH} onBack={() => {}} />);
        await advance(150);
        expect(screen.getByRole('status')).toHaveAttribute('data-stage', 'hidden');
        await act(async () => { load.resolve({ status: 'ok', data: recapCase('standard') }); });
        expect(screen.getByTestId('recap-stage')).toBeInTheDocument();
    });

    it('holds a revealed wait for its minimum, so it never flashes away', async () => {
        fakeAll();
        const load = pending();
        render(<RecapEntry service="hinatazaka46" year={2026} memberPath={MEMBER_PATH} onBack={() => {}} />);
        await advance(250);
        expect(screen.getByText(i18n.t('recap.entry.preparing'))).toBeInTheDocument();
        await act(async () => { load.resolve({ status: 'ok', data: recapCase('standard') }); });
        // settleDelay(250) = 200 + 400 − 250 = 350
        await advance(349);
        expect(screen.queryByTestId('recap-stage')).toBeNull();
        await advance(1);
        expect(screen.getByTestId('recap-stage')).toBeInTheDocument();
    });

    it('stays through a 12 s wait: the slow line at 3 s, the very-slow line and Back at 10 s', async () => {
        fakeAll();
        const load = pending();
        render(<RecapEntry service="hinatazaka46" year={2026} memberPath={MEMBER_PATH} onBack={() => {}} />);
        await advance(3000);
        expect(screen.getByText(i18n.t('recap.entry.preparingSlow'))).toBeInTheDocument();
        await advance(7000);
        expect(screen.getByText(i18n.t('recap.entry.preparingVerySlow'))).toBeInTheDocument();
        await advance(3000);
        expect(screen.queryByRole('alert')).toBeNull();
        await act(async () => { load.resolve({ status: 'ok', data: recapCase('standard') }); });
        expect(screen.getByTestId('recap-stage')).toBeInTheDocument();
    });

    it('Back at 10 s returns to the list and drops the request', async () => {
        fakeAll();
        const load = pending();
        render(<RecapEntry service="hinatazaka46" year={2026} memberPath={MEMBER_PATH} onBack={() => {}} />);
        await advance(10000);
        fireEvent.click(screen.getByRole('button', { name: i18n.t('recap.entry.back') }));
        await act(async () => {});
        expect(load.aborted()).toBe(true);
        expect(screen.getByRole('button', { name: NAME_A })).toBeInTheDocument();
        expect(vi.mocked(clientLog).mock.calls).toContainEqual(['ui_wait', expect.objectContaining({ surface: 'memories_recap_member', phase: 'cancelled' })]);
    });

    it('logs the faces state and the wait with the load, codes and numbers only', async () => {
        fakeAll();
        const load = pending();
        render(<RecapEntry service="hinatazaka46" year={2026} memberPath={MEMBER_PATH} nickname="ゆき" onBack={() => {}} />);
        await advance(1200);
        await act(async () => { load.resolve({ status: 'ok', data: { ...recapCase('standard'), faces: 'partial' } }); });
        const member = loadLogs().map(([, f]) => f as Record<string, unknown>).find((f) => f.target === 'member')!;
        expect(member).toMatchObject({ outcome: 'ok', kind: 'partial', wait_ms: 1200 });
        expect(Object.values(member).every((v) => typeof v !== 'string' || /^[a-z0-9_]{1,40}$/.test(v))).toBe(true);
    });
});
```

The existing assertions that compare a whole `recap_load` `member` payload gain `kind` and `wait_ms`: change them to `expect.objectContaining` where `wait_ms` varies.

`memoriesLog.test.ts` `emitted()`: add `'recap_load.kind': [...RECAP_FACES]` (import `RECAP_FACES` from `'./recap/api'`). `memories_log_codes.json`: add `"recap_load.kind": ["ready", "partial", "unavailable"]` after `recap_load.outcome`.

`i18n/recap.test.ts`: append `'recap.entry.preparing', 'recap.entry.preparingSlow', 'recap.entry.preparingVerySlow'` to `RECAP_KEYS`, and add:

```ts
    it('the wait says only that photos are being chosen, never that faces were found', () => {
        for (const [code, data] of Object.entries(locales)) {
            for (const leaf of ['preparing', 'preparingSlow', 'preparingVerySlow']) {
                const text = String(lookup(data, `recap.entry.${leaf}`));
                expect(text, `${code} ${leaf}`).not.toMatch(/face|顔|臉|脸|認識|认识|辨識|识别|!|！/i);
            }
        }
    });
```

`gallery.test.ts`: `galleryEntryStage('?view=design&recapEntry=slow')` is `'slow'`, `'?view=design&recapEntry=nope'` and `'?view=design'` give `null`. `shootRecapGallery.test.ts`:

```ts
    it('shoots the recap entry wait at a stage', () => {
        const opts = parseArgs(['--entry', 'verySlow', '--lang', 'en', '--viewport', '960x640']);
        expect(entryUrl(opts)).toBe('http://localhost:5173/?view=design&lang=en&recapEntry=verySlow');
        expect(entryName(opts)).toBe('entry-verySlow@960x640.en.png');
        expect(entryName(parseArgs(['--entry', 'shown']))).toBe('entry-shown.png');
        expect(() => parseArgs(['--entry', 'later'])).toThrow('--entry is one of shown, slow, verySlow');
        expect(() => parseArgs(['--entry', 'slow', '--player', '--slide', 'cover'])).toThrow('--entry takes no --player, --slide or --case');
    });
```

Run `npx vitest run src/features/memories src/i18n/recap.test.ts`: they fail.

- [ ] **Step 2: Implement.**

`R/RecapPreparing.tsx`:

```tsx
/**
 * The wait while one member's recap is built (spec §6.5). The backend may hold the request up to
 * 12 s while her photos are looked through (R3 `FACE_WAIT_S`); nothing tells the page how far it
 * has come, so the copy says only what every build does: it chooses photos. Timing is the design
 * system's (`motion.loading`): nothing for 200 ms, then this label on screen, a slow line from 3 s,
 * and from 10 s why plus a way back to the list (Back aborts the request; `ui_wait` logs it).
 * `stage` fixes the stage for previews (the gallery) and tests.
 */
import React from 'react';
import { useTranslation } from '../../../i18n';
import { StatusBlock } from '../../../design/primitives';
import type { LoadingStage } from '../../../design/loading';

/** `ui_wait` surface of the member wait (the overview keeps `memories_recap`). */
export const RECAP_PREPARING_SURFACE = 'memories_recap_member';

export interface RecapPreparingProps {
    /** Back to the member list, offered from the very-slow stage. */
    onCancel?: () => void;
    /** A fixed stage (no clock, no breadcrumb): previews and tests. */
    stage?: LoadingStage;
}

export const RecapPreparing: React.FC<RecapPreparingProps> = ({ onCancel, stage }) => {
    const { t } = useTranslation();
    return (
        <StatusBlock
            kind="loading"
            surface={RECAP_PREPARING_SURFACE}
            variant="pane"
            label={t('recap.entry.preparing')}
            labelVisibility="always"
            slowHint={t('recap.entry.preparingSlow')}
            verySlowHint={t('recap.entry.preparingVerySlow')}
            onCancel={onCancel}
            cancelLabel={t('recap.entry.back')}
            stage={stage}
        />
    );
};
```

`R/RecapEntry.tsx`: import `settleDelay` from `'../../../design/loading'` and `RecapPreparing` from `'./RecapPreparing'`. The member effect becomes:

```tsx
    useEffect(() => {
        if (!selected) return;
        const controller = new AbortController();
        const startedAt = performance.now();
        let hold: ReturnType<typeof setTimeout> | undefined;
        // A wait that was revealed stays at least `minVisible` (design/loading.ts); a fast one never shows.
        const commit = (load: Load<RecapPayload>) => {
            const wait = settleDelay(performance.now() - startedAt);
            if (wait === 0) setMemberLoad({ path: selected, load });
            else hold = setTimeout(() => setMemberLoad({ path: selected, load }), wait);
        };
        setMemberLoad({ path: selected, load: { status: 'loading' } });
        void fetchMemberRecap(service, year, selected, controller.signal).then((res) => {
            const outcome = outcomeOf(res);
            if (outcome === null) return;
            const waitMs = Math.round(performance.now() - startedAt);
            if (res.status === 'ok') {
                const count = res.data.slides.length;
                const memberId = safeMemberId(res.data.member.id);
                logRecapLoad('member', count ? 'ok' : 'empty', {
                    count, member_id: memberId, kind: res.data.faces, wait_ms: waitMs,
                    ...(nickname?.trim() ? {} : { fallback: 'no_nickname' }),
                });
                commit({ status: 'ok', data: res.data });
            } else {
                logRecapLoad('member', outcome, { wait_ms: waitMs, ...(res.status === 'rejected' ? { error_code: res.httpStatus } : {}) });
                commit({ status: 'error', failure: outcome === 'timeout' ? 'timeout' : 'error' });
            }
        });
        return () => {
            controller.abort();
            clearTimeout(hold);
        };
    // The nickname only labels the breadcrumb; it never refetches.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [service, year, selected, memberAttempt]);
```

The loading branch becomes `if (recap.status === 'loading') return <div data-testid="recap-entry" className="flex flex-1"><RecapPreparing onCancel={backToList} /></div>;` (the overview keeps `Status`). Add one sentence to the component's doc comment: "While a member's recap is built, `RecapPreparing` says that photos are being chosen (spec §6.5)."

`memoriesLog.ts`: widen `logRecapLoad`'s `extra` as in Interfaces (`import type { RecapFaces } from './recap/api'`), and document `kind` (the payload's `faces`) and `wait_ms` (request to answer, in ms) in its comment. `api.ts`: replace the `RecapFaces` type alias with the `RECAP_FACES` list plus the derived type, and update its comment (no longer "until the faces wave").

Gallery: `gallery.ts` gets `ENTRY_SHOT_STAGES` and `galleryEntryStage` (`new URLSearchParams(search).get('recapEntry')`, returned only when it is one of the stages). `SlideGallery.tsx` gets:

```tsx
/** The recap's member wait held at a stage (`?view=design&recapEntry=<stage>`), for the shoot script. */
export const RecapEntryShot: React.FC<{ stage: EntryShotStage }> = ({ stage }) => (
    <Atmosphere className="flex h-screen w-screen">
        <div data-testid="recap-gallery-entry" data-ready="true" className="flex flex-1">
            <RecapPreparing stage={stage} onCancel={() => {}} />
        </div>
    </Atmosphere>
);
```

`DesignPage.tsx`, just before the `galleryQuery` check: `const entryStage = galleryEntryStage(window.location.search); if (entryStage) return <RecapEntryShot stage={entryStage} />;`.

`shoot-recap-gallery.mjs`: `parseArgs` gains `entry: null`, and `--entry <stage>` is checked against `ENTRY_STAGES` (error `--entry is one of shown, slow, verySlow`). Combined with `--player`, `--slide` or `--case`, it throws `--entry takes no --player, --slide or --case`. Add `entryUrl`, `entryName` (same size / lang / `.rm` suffix rules as `playerName`) and `shootEntry(page, opts, outDir)`. That function goes to `entryUrl`, waits for `[data-testid="recap-gallery-entry"][data-ready="true"]`, runs `settle(page)`, saves the whole window and prints the path. `main()` branches on `opts.entry` before `opts.player`. Extend the header comment with the `--entry` usage line and the file name.

Locales: the table above. Spec §6.5, after "The entry screen shows a 'choosing photos' stage while it waits.": "As built (R3b): the member wait's label says photos are being chosen from 200 ms, a slow line follows at 3 s and, at 10 s, why plus Back to the list, on the design system's wait timing; the page has no progress to show."

- [ ] **Step 3: Look at it.** Start the dev server, then run:
  - `npm run shoot:recap -- --entry shown`
  - `npm run shoot:recap -- --entry slow`
  - `npm run shoot:recap -- --entry verySlow`
  - `npm run shoot:recap -- --entry verySlow --lang en`, then the same with `--lang ja`, `--lang zh-CN` and `--lang yue`
  - `npm run shoot:recap -- --entry verySlow --viewport 960x640 --lang en`
  - `npm run shoot:recap -- --entry shown --reduced-motion`

  Open every PNG. Check that each line fits on one or two lines in the pane at 960 × 640, that nothing is truncated, that Back sits under the very-slow line, and that under reduced motion the label still shows (it is `always`). Stop the dev server.
- [ ] **Step 4: Verify.** `npx vitest run src/features/memories src/i18n src/design`, `npx tsc --noEmit`, `npm run lint`, `npx vitest run src/design/guard.test.ts`, then from the root `uv run pytest -q -p no:cacheprovider backend/tests/test_client_log_api.py`.
- [ ] **Step 5: Commit** `feat(memories): say photos are being chosen while a recap builds`

### Task 2: The cover plays the fan's ★ video

**Files:**
- Create: `R/slides/CoverVideo.tsx`, `R/slides/kit/useDocumentVisible.ts`, `R/slides/kit/useDocumentVisible.test.tsx`
- Modify: `R/slides/Cover.tsx`, `R/slides/Cover.test.tsx`, `R/slides/kit/objpos.ts`, `R/slides/kit/objpos.test.ts`, `R/api.ts` (`RecapCoverVideo`), `features/memories/memoriesLog.ts` (+ test), `backend/tests/fixtures/memories_log_codes.json`, `R/__fixtures__/galleryVariants.ts`, the five locale files, `i18n/recap.test.ts`, `docs/design/DESIGN_SYSTEM.md` (Recap stage section: the video badge), the slide reference §B.0 ("as built"), spec §6.4 (one sentence on reduced motion and the pause control)

**Interfaces:**
- Consumes (verified): `CoverData.video: { media_url: string; start: number; end: number; focus: { x: number; y: number } } | null` (`R/api.ts`; filled ⟂R3 Task 5; the case `faces_ready` ⟂R3 Task 7). `useMediaSource(ref, src, elementKey?)` and `releaseMediaElement` (`core/media/mediaElement.ts`). `IconButton` with `variant="overlay"` and `size="sm"` (`design/primitives`). `logRecapPlay(phase, extra)`. `SlideProps<CoverData>` (`reducedMotion`, `still`, `paused`). `StagePhoto` and `objectPosition(photo, boxW, boxH, fx, fy)` (`slides/kit/objpos.ts`). The tokens `mask-recap-fade`, `rounded-pill`, `bg-viewer-control`, `text-viewer`, `duration-glide`, `ease-standard`, `text-stage-12`.
- Produces:

```ts
// R/api.ts
/** The cover's ★ clip (spec §6.4): loop [start, end) seconds; focus = her mean face centre, fractions of the frame. */
export interface RecapCoverVideo { media_url: string; start: number; end: number; focus: { x: number; y: number } }
// CoverData.video: RecapCoverVideo | null   (same shape; contract.test.ts unchanged)

// R/slides/kit/objpos.ts
export function objectPositionAt(cx: number, cy: number, w: number, h: number, boxW: number, boxH: number, fx?: number, fy?: number): string;
// objectPosition(photo, …) now = objectPositionAt(face centre, …) or '50% 25%'

// R/slides/kit/useDocumentVisible.ts
export function useDocumentVisible(): boolean;

// R/slides/CoverVideo.tsx
export const COVER_W = 560;
export const COVER_H = 800;
export const COVER_FOCUS = { fx: 0.5, fy: 0.4 } as const;
export interface CoverVideoProps { video: RecapCoverVideo; reducedMotion: boolean; still: boolean; paused: boolean }
export const CoverVideo: React.FC<CoverVideoProps>;

// features/memories/memoriesLog.ts
// RECAP_PLAY_PHASES gains 'cover_video'
export const RECAP_COVER_VIDEO_REASONS = ['playing', 'media_error', 'play_rejected', 'reduced_motion', 'still', 'user_pause', 'user_play'] as const;
export type RecapCoverVideoReason = (typeof RECAP_COVER_VIDEO_REASONS)[number];
```

Breadcrumbs (`recap_play`, phase `cover_video`, `key: 'cover'`, `reason`):
- `playing`: the first frame played.
- `media_error`: the element failed to load or decode the clip.
- `play_rejected`: `play()` was refused for a reason other than `AbortError`.
- `reduced_motion` or `still`: the clip did not autoplay.
- `user_pause` or `user_play`: the fan pressed the badge's button.

The first five are logged once per mount. The fan's presses are logged every time. Hiding the window is not logged.

**Copy (new keys, `recap.cover.*`):**

| Key | zh-TW (reference) | en | ja | zh-CN | yue |
|---|---|---|---|---|---|
| `live` (badge, Ref §B.0) | 你收藏的影片 | A video you starred | お気に入りにした動画 | 你收藏的视频 | 你收藏嘅影片 |
| `videoPause` (button name) | 暫停影片 | Pause the video | 動画を一時停止 | 暂停视频 | 暫停影片 |
| `videoPlay` (button name) | 播放影片 | Play the video | 動画を再生 | 播放视频 | 播放影片 |

- [ ] **Step 1: Failing tests.**

`objpos.test.ts`, appended:

```ts
describe('objectPositionAt (a focus point)', () => {
    it('places the point like objectPosition places a face centre', () => {
        const face = { x: 0.45, y: 0.2, w: 0.1, h: 0.2 };
        expect(objectPositionAt(0.5, 0.3, 2000, 1000, 1280, 800)).toBe(objectPosition(photo({ face }), 1280, 800));
        expect(objectPositionAt(0.9, 0.3, 1920, 1080, 560, 800, 0.5, 0.4)).toBe('100% 0%');
        expect(objectPositionAt(0.5, 0.35, 1080, 1920, 560, 800, 0.5, 0.4)).toBe('0% 14.55%');
    });
});
```

(For the third case: s = max(560/1080, 800/1920) = 0.5185, so the frame is 560 × 995.6 and overflows by 195.6 vertically only; (0.35 × 995.6 − 0.4 × 800) / 195.6 = 14.55 %.)

`useDocumentVisible.test.tsx`:

```tsx
import { describe, it, expect, afterEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useDocumentVisible } from './useDocumentVisible';

const setVisibility = (state: DocumentVisibilityState) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
    document.dispatchEvent(new Event('visibilitychange'));
};
afterEach(() => { setVisibility('visible'); });

describe('useDocumentVisible', () => {
    it('follows visibilitychange', () => {
        const { result } = renderHook(() => useDocumentVisible());
        expect(result.current).toBe(true);
        act(() => setVisibility('hidden'));
        expect(result.current).toBe(false);
        act(() => setVisibility('visible'));
        expect(result.current).toBe(true);
    });
});
```

`Cover.test.tsx`, appended (imports added: `afterEach` from `vitest`, `act` from `@testing-library/react`, `type RecapCoverVideo` from `'../api'`, `objectPositionAt` from `'./kit/objpos'`):

```tsx
const VIDEO: RecapCoverVideo = { media_url: '/api/content/media/hinatazaka46/m/v70.mp4', start: 1.5, end: 6, focus: { x: 0.5, y: 0.35 } };
const withVideo = (patch: Partial<{ photo: null }> = {}) => withSlide(recapCase('full_final'), 'cover', { video: VIDEO, ...patch });
const coverVideoLogs = () => vi.mocked(clientLog).mock.calls
    .filter(([e, f]) => e === 'recap_play' && (f as { phase?: string }).phase === 'cover_video').map(([, f]) => (f as { reason: string }).reason);
/** jsdom's media element keeps no time or size: give one element its own. */
function fakeClock(el: HTMLVideoElement, size = { w: 1920, h: 1080 }) {
    let t = 0;
    Object.defineProperty(el, 'currentTime', { configurable: true, get: () => t, set: (v: number) => { t = v; } });
    Object.defineProperty(el, 'videoWidth', { configurable: true, get: () => size.w });
    Object.defineProperty(el, 'videoHeight', { configurable: true, get: () => size.h });
    return { at: () => t, set: (v: number) => { t = v; } };
}
const setVisibility = (state: DocumentVisibilityState) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
    document.dispatchEvent(new Event('visibilitychange'));
};

describe('Cover: the ★ video (spec §6.4, Ref §B.0)', () => {
    beforeEach(() => {
        vi.mocked(HTMLMediaElement.prototype.play).mockClear();
        vi.mocked(HTMLMediaElement.prototype.pause).mockClear();
        vi.mocked(HTMLMediaElement.prototype.load).mockClear();
    });
    afterEach(() => { setVisibility('visible'); });

    it('draws no video and no badge without one', () => {
        cover('full_final');
        expect(screen.queryByTestId('cover-video')).toBeNull();
        expect(screen.queryByTestId('cover-video-badge')).toBeNull();
    });

    it('plays the served clip muted over the photo, which stays as its poster', () => {
        renderCover(recapCase('faces_ready'));   // ⟂R3 Task 7: its cover has a video
        const video = screen.getByTestId('cover-video') as HTMLVideoElement;
        expect(video.muted).toBe(true);
        expect(video).toHaveAttribute('playsinline');
        expect(video).toHaveAttribute('aria-hidden');
        expect(video).toHaveAttribute('tabindex', '-1');
        expect(video).not.toHaveAttribute('loop');
        expect(video.getAttribute('src')).toBe(slideOf(recapCase('faces_ready'), 'cover').video!.media_url);
        expect(screen.getByTestId('cover-video-box')).toHaveClass('mask-recap-fade');
        expect(screen.getByTestId('stage-photo')).toBeInTheDocument();
        expect(HTMLMediaElement.prototype.play).toHaveBeenCalled();
    });

    it('fades in on its first frame, seeks to start, and loops [start, end)', () => {
        renderCover(withVideo());
        const video = screen.getByTestId('cover-video') as HTMLVideoElement;
        const clock = fakeClock(video);
        expect(video).toHaveClass('opacity-0');
        fireEvent.loadedMetadata(video);
        expect(clock.at()).toBe(1.5);
        expect(video.style.objectPosition).toBe(objectPositionAt(0.5, 0.35, 1920, 1080, 560, 800, 0.5, 0.4));
        fireEvent.playing(video);
        expect(video).toHaveClass('opacity-100');
        clock.set(5.9);
        fireEvent.timeUpdate(video);
        expect(clock.at()).toBe(5.9);
        clock.set(6.02);
        fireEvent.timeUpdate(video);
        expect(clock.at()).toBe(1.5);
        clock.set(4);
        fireEvent.ended(video);
        expect(clock.at()).toBe(1.5);
        fireEvent.playing(video);
        expect(coverVideoLogs()).toEqual(['playing']);
    });

    it('a clip that fails leaves the photo, drops the badge and is logged once', () => {
        renderCover(withVideo());
        fireEvent.error(screen.getByTestId('cover-video'));
        expect(screen.queryByTestId('cover-video')).toBeNull();
        expect(screen.queryByTestId('cover-video-badge')).toBeNull();
        expect(screen.getByTestId('stage-photo')).toBeInTheDocument();
        expect(coverVideoLogs()).toEqual(['media_error']);
    });

    it('a refused play() falls back too; an AbortError (a pause won the race) does not', async () => {
        vi.mocked(HTMLMediaElement.prototype.play).mockRejectedValueOnce(new DOMException('x', 'AbortError'));
        const { unmount } = renderCover(withVideo());
        await act(async () => {});
        expect(screen.getByTestId('cover-video')).toBeInTheDocument();
        unmount();
        vi.mocked(HTMLMediaElement.prototype.play).mockRejectedValueOnce(new DOMException('x', 'NotAllowedError'));
        renderCover(withVideo());
        await act(async () => {});
        expect(screen.queryByTestId('cover-video')).toBeNull();
        expect(coverVideoLogs()).toEqual(['play_rejected']);
    });

    it('reduced motion and still: no autoplay and no request; the badge offers Play', () => {
        for (const opts of [{ reducedMotion: true }, { still: true }]) {
            const { unmount } = renderCover(withVideo(), opts);
            expect(screen.queryByTestId('cover-video')).toBeNull();
            fireEvent.click(screen.getByRole('button', { name: '播放影片' }));
            expect(screen.getByTestId('cover-video')).toBeInTheDocument();
            expect(HTMLMediaElement.prototype.play).toHaveBeenCalled();
            expect(screen.getByRole('button', { name: '暫停影片' })).toBeInTheDocument();
            unmount();
        }
        expect(coverVideoLogs()).toEqual(['reduced_motion', 'user_play', 'still', 'user_play']);
    });

    it('the badge pauses and plays it again; a paused cover holds it', () => {
        const { rerender } = renderCover(withVideo());
        fireEvent.click(screen.getByRole('button', { name: '暫停影片' }));
        expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();
        expect(screen.getByRole('button', { name: '播放影片' })).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: '播放影片' }));
        expect(coverVideoLogs()).toEqual(['user_pause', 'user_play']);
        vi.mocked(HTMLMediaElement.prototype.pause).mockClear();
        const recap = withVideo();
        rerender(<Cover data={slideOf(recap, 'cover')} recap={recap} nickname="ゆき🌙" serviceId={SERVICE} reducedMotion={false} paused still={false} onStart={() => {}} />);
        expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();
    });

    it('a hidden window pauses it; showing the window plays it again', () => {
        renderCover(withVideo());
        vi.mocked(HTMLMediaElement.prototype.play).mockClear();
        act(() => setVisibility('hidden'));
        expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();
        act(() => setVisibility('visible'));
        expect(HTMLMediaElement.prototype.play).toHaveBeenCalled();
    });

    it('leaving the cover releases the clip', () => {
        const { unmount } = renderCover(withVideo());
        const video = screen.getByTestId('cover-video');
        unmount();
        expect(video.hasAttribute('src')).toBe(false);
        expect(HTMLMediaElement.prototype.load).toHaveBeenCalled();
    });

    it('▶ comes before the video button in the tab order', () => {
        renderCover(withVideo());
        const start = screen.getByRole('button', { name: '開始回顧' });
        const pause = screen.getByRole('button', { name: '暫停影片' });
        expect(start.compareDocumentPosition(pause) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('without a photo the clip plays over the tinted panel', () => {
        renderCover(withVideo({ photo: null }));
        expect(screen.getByTestId('cover-panel')).toBeInTheDocument();
        expect(screen.getByTestId('cover-video')).toBeInTheDocument();
    });
});
```

In `memoriesLog.test.ts`, add a test like the hold-reason one: every `RECAP_COVER_VIDEO_REASONS` value matches the code pattern. In `i18n/recap.test.ts`, `COVER_KEYS` gains `'live', 'videoPause', 'videoPlay'`.

Run `npx vitest run src/features/memories/recap src/i18n/recap.test.ts`: they fail.

- [ ] **Step 2: Implement.**

`objpos.ts`:

```ts
/**
 * CSS `object-position` for a picture of `w` × `h` cropped with `object-fit: cover` into a
 * `boxW` × `boxH` box so that the point (`cx`, `cy`) (fractions of the picture) lands at
 * (`fx`, `fy`) of the box. An axis without overflow gets 0 %.
 */
export function objectPositionAt(cx: number, cy: number, w: number, h: number, boxW: number, boxH: number, fx = 0.5, fy = 0.5): string {
    const s = Math.max(boxW / w, boxH / h);
    const scaledW = w * s;
    const scaledH = h * s;
    const overX = scaledW - boxW;
    const overY = scaledH - boxH;
    // Below a hundredth of a pixel the axis does not overflow (float noise from the scale).
    const px = overX > 0.01 ? clampPct(((cx * scaledW - fx * boxW) / overX) * 100) : 0;
    const py = overY > 0.01 ? clampPct(((cy * scaledH - fy * boxH) / overY) * 100) : 0;
    return `${pct(px)} ${pct(py)}`;
}

export function objectPosition(photo: RecapPhoto, boxW: number, boxH: number, fx = 0.5, fy = 0.5): string {
    const { face, w, h } = photo;
    if (!face || !w || !h) return FALLBACK;
    return objectPositionAt(face.x + face.w / 2, face.y + face.h / 2, w, h, boxW, boxH, fx, fy);
}
```

The module comment drops "The face box arrives with the faces wave". It says instead: the face box is her box in fractions (R3), or `null`.

`useDocumentVisible.ts`:

```ts
import { useEffect, useState } from 'react';

/** True while the document is visible (`visibilitychange`): a minimised or hidden window is false. */
export function useDocumentVisible(): boolean {
    const [visible, setVisible] = useState(() => document.visibilityState !== 'hidden');
    useEffect(() => {
        const on = () => setVisible(document.visibilityState !== 'hidden');
        document.addEventListener('visibilitychange', on);
        on();
        return () => document.removeEventListener('visibilitychange', on);
    }, []);
    return visible;
}
```

`CoverVideo.tsx`:

```tsx
/**
 * The cover's ★ clip (spec §6.4, Ref §B.0): the fan's starred video in which her face held
 * longest, muted, looping [start, end) of the clip, cropped so her mean face centre sits where the
 * photo's face does (`COVER_FOCUS`). The photo under it stays as poster and fallback: the clip
 * fades in on its first frame, and a clip that fails to load, decode or play goes away for this
 * visit. It autoplays only when the cover shows normally (no reduced motion, not `still`, not
 * paused, window visible); the badge's button pauses it or starts it on purpose (WCAG 2.2.2).
 * The source goes through `useMediaSource`, so leaving the cover drops the download. Breadcrumbs:
 * `recap_play` `cover_video` with a reason code (`RECAP_COVER_VIDEO_REASONS`), never the URL.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Pause, Play } from 'lucide-react';
import { useTranslation } from '../../../../i18n';
import { IconButton } from '../../../../design/primitives';
import { cn } from '../../../../utils/classnames';
import { useMediaSource } from '../../../../core/media/mediaElement';
import { logRecapPlay, type RecapCoverVideoReason } from '../../memoriesLog';
import type { RecapCoverVideo } from '../api';
import { objectPositionAt } from './kit/objpos';
import { useDocumentVisible } from './kit/useDocumentVisible';

/** The cover's photo column (Ref §B.0) and where her face lands in it. */
export const COVER_W = 560;
export const COVER_H = 800;
export const COVER_FOCUS = { fx: 0.5, fy: 0.4 } as const;

export interface CoverVideoProps {
    video: RecapCoverVideo;
    reducedMotion: boolean;
    still: boolean;
    paused: boolean;
}

export const CoverVideo: React.FC<CoverVideoProps> = ({ video, reducedMotion, still, paused }) => {
    const { t } = useTranslation();
    const ref = useRef<HTMLVideoElement>(null);
    const visible = useDocumentVisible();
    const calm = reducedMotion || still;
    // `wanted`: the fan's wish (plays on its own unless calm). `armed`: the element exists (and
    // requests the clip) once it has been wanted; it stays through a pause so play resumes in place.
    const [wanted, setWanted] = useState(!calm);
    const [armed, setArmed] = useState(!calm);
    const [failed, setFailed] = useState(false);
    const [shown, setShown] = useState(false);
    const [size, setSize] = useState<{ w: number; h: number } | null>(null);
    const logged = useRef(new Set<RecapCoverVideoReason>());
    const log = (reason: RecapCoverVideoReason, once = true) => {
        if (once && logged.current.has(reason)) return;
        logged.current.add(reason);
        logRecapPlay('cover_video', { key: 'cover', reason });
    };
    const fail = (reason: 'media_error' | 'play_rejected') => {
        setFailed(true);
        setShown(false);
        log(reason);
    };
    const mounted = armed && !failed;
    useMediaSource(ref, mounted ? video.media_url : undefined, mounted);
    const run = mounted && wanted && !paused && visible;

    useEffect(() => {
        if (calm) log(reducedMotion ? 'reduced_motion' : 'still');
    // Once per visit, for the state the cover opened in.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
        const el = ref.current;
        if (!el || !mounted) return;
        if (!run) {
            el.pause();
            return;
        }
        el.play().catch((err: unknown) => {
            // A pause or a new source superseded this play(): not a failure.
            if (err instanceof DOMException && err.name === 'AbortError') return;
            fail('play_rejected');
        });
    // `fail` only sets state and logs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [run, mounted]);

    const restart = (el: HTMLVideoElement) => {
        el.currentTime = video.start;
    };
    const toggle = () => {
        const next = !wanted;
        setWanted(next);
        if (next) setArmed(true);
        log(next ? 'user_play' : 'user_pause', false);
    };

    if (failed) return null;
    return (
        <>
            {mounted && (
                <div data-testid="cover-video-box" aria-hidden="true" className="absolute left-0 top-0 h-[800px] w-[560px] mask-recap-fade">
                    <video
                        ref={ref}
                        data-testid="cover-video"
                        muted
                        playsInline
                        preload="metadata"
                        disablePictureInPicture
                        tabIndex={-1}
                        aria-hidden="true"
                        className={cn(
                            'h-full w-full object-cover transition-opacity duration-glide ease-standard motion-reduce:transition-none',
                            shown ? 'opacity-100' : 'opacity-0',
                        )}
                        style={size ? { objectPosition: objectPositionAt(video.focus.x, video.focus.y, size.w, size.h, COVER_W, COVER_H, COVER_FOCUS.fx, COVER_FOCUS.fy) } : undefined}
                        onLoadedMetadata={(e) => {
                            const el = e.currentTarget;
                            if (el.videoWidth && el.videoHeight) setSize({ w: el.videoWidth, h: el.videoHeight });
                            if (el.currentTime < video.start || el.currentTime >= video.end) restart(el);
                        }}
                        onTimeUpdate={(e) => { if (e.currentTarget.currentTime >= video.end) restart(e.currentTarget); }}
                        onEnded={(e) => {
                            restart(e.currentTarget);
                            if (run) void e.currentTarget.play().catch(() => {});
                        }}
                        onPlaying={() => {
                            setShown(true);
                            log('playing');
                        }}
                        onError={() => fail('media_error')}
                    />
                </div>
            )}
            <div
                data-testid="cover-video-badge"
                className="pointer-events-auto absolute bottom-[18px] left-[18px] flex items-center gap-2 rounded-pill bg-viewer-control py-1 pl-3 pr-1 text-viewer"
            >
                <span className="font-sans text-stage-12">{t('recap.cover.live')}</span>
                <IconButton
                    size="sm"
                    variant="overlay"
                    aria-label={t(wanted ? 'recap.cover.videoPause' : 'recap.cover.videoPlay')}
                    icon={wanted ? <Pause /> : <Play />}
                    onClick={toggle}
                />
            </div>
        </>
    );
};
```

`Cover.tsx`: import `CoverVideo`, `COVER_W`, `COVER_H` and `COVER_FOCUS`. The photo column uses them (`boxW={COVER_W} boxH={COVER_H} fx={COVER_FOCUS.fx} fy={COVER_FOCUS.fy}`). Insert `{data.video && <CoverVideo video={data.video} reducedMotion={reducedMotion} still={still} paused={paused} />}` **after** the text column's `div` and before the film strip, so ▶ comes first in the tab order. The clip box overlays only the photo column, so drawing it later puts it above the photo or panel. The header comment drops "`cover.video` is not drawn in this wave". It says instead: "With `cover.video`, `CoverVideo` plays the ★ clip over the photo (see there)."

`memoriesLog.ts`: add `'cover_video'` to `RECAP_PLAY_PHASES`, add `RECAP_COVER_VIDEO_REASONS` and its type, and add one sentence to `logRecapPlay`'s comment. `memories_log_codes.json`: `"cover_video"` appended to `recap_play.phase`. `api.ts`: add `RecapCoverVideo`, and `CoverData.video: RecapCoverVideo | null`.

`galleryVariants.ts`:

```ts
const COVER_VIDEO: RecapCoverVideo = { media_url: '', start: 1.5, end: 6, focus: { x: 0.5, y: 0.35 } };
    // Spec §6.4: a ★ clip on the cover. The gallery draws still, so it shows the photo and the badge (Play).
    'v-cover-video': () => withSlide(base(), 'cover', { video: COVER_VIDEO }),
    'v-cover-video-no-photo': () => withSlide(base(), 'cover', { photo: null, video: COVER_VIDEO }),
```

(An empty `media_url` makes no request, as with `v-sentence-photo-fails`.)

Docs:
- `DESIGN_SYSTEM.md`, Recap stage section, one row: "Cover video badge: `bg-viewer-control text-viewer rounded-pill`, `text-stage-12`, with an `overlay` `IconButton` that pauses or plays the clip; the clip fades in with `duration-glide`."
- Slide reference §B.0, under the video bullet, "As built (R3b): `CoverVideo`; no `loop` attribute (seek back at `end`); fades in with `duration-glide` (400 ms, the nearest named duration to .6 s); no autoplay under reduced motion or `still`; the badge carries a pause / play button; a failed clip leaves the photo."
- Spec §6.4, appended: "Under reduced motion the clip does not start by itself; the cover's badge always offers a pause / play control, and a clip that cannot play leaves the photo."

- [ ] **Step 3: Look at it.** Start the dev server, then run:
  - `npm run shoot:recap -- --slide cover` (every case, both new variants)
  - `npm run shoot:recap -- --case v-cover-video --slide cover --lang en`, then the same with `--lang ja` and `--lang yue`
  - `npm run shoot:recap -- --case v-cover-video --slide cover --stage fit --viewport 960x640`
  - `npm run shoot:recap -- --player --slide cover --case faces_ready` (⟂R3 Task 7; the clip URL does not resolve on the dev server, so this checks the error fallback: the photo and no badge)

  Open every PNG. Check that the badge sits at bottom-left of the photo column, clear of the fade. Check that it reads in five languages (the en string is the longest), that it does not cover the film strip, and that the photo is unchanged. Stop the dev server.
- [ ] **Step 4: Verify.** `npx vitest run src/features/memories src/i18n src/core/media src/design`, `npx tsc --noEmit`, `npm run lint`, the guard test, `uv run pytest -q -p no:cacheprovider backend/tests/test_client_log_api.py`.
- [ ] **Step 5: Commit** `feat(memories): play the starred video on the recap cover`

### Task 3: The text-side rule, shared with the backend

**Files:**
- Create: `R/slides/kit/textSide.ts`, `R/slides/kit/textSide.test.ts`, `backend/tests/fixtures/recap_text_side.json`
- Modify: `backend/tests/test_memories_recap_photos.py` (append one test; no rule module changes, so `RULES_VERSION` stays), spec §7.11 (one "as built" sentence)

**Interfaces:**
- Consumes: ⟂R3 Task 5 `recap_photos.text_overlap(p: Photo) -> float` and its constants. Also `RecapPhoto` / `RecapFaceBox` (`R/api.ts`), `isLandscape(photo)` (`slides/kit/objpos.ts`), `STAGE_W`, `STAGE_H` (`R/useStageScale.ts`), and the backend test helpers `photo(i, day, *, w, h, faces)` and `face()` (`backend/tests/test_memories_recap_photos.py`).
- Produces (`R/slides/kit/textSide.ts`):

```ts
export type TextSide = 'right' | 'left';
/** Per side: where her face centre is aimed (a share of the stage width) and the text's zone. R3 `TEXT_SIDES`. */
export const TEXT_SIDES: Readonly<Record<TextSide, { aim: number; zone: readonly [number, number] }>>;
export const FACE_HALF = 0.68;
export const SIDE_MARGIN = 0.05;
export interface TextPlacement { side: TextSide; overlap: number }
/** R3 `text_overlap`, with the side it measured: right unless left overlaps at least SIDE_MARGIN less. */
export function textPlacement(photo: RecapPhoto): TextPlacement;
export type SentenceFallback = 'no_face' | 'no_size' | 'portrait';
export interface SentenceLayout { layout: 'landscape' | 'portrait'; side: TextSide; fallback: SentenceFallback | null }
/** The closing slide's layout: a landscape hero takes `textPlacement`'s side; a portrait one stays right. */
export function sentenceLayout(photo: RecapPhoto): SentenceLayout;
```

**The shared table** (`backend/tests/fixtures/recap_text_side.json`; values computed with R3 Task 5's formula, face in fractions of the picture):

```json
[
  {"name": "face_left", "w": 2000, "h": 1000, "face": {"x": 0.1, "y": 0.2, "w": 0.1, "h": 0.2}, "side": "right", "overlap": 0.0},
  {"name": "face_right", "w": 2000, "h": 1000, "face": {"x": 0.8, "y": 0.2, "w": 0.1, "h": 0.2}, "side": "left", "overlap": 0.0},
  {"name": "large_centre_tie", "w": 2000, "h": 1000, "face": {"x": 0.25, "y": 0.0, "w": 0.5, "h": 1.0}, "side": "right", "overlap": 0.1882},
  {"name": "margin_keeps_right", "w": 2000, "h": 1000, "face": {"x": 0.37, "y": 0.1, "w": 0.3, "h": 0.6}, "side": "right", "overlap": 0.0294},
  {"name": "margin_flips", "w": 2000, "h": 1000, "face": {"x": 0.38, "y": 0.1, "w": 0.3, "h": 0.6}, "side": "left", "overlap": 0.0},
  {"name": "no_overflow", "w": 1600, "h": 1000, "face": {"x": 0.6875, "y": 0.2, "w": 0.125, "h": 0.2}, "side": "left", "overlap": 0.0},
  {"name": "no_face", "w": 2000, "h": 1000, "face": null, "side": "right", "overlap": 0.0},
  {"name": "unknown_size", "w": null, "h": null, "face": {"x": 0.8, "y": 0.2, "w": 0.1, "h": 0.2}, "side": "right", "overlap": 0.0}
]
```

(Checks by hand. `large_centre_tie`: both sides overlap 0.18824, so the right side stays. `margin_keeps_right`: right 0.02941, left 0 — the difference is under 0.05, so it stays right. `margin_flips`: right 0.05392, left 0, so it flips. `no_overflow`: s = 0.8 fits 1600 × 1000 to the stage exactly, so the face does not move and the left side wins.)

- [ ] **Step 1: Failing tests.**

`textSide.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { RecapFaceBox, RecapPhoto } from '../../api';
import { SIDE_MARGIN, TEXT_SIDES, sentenceLayout, textPlacement, type TextSide } from './textSide';

/** The table the backend's `text_overlap` test reads too (one rule, two ports). */
const TABLE = resolve(__dirname, '../../../../../../../backend/tests/fixtures/recap_text_side.json');
interface SideCase { name: string; w: number | null; h: number | null; face: RecapFaceBox | null; side: TextSide; overlap: number }
const CASES = JSON.parse(readFileSync(TABLE, 'utf-8')) as SideCase[];

const photo = (over: Partial<RecapPhoto> = {}): RecapPhoto => ({
    message_id: 1, member_path: 'm', media_url: '/x.jpg', date: '2026-05-01', w: 2000, h: 1000,
    face: null, is_her: null, favorited: false, ...over,
});

describe('textPlacement (R3 recap_photos.text_overlap)', () => {
    it('reads the shared table, which covers both sides, the margin and the fallbacks', () => {
        expect(CASES.length).toBeGreaterThanOrEqual(8);
        expect(new Set(CASES.map((c) => c.side))).toEqual(new Set(['right', 'left']));
    });

    it.each(CASES.map((c) => [c.name, c] as const))('%s', (_name, c) => {
        const placed = textPlacement(photo({ w: c.w, h: c.h, face: c.face }));
        expect(placed.side).toBe(c.side);
        expect(placed.overlap).toBeCloseTo(c.overlap, 4);
    });

    it('keeps R3\'s constants', () => {
        expect(TEXT_SIDES).toEqual({ right: { aim: 0.34, zone: [0.64, 1] }, left: { aim: 0.66, zone: [0, 0.36] } });
        expect(SIDE_MARGIN).toBe(0.05);
    });
});

describe('sentenceLayout', () => {
    const right = { x: 0.8, y: 0.2, w: 0.1, h: 0.2 };
    it('a landscape hero takes the side away from her face', () => {
        expect(sentenceLayout(photo({ face: right }))).toEqual({ layout: 'landscape', side: 'left', fallback: null });
        expect(sentenceLayout(photo({ face: { ...right, x: 0.1 } }))).toEqual({ layout: 'landscape', side: 'right', fallback: null });
    });
    it('a portrait hero never flips; a hero without a face or a size keeps the text right', () => {
        expect(sentenceLayout(photo({ w: 1000, h: 2000, face: right }))).toEqual({ layout: 'portrait', side: 'right', fallback: 'portrait' });
        expect(sentenceLayout(photo({ w: 1100, h: 1000, face: right }))).toEqual({ layout: 'portrait', side: 'right', fallback: 'portrait' });
        expect(sentenceLayout(photo())).toEqual({ layout: 'landscape', side: 'right', fallback: 'no_face' });
        expect(sentenceLayout(photo({ w: null, h: null, face: right }))).toEqual({ layout: 'landscape', side: 'right', fallback: 'no_size' });
    });
});
```

Append to `backend/tests/test_memories_recap_photos.py` (add `import json` at the top if it is not imported):

```python
SIDE_CASES = Path(__file__).parent / "fixtures" / "recap_text_side.json"


def test_text_overlap_matches_the_shared_side_cases():
    """The frontend's ``slides/kit/textSide.ts`` reads the same table (one rule, two ports)."""
    cases = json.loads(SIDE_CASES.read_text(encoding="utf-8"))
    assert len(cases) >= 8
    for c in cases:
        w, h, f = c["w"], c["h"], c["face"]
        faces = None
        if f is not None:
            pw, ph = w or 1000, h or 1000  # a box in pixels needs some size; unknown size gives 0 anyway
            faces = replace(face(), main_box=(f["x"] * pw, f["y"] * ph, f["w"] * pw, f["h"] * ph))
        p = photo(1, D, w=w, h=h, faces=faces)
        assert rp.text_overlap(p) == pytest.approx(c["overlap"], abs=1e-4), c["name"]
```

Run `npx vitest run src/features/memories/recap/slides/kit/textSide.test.ts` (fails: no module). Run `uv run pytest -q -p no:cacheprovider backend/tests/test_memories_recap_photos.py -k shared_side` (fails: no table yet; ⟂R3 Task 5 must already be in).

- [ ] **Step 2: Implement.** Write the JSON table above. Then `textSide.ts`:

```ts
/**
 * Which side of the closing slide's hero the sentence takes: the side away from her face (spec
 * §7.11). This is the backend's geometry, ported: `recap_photos.text_overlap` (R3) scores a
 * landscape hero by how much of her face the text would cover, so the photo it picks is drawn here
 * with the text where that overlap was measured. The landscape hero is cover-fitted to the
 * 1280 × 800 stage with her face aimed at 34 % (text right, zone 64–100 %) or 66 % (text left,
 * zone 0–36 %); the face band is `FACE_HALF` × its width on each side of its centre; the right
 * side stays unless the left overlaps at least `SIDE_MARGIN` less. One table of cases,
 * `backend/tests/fixtures/recap_text_side.json`, is tested here and against `text_overlap`.
 * Pure; the poster (R4) may import it.
 */
import type { RecapPhoto } from '../../api';
import { STAGE_H, STAGE_W } from '../../useStageScale';
import { isLandscape } from './objpos';

export type TextSide = 'right' | 'left';

export const TEXT_SIDES: Readonly<Record<TextSide, { aim: number; zone: readonly [number, number] }>> = {
    right: { aim: 0.34, zone: [0.64, 1] },
    left: { aim: 0.66, zone: [0, 0.36] },
};
/** Tried in this order; a later side must beat the kept one by `SIDE_MARGIN`. */
const ORDER: readonly TextSide[] = ['right', 'left'];
export const FACE_HALF = 0.68;
export const SIDE_MARGIN = 0.05;

export interface TextPlacement { side: TextSide; overlap: number }

/** Where the face centre lands (a share of the stage width) when aimed at `aim`. */
function faceX(w: number, cx: number, s: number, aim: number): number {
    const over = w * s - STAGE_W;
    const off = Math.min(Math.max(cx * s - aim * STAGE_W, 0), over);
    return (cx * s - off) / STAGE_W;
}

export function textPlacement(photo: RecapPhoto): TextPlacement {
    const { face, w, h } = photo;
    if (!face || !w || !h) return { side: 'right', overlap: 0 };
    const cx = (face.x + face.w / 2) * w;
    const s = Math.max(STAGE_W / w, STAGE_H / h);
    const half = ((face.w * w * s) / STAGE_W) * FACE_HALF;
    let best: TextPlacement | null = null;
    for (const side of ORDER) {
        const { aim, zone: [z0, z1] } = TEXT_SIDES[side];
        const c = faceX(w, cx, s, aim);
        const a = c - half;
        const b = c + half;
        const overlap = Math.max(0, Math.min(b, z1) - Math.max(a, z0)) / Math.max(b - a, 1e-6);
        if (best === null || overlap < best.overlap - SIDE_MARGIN) best = { side, overlap };
    }
    return best ?? { side: 'right', overlap: 0 };
}

export type SentenceFallback = 'no_face' | 'no_size' | 'portrait';
export interface SentenceLayout { layout: 'landscape' | 'portrait'; side: TextSide; fallback: SentenceFallback | null }

export function sentenceLayout(photo: RecapPhoto): SentenceLayout {
    if (!isLandscape(photo)) return { layout: 'portrait', side: 'right', fallback: 'portrait' };
    if (!photo.w || !photo.h) return { layout: 'landscape', side: 'right', fallback: 'no_size' };
    if (!photo.face) return { layout: 'landscape', side: 'right', fallback: 'no_face' };
    return { layout: 'landscape', side: textPlacement(photo).side, fallback: null };
}
```

Spec §7.11, after "on the side of the hero photo away from her face": "(as built: the frontend's `slides/kit/textSide.ts` ports `recap_photos.text_overlap`'s geometry; `backend/tests/fixtures/recap_text_side.json` pins both; a portrait hero keeps the text right)".

- [ ] **Step 3: Verify.** `npx vitest run src/features/memories/recap/slides/kit`, `npx tsc --noEmit`, `npm run lint`, the guard test. Then `uv run pytest -q -p no:cacheprovider backend/tests/test_memories_recap_photos.py backend/tests/test_memories_recap_rules_version.py`: green, and the ratchet unchanged because no rule module was touched. Then `uv run ruff check backend/tests/test_memories_recap_photos.py` and `uv run ruff format --check backend/tests/test_memories_recap_photos.py`.
- [ ] **Step 4: Commit** `feat(memories): share the recap text-side rule with the backend`

### Task 4: The closing sentence sits away from her face

**Files:**
- Modify: `R/slides/Sentence.tsx`, `R/slides/Sentence.test.tsx`, `features/memories/memoriesLog.ts` (+ test), `backend/tests/fixtures/memories_log_codes.json`, `R/__fixtures__/galleryVariants.ts`, `docs/design/DESIGN_SYSTEM.md` (the two sentence scrim rows), the slide reference §B.11 ("as built")

**Interfaces:**
- Consumes: `sentenceLayout`, `TEXT_SIDES`, `TextSide` (Task 3). Also, as verified: `Sentence` (`SlideProps<SentenceData>`), `sentenceColumnScrim(span)` and `SENTENCE_SCRIM` (`design/tokens/recap.ts`), `SENTENCE_RIGHT = 84` (`recapCopy.ts`; the text's inset from the stage edge on its own side), `bg-recap-scrim-corner`, `StagePhoto` `fx`/`fy`, `objectPosition`, and `flatPicture`, `sentenceSlide` and `SENTENCES` (`galleryVariants.ts`).
- Produces: `Sentence` draws `data-side="right" | "left"` on `sentence-hero` and gains `data-testid="sentence-meta-box"` on the meta block's box. It logs `recap_play` phase `layout` once per visit (`key: 'sentence'`, `reason`: `text_right` / `text_left`, plus `fallback`: `no_face` / `no_size` / `portrait` when the rule did not decide). `memoriesLog.ts`: `RECAP_PLAY_PHASES` gains `'layout'`, and `RECAP_LAYOUT_REASONS = ['text_right', 'text_left'] as const`.

- [ ] **Step 1: Failing tests.** Append to `Sentence.test.tsx` (new imports: `RECAP_CASES`, `type RecapCaseName` from `'../__fixtures__/v7'`; `objectPosition` from `'./kit/objpos'`; `sentenceLayout` from `'./kit/textSide'`; `type RecapFaceBox` from `'../api'`):

```tsx
const FACE_LEFT: RecapFaceBox = { x: 0.1, y: 0.2, w: 0.1, h: 0.2 };
const FACE_RIGHT: RecapFaceBox = { x: 0.8, y: 0.2, w: 0.1, h: 0.2 };
const faced = (face: RecapFaceBox | null, size: { w: number | null; h: number | null } = { w: 2000, h: 1000 }) =>
    withSentence({}, { ...size, face, is_her: face ? true : null });
const layoutLogs = () => vi.mocked(clientLog).mock.calls
    .filter(([e, f]) => e === 'recap_play' && (f as { phase: string }).phase === 'layout').map(([, f]) => f);

describe('Sentence: the side away from her face (spec §7.11, Ref §B.11 flip)', () => {
    it('her face on the left: the text stays right and her face is aimed at a third', () => {
        const recap = faced(FACE_LEFT);
        renderSentence(recap);
        expect(screen.getByTestId('sentence-hero')).toHaveAttribute('data-side', 'right');
        expect(screen.getByTestId('her-vertical')).toHaveClass('right-[84px]');
        expect(screen.getByTestId('stage-photo').style.objectPosition)
            .toBe(objectPosition(slideOf(recap, 'sentence').photo, 1280, 800, 0.34, 0.42));
        expect(layoutLogs()).toEqual([{ phase: 'layout', key: 'sentence', reason: 'text_right' }]);
    });

    it('her face on the right: text, both scrims and the name move left, her face is aimed at two thirds', () => {
        const recap = faced(FACE_RIGHT);
        renderSentence(recap);
        expect(screen.getByTestId('sentence-hero')).toHaveAttribute('data-side', 'left');
        const text = screen.getByTestId('her-vertical');
        expect(text).toHaveClass('left-[84px]', 'top-[84px]', 'max-h-[650px]');
        expect(text).not.toHaveClass('right-[84px]');
        expect(screen.getByTestId('sentence-scrim-column')).toHaveClass('left-0', '-scale-x-100');
        expect(screen.getByTestId('sentence-scrim-column')).not.toHaveClass('right-0');
        expect(screen.getByTestId('sentence-scrim-corner')).toHaveClass('inset-0', 'bg-recap-scrim-corner', '-scale-x-100');
        expect(screen.getByTestId('sentence-meta-box')).toHaveClass('right-[56px]', 'text-right');
        expect(screen.getByTestId('sentence-starred')).toHaveClass('justify-end');
        expect(screen.getByTestId('stage-photo').style.objectPosition)
            .toBe(objectPosition(slideOf(recap, 'sentence').photo, 1280, 800, 0.66, 0.42));
        expect(layoutLogs()).toEqual([{ phase: 'layout', key: 'sentence', reason: 'text_left' }]);
    });

    it('the mirrored column scrim keeps its width and curve (only its box is mirrored)', () => {
        const recap = faced(FACE_RIGHT);
        renderSentence(recap);
        const { lines, size } = vsplit(slideOf(recap, 'sentence').sentence.text, 'ゆき');
        const { width } = sentenceBlock(lines, size, 'ゆき');
        const scrim = screen.getByTestId('sentence-scrim-column');
        expect(scrim.style.width).toBe(`${Math.ceil(width + 84 + SENTENCE_SCRIM.columnFeather)}px`);
        expect(scrim.style.backgroundImage).toBe(sentenceColumnScrim(width + 84));
    });

    it('a portrait hero never flips; no face or no size keeps R2\'s layout; each is logged by code', () => {
        for (const [recap, fallback] of [
            [faced(FACE_RIGHT, { w: 1000, h: 2000 }), 'portrait'],
            [faced(null), 'no_face'],
            [faced(FACE_RIGHT, { w: null, h: null }), 'no_size'],
        ] as const) {
            vi.mocked(clientLog).mockClear();
            const { unmount } = renderSentence(recap);
            expect(screen.getByTestId('sentence-hero')).toHaveAttribute('data-side', 'right');
            expect(screen.getByTestId('her-vertical')).toHaveClass('right-[84px]');
            expect(screen.getByTestId('sentence-scrim-column')).not.toHaveClass('-scale-x-100');
            expect(layoutLogs()).toEqual([{ phase: 'layout', key: 'sentence', reason: 'text_right', fallback }]);
            unmount();
        }
    });

    it('logs the side once per visit, even in StrictMode', () => {
        render(<StrictMode><Sentence data={slideOf(faced(FACE_RIGHT), 'sentence')} recap={faced(FACE_RIGHT)} nickname="ゆき" serviceId="hinatazaka46" reducedMotion={false} paused={false} still={false} /></StrictMode>);
        expect(layoutLogs()).toHaveLength(1);
    });

    it('every fixture case draws the side the rule gives', () => {
        for (const name of RECAP_CASES as RecapCaseName[]) {
            const recap = recapCase(name);
            if (!recap.slides.some((s) => s.key === 'sentence')) continue;
            const { unmount } = renderSentence(recap);
            expect(screen.getByTestId('sentence-hero'), name).toHaveAttribute('data-side', sentenceLayout(slideOf(recap, 'sentence').photo).side);
            unmount();
        }
    });
});
```

(`StrictMode` from `'react'`.) `memoriesLog.test.ts`: every `RECAP_LAYOUT_REASONS` value matches the code pattern.

Run `npx vitest run src/features/memories/recap/slides/Sentence.test.tsx src/features/memories/memoriesLog.test.ts`: they fail.

- [ ] **Step 2: Implement** in `Sentence.tsx`:
  - Import `sentenceLayout` and `TEXT_SIDES`, and `type TextSide`, from `'./kit/textSide'`. Import `useEffect` and `useRef`, and `logRecapPlay` from `'../../memoriesLog'`.
  - Replace `LANDSCAPE_FACE` with a per-side aim taken from the shared constants: `const landscapeFace = (side: TextSide) => ({ fx: TEXT_SIDES[side].aim, fy: 0.42 });`.
  - `Hero` gains a prop `side: TextSide`, sets `data-side={side}` on `sentence-hero`, and passes `{...landscapeFace(side)}` to the landscape `StagePhoto`. The portrait branch is unchanged.
  - In `Sentence`:

```tsx
    const placement = useMemo(() => sentenceLayout(data.photo), [data.photo]);
    const left = placement.side === 'left';
    // The side, once per visit, by code (React's StrictMode runs the effect twice on one mount).
    const sideLogged = useRef(false);
    useEffect(() => {
        if (sideLogged.current) return;
        sideLogged.current = true;
        logRecapPlay('layout', {
            key: 'sentence',
            reason: left ? 'text_left' : 'text_right',
            ...(placement.fallback ? { fallback: placement.fallback } : {}),
        });
    }, [left, placement.fallback]);
```

  - The column scrim: `className={cn('absolute bottom-0 top-0', left ? 'left-0 -scale-x-100' : 'right-0')}` with the same `style`. The corner: `className={cn('absolute inset-0 bg-recap-scrim-corner', left && '-scale-x-100')}`. Both get a comment: "mirrored on its own box: the gradient and its contrast proof are the right side's".
  - `HerVertical`'s `className`: `cn('absolute top-[84px] max-h-[650px] font-semibold text-recap-on-dark text-shadow-recap', left ? 'left-[84px]' : 'right-[84px]')`.
  - The meta box: `data-testid="sentence-meta-box"` and `className={cn('absolute bottom-[44px] text-recap-on-dark text-shadow-recap', left ? 'right-[56px] text-right' : 'left-[56px]')}`. The ★ row: `cn('mb-3 flex items-center gap-2 font-sans text-stage-15 tracking-stage-meta', left && 'justify-end')`.
  - The header comment: replace "R2 never flips: her face is not known yet, so the text is always on the right." with: "The text takes the side of a landscape hero away from her face (`kit/textSide.ts`, the backend's own geometry): on the left, the text sits at left 84, both scrims are mirrored and the name moves to the bottom-right; a portrait hero, or one without a face box, keeps the text right." Update `SENTENCE_RIGHT`'s comment in `recapCopy.ts`: "the text's inset from the stage edge on its own side".

  `memoriesLog.ts`: add `'layout'` to `RECAP_PLAY_PHASES` and add `RECAP_LAYOUT_REASONS`. Document the phase in `logRecapPlay`'s comment: "`layout`: the closing slide placed its text; `reason` the side, `fallback` why the rule did not decide." `memories_log_codes.json`: append `"layout"` to `recap_play.phase`.

  `galleryVariants.ts` (after the existing `v-sentence-*` entries):

```ts
    // Spec §7.11 / Ref §B.11 flip: her face box decides the side (the stand-in picture rings the box).
    'v-sentence-face-left': () => sentenceSlide({}, { w: 2000, h: 1000, face: { x: 0.1, y: 0.2, w: 0.1, h: 0.2 }, is_her: true }),
    'v-sentence-face-right': () => sentenceSlide({}, { w: 2000, h: 1000, face: { x: 0.8, y: 0.2, w: 0.1, h: 0.2 }, is_her: true }),
    'v-sentence-face-centre': () => sentenceSlide({}, { w: 2000, h: 1000, face: { x: 0.25, y: 0, w: 0.5, h: 1 }, is_her: true }),
    'v-sentence-face-right-longest': () => sentenceSlide({ text: SENTENCES.longest, favorited: true }, { w: 2000, h: 1000, face: { x: 0.8, y: 0.2, w: 0.1, h: 0.2 }, is_her: true }),
    'v-sentence-face-right-white': () => sentenceSlide({ text: SENTENCES.longest, favorited: true }, {
        w: 2000, h: 1000, face: { x: 0.8, y: 0.2, w: 0.1, h: 0.2 }, is_her: true, media_url: flatPicture(recapTokens.color.onDark, 2000, 1000),
    }),
    'v-sentence-face-right-portrait': () => sentenceSlide({}, { w: 1000, h: 2000, face: { x: 0.6, y: 0.1, w: 0.2, h: 0.1 }, is_her: true }),
```

  Docs:
  - `DESIGN_SYSTEM.md`, rows `bg-recap-scrim-corner` and `sentenceColumnScrim(span)`: add "With the text on the left (her face on the right, `kit/textSide.ts`), both boxes are mirrored with `-scale-x-100` (the column box at the stage's left edge); the same curves and contrast hold."
  - Slide reference §B.11, after the `flip` bullet: "As built (R3b): `sentenceLayout` (`kit/textSide.ts`) decides; a portrait hero and a hero without a face box or a size keep the text right; scrims mirrored with `-scale-x-100`; meta right-aligned at right 56."

- [ ] **Step 3: Look at it.** Start the dev server, then run:
  - `npm run shoot:recap -- --slide sentence` (every case and every `v-sentence-*` variant)
  - `npm run shoot:recap -- --case v-sentence-face-right-longest --slide sentence --lang en`, then the same with `--lang ja`
  - `npm run shoot:recap -- --case v-sentence-face-right --slide sentence --stage fit --viewport 960x640`
  - `npm run shoot:recap -- --player --slide sentence --case faces_ready` (⟂R3 Task 7)

  Open every PNG. On each face variant, check that the face ring and the text do not meet. Check that the five-column longest sentence stays inside the stage on the left. Check that the meta block truncates at its width on the right, and that the white-photo variant keeps the text legible on the mirrored scrims. Check that the portrait variant looks exactly like `v-sentence-portrait`. Stop the dev server.
- [ ] **Step 4: Verify.** `npx vitest run src/features/memories src/design`, `npx tsc --noEmit`, `npm run lint`, the guard test, `uv run pytest -q -p no:cacheprovider backend/tests/test_client_log_api.py`.
- [ ] **Step 5: Commit** `feat(memories): set the closing sentence away from her face`

---

### Task 5: Wave verification (controller)

- [ ] Whole frontend: `npx tsc --noEmit`, `npm run lint`, `npx vitest run`, `npm run build`. Backend: `uv run pytest -q -p no:cacheprovider backend/tests/test_client_log_api.py backend/tests/test_memories_recap_photos.py backend/tests/test_memories_recap_rules_version.py`.
- [ ] Shoot the whole gallery (`npm run shoot:recap`) and the three entry stages in five languages. Look at every cover and sentence shot.
- [ ] Code review of the wave's range on the most capable model, then one fix round.
- [ ] Hand over to R3 Task 10 (the real-data pass on the Windows build, read-only on the verify archive). Its checklist gains these items:
  - (a) A member opened for the first time while her pool is unanalysed shows the label at once and the slow line by 3 s, and opens within the budget. A re-open (cached) shows nothing.
  - (b) A member with a scored ★ video: the clip starts on the cover, loops at `end`, sits on her face, stops on minimise and resumes on restore, does not start with Windows "Show animations" off, and leaves the photo if WebView2 cannot decode it. The badge and its button stay visible in a Windows high-contrast theme. The `media_request` breadcrumbs show bounded `206`s.
  - (c) A hero with her face on the right puts the text on the left. Compare it with the previews at 960 × 640 and at device scale 1.25 and 1.5. Record the result in the ledger.

## Out of scope for R3b

The poster and its `fitPoster` placement (R4; it may import `textSide.ts`). The pickers ("another sentence / photo", R4). Any change to the payload, the backend's picks or `RULES_VERSION`. Progress reporting from the face worker. Video on any slide other than the cover.

## Self-review

### Spec coverage

| Spec | Requirement | Task |
|---|---|---|
| §6.5 | "choosing photos" stage on the entry screen while the build waits | 1 |
| §6.5 / R3 Task 7 | survives the 12 s wait (`RECAP_TIMEOUT_MS` 30 s; stages to very slow; Back) | 1 |
| §6.5 | `faces` state traceable | 1 (`recap_load.kind`) |
| §6.4 | cover plays the best ★ clip muted, looping `[start, end]`, cropped on `focus`; no clip → photo cover | 2 |
| §7.1 / Ref §B.0 | video over the photo, fades in on `playing`, `.live` badge `recap.cover.live` | 2 |
| §7.11 / Ref §B.11 | sentence on the side of the hero away from her face; `flip`: text left 84, scrim mirrored, meta right 56, aim .66 | 3, 4 |
| §6.3 / R3 Task 5 | the hero's `text_overlap` and the slide agree | 3 (shared table) |
| §8.2 (R4) | side rule importable by the poster | 3 (`kit/textSide.ts`) |
| §12 | breadcrumbs for every decision, codes only; i18n in five locales; design tokens only | 1, 2, 4 |
| §13 | frontend tests from fixtures incl. `faces_ready`; design guard; i18n parity | 1–4, 5 |

### Type and name consistency

- `RecapFaces` = `(typeof RECAP_FACES)[number]` (`api.ts`): read by `RecapEntry` and by `logRecapLoad`'s `kind`.
- `RecapCoverVideo` (`api.ts`) = `CoverData['video']` without null: read by `CoverVideo`. The `contract.test.ts` shape for it does not change.
- `objectPositionAt(cx, cy, w, h, boxW, boxH, fx?, fy?)`: used by `objectPosition` and `CoverVideo`.
- `COVER_W`, `COVER_H`, `COVER_FOCUS` (`CoverVideo.tsx`): used by `Cover`'s photo column and by the clip.
- `TextSide`, `TEXT_SIDES`, `FACE_HALF`, `SIDE_MARGIN`, `TextPlacement`, `textPlacement`, `SentenceLayout`, `SentenceFallback`, `sentenceLayout` (`kit/textSide.ts`): `sentenceLayout` is read by `Sentence` and its test; `textPlacement` by the shared-table test and, later, by R4.
- Log codes: `recap_load.kind` ∈ `RECAP_FACES`; `recap_play.phase` gains `cover_video` (Task 2) and `layout` (Task 4); free reason codes `RECAP_COVER_VIDEO_REASONS`, `RECAP_LAYOUT_REASONS`; fallbacks `no_face`, `no_size`, `portrait`; `ui_wait` surface `memories_recap_member`.
- Gallery: `?view=design&recapEntry=<stage>` ↔ `galleryEntryStage` ↔ `--entry <stage>` ↔ `entry-<stage>….png`; variants `v-cover-video`, `v-cover-video-no-photo`, `v-sentence-face-{left,right,centre,right-longest,right-white,right-portrait}`.

## Open points for the controller

1. **One source of truth for the text side.** Recommendation: the frontend recomputes R3's geometry (`kit/textSide.ts`), pinned by `backend/tests/fixtures/recap_text_side.json`, which both test suites read (Decision 7). A backend-served side costs a payload version bump and a rules bump, and R4 would still need a frontend copy for "another photo" and the poster.
2. **Landscape threshold disagrees between the hero pick and the slide.** R3's `_is_landscape` (`w > h`) adds the landscape bonus and the text-overlap penalty to any wider-than-tall photo. The slide draws full-bleed only from `w ≥ 1.15 h` (`isLandscape`), and draws a photo between those two as portrait, where the text never overlaps her. Recommendation: amend R3 Task 5 before it is built, so that `_hero_score` uses `w >= 1.15 * h`. That task bumps `RULES_VERSION` anyway. Otherwise accept that a near-square hero is penalised for an overlap that is never drawn.
3. **Wait timing: the design system's 200 ms / 3 s / 10 s, not a recap-only "about a second".** Recommendation: keep the design system's timing (Decision 1). The label is on screen from 200 ms, and the `minVisible` hold stops flashing.
4. **Back at 10 s in place of the indeterminate bar.** Recommendation: yes (Decision 2). The fan can leave a slow first open, and `ui_wait` records it.
5. **A pause control on the cover clip, and no autoplay under reduced motion or `still`.** The spec does not ask for either. WCAG 2.2.2 needs the control for looping motion longer than 5 s. Recommendation: accept, and record it in spec §6.4 (Task 2 does).
6. **A clip that WebView2 cannot decode** (HEVC `.mov`) falls back to the photo on screen. But the backend still chose it, so a better playable clip loses the cover. Recommendation: count `cover_video` `media_error` in R3 Task 10. If it shows up, have `pick_video` skip what WebView2 cannot play (by extension or codec), in a later rules bump.
7. **Fade length.** Ref §B.0 asks for 0.6 s. Recommendation: use `duration-glide` (400 ms) rather than add a token for one fade.
8. **The poster's side rule is not the slide's.** Spec §8.2 places poster text right then left, accepting the first placement with **no** overlap against an expanded face box. The slide (and R3's hero pick) takes the smaller overlap with a 0.05 margin. Recommendation: R4 imports `TEXT_SIDES` (order and aims) from `kit/textSide.ts` but keeps §8.2's own acceptance test. Say so in the R4 plan instead of calling it "the same rule".
