import { describe, it, expect } from 'vitest';
import { POSTER } from './fitPoster';
import { POSTER_PREVIEW_MAX_SCALE, posterScale } from './usePosterScale';

describe('posterScale', () => {
    it('lets the preview grow to 1.25x (560 x 700) in a row when both sides of its box allow', () => {
        expect(POSTER_PREVIEW_MAX_SCALE).toBe(1.25);
        expect(posterScale(2000, 2000, false)).toBe(1.25);
        expect(POSTER.W * posterScale(616, 900, false)).toBe(560);
        // Only as far as the tighter side allows.
        expect(posterScale(616, 616, false)).toBeCloseTo(616 / POSTER.H, 10);
        expect(posterScale(504, 900, false)).toBeCloseTo(504 / POSTER.W, 10);
    });

    it('is what it was for today\'s boxes (the poster\'s size or smaller)', () => {
        expect(posterScale(448, 560, false)).toBe(1);
        expect(posterScale(400, 1000, false)).toBeCloseTo(400 / POSTER.W, 10);
        expect(posterScale(600, 420, false)).toBeCloseTo(420 / POSTER.H, 10);
    });

    it('in a column (below md) only the width bounds it, and never past the poster\'s own size', () => {
        expect(posterScale(2000, 100, true)).toBe(1);
        expect(posterScale(300, 100, true)).toBeCloseTo(300 / POSTER.W, 10);
    });
});
