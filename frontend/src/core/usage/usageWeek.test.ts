import { describe, it, expect } from 'vitest';
import { isoWeekDays, utcWeek } from './usageWeek';

const days = (week: string) => {
    const range = isoWeekDays(week);
    return range && [range.monday, range.sunday].map((day) => day.toISOString().slice(0, 10));
};

describe('ISO weeks of app usage notes', () => {
    it.each([
        ['2026-W01', '2025-12-29', '2026-01-04'],
        ['2026-W53', '2026-12-28', '2027-01-03'],
        ['2027-W01', '2027-01-04', '2027-01-10'],
        ['2025-W52', '2025-12-22', '2025-12-28'],
    ])('%s runs from %s to %s', (week, monday, sunday) => {
        expect(days(week)).toEqual([monday, sunday]);
    });

    it.each(['', '2026-53', '2026-W00', '2026-W54', '2025-W53', '2027-W53', '2026-W1', 'x2026-W01'])('"%s" is not a week', (text) => {
        expect(isoWeekDays(text)).toBeNull();
    });

    it('counts a new week from Monday midnight UTC', () => {
        const sunday = utcWeek(Date.UTC(2027, 0, 3, 23, 59, 59));
        expect(utcWeek(Date.UTC(2026, 11, 28))).toBe(sunday);
        expect(utcWeek(Date.UTC(2027, 0, 4))).toBe(sunday + 1);
    });
});
