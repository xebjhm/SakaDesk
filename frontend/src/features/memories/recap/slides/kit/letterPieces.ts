/**
 * Her letter cut into the pieces the letter slide draws (Ref §B.9): plain runs, highlighted runs
 * and the backend's own cut mark. Pure.
 *
 * The served `highlights` are `[start, end)` offsets in UTF-16 code units into `text` as served,
 * the nickname placeholder still in it (`recap_slides_base.utf16_spans`), so the text is cut with
 * `String.prototype.slice` and each piece is drawn (and its placeholder replaced) afterwards. A
 * range that cannot be drawn as served is dropped, never repaired, and named by a reason code: not
 * a whole in-bounds non-empty pair (`bad_highlight`), overlapping one already taken
 * (`highlight_overlap`), cutting a character in half (`highlight_split`: inside a grapheme cluster,
 * such as a surrogate pair, an emoji with VS16 or a skin tone, a ZWJ sequence, or inside a
 * placeholder), or touching the cut mark (`highlight_elided`). `letterLines` then cuts the pieces
 * at the served line breaks, one block per line.
 */
import { splitNickname } from '../../../../messages/utils/nickname';

/** What the backend puts in place of the paragraphs it leaves out (`recap_text.ELIDED`); not her words. */
export const ELIDED = '（中略）';

export interface LetterPiece {
    /** `text` her plain words, `mark` her highlighted words, `elided` the backend's cut mark. */
    kind: 'text' | 'mark' | 'elided';
    /** The served characters of the piece, placeholder kept. */
    text: string;
}

const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff;

interface GraphemeSegmenter { segment(text: string): Iterable<{ index: number }> }
type SegmenterCtor = new (locale: string | undefined, options: { granularity: 'grapheme' }) => GraphemeSegmenter;

/**
 * The offsets (UTF-16) where a grapheme cluster starts, or null where `Intl.Segmenter` is missing
 * (then only a surrogate pair is guarded). The lib target (ES2020) does not type it.
 */
function graphemeStarts(text: string): Set<number> | null {
    const Segmenter = (Intl as unknown as { Segmenter?: SegmenterCtor }).Segmenter;
    if (!Segmenter) return null;
    const starts = new Set<number>();
    for (const { index } of new Segmenter(undefined, { granularity: 'grapheme' }).segment(text)) starts.add(index);
    return starts;
}

/** `[start, end)` spans of `needle` in `text`, or of each placeholder. */
function spansOf(text: string, needle: string): Array<[number, number]> {
    const out: Array<[number, number]> = [];
    for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + needle.length)) out.push([at, at + needle.length]);
    return out;
}

function placeholderSpans(text: string): Array<[number, number]> {
    const out: Array<[number, number]> = [];
    let at = 0;
    for (const part of splitNickname(text)) {
        if (part.placeholder) out.push([at, at + part.text.length]);
        at += part.text.length;
    }
    return out;
}

/** Whether the offset `i` falls strictly inside one of `spans`. */
const inside = (i: number, spans: Array<[number, number]>) => spans.some(([a, b]) => a < i && i < b);

/** Plain text with the cut marks set apart. */
function plain(text: string): LetterPiece[] {
    const out: LetterPiece[] = [];
    text.split(ELIDED).forEach((run, i) => {
        if (i > 0) out.push({ kind: 'elided', text: ELIDED });
        if (run) out.push({ kind: 'text', text: run });
    });
    return out;
}

/** The pieces of `text` and the reasons of every highlight left out (one per reason, in order seen). */
export function letterPieces(text: string, highlights: ReadonlyArray<readonly [number, number]>): { pieces: LetterPiece[]; fallbacks: string[] } {
    const fallbacks: string[] = [];
    const fail = (reason: string) => {
        if (!fallbacks.includes(reason)) fallbacks.push(reason);
    };
    const holders = placeholderSpans(text);
    const elided = spansOf(text, ELIDED);
    const starts = graphemeStarts(text);
    const midCluster = (i: number) => i > 0 && i < text.length && (starts
        ? !starts.has(i)
        : isLow(text.charCodeAt(i)) && isHigh(text.charCodeAt(i - 1)));
    const splits = (i: number) => midCluster(i) || inside(i, holders);

    const valid: Array<[number, number]> = [];
    for (const range of Array.isArray(highlights) ? highlights : []) {
        const [start, end] = Array.isArray(range) ? range : [];
        if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > text.length || start >= end) {
            fail('bad_highlight');
        } else if (splits(start) || splits(end)) {
            fail('highlight_split');
        } else if (elided.some(([a, b]) => start < b && a < end)) {
            fail('highlight_elided');
        } else {
            valid.push([start, end]);
        }
    }
    valid.sort((a, b) => a[0] - b[0]);

    const pieces: LetterPiece[] = [];
    let at = 0;
    for (const [start, end] of valid) {
        if (start < at) {
            fail('highlight_overlap');
            continue;
        }
        pieces.push(...plain(text.slice(at, start)), { kind: 'mark', text: text.slice(start, end) });
        at = end;
    }
    pieces.push(...plain(text.slice(at)));
    return { pieces, fallbacks };
}

/**
 * The pieces cut at each served line break (`\n`): one array per line of her letter, drawn as its
 * own block; an empty line is an empty array, except at the very end, where none is kept. A mark
 * over a line break becomes one mark per line.
 */
export function letterLines(pieces: readonly LetterPiece[]): LetterPiece[][] {
    if (!pieces.length) return [];
    const lines: LetterPiece[][] = [[]];
    for (const piece of pieces) {
        piece.text.split('\n').forEach((part, i) => {
            if (i > 0) lines.push([]);
            if (part) lines[lines.length - 1].push({ kind: piece.kind, text: part });
        });
    }
    // Line breaks at the very end draw nothing (`fitLetter` does not count them either).
    while (lines.length > 1 && lines[lines.length - 1].length === 0) lines.pop();
    return lines;
}
