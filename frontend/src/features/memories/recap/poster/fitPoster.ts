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
    /** The lines drawn: the columns (vertical) or the rows packed at `size` (horizontal). */
    lines: readonly string[];
    /** The drawn text block (not grown). */
    text: Box;
    crop: Crop;
    coversFace: boolean;
    /** Intersection of the grown face box and the grown text box, poster px². */
    overlap: number;
}

export interface PaperFit {
    size: number;
    /** The columns drawn: the ones the block was fitted for (as `PosterFit.lines`). */
    lines: readonly string[];
    text: Box;
    photo: Box;
    crop: Crop;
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
 * and clears her grown box (right side first, then left), else the largest horizontal size below
 * the photo that clears it (the rows' box ends at `FOOT − PAD − GAP`, so a gap is kept above the
 * foot); when nothing clears, the placement with the least overlap, marked
 * `coversFace`.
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
            const fit: PosterFit = { mode: 'vertical', size, side, lines: columns, text, crop: c, coversFace: false, overlap };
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
        const fit: PosterFit = { mode: 'horizontal', size, side: null, lines, text, crop: c, coversFace: false, overlap };
        if (overlap === 0) return fit;
        tried.push(fit);
    }
    const best = tried.reduce((a, b) => (b.overlap < a.overlap ? b : a));
    return { ...best, coversFace: true };
}

/**
 * The paper layout: her sentence in a vertical block on the right (the largest size from
 * `recap.poster.paper.max` down to `min` whose block fits `PAPER_PHOTO_H` high and
 * `PAPER_TEXT_MAX_W` wide, else `min`) and her photo in the box to its left. While the block fits,
 * the text and the photo box cannot overlap. When it does not fit even at `min`, `min` is still
 * used: the block may run past `PAPER_PHOTO_H`, and the photo box's width is clamped at 0 (a
 * block wider than the page leaves no photo), and `crop` is still called, with a 0-wide box.
 */
export function fitPaper(photo: PosterPhotoGeometry, columns: readonly string[], measure: Measure): PaperFit {
    const { W, M, PAPER_PHOTO_H, PAPER_TEXT_MAX_W, PAPER_GAP } = POSTER;
    const { max, min } = recap.poster.paper;
    let size: number = min;
    for (let s = max; s >= min; s -= 1) {
        const b = measure('vertical', columns, s);
        if (b.h <= PAPER_PHOTO_H && b.w <= PAPER_TEXT_MAX_W) { size = s; break; }
    }
    const b = measure('vertical', columns, size);
    const photoBox = { x: M, y: M, w: Math.max(0, W - 2 * M - b.w - PAPER_GAP), h: PAPER_PHOTO_H };
    return {
        size,
        lines: columns,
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

/** `layout` log reason of a fit: `vertical_right`, `vertical_left`, `horizontal` or `covers_face`. */
export function fitReason(fit: PosterFit): 'vertical_right' | 'vertical_left' | 'horizontal' | 'covers_face' {
    if (fit.coversFace) return 'covers_face';
    return fit.mode === 'horizontal' ? 'horizontal' : fit.side === 'left' ? 'vertical_left' : 'vertical_right';
}
