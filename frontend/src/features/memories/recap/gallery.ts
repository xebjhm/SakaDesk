/**
 * Helpers of the dev-only slide gallery (`SlideGallery.tsx`, on the `?view=design` page): the
 * queries that pick one slide or what else the gallery draws (the member wait, the opening, the
 * poster page, the year poster and its other styles, the personal poster), and stand-in pictures
 * for the fixture's photos, whose `media_url` points at no server in a dev or test run. Imported
 * only by the design page (which reads the queries), the gallery, its fixtures and its tests.
 */
import { aurora, brandInk } from '../../../design/tokens';
import type { RecapPayload, RecapPhoto } from './api';
import { PERSONAL_VARIANT_NAMES, type PersonalVariant } from './personal/personalVariants';
import { POSTER_LAYOUTS, type PosterLayout } from './poster/posterFits';
import { isCallShotState, type CallShotState } from './slides/kit/callShot';

/**
 * A page of the gallery: one fixture case (`?view=design&recap=<case>`), or one slide of it
 * (`&slide=<key>`, with `&stage=fit` drawn through `RecapStage`, `&at=<ms>` for a slide with
 * its own clock, and `&call=<state>` for the voice slide's call held at a state), or the real
 * player on the case, paused at one slide (`&player=<key>`).
 */
export interface GalleryQuery {
    recapCase: string;
    /** Null: every registered slide of the case, in play order. */
    slide: string | null;
    /** One slide through `RecapStage`, scaled to fill the window, instead of the bare 1280 × 800 layer. */
    fit: boolean;
    /**
     * One slide drawn playing (not `still`) at this fixed time on its own clock (`SlideClockAt`),
     * so a played-out state (the months one at a time) can be looked at. Null: the final frame.
     */
    atMs?: number | null;
    /**
     * The voice slide's call held at a state only a press reaches (`playing`, `paused`, `ended`,
     * `failed`; `SlideCallAt`), drawn without sound. Absent: the call as the slide starts it.
     */
    call?: CallShotState;
    /**
     * The real `RecapPlayer` playing the case, paused at the first slide of this key and drawn at
     * its final frame (its chrome over it: the progress bar, the step zones, Pause and Close).
     * Absent: no player.
     */
    player?: string;
}

/** The case or single-slide query, or null for the design page with the gallery's index. */
export function galleryQuery(search: string): GalleryQuery | null {
    const params = new URLSearchParams(search);
    const recapCase = params.get('recap');
    if (!recapCase) return null;
    const slide = params.get('slide') || null;
    const at = params.get('at');
    const atMs = slide !== null && at !== null && /^\d+$/.test(at) ? Number(at) : null;
    const call = params.get('call');
    const player = params.get('player');
    return {
        recapCase, slide, fit: slide !== null && params.get('stage') === 'fit', atMs,
        ...(slide !== null && call !== null && isCallShotState(call) ? { call } : {}),
        ...(player ? { player } : {}),
    };
}

/**
 * The stages the recap's member wait can be held at for a shot (`RecapEntryShot`), and `failed`:
 * the member load's timeout card that can follow the wait, with its Retry and Back.
 */
export const ENTRY_SHOT_STAGES = ['shown', 'slow', 'verySlow', 'failed'] as const;
export type EntryShotStage = (typeof ENTRY_SHOT_STAGES)[number];

/** The member wait's stage from `?view=design&recapEntry=<stage>`, or null when absent or unknown. */
export function galleryEntryStage(search: string): EntryShotStage | null {
    const stage = new URLSearchParams(search).get('recapEntry');
    return (ENTRY_SHOT_STAGES as readonly string[]).includes(stage ?? '') ? (stage as EntryShotStage) : null;
}

/** The opening's slides the gallery can draw alone (`OpeningShot`); the keys of `OPENING_REGISTRY`. */
export const OPENING_SHOT_KEYS = ['o1_stars', 'o2_titles'] as const;
export type OpeningShotKey = (typeof OPENING_SHOT_KEYS)[number];

export interface OpeningQuery {
    key: OpeningShotKey;
    /** A generated roster of this many members (2 to 200), or null for the fixture's own overview. */
    roster: number | null;
    /** Through `RecapStage`, scaled to the window (`&stage=fit`), instead of the bare 1280 × 800 layer. */
    fit: boolean;
}

/** An opening slide from `?view=design&recapOpening=<key>[&roster=<n>][&stage=fit]`, or null. */
export function galleryOpeningQuery(search: string): OpeningQuery | null {
    const params = new URLSearchParams(search);
    const key = params.get('recapOpening');
    if (!(OPENING_SHOT_KEYS as readonly string[]).includes(key ?? '')) return null;
    const raw = params.get('roster') ?? '';
    const n = /^\d+$/.test(raw) ? Number(raw) : null;
    const roster = n !== null && n >= 2 && n <= 200 ? n : null;
    return { key: key as OpeningShotKey, roster, fit: params.get('stage') === 'fit' };
}

/**
 * The recap cases the poster page is shot with (`?posterPage=`): each has a poster (`standard`'s
 * serves the Year map alone: the page without the Sentence style).
 */
export const POSTER_PAGE_CASES = ['full_final', 'phrase_fallback', 'standard'] as const;
export type PosterPageCase = (typeof POSTER_PAGE_CASES)[number];

/** The `posterPage` param, when it names one of {@link POSTER_PAGE_CASES}. */
export function galleryPosterPageCase(search: string): PosterPageCase | null {
    const name = new URLSearchParams(search).get('posterPage');
    return (POSTER_PAGE_CASES as readonly string[]).includes(name ?? '') ? (name as PosterPageCase) : null;
}

/** The year poster's layouts (defined with `PosterLayout` in `poster/posterFits.ts`), in the order the shoot script takes them. */
export { POSTER_LAYOUTS };

/**
 * The poster gallery's page from `?view=design&poster=<layout>[&variant=<name>]`: every poster
 * variant in that layout (variant null), or one alone; null when absent or not a layout.
 */
export function galleryPosterQuery(search: string): { layout: PosterLayout; variant: string | null } | null {
    const params = new URLSearchParams(search);
    const layout = params.get('poster');
    if (!(POSTER_LAYOUTS as readonly string[]).includes(layout ?? '')) return null;
    return { layout: layout as PosterLayout, variant: params.get('variant') || null };
}

/** The address of a poster gallery page (relative): the layout's index, or one variant. */
export function galleryPosterHref(layout: PosterLayout, variant?: string): string {
    const q = new URLSearchParams({ view: 'design', poster: layout });
    if (variant) q.set('variant', variant);
    return `?${q}`;
}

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

/** The personal poster gallery's variant from `?view=design&personal=<variant>`; null when absent or unknown. */
export function galleryPersonalQuery(search: string): { variant: PersonalVariant } | null {
    const name = new URLSearchParams(search).get('personal');
    return (PERSONAL_VARIANT_NAMES as readonly string[]).includes(name ?? '') ? { variant: name as PersonalVariant } : null;
}

/** The address of a gallery page (relative, so it keeps the dev server's origin). */
export function galleryHref(recapCase: string, slide?: string): string {
    const q = new URLSearchParams({ view: 'design', recap: recapCase });
    if (slide) q.set('slide', slide);
    return `?${q}`;
}

/**
 * The slide a named variant is about: the key whose `-` form starts the name after `v-`
 * (`v-year-map-off` → `year_map`), the longest such key when one starts another; null for a
 * fixture case or a variant about none of `keys`. A variant's row and pages show only that slide.
 */
export function variantSlideKey(name: string, keys: readonly string[]): string | null {
    if (!name.startsWith('v-')) return null;
    const rest = name.slice(2);
    const fits = keys.filter((key) => rest.startsWith(`${key.replace(/_/g, '-')}-`));
    return fits.length ? fits.reduce((a, b) => (b.length > a.length ? b : a)) : null;
}

/** A photo of unknown size is drawn 3:2 (it counts as landscape, like `isLandscape`). */
const UNKNOWN_W = 1200;
const UNKNOWN_H = 800;

/**
 * A stand-in picture for `photo` (no file, no literal colours: the aurora stops and the brand
 * ink): drawn at the photo's own proportions so portrait and landscape crops look different, an
 * inset frame so the crop shows, and a ring over the face box when the photo has one.
 */
export function pictureFor(photo: RecapPhoto): string {
    const w = photo.w ?? UNKNOWN_W;
    const h = photo.h ?? UNKNOWN_H;
    const stops = aurora.stops;
    const n = Math.abs(photo.message_id);
    const sky = stops[n % stops.length];
    const sun = stops[(n + 3) % stops.length];
    // Proportional sizes (rounded to hundredths): the fixture's photos are as small as 40 × 30.
    const u = (v: number) => Math.round(v * 100) / 100;
    const m = Math.min(w, h);
    const inset = u(m * 0.04);
    const parts = [
        `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`,
        `<rect width="${w}" height="${h}" fill="${sky}"/>`,
        `<circle cx="${u(w * 0.72)}" cy="${u(h * 0.3)}" r="${u(m * 0.12)}" fill="${sun}"/>`,
        `<path d="M0 ${h} L${u(w * 0.35)} ${u(h * 0.55)} L${u(w * 0.6)} ${u(h * 0.78)} L${u(w * 0.82)} ${u(h * 0.62)} L${w} ${h} Z" fill="${brandInk[300]}"/>`,
        `<rect x="${inset}" y="${inset}" width="${u(w - 2 * inset)}" height="${u(h - 2 * inset)}" fill="none" stroke="${brandInk[500]}" stroke-width="${u(m * 0.01)}"/>`,
    ];
    if (photo.face) {
        const { x, y, w: fw, h: fh } = photo.face;
        parts.push(
            `<rect data-face="1" x="${u(x * w)}" y="${u(y * h)}" width="${u(fw * w)}" height="${u(fh * h)}" `
            + `rx="${u(Math.min(fw * w, fh * h) / 2)}" fill="none" stroke="${brandInk[800]}" stroke-width="${u(m * 0.02)}"/>`,
        );
    }
    parts.push('</svg>');
    return `data:image/svg+xml,${encodeURIComponent(parts.join(''))}`;
}

/**
 * A picture of one flat colour at `w` × `h` (an SVG data URI), for a variant that shows text over
 * the worst photo there is (all white) or the darkest. `galleryRecap` leaves it in place.
 */
export function flatPicture(fill: string, w: number, h: number): string {
    return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="${fill}"/></svg>`)}`;
}

/** A photo: the payload's picture objects carry `media_url` with `face` (a voice clip has no `face`). */
function isPhoto(node: Record<string, unknown>): boolean {
    return typeof node.media_url === 'string' && 'face' in node && 'w' in node && 'h' in node;
}

/** A copy of `recap` whose every photo shows {@link pictureFor}; everything else is untouched. */
export function galleryRecap(recap: RecapPayload): RecapPayload {
    const copy = structuredClone(recap);
    const walk = (node: unknown): void => {
        if (Array.isArray(node)) {
            node.forEach(walk);
            return;
        }
        if (!node || typeof node !== 'object') return;
        const o = node as Record<string, unknown>;
        // A photo served without a URL keeps none, so a variant can show one that fails to load; one
        // that is already a picture (`flatPicture`) keeps it, so a variant can show a worst-case photo.
        if (isPhoto(o) && o.media_url !== '' && !String(o.media_url).startsWith('data:')) o.media_url = pictureFor(o as unknown as RecapPhoto);
        Object.values(o).forEach(walk);
    };
    walk(copy);
    return copy;
}
