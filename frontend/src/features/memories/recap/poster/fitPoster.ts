/**
 * Where the year poster's sentence goes (spec §8.2). Pure: a function of the
 * photo's size and her box, the text's lines and an injected measurer; never touches the DOM.
 * Poster units: 448 × 560 design px. The sizes are token data (`recap.poster`). Both fits say
 * whether her words stay inside the poster (`fits`); which layout is then drawn is `shownLayout`'s
 * (`posterFits.ts`).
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
    /** The lines drawn: the columns (vertical) or the rows packed at `size` (horizontal). */
    lines: readonly string[];
    /** The drawn text block (not grown). */
    text: Box;
    crop: Crop;
    coversFace: boolean;
    /** Intersection of the grown face box and the grown text box, poster px². */
    overlap: number;
    /**
     * Her words lie inside the poster. Columns always do (their bounds keep them there); rows do
     * while their box starts at or below the top margin `M`. The rows' width needs no test: the
     * block is `W − 2·M` wide and wraps a longer row at its edge (`posterTextClass`).
     */
    fits: boolean;
}

export interface PaperFit {
    size: number;
    /** The columns drawn: the ones the block was fitted for (as `PosterFit.lines`). */
    lines: readonly string[];
    text: Box;
    photo: Box;
    crop: Crop;
    /**
     * The block at `size` is no higher than `PAPER_PHOTO_H` and no wider than `PAPER_TEXT_MAX_W`.
     * False: this layout is not drawn (`shownLayout`).
     */
    fits: boolean;
}

const pct = (v: number) => `${Math.round(v * 100) / 100}%`;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * Cover-crop `photo` into `boxW` × `boxH` with her face centre aimed at (`tx`, `ty`) of the box,
 * the offset clamped to the picture (as `objpos.ts`). Without a face the centre column at 25 %
 * from the top; without a size `50% 25%` and scale 1. An axis that overflows by under 1 px is
 * centred (`50%`, offset half the overflow), so `objectPosition` and the offsets that place her
 * face box agree; `objpos.ts` writes `0%` below 0.01 px instead, which draws the same picture.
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
    if (ox < 1) offX = ox / 2;
    if (oy < 1) offY = oy / 2;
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

/**
 * The poster's layout: the largest vertical size whose block passes the height and width bounds
 * and clears her grown box (right side first, then left), else the largest horizontal size whose
 * rows, set over the photo at the foot, clear it and whose box starts at or below the top margin
 * (the rows' box ends at `FOOT − PAD − GAP`, so a gap is kept above the foot). When nothing is
 * clear and whole: the placement with the least overlap (the first tried on a tie) among those
 * that hold her words whole (`fits`), or among all of them when none does, marked `coversFace`
 * when it overlaps her.
 */
export function fitPoster(
    photo: PosterPhotoGeometry,
    columns: readonly string[],
    rowsAt: (size: number) => readonly string[],
    measure: Measure,
): PosterFit {
    const { W, M, FOOT, PAD, GAP, MAX_TEXT_SHARE, TARGET_Y } = POSTER;
    const tried: PosterFit[] = [];
    const sized = recap.poster.vertical
        .map((size) => ({ size, b: measure('vertical', columns, size) }))
        .filter(({ b }) => b.h <= FOOT - M - GAP && b.w <= W * MAX_TEXT_SHARE);
    for (const { size, b } of sized) {
        for (const side of ['right', 'left'] as const) {
            const x0 = side === 'right' ? W - M - b.w : M;
            const text = { x: x0, y: M, w: b.w, h: b.h };
            const tx = side === 'right' ? (W - M - b.w - GAP) / 2 / W : (M + b.w + GAP + W) / 2 / W;
            const c = crop(photo, W, POSTER.H, tx, TARGET_Y.vertical);
            const overlap = intersection(grownFace(photo, c), grow(text, PAD));
            const fit: PosterFit = { mode: 'vertical', size, side, lines: columns, text, crop: c, coversFace: false, overlap, fits: true };
            if (overlap === 0) return fit;
            tried.push(fit);
        }
    }
    for (const size of recap.poster.horizontal) {
        const lines = rowsAt(size);
        const b = measure('horizontal', lines, size);
        const text = { x: M, y: FOOT - PAD - GAP - b.h, w: W - 2 * M, h: b.h };
        const c = crop(photo, W, POSTER.H, 0.5, TARGET_Y.horizontal);
        const overlap = intersection(grownFace(photo, c), grow(text, PAD));
        const fit: PosterFit = { mode: 'horizontal', size, side: null, lines, text, crop: c, coversFace: false, overlap, fits: text.y >= M };
        if (overlap === 0 && fit.fits) return fit;
        tried.push(fit);
    }
    // Nothing is clear and whole: the least overlap among the placements that hold her words whole,
    // or among all of them when none does.
    const whole = tried.filter((f) => f.fits);
    const best = (whole.length > 0 ? whole : tried).reduce((a, b) => (b.overlap < a.overlap ? b : a));
    return { ...best, coversFace: best.overlap > 0 };
}

/**
 * The paper layout: her sentence in a vertical block on the right (the largest size from
 * `recap.poster.paper.max` down to `min` whose block fits `PAPER_PHOTO_H` high and
 * `PAPER_TEXT_MAX_W` wide, else `min`) and her photo in the box to its left. While the block fits,
 * the text and the photo box cannot overlap. When it does not fit even at `min`, `min` is still
 * used and `fits` is false: the caller does not draw it (`shownLayout`). The geometry is returned
 * all the same: the block may run past `PAPER_PHOTO_H`, the photo box's width is clamped at 0 (a
 * block wider than the page leaves no photo), and `crop` is still called, with a 0-wide box.
 */
export function fitPaper(photo: PosterPhotoGeometry, columns: readonly string[], measure: Measure): PaperFit {
    const { W, M, PAPER_PHOTO_H, PAPER_TEXT_MAX_W, PAPER_GAP } = POSTER;
    const { max, min } = recap.poster.paper;
    let size: number = min;
    let fits = false;
    for (let s = max; s >= min; s -= 1) {
        const b = measure('vertical', columns, s);
        if (b.h <= PAPER_PHOTO_H && b.w <= PAPER_TEXT_MAX_W) { size = s; fits = true; break; }
    }
    const b = measure('vertical', columns, size);
    const photoBox = { x: M, y: M, w: Math.max(0, W - 2 * M - b.w - PAPER_GAP), h: PAPER_PHOTO_H };
    return {
        size,
        lines: columns,
        text: { x: W - M - b.w, y: M, w: b.w, h: b.h },
        photo: photoBox,
        crop: crop(photo, photoBox.w, photoBox.h, 0.5, POSTER.TARGET_Y.vertical),
        fits,
    };
}

/** The ems of text (`dlen`) one row holds at `size`: the inner width over a glyph's advance along a row. */
export function rowRoom(size: number): number {
    return (POSTER.W - 2 * POSTER.M) / (size * POSTER.ROW_ADVANCE);
}

/**
 * Rows for horizontal text at `size`: whole columns joined while they fit the inner width. A column
 * longer than the room (`rowRoom`) stays a row of its own and is not cut here: only the browser
 * knows the real advances, so the drawn block wraps it at its box, inside a run with no break
 * point when it must (`posterTextClass`). No row is drawn past the poster's margins; the measurer
 * measures the wrapped block and the estimate counts its lines (`estimateMeasure`).
 */
export function packRows(columns: readonly string[], size: number, nickname: string): string[] {
    const room = rowRoom(size);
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

/**
 * The em estimate (jsdom, unit tests, and the app when the hidden node measures 0). A row longer
 * than the room of its size counts as the lines the block wraps it into.
 */
export function estimateMeasure(nickname: string): Measure {
    return (mode, lines, size) => {
        if (mode === 'vertical') {
            return { w: lines.length * size * POSTER.COLUMN_PITCH, h: Math.max(0, ...lines.map((l) => dlen(l, nickname))) * size * POSTER.GLYPH_ADVANCE };
        }
        const room = rowRoom(size);
        const drawn = lines.reduce((n, l) => n + Math.max(1, Math.ceil(dlen(l, nickname) / room)), 0);
        return { w: POSTER.W - 2 * POSTER.M, h: drawn * size * POSTER.ROW_PITCH };
    };
}

/** `layout` log reason of a fit: `vertical_right`, `vertical_left`, `horizontal` or `covers_face`. */
export function fitReason(fit: PosterFit): 'vertical_right' | 'vertical_left' | 'horizontal' | 'covers_face' {
    if (fit.coversFace) return 'covers_face';
    return fit.mode === 'horizontal' ? 'horizontal' : fit.side === 'left' ? 'vertical_left' : 'vertical_right';
}
