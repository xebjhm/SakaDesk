import { describe, it, expect } from 'vitest';
import { MAX_MONTHS, MONTH_STEP_MS, MONTHS_GRID_MS, monthsDurationMs, monthsPhaseAt, monthsShown, nextMonthsChange } from './monthsClock';

describe('monthsClock', () => {
    it('gives each month 1.5 s and the grid 2 s', () => {
        expect(MONTH_STEP_MS).toBe(1500);
        expect(MONTHS_GRID_MS).toBe(2000);
        expect(monthsDurationMs(12)).toBe(20_000);
        expect(monthsDurationMs(1)).toBe(3500);
        expect(monthsDurationMs(0)).toBe(2000);
    });

    it('plays and times at most twelve months, however many cells are served', () => {
        expect(MAX_MONTHS).toBe(12);
        expect(monthsShown(15)).toBe(12);
        expect(monthsShown(-1)).toBe(0);
        expect(monthsDurationMs(15)).toBe(monthsDurationMs(12));
    });

    it('plays the months in turn, each owning its own 1.5 s', () => {
        expect(monthsPhaseAt(0, 6)).toEqual({ kind: 'month', index: 0 });
        expect(monthsPhaseAt(1499, 6)).toEqual({ kind: 'month', index: 0 });
        expect(monthsPhaseAt(1500, 6)).toEqual({ kind: 'month', index: 1 });
        expect(monthsPhaseAt(8999, 6)).toEqual({ kind: 'month', index: 5 });
        expect(monthsPhaseAt(-50, 6)).toEqual({ kind: 'month', index: 0 });
    });

    it.each([1, 6, 7, 12])('with %i months the grid begins exactly 2 s before the slide ends', (n) => {
        const end = monthsDurationMs(n);
        expect(monthsPhaseAt(end - MONTHS_GRID_MS - 1, n)).toEqual({ kind: 'month', index: n - 1 });
        expect(monthsPhaseAt(end - MONTHS_GRID_MS, n)).toEqual({ kind: 'grid' });
        expect(monthsPhaseAt(end + 10_000, n)).toEqual({ kind: 'grid' });
    });

    it('shows the grid when there is no month', () => {
        expect(monthsPhaseAt(0, 0)).toEqual({ kind: 'grid' });
        expect(nextMonthsChange(0, 0)).toBeNull();
    });

    it('names the next change: the next month boundary, then nothing once the grid shows', () => {
        expect(nextMonthsChange(0, 3)).toBe(1500);
        expect(nextMonthsChange(1499, 3)).toBe(1500);
        expect(nextMonthsChange(1500, 3)).toBe(3000);
        expect(nextMonthsChange(4400, 3)).toBe(4500);
        expect(nextMonthsChange(4500, 3)).toBeNull();
    });
});
