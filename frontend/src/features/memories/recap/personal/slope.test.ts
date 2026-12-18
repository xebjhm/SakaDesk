import { describe, it, expect } from 'vitest';
import { K, SLOPE, entryPoint, roomAt, segment, tailDots, tailEnd } from './slope';

describe('slope', () => {
    it('is drawn at 448 × 560 for an export of 1080 × 1350', () => {
        expect(K).toBeCloseTo(448 / 1080, 10);
        expect(SLOPE.H * K).toBeCloseTo(560, 6);
    });

    it('spaces the entries evenly from the bottom-left end to the top-right end', () => {
        expect(entryPoint(0, 9)).toEqual({ x: 196, y: 1086 });
        expect(entryPoint(8, 9)).toEqual({ x: 452, y: 424 });
        const mid = entryPoint(4, 9);
        expect(mid.x).toBeCloseTo(324, 6);
        expect(mid.y).toBeCloseTo(755, 6);
    });

    it('leaves 770 px right of the first dot and 514 px right of the last', () => {
        expect(roomAt(entryPoint(0, 4).x)).toBe(770);
        expect(roomAt(entryPoint(3, 4).x)).toBe(514);
    });

    it('carries a partial year on for 16 % of the slope past the last dot', () => {
        const end = tailEnd(4);
        expect(end.x).toBeCloseTo(452 + 0.16 * 256, 6);
        expect(end.y).toBeCloseTo(424 - 0.16 * 662, 6);
        const dots = tailDots(4);
        expect(dots.length).toBeGreaterThan(5);
        // Dash 3, gap 9: one dash every 12 px along the line.
        expect(Math.hypot(dots[1].x - dots[0].x, dots[1].y - dots[0].y)).toBeCloseTo(12, 6);
    });

    it('measures a segment for a rotated line', () => {
        const s = segment({ x: 0, y: 10 }, { x: 10, y: 0 });
        expect(s.length).toBeCloseTo(Math.SQRT2 * 10, 6);
        expect(s.angle).toBeCloseTo(-45, 6);
    });
});
