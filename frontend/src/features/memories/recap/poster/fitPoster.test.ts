import { describe, it, expect } from 'vitest';
import { dlen } from '../slides/kit/text';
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

/**
 * The overlap of her grown face with the grown text box, computed here and not by the module:
 * her box where the fit's crop draws it, grown 0.14 either side, 0.32 above and 0.12 below; the
 * text box grown by 8 on every side; the area of their intersection.
 */
function overlapOf(
    photo: { w: number; h: number; face: { x: number; y: number; w: number; h: number } },
    fit: { text: { x: number; y: number; w: number; h: number }; crop: { scale: number; offX: number; offY: number } },
): number {
    const { scale, offX, offY } = fit.crop;
    const fw = photo.face.w * photo.w * scale;
    const fh = photo.face.h * photo.h * scale;
    const fx = photo.face.x * photo.w * scale - offX;
    const fy = photo.face.y * photo.h * scale - offY;
    const f = { l: fx - 0.14 * fw, r: fx + fw + 0.14 * fw, t: fy - 0.32 * fh, b: fy + fh + 0.12 * fh };
    const t = { l: fit.text.x - 8, r: fit.text.x + fit.text.w + 8, t: fit.text.y - 8, b: fit.text.y + fit.text.h + 8 };
    const w = Math.min(f.r, t.r) - Math.max(f.l, t.l);
    const h = Math.min(f.b, t.b) - Math.max(f.t, t.t);
    return w > 0 && h > 0 ? w * h : 0;
}

describe('fitPoster: the table (decisions §3)', () => {
    it.each([
        // [name, photo, columns, len, expected mode, side, size, coversFace]
        ['face left → text right', { ...landscape, face: face(0.1) }, 2, 10, 'vertical', 'right', 30, false],
        ['face right → text left', { ...landscape, face: face(0.8) }, 2, 10, 'vertical', 'left', 30, false],
        ['face centre, portrait → a side still clears', { ...portrait, face: face(0.4, 0.15, 0.2, 0.15) }, 2, 8, 'vertical', 'right', 30, false],
        ['large face fills the frame → least overlap, marked', { ...landscape, face: face(0.05, 0.02, 0.9, 0.96) }, 3, 10, 'vertical', 'right', 16, true],
        ['face at the top, square → horizontal below', { w: 1000, h: 1000, face: face(0.35, 0.02, 0.3, 0.3) }, 5, 18, 'horizontal', null, 19, false],
        ['no face → right, never marked', { ...landscape, face: null }, 2, 10, 'vertical', 'right', 30, false],
        ['no size → right, never marked', { w: null, h: null, face: null }, 2, 10, 'vertical', 'right', 30, false],
        ['long text → horizontal', { ...landscape, face: face(0.1) }, 5, 40, 'horizontal', null, 19, false],
        ['long text, face at the bottom → least overlap among the rows, marked', { ...landscape, face: face(0.1, 0.6, 0.1, 0.3) }, 5, 40, 'horizontal', null, 15, true],
        // her face top at y 440.16, under the rows' box (bottom 410, grown by PAD to 418): only the 0.32 growth above
        // it (grown top 440.16 − 35.84 = 404.32) reaches the rows; every size overlaps by the same area (all boxes
        // end at 418: 13.68 high), so the first, 19, wins the tie
        ['long text, face just below the rows → its growth above covers them', { ...landscape, face: face(0.1, 0.786, 0.1, 0.2) }, 5, 40, 'horizontal', null, 19, true],
    ] as const)('%s', (_n, photo, n, len, mode, side, size, covers) => {
        const fit = fitPoster(photo, cols(n), rows, box(n, len));
        expect(fit.mode).toBe(mode);
        expect(fit.side).toBe(side);
        expect(fit.size).toBe(size);
        expect(fit.coversFace).toBe(covers);
        if (photo.face && photo.w && photo.h) {
            const own = overlapOf({ w: photo.w, h: photo.h, face: photo.face }, fit);
            if (covers) expect(own).toBeGreaterThan(0);
            else expect(own).toBe(0);
            expect(own).toBeCloseTo(fit.overlap, 6);
        } else {
            expect(fit.overlap).toBe(0);
        }
    });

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

    it('puts horizontal text with its bottom edge at FOOT − PAD − GAP, the full inner width', () => {
        const fit = fitPoster({ ...landscape, face: face(0.1) }, cols(5), rows, box(5, 40));
        expect(fit.text.x).toBe(POSTER.M);
        expect(fit.text.w).toBe(POSTER.W - 2 * POSTER.M);
        expect(fit.text.y + fit.text.h).toBe(POSTER.FOOT - POSTER.PAD - POSTER.GAP);
        expect(fit.text.y + fit.text.h).toBe(410);
        expect(fit.lines.length).toBeGreaterThan(0);
        // `rows` packs three columns.
        expect(fit.lines.join('')).toBe(cols(3).join(''));
    });

    it('never counts a zero-area face box as an overlap', () => {
        const fit = fitPoster({ ...landscape, face: face(0.9, 0.2, 0, 0) }, cols(2), rows, box(2, 10));
        expect(fit.overlap).toBe(0);
        expect(fit.coversFace).toBe(false);
        expect(fit.side).toBe('right');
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
    it('clamps the offset to the picture for a face at the right edge', () => {
        const c = crop({ w: 2000, h: 1000, face: face(0.9, 0.3, 0.1, 0.2) }, 448, 560, 0.5, 0.4);
        const overflow = 2000 * c.scale - 448;
        expect(c.offX).toBeCloseTo(overflow);
        expect(c.objectPosition.startsWith('100% ')).toBe(true);
        const left = crop({ w: 2000, h: 1000, face: face(0, 0.3, 0.1, 0.2) }, 448, 560, 0.5, 0.4);
        expect(left.offX).toBe(0);
        expect(left.objectPosition.startsWith('0% ')).toBe(true);
    });
    it('falls back to 50 % 25 % without a face or a size', () => {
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
    it('carries the columns it was fitted for', () => {
        const columns = cols(2);
        expect(fitPaper({ ...landscape, face: null }, columns, box(2, 10)).lines).toBe(columns);
    });
    it('goes down to 13 and never below', () => {
        expect(fitPaper({ ...landscape, face: null }, cols(5), box(5, 60)).size).toBe(13);
    });
    it('takes 13 when the block fits there and not at 14', () => {
        // 27 ems × 1.07: 375.6 ≤ 388 at 13, 404.5 > 388 at 14
        const p = fitPaper({ ...landscape, face: null }, cols(2), box(2, 27));
        expect(p.size).toBe(13);
        expect(p.text.h).toBeLessThanOrEqual(POSTER.PAPER_PHOTO_H);
        expect(p.photo.w).toBeGreaterThan(0);
    });
    it('never returns a negative photo box: a block wider than the page leaves width 0', () => {
        const p = fitPaper({ ...landscape, face: face(0.4) }, cols(20), box(20, 60));
        expect(p.size).toBe(13);
        expect(p.photo.w).toBe(0);
        expect(p.crop.objectPosition).not.toContain('NaN');
        expect(Number.isFinite(p.crop.scale) && Number.isFinite(p.crop.offX) && Number.isFinite(p.crop.offY)).toBe(true);
    });
});

describe('packRows', () => {
    const room = (size: number) => (POSTER.W - 2 * POSTER.M) / (size * POSTER.ROW_ADVANCE);
    it('joins consecutive columns while the row fits: 2 rows at 15, 3 at 19', () => {
        // 10 ems a column: room 374 / (15 × 1.05) = 23.7 holds two; 374 / (19 × 1.05) = 18.75 holds one
        expect(packRows(cols(3), 15, NICK)).toEqual([cols(3)[0] + cols(3)[1], cols(3)[2]]);
        expect(packRows(cols(3), 19, NICK)).toEqual(cols(3));
    });
    it('keeps whole columns in order and no multi-column row wider than the box', () => {
        const columns = vsplit('%%%がいてくれたから、今日もがんばれたよ。ありがとう', NICK).lines;
        for (const size of [19, 17, 15]) {
            const out = packRows(columns, size, NICK);
            expect(out.join('')).toBe(columns.join(''));
            let i = 0;
            for (const row of out) {
                let n = 0;
                let taken = '';
                while (taken !== row) { taken += columns[i + n]; n += 1; expect(row.startsWith(taken)).toBe(true); }
                if (n > 1) expect(dlen(row, NICK)).toBeLessThanOrEqual(room(size));
                i += n;
            }
            expect(i).toBe(columns.length);
        }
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
