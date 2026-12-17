import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { RecapFaceBox, RecapPhoto } from '../../api';
import { FACE_HALF, SIDE_MARGIN, TEXT_SIDES, sentenceLayout, textPlacement, type TextSide } from './textSide';

/** The table the backend's `text_overlap` test reads too (one rule, two ports). */
const TABLE = resolve(__dirname, '../../../../../../../backend/tests/fixtures/recap_text_side.json');
interface SideCase {
    name: string;
    w: number | null;
    h: number | null;
    face: RecapFaceBox | null;
    side: TextSide;
    overlap: number;
    /** Only where the backend's `_fills_stage` is pinned (the closing slide's landscape test). */
    fills_stage?: boolean;
}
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

    it("keeps R3's constants", () => {
        expect(TEXT_SIDES).toEqual({ right: { aim: 0.34, zone: [0.64, 1] }, left: { aim: 0.66, zone: [0, 0.36] } });
        expect(SIDE_MARGIN).toBe(0.05);
        expect(FACE_HALF).toBe(0.68);
    });
});

describe('sentenceLayout', () => {
    const right = { x: 0.8, y: 0.2, w: 0.1, h: 0.2 };

    it('takes its landscape / portrait verdict from the table where the backend pins it', () => {
        const pinned = CASES.filter((c) => c.fills_stage !== undefined);
        expect(pinned.length).toBeGreaterThanOrEqual(2);
        for (const c of pinned) {
            const { layout } = sentenceLayout(photo({ w: c.w, h: c.h, face: c.face }));
            expect(layout, c.name).toBe(c.fills_stage ? 'landscape' : 'portrait');
        }
    });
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
