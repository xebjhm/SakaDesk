/**
 * How the letter slide sets her letter (slide reference §B.9.2, on the stage ladder): the
 * largest size at which it fits one column of the sheet, else two balanced columns, else one
 * scrolling column at 14.
 */
import { collapseBlankRuns, isBlankLine } from './letterPieces';
import { dlen } from './text';

/**
 * The text height the estimate allows, in design px (about the sheet area's 706 px in
 * `Letter.tsx` less the paper's 72 px of padding), and the line height it assumes at every size
 * (the ladder's at 15 and 16; 14 and 13 are drawn at 1.7 and 1.6, so it errs on the safe side).
 */
const SHEET_H = 640;
const LEADING = 1.8;
/** Column widths in design px: the single column and each of the two balanced ones. */
const ONE_COLUMN_W = 500;
const TWO_COLUMN_W = 360;

export type LetterFit =
    | { columns: 1; size: 16 | 15 | 14 }
    | { columns: 2; size: 15 | 14 | 13 }
    | { columns: 'scroll'; size: 14 };

/**
 * Estimated lines of `text` at `fs` px in a column `width` px wide, over the lines the slide draws:
 * `collapseBlankRuns` drops the empty lines (white space only) at the start and the end and keeps
 * one of each run, exactly as `letterLines` does; a kept empty line counts 1.
 */
function estLines(text: string, nickname: string, fs: number, width: number): number {
    const cpl = Math.max(8, Math.floor(width / fs));
    let n = 0;
    for (const line of collapseBlankRuns(text.split('\n'), isBlankLine)) {
        n += isBlankLine(line) ? 1 : Math.ceil(dlen(line, nickname) / cpl);
    }
    return n;
}

/** Lines that fit the sheet's height at `fs` px. */
function rows(fs: number): number {
    return Math.floor(SHEET_H / (fs * LEADING));
}

/** The letter's layout and ladder size; `text` keeps its placeholder, measured at the nickname's width. */
export function fitLetter(text: string, nickname: string): LetterFit {
    for (const size of [16, 15, 14] as const) {
        if (estLines(text, nickname, size, ONE_COLUMN_W) <= rows(size) - 1) return { columns: 1, size };
    }
    for (const size of [15, 14, 13] as const) {
        // 2 x rows - 4: each served line is a block that keeps two lines on either side of the
        // column break (orphans / widows 2), so the balanced columns can stand one line taller
        // than an even split; one line more than that is the slack below.
        if (estLines(text, nickname, size, TWO_COLUMN_W) <= 2 * rows(size) - 4) return { columns: 2, size };
    }
    return { columns: 'scroll', size: 14 };
}

/** Every outcome, from the most room per character to the least: the order `fitLetter` tries. */
export const LETTER_LADDER: readonly LetterFit[] = [
    { columns: 1, size: 16 }, { columns: 1, size: 15 }, { columns: 1, size: 14 },
    { columns: 2, size: 15 }, { columns: 2, size: 14 }, { columns: 2, size: 13 }, { columns: 'scroll', size: 14 },
];

/**
 * The outcome after `fit` on the ladder, for a fitted letter measured taller than its box (the
 * slide's safety net for fonts the estimate cannot know); the scrolling letter is the last.
 */
export function nextLetterFit(fit: LetterFit): LetterFit {
    const at = LETTER_LADDER.findIndex((f) => f.columns === fit.columns && f.size === fit.size);
    return LETTER_LADDER[Math.min(LETTER_LADDER.length - 1, at + 1)];
}
