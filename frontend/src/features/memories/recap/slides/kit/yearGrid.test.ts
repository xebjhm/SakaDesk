import { describe, it, expect } from 'vitest';
import type { RecapPeriod, YearMapData } from '../../api';
import { heatLevel, usableQuartiles, yearGrid } from './yearGrid';

const PERIOD: RecapPeriod = {
    start: '2026-02-10', end: '2026-04-20', ended: true, open_to: '2026-12-31',
    days_subscribed: 60, days_with_messages: 3, messages: 7,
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
    it('puts a count at a cut on the lower step: ≤ q0 → 1, ≤ q1 → 2, ≤ q2 → 3, else 4', () => {
        expect([1, 2, 3, 4, 5, 9].map((n) => heatLevel(n, [2, 3, 4]))).toEqual([1, 1, 2, 3, 4, 4]);
    });

    it('reads tied cuts light: only counts above the top cut are the darkest step', () => {
        expect([1, 2, 5].map((n) => heatLevel(n, [1, 1, 1]))).toEqual([1, 4, 4]);
        expect([1, 2, 3, 4].map((n) => heatLevel(n, [2, 3, 3]))).toEqual([1, 1, 2, 4]);
        expect([1, 4, 5].map((n) => heatLevel(n, [4, 4, 4]))).toEqual([1, 1, 4]);
    });

    it('draws every message day on the lightest step unless exactly three finite cuts rise', () => {
        expect([1, 9].map((n) => heatLevel(n, [2, 3]))).toEqual([1, 1]);
        expect(heatLevel(9, [])).toBe(1);
        expect(heatLevel(9, [1, 2, 3, 4])).toBe(1);
        expect(heatLevel(9, [3, 2, 1])).toBe(1);
        expect(heatLevel(9, [1, Number.NaN, 3])).toBe(1);
        expect(usableQuartiles([1, 1, 2])).toBe(true);
        expect(usableQuartiles([1, 2, 3, 4])).toBe(false);
        expect(usableQuartiles([3, 2, 1])).toBe(false);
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
        const open = yearGrid(DATA, 2026, { ...PERIOD, ended: false, open_to: '2026-04-20' }, []);
        expect(cellOf(open, '2026-04-21')?.state).toBe('future');
        expect(cellOf(open, '2026-02-09')?.state).toBe('outside');
    });

    it('draws the quiet tail of a running period as no message up to the served day, then yet to come', () => {
        const quiet = yearGrid(DATA, 2026, { ...PERIOD, ended: false, open_to: '2026-04-25' }, []);
        for (const d of ['2026-04-21', '2026-04-25']) expect(cellOf(quiet, d)?.state).toBe('none');
        for (const d of ['2026-04-26', '2026-04-30']) expect(cellOf(quiet, d)?.state).toBe('future');
        expect(quiet.legend.none).toBe(true);
        expect(quiet.fallbacks).toEqual([]);
    });

    it('hatches a recorded lapse in the tail of a running period, before the days to come', () => {
        const lapse = yearGrid({ ...DATA, off: [...DATA.off, '2026-04-22', '2026-04-23'] }, 2026,
            { ...PERIOD, ended: false, open_to: '2026-04-25' }, []);
        expect(['2026-04-21', '2026-04-22', '2026-04-23', '2026-04-24', '2026-04-26']
            .map((d) => cellOf(lapse, d)?.state)).toEqual(['none', 'off', 'off', 'none', 'future']);
        expect(lapse.legend.off).toBe(true);
        // an ended period's tail stays outside, even on a listed off day
        const ended = yearGrid({ ...DATA, off: [...DATA.off, '2026-04-22'] }, 2026, { ...PERIOD, open_to: '2026-04-25' }, []);
        expect(cellOf(ended, '2026-04-22')?.state).toBe('outside');
    });

    it('never draws a day that has passed as yet to come in a past year', () => {
        const past = yearGrid(DATA, 2026, { ...PERIOD, ended: false, open_to: '2026-12-31' }, []);
        expect(cellOf(past, '2026-04-30')?.state).toBe('none');
        expect(past.rows.flatMap((r) => r.days).some((d) => d.state === 'future')).toBe(false);
        expect(past.legend.future).toBe(false);
    });

    it('draws every day after an ended period outside, passed or not: nothing more is to come', () => {
        // an ended current year whose served day is 04-25
        const ended = yearGrid(DATA, 2026, { ...PERIOD, open_to: '2026-04-25' }, []);
        expect(cellOf(ended, '2026-04-22')?.state).toBe('outside');
        expect(cellOf(ended, '2026-04-25')?.state).toBe('outside');
        expect(cellOf(ended, '2026-04-26')?.state).toBe('outside');
        expect(ended.rows.flatMap((r) => r.days).some((d) => d.state === 'future')).toBe(false);
        expect(ended.legend.future).toBe(false);
    });

    it('reports a served day it cannot use and draws the tail outside, never yet to come', () => {
        const bad: (string | undefined)[] = [undefined, 'soon', '2026-04-19'];
        for (const open_to of bad) {
            const period = { ...PERIOD, ended: false, open_to } as unknown as RecapPeriod;
            const grid2 = yearGrid(DATA, 2026, period, []);
            expect(grid2.fallbacks).toEqual(['bad_open_to']);
            expect(cellOf(grid2, '2026-04-21')?.state).toBe('outside');
            expect(grid2.rows.flatMap((r) => r.days).some((d) => d.state === 'future')).toBe(false);
        }
    });

    it('heats a day with messages, hatches a day not subscribed, leaves a quiet subscribed day open', () => {
        expect(cellOf(grid, '2026-02-10')).toMatchObject({ state: 'heat', level: 1 });
        expect(cellOf(grid, '2026-03-01')).toMatchObject({ state: 'heat', level: 1 });
        expect(cellOf(grid, '2026-04-20')).toMatchObject({ state: 'heat', level: 3 });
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

    it('pins a day not subscribed, and a ★ day, keeping their state and star', () => {
        const pinned = yearGrid(DATA, 2026, PERIOD, [{ date: '2026-03-10', number: 1 }, { date: '2026-03-01', number: 2 }]);
        expect(cellOf(pinned, '2026-03-10')).toMatchObject({ state: 'off', pin: 1, star: false });
        expect(cellOf(pinned, '2026-03-01')).toMatchObject({ state: 'heat', pin: 2, star: true });
        expect(pinned.fallbacks).toEqual([]);
    });

    it('lists only the legend states that occur on the map', () => {
        expect(grid.legend).toEqual({ none: true, off: true, star: true, future: false, outside: true });
        const open = yearGrid({ ...DATA, off: [], star_days: [] }, 2026, { ...PERIOD, ended: false, open_to: '2026-04-20' }, []);
        expect(open.legend).toEqual({ none: true, off: false, star: false, future: true, outside: true });
        const full = yearGrid({ month_from: 2, month_to: 2, counts: Object.fromEntries(
            Array.from({ length: 28 }, (_, i) => [`2026-02-${String(i + 1).padStart(2, '0')}`, 1]),
        ), quartiles: [1, 1, 1], off: [], star_days: [], pins: [] }, 2026, { ...PERIOD, start: '2026-02-01', end: '2026-02-28' }, []);
        expect(full.legend).toEqual({ none: false, off: false, star: false, future: false, outside: false });
    });

    it('lists only what is drawn: a pinned day is drawn in ink, not in its state', () => {
        const one = yearGrid({ ...DATA, month_to: 2, counts: { '2026-02-10': 1 }, off: ['2026-02-12'], star_days: [] },
            2026, { ...PERIOD, start: '2026-02-10', end: '2026-02-12' },
            [{ date: '2026-02-11', number: 1 }, { date: '2026-02-12', number: 2 }]);
        expect(one.legend.none).toBe(false);
        expect(one.legend.off).toBe(false);
    });

    it('reports nothing to fall back on for well-formed data', () => {
        expect(grid.fallbacks).toEqual([]);
    });

    it('reports a ★ day it cannot place, and drops it', () => {
        const lost = yearGrid({ ...DATA, star_days: ['2026-03-01', '2026-02-30', '2026-01-05', '2026-02-01'] }, 2026, PERIOD, []);
        expect(lost.fallbacks).toEqual(['bad_star']);
        expect(lost.rows.flatMap((r) => r.days).filter((d) => d.star).map((d) => d.date)).toEqual(['2026-03-01']);
    });

    it('reports cut points it cannot use', () => {
        for (const quartiles of [[2, 3], [1, 2, 3, 4], [4, 3, 2]]) {
            expect(yearGrid({ ...DATA, quartiles }, 2026, PERIOD, []).fallbacks).toEqual(['bad_quartiles']);
        }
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
