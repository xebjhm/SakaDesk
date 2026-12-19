import { describe, it, expect } from 'vitest';
import { BAR_MAX, BAR_MIN, HOUR_ORDER, barHeight, hourTick, markedHours } from './hours';

const hours = (peak: number, at: Record<number, number>) => Array.from({ length: 24 }, (_, h) => at[h] ?? (h === peak ? 100 : 0));

describe('her_day hours', () => {
    it('runs the day from 5:00 to 4:00 of the next', () => {
        expect(HOUR_ORDER).toEqual([5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 0, 1, 2, 3, 4]);
    });

    it('labels midnight 24 and every other hour by its number', () => {
        expect(hourTick(0)).toBe('24');
        expect(hourTick(5)).toBe('5');
        expect(hourTick(23)).toBe('23');
    });

    it('draws the peak at 250 and every other hour in proportion, never under 3', () => {
        const h = hours(21, { 7: 50, 12: 1 });
        expect(barHeight(h, 21)).toBe(BAR_MAX);
        expect(barHeight(h, 7)).toBe(125);
        expect(barHeight(h, 12)).toBe(BAR_MIN);
        expect(barHeight(h, 3)).toBe(BAR_MIN);
        expect(BAR_MIN).toBe(3);
        expect(BAR_MAX).toBe(250);
    });

    it('scales against her busiest hour, so no bar outgrows the chart', () => {
        // A served peak that is not the largest hour must not push a bar past the top.
        const h = hours(21, { 21: 50, 23: 100 });
        expect(barHeight(h, 23)).toBe(BAR_MAX);
        expect(barHeight(h, 21)).toBe(125);
        expect(Math.max(...h.map((_, hour) => barHeight(h, hour)))).toBe(BAR_MAX);
    });

    it('keeps the floor when every hour is empty (a malformed payload)', () => {
        expect(barHeight(new Array(24).fill(0), 21)).toBe(BAR_MIN);
        expect(barHeight([], 21)).toBe(BAR_MIN);
    });

    it('marks the peak and each phrase hour, only where she wrote', () => {
        const h = hours(21, { 13: 4, 2: 0 });
        expect([...markedHours(h, 21, [{ hour: 13 }, { hour: 2 }])].sort((a, b) => a - b)).toEqual([13, 21]);
    });
});
