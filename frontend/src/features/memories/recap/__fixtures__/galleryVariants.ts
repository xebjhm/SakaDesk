/**
 * Named variant cases for the dev-only slide gallery (`SlideGallery.tsx`): payloads built from a
 * contract-fixture case with one slide's data changed, so a slide author can look at a thin or
 * boundary state (`?view=design&recap=v-cover-no-photo&slide=cover`, or
 * `npm run shoot:recap -- --case v-cover-no-photo`) without a throwaway hook. Imported only by the
 * gallery, which only the dev-only design page loads.
 *
 * Adding one:
 * - One variant per state a slide's reference section calls out under "Thin data" or at a fit
 *   boundary (a size band, a clip, a count limit).
 * - The name is `v-` + lower-case words joined by `-`, starting with the slide key it is about
 *   (with `-` for `_`: `v-first-words-…` is about `first_words`).
 * - Build it from a fixture case with `withSlide` (or `withRecap` below when a field outside one
 *   slide must change, such as `period`), and change only the fields the variant is about.
 * - Synthetic text only: never a real name, real message text or a real nickname. Put the
 *   placeholder `%%%` in where the nickname matters.
 */
import type { RecapPayload } from '../api';
import { recapCase, slideOf, withSlide } from './v7';

/** A copy of `recap` with top-level fields (outside the slides) replaced. */
export function withRecap(recap: RecapPayload, patch: Partial<Omit<RecapPayload, 'slides'>>): RecapPayload {
    return { ...structuredClone(recap), ...structuredClone(patch) };
}

/** The base for every variant: a case with every slide and a photo on the cover. */
const base = () => recapCase('full_final');

/** `n` film items, one per month from January, reusing the base's film photos in turn. */
function film(n: number): RecapPayload {
    const recap = base();
    const photos = slideOf(recap, 'cover').film.map((item) => item.photo);
    return withSlide(recap, 'cover', {
        film: Array.from({ length: n }, (_, i) => ({ month: i + 1, photo: structuredClone(photos[i % photos.length]) })),
    });
}

/** Her first words as the backend serves them, already clipped (84 characters / 4 lines, `…`). */
const LONG_FIRST_WORDS =
    'あけましておめでとう%%%！きのうはおそくまでおきていたから、けさはねぼうしちゃった。'
    + 'おしょうがつはおぞうにをたべて、神社へはつもうでにいったよ。おみくじは大…';

export const GALLERY_VARIANTS = {
    // Ref §B.0 Thin data: no photo → the tinted column; one film item; a full year of film.
    'v-cover-no-photo': () => withSlide(base(), 'cover', { photo: null }),
    'v-cover-film-one': () => film(1),
    'v-cover-film-twelve': () => film(12),
    // Ref §B.1: the bubble's size bands (≤ 12 → 46, ≤ 30 → 38, ≤ 56 → 30, else 22) and the clip.
    'v-first-words-short': () => withSlide(base(), 'first_words', { text: 'おはよう%%%🌸' }),
    'v-first-words-mid': () => withSlide(base(), 'first_words', {
        text: 'あけましておめでとう！きのうは雪がふっていたけど、けさは晴れたよ☀️ ことしもいっしょにたのしもうね',
    }),
    'v-first-words-long': () => withSlide(base(), 'first_words', { text: LONG_FIRST_WORDS }),
    'v-first-words-latin': () => withSlide(base(), 'first_words', { text: 'Happy new year %%%! See you soon at the hall :)' }),
} satisfies Record<`v-${string}`, () => RecapPayload>;

export type GalleryVariantName = keyof typeof GALLERY_VARIANTS;

/** Every variant name, in declaration order. */
export const GALLERY_VARIANT_NAMES = Object.keys(GALLERY_VARIANTS) as GalleryVariantName[];

export const isGalleryVariant = (name: string): name is GalleryVariantName =>
    Object.prototype.hasOwnProperty.call(GALLERY_VARIANTS, name);
