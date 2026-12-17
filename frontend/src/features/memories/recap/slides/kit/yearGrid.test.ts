import { describe, it, expect } from 'vitest';
import type { RecapPeriod, YearMapData } from '../../api';
import { heatLevel, yearGrid } from './yearGrid';

const PERIOD: RecapPeriod = {
    start: '2026-02-10', end: '2026-04-20', ended: true, days_subscribed: 60, days_with_messages: 3, messages: 7,
};
const DATA: YearMapData = {
    month_from: 2, month_to: 4,
    counts: { '2026-02-10': 1, '2026-03-01': 2, '2026-04-20': 4 },
    quartiles: [2, 3, 4],
    off: ['2026-03-10', '2026-03-11'],
    star_days: ['2026-03-01'],
    pins: [],
};
const cellOf = (grid: ReturnType<typeof yearGrid>, date: string) =>
    grid.rows.flatMap((r) => r.days).find((d) => d.date === date);

describe('heatLevel', () => {
    it('cuts at the served quartiles: below q0 → 1, below q1 → 2, below q2 → 3, else 4', () => {
        expect([1, 2, 3, 4, 9].map((n) => heatLevel(n, [2, 3, 4]))).toEqual([1, 2, 3, 4, 4]);
        // Equal cut points (every day the same count) put every day on one step.
        expect([1, 1].map((n) => heatLevel(n, [1, 1, 1]))).toEqual([4, 4]);
    });
});

describe('yearGrid', () => {
    const grid = yearGrid(DATA, 2026, PERIOD, []);

    it('draws one row per month of the map, each with 31 slots', () => {
        expect(grid.rows.map((r) => r.month)).toEqual([2, 3, 4]);
        for (const row of grid.rows) expect(row.days).toHaveLength(31);
        expect(grid.rows[0].days[0].date).toBe('2026-02-01');
    });

    it('keeps the slot of a day that does not exist', () => {
        expect(grid.rows[0].days.slice(28).map((d) => d.state)).toEqual(['missing', 'missing', 'missing']);
        expect(grid.rows[2].days[30].state).toBe('missing');
        // A leap year has a 29th of February.
        const leap = yearGrid({ ...DATA, counts: {} }, 2028, { ...PERIOD, start: '2028-02-01', end: '2028-04-20' }, []);
        expect(leap.rows[0].days[28].state).not.toBe('missing');
    });

    it('tells a day before the period, after an ended one, and one still to come apart', () => {
        expect(cellOf(grid, '2026-02-09')?.state).toBe('outside');
        expect(cellOf(grid, '2026-04-21')?.state).toBe('outside');
        const open = yearGrid(DATA, 2026, { ...PERIOD, ended: false }, []);
        expect(cellOf(open, '2026-04-21')?.state).toBe('future');
        expect(cellOf(open, '2026-02-09')?.state).toBe('outside');
    });

    it('heats a day with messages, hatches a day not subscribed, leaves a quiet subscribed day open', () => {
        expect(cellOf(grid, '2026-02-10')).toMatchObject({ state: 'heat', level: 1 });
        expect(cellOf(grid, '2026-03-01')).toMatchObject({ state: 'heat', level: 2 });
        expect(cellOf(grid, '2026-04-20')).toMatchObject({ state: 'heat', level: 4 });
        expect(cellOf(grid, '2026-03-10')?.state).toBe('off');
        expect(cellOf(grid, '2026-03-12')?.state).toBe('none');
    });

    it('stars the fan\'s ★ days on top of their state', () => {
        expect(cellOf(grid, '2026-03-01')).toMatchObject({ state: 'heat', star: true });
        expect(cellOf(grid, '2026-02-10')?.star).toBe(false);
    });

    it('numbers a pinned day on top of its own state', () => {
        const pinned = yearGrid(DATA, 2026, PERIOD, [{ date: '2026-03-12', number: 2 }]);
        expect(cellOf(pinned, '2026-03-12')).toMatchObject({ state: 'none', pin: 2 });
    });

    it('lists only the legend states that occur on the map', () => {
        expect(grid.legend).toEqual({ none: true, off: true, star: true, future: false });
        const open = yearGrid({ ...DATA, off: [], star_days: [] }, 2026, { ...PERIOD, ended: false }, []);
        expect(open.legend).toEqual({ none: true, off: false, star: false, future: true });
        const full = yearGrid({ month_from: 2, month_to: 2, counts: Object.fromEntries(
            Array.from({ length: 28 }, (_, i) => [`2026-02-${String(i + 1).padStart(2, '0')}`, 1]),
        ), quartiles: [1, 1, 1], off: [], star_days: [], pins: [] }, 2026, { ...PERIOD, start: '2026-02-01', end: '2026-02-28' }, []);
        expect(full.legend).toEqual({ none: false, off: false, star: false, future: false });
    });

    it('a pinned quiet day still counts as a day without a message in the legend', () => {
        const one = yearGrid({ ...DATA, month_to: 2, counts: { '2026-02-10': 1 }, off: [], star_days: [] },
            2026, { ...PERIOD, start: '2026-02-10', end: '2026-02-11' }, [{ date: '2026-02-11', number: 1 }]);
        expect(one.legend.none).toBe(true);
    });

    it('reports nothing to fall back on for well-formed data', () => {
        expect(grid.fallbacks).toEqual([]);
    });

    it('draws every existing day as in the period without one, and says so', () => {
        const bare = yearGrid(DATA, 2026, null, []);
        expect(cellOf(bare, '2026-02-01')?.state).toBe('none');
        expect(bare.rows.flatMap((r) => r.days).some((d) => d.state === 'outside' || d.state === 'future')).toBe(false);
        expect(bare.fallbacks).toEqual(['no_period']);
    });

    it('reports a pin it cannot place, and a month range it cannot draw', () => {
        const lost = yearGrid(DATA, 2026, PERIOD, [
            { date: '2026-02-10', number: 1 }, { date: 'soon', number: 2 }, { date: '2026-08-01', number: 3 },
        ]);
        expect(lost.fallbacks).toEqual(['bad_date']);
        const none = yearGrid({ ...DATA, month_from: 5, month_to: 2 }, 2026, PERIOD, []);
        expect(none.rows).toEqual([]);
        expect(none.fallbacks).toEqual(['bad_months']);
    });
});
