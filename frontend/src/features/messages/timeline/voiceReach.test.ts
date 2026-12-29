import { describe, it, expect } from 'vitest';
import { PLAYING_VOICE_REACH_PX, voiceDistance, type RowSizeRange } from './voiceReach';

// Three days: a header (40 px) and two rows each. Flat indices 0, 3 and 6 are the headers.
// Rows: 1 = 40..140, 2 = 140..240, 4 = 280..580, 5 = 580..880, 7 = 920..1000, 8 = 1000..1080 (and on, 80 px each).
const DAYS: RowSizeRange[] = [
    { startIndex: 0, endIndex: 0, size: 40 },
    { startIndex: 1, endIndex: 2, size: 100 },
    { startIndex: 3, endIndex: 3, size: 40 },
    { startIndex: 4, endIndex: 5, size: 300 },
    { startIndex: 6, endIndex: 6, size: 40 },
    { startIndex: 7, endIndex: Infinity, size: 80 },
];
const VIEW = 600;

describe('voiceDistance', () => {
    it('above the view: from the row\'s bottom to the top of the view, across days', () => {
        expect(voiceDistance(DAYS, 1, 940, VIEW)).toBe(800);
        expect(voiceDistance(DAYS, 1, 941, VIEW)).toBe(801);
        expect(voiceDistance(DAYS, 4, 1000, VIEW)).toBe(420);
    });

    it('below the view: from the bottom of the view to the row\'s top, across days', () => {
        expect(voiceDistance(DAYS, 7, 0, VIEW)).toBe(320);
        expect(voiceDistance(DAYS, 17, 0, VIEW)).toBe(920 + 10 * 80 - VIEW);
    });

    it('is 0 or less while the row touches the view', () => {
        expect(voiceDistance(DAYS, 4, 300, VIEW)).toBeLessThan(0);
        expect(voiceDistance(DAYS, 1, 140, VIEW)).toBe(0);
        expect(voiceDistance(DAYS, 5, 0, VIEW)).toBeLessThan(0);
    });

    it('is null when the sizes do not reach the row', () => {
        expect(voiceDistance([], 0, 0, VIEW)).toBeNull();
        expect(voiceDistance(DAYS.slice(0, 2), 3, 0, VIEW)).toBeNull();
    });

    it('the reach is 800 px', () => {
        expect(PLAYING_VOICE_REACH_PX).toBe(800);
    });
});
