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
