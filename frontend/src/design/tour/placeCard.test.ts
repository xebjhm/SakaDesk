import { describe, expect, it } from 'vitest';
import { placeCard } from './placeCard';
import type { Rect } from './useTargetRect';

const vp = { width: 1000, height: 700 };
const card = { width: 320, height: 160 };

describe('placeCard', () => {
    it('prefers the right, centred on the target', () => {
        expect(placeCard({ top: 300, left: 10, width: 48, height: 48 }, card, vp)).toEqual({ side: 'right', top: 244, left: 70 });
    });

    it('goes left when the right has no room', () => {
        expect(placeCard({ top: 300, left: 940, width: 48, height: 48 }, card, vp)).toEqual({ side: 'left', top: 244, left: 608 });
    });

    it('goes below a wide target, then above it', () => {
        expect(placeCard({ top: 20, left: 0, width: 1000, height: 40 }, card, vp)).toEqual({ side: 'bottom', top: 72, left: 340 });
        expect(placeCard({ top: 640, left: 0, width: 1000, height: 40 }, card, vp)).toEqual({ side: 'top', top: 468, left: 340 });
    });

    it('is centred without a target', () => {
        expect(placeCard(null, card, vp)).toEqual({ side: 'center', top: 270, left: 340 });
    });

    it('takes a custom gap', () => {
        expect(placeCard({ top: 300, left: 10, width: 48, height: 48 }, card, vp, 30).left).toBe(88);
    });

    it('stays inside a window barely larger than the card', () => {
        const small = placeCard({ top: 0, left: 0, width: 48, height: 400 }, card, { width: 400, height: 420 });
        expect(small.left).toBeGreaterThanOrEqual(12);
        expect(small.left + 320).toBeLessThanOrEqual(388);
        expect(small.top).toBeGreaterThanOrEqual(12);
        expect(small.top + 160).toBeLessThanOrEqual(408);
    });

    it('gives up the gap before it covers the target', () => {
        const target = { top: 0, left: 0, width: 60, height: 420 };
        expect(placeCard(target, card, { width: 400, height: 420 })).toMatchObject({ side: 'right', left: 68 });
    });

    it('stays inside the window, reaching over the target least, when no side fits', () => {
        const target = { top: 100, left: 100, width: 800, height: 520 };
        expect(placeCard(target, card, vp)).toEqual({ side: 'top', top: 12, left: 340 });
    });

    it('is inside the window and clear of the target wherever a side has room', () => {
        for (let top = 0; top <= 650; top += 25) {
            for (let left = 0; left <= 950; left += 25) {
                const target: Rect = { top, left, width: 50, height: 50 };
                const at = placeCard(target, card, vp);
                expect(at.left).toBeGreaterThanOrEqual(12);
                expect(at.left + card.width).toBeLessThanOrEqual(988);
                expect(at.top).toBeGreaterThanOrEqual(12);
                expect(at.top + card.height).toBeLessThanOrEqual(688);
                const clear = at.left >= left + 50 || at.left + card.width <= left
                    || at.top >= top + 50 || at.top + card.height <= top;
                expect(clear).toBe(true);
            }
        }
    });
});
