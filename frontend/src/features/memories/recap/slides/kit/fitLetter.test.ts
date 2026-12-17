import { describe, it, expect } from 'vitest';
import { fitLetter } from './fitLetter';

const run = (n: number) => 'あ'.repeat(n);

describe('fitLetter (Ref §B.9.2, on the ladder 16 / 15 / 14 / 13)', () => {
    it('sets a short letter in one column at 16', () => {
        expect(fitLetter('おはよう🌸\n今日もがんばろうね', '')).toEqual({ columns: 1, size: 16 });
        // 16: 31 per line, 22 rows -> up to 21 lines = 651 widths.
        expect(fitLetter(run(651), '')).toEqual({ columns: 1, size: 16 });
    });

    it('steps one column down to 15, then 14', () => {
        expect(fitLetter(run(652), '')).toEqual({ columns: 1, size: 15 });
        expect(fitLetter(run(726), '')).toEqual({ columns: 1, size: 15 });
        expect(fitLetter(run(727), '')).toEqual({ columns: 1, size: 14 });
        expect(fitLetter(run(840), '')).toEqual({ columns: 1, size: 14 });
    });

    it('balances a medium letter over two columns at 15 / 14 / 13', () => {
        expect(fitLetter(run(841), '')).toEqual({ columns: 2, size: 15 });
        expect(fitLetter(run(1032), '')).toEqual({ columns: 2, size: 15 });
        expect(fitLetter(run(1033), '')).toEqual({ columns: 2, size: 14 });
        expect(fitLetter(run(1175), '')).toEqual({ columns: 2, size: 14 });
        expect(fitLetter(run(1176), '')).toEqual({ columns: 2, size: 13 });
        expect(fitLetter(run(1377), '')).toEqual({ columns: 2, size: 13 });
    });

    it('scrolls one column at 14 beyond two columns at 13', () => {
        expect(fitLetter(run(1378), '')).toEqual({ columns: 'scroll', size: 14 });
    });

    it('counts every line, an empty one as one', () => {
        // 30 short lines: more than 24 rows at 14, but 30 <= 43 balanced lines at 15.
        expect(fitLetter(Array(30).fill('ね').join('\n'), '')).toEqual({ columns: 2, size: 15 });
        expect(fitLetter('\n'.repeat(20), '')).toEqual({ columns: 1, size: 16 });
        expect(fitLetter('\n'.repeat(21), '')).toEqual({ columns: 1, size: 15 });
    });

    it('measures the placeholder at the nickname\'s width and ASCII at 0.55', () => {
        // 217 placeholders x 3 widths = 651 fits 16; with a 4-wide nickname (868) it needs two columns.
        expect(fitLetter('%%%'.repeat(217), 'ゆきの')).toEqual({ columns: 1, size: 16 });
        expect(fitLetter('%%%'.repeat(217), 'ゆきのん')).toEqual({ columns: 2, size: 15 });
        // A blank nickname is drawn as the 5-wide mask: 131 x 5 = 655 widths no longer fits 16.
        expect(fitLetter('%%%'.repeat(130), '')).toEqual({ columns: 1, size: 16 });
        expect(fitLetter('%%%'.repeat(131), '')).toEqual({ columns: 1, size: 15 });
        // 1183 ASCII letters = 650.65 widths.
        expect(fitLetter('a'.repeat(1183), '')).toEqual({ columns: 1, size: 16 });
    });
});
