/** Types of the line-break check's exported helpers (`check-poster-breaks.mjs`), for its test. */
export interface BreakOptions {
    base: string;
    /** The UI languages checked (`--lang` narrows to one; all five by default). */
    langs: string[];
    /** Only the posters whose name starts with this (`--only`; empty: all). */
    only: string;
    /** The one display scaling checked (`--scale`; absent: every one of `SCALES`). */
    scale?: number;
}

/** One text node: its text and the code-unit offsets where a line starts. */
export interface TextBreaks {
    text: string;
    breaks: number[];
}

/** One line start that differs: its offset in the joined text, and the text around it, marked. */
export interface BreakDiff {
    at: number;
    live: string;
    saved: string;
}

export const BREAK_MARK: string;
export const SCALES: readonly number[];
export function parseArgs(argv: string[]): BreakOptions;
export function readLineBreaks(root: Element): TextBreaks[];
export function joinTexts(list: TextBreaks[]): TextBreaks;
export function markBreaks(t: TextBreaks, from?: number, to?: number): string;
export function compareBreaks(live: TextBreaks[], saved: TextBreaks[]): BreakDiff[];
