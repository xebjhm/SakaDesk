import { describe, it, expect } from 'vitest';
import { fitLetter, nextLetterFit, type LetterFit } from './fitLetter';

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
        // Two balanced columns hold 2 x rows - 4 lines: a block keeps two lines on either side of
        // the column break, so the balanced columns can stand one line taller than an even split.
        expect(fitLetter(run(1008), '')).toEqual({ columns: 2, size: 15 });
        expect(fitLetter(run(1009), '')).toEqual({ columns: 2, size: 14 });
        expect(fitLetter(run(1150), '')).toEqual({ columns: 2, size: 14 });
        expect(fitLetter(run(1151), '')).toEqual({ columns: 2, size: 13 });
        expect(fitLetter(run(1350), '')).toEqual({ columns: 2, size: 13 });
    });

    it('scrolls one column at 14 beyond two columns at 13', () => {
        expect(fitLetter(run(1351), '')).toEqual({ columns: 'scroll', size: 14 });
    });

    it('counts every line, an empty one as one', () => {
        // 30 short lines: more than 24 rows at 14, but 30 <= 42 balanced lines at 15.
        expect(fitLetter(Array(30).fill('ね').join('\n'), '')).toEqual({ columns: 2, size: 15 });
        // 21 lines (single empty lines between short ones) fit 21 rows at 16; 22 do not.
        const lines = (n: number) => Array.from({ length: n }, (_, i) => (i % 2 ? '' : 'ね')).join('\n');
        expect(fitLetter(lines(21), '')).toEqual({ columns: 1, size: 16 });
        expect(fitLetter(`${lines(21)}\nね`, '')).toEqual({ columns: 1, size: 15 });
    });

    it('does not count line breaks at the very end: the letter draws no empty block there', () => {
        expect(fitLetter(`あ${'\n'.repeat(20)}い${'\n'.repeat(5)}`, '')).toEqual({ columns: 1, size: 16 });
        expect(fitLetter(`${run(1008)}\n\n`, '')).toEqual({ columns: 2, size: 15 });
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

describe('nextLetterFit', () => {
    it('walks the ladder one outcome at a time and stops at the scrolling letter', () => {
        const order: LetterFit[] = [
            { columns: 1, size: 16 }, { columns: 1, size: 15 }, { columns: 1, size: 14 },
            { columns: 2, size: 15 }, { columns: 2, size: 14 }, { columns: 2, size: 13 }, { columns: 'scroll', size: 14 },
        ];
        for (let i = 0; i < order.length - 1; i++) expect(nextLetterFit(order[i])).toEqual(order[i + 1]);
        expect(nextLetterFit({ columns: 'scroll', size: 14 })).toEqual({ columns: 'scroll', size: 14 });
    });
});

describe('fitLetter counts what the sheet draws (Ref §B.9.2)', () => {
    // Invented letter: twenty short lines, one empty line before the last.
    const body = Array.from({ length: 19 }, (_, i) => `きょうの${i}ばんめ`).join('\n');

    it('estimates a letter with a long run of empty lines like the same letter with one', () => {
        const single = `${body}\n\nまたね`;
        const longRun = `${body}${'\n'.repeat(19)}またね`;
        const spaces = `\n\u3000\n${body}\n \n\t\n\n\u3000\nまたね`;
        expect(fitLetter(single, '')).toEqual({ columns: 1, size: 16 });
        expect(fitLetter(longRun, '')).toEqual(fitLetter(single, ''));
        expect(fitLetter(spaces, '')).toEqual(fitLetter(single, ''));
    });
});
