/**
 * How the letter slide sets her letter (slide reference §B.9.2, on the stage ladder): the
 * largest size at which it fits one column of the sheet, else two balanced columns, else one
 * scrolling column at 14.
 */
import { dlen } from './text';

/** The sheet's text height in design px and the letter's line height. */
const SHEET_H = 640;
const LEADING = 1.8;
/** Column widths in design px: the single column and each of the two balanced ones. */
const ONE_COLUMN_W = 500;
const TWO_COLUMN_W = 360;

export type LetterFit =
    | { columns: 1; size: 16 | 15 | 14 }
    | { columns: 2; size: 15 | 14 | 13 }
    | { columns: 'scroll'; size: 14 };

/** Estimated lines of `text` at `fs` px in a column `width` px wide (an empty line counts 1). */
function estLines(text: string, nickname: string, fs: number, width: number): number {
    const cpl = Math.max(8, Math.floor(width / fs));
    let n = 0;
    for (const line of text.split('\n')) n += line === '' ? 1 : Math.ceil(dlen(line, nickname) / cpl);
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
        if (estLines(text, nickname, size, TWO_COLUMN_W) <= 2 * rows(size) - 3) return { columns: 2, size };
    }
    return { columns: 'scroll', size: 14 };
}
