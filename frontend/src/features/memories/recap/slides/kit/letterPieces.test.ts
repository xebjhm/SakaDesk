import { describe, it, expect, vi, afterEach } from 'vitest';
import { recapCase, slideOf } from '../../__fixtures__/v7';
import { ELIDED, collapseBlankRuns, isBlankLine, letterLines, letterPieces, type LetterPiece } from './letterPieces';

const text = (pieces: LetterPiece[]) => pieces.map((p) => p.text).join('');
const marks = (pieces: LetterPiece[]) => pieces.filter((p) => p.kind === 'mark').map((p) => p.text);

describe('letterPieces', () => {
    it('cuts the served text at the highlights, in order, and loses nothing', () => {
        const { pieces, fallbacks } = letterPieces('あいうえおかきくけこ', [[1, 3], [6, 8]]);
        expect(pieces).toEqual([
            { kind: 'text', text: 'あ' }, { kind: 'mark', text: 'いう' }, { kind: 'text', text: 'えおか' },
            { kind: 'mark', text: 'きく' }, { kind: 'text', text: 'けこ' },
        ]);
        expect(fallbacks).toEqual([]);
    });

    it('reads the offsets as UTF-16 code units: an emoji outside the BMP before a highlight (contract fixture)', () => {
        const data = slideOf(recapCase('shift_resubscribed'), 'letter');
        if (data.mode !== 'letter') throw new Error('letter mode expected');
        const { pieces, fallbacks } = letterPieces(data.text, data.highlights);
        expect(fallbacks).toEqual([]);
        // 🌸 (two code units) sits before the span: read as code points, the phrase would lose its first kana.
        expect(data.text.startsWith('%%%へ🌸')).toBe(true);
        expect(marks(pieces)).toEqual(['あなたが応援してくれたから、毎日が本当に幸せで、心からありがとうって思っています🫶']);
        expect(text(pieces)).toBe(data.text);
    });

    it('keeps a highlight that holds the nickname placeholder whole (contract fixture)', () => {
        const data = slideOf(recapCase('full_final'), 'letter');
        if (data.mode !== 'letter') throw new Error('letter mode expected');
        const { pieces, fallbacks } = letterPieces(data.text, data.highlights);
        expect(fallbacks).toEqual([]);
        expect(marks(pieces)).toHaveLength(2);
        expect(marks(pieces)[0]).toContain('%%%がそばにいてくれる');
        expect(marks(pieces)[1]).toBe('わたしは%%%を幸せにしたいし、もっと笑顔にしたいって思ってる。');
    });

    it('takes highlights at the very start and the very end, and two adjacent ones', () => {
        expect(letterPieces('あいうえお', [[0, 2], [2, 3], [4, 5]]).pieces).toEqual([
            { kind: 'mark', text: 'あい' }, { kind: 'mark', text: 'う' }, { kind: 'text', text: 'え' }, { kind: 'mark', text: 'お' },
        ]);
    });

    it('sorts served highlights by their start', () => {
        expect(marks(letterPieces('あいうえお', [[3, 4], [0, 1]]).pieces)).toEqual(['あ', 'え']);
    });

    it('sets the backend\'s cut mark apart: never marked, never her words', () => {
        const served = `はじめ\n\n${ELIDED}\n\nおわり`;
        const { pieces } = letterPieces(served, [[0, 3]]);
        expect(pieces).toEqual([
            { kind: 'mark', text: 'はじめ' }, { kind: 'text', text: '\n\n' }, { kind: 'elided', text: ELIDED },
            { kind: 'text', text: '\n\nおわり' },
        ]);
    });

    it('drops a malformed range with a reason and never throws or cuts a character in half', () => {
        const served = 'あ🌸い%%%う（中略）え';
        // 0 あ, 1-2 🌸, 3 い, 4-6 %%%, 7 う, 8-11 （中略）, 12 え
        const cases: Array<[Array<[number, number]>, string]> = [
            [[[2, 4]], 'highlight_split'], // inside the emoji's surrogate pair
            [[[3, 5]], 'highlight_split'], // inside the placeholder
            [[[5, 8]], 'highlight_split'],
            [[[7, 10]], 'highlight_elided'],
            [[[3, 2]], 'bad_highlight'], // reversed
            [[[3, 3]], 'bad_highlight'], // empty
            [[[-1, 2]], 'bad_highlight'],
            [[[12, 14]], 'bad_highlight'], // past the end
            [[[0.5, 2]], 'bad_highlight'],
            [[[0, 3], [1, 4]], 'highlight_overlap'],
        ];
        for (const [ranges, reason] of cases) {
            const { pieces, fallbacks } = letterPieces(served, ranges);
            expect(fallbacks, JSON.stringify(ranges)).toEqual([reason]);
            expect(text(pieces)).toBe(served);
        }
        // A malformed entry that is not a pair at all.
        const odd = letterPieces(served, [[1] as unknown as [number, number], null as unknown as [number, number]]);
        expect(odd.fallbacks).toEqual(['bad_highlight']);
        expect(odd.pieces.every((p) => p.kind !== 'mark')).toBe(true);
        // A good range next to a bad one still marks.
        expect(marks(letterPieces(served, [[0, 3], [2, 4]]).pieces)).toEqual(['あ🌸']);
        expect(marks(letterPieces(served, [[3, 7]]).pieces)).toEqual(['い%%%']);
    });

    it('reads the full-width placeholder as one, like the nickname helpers', () => {
        expect(letterPieces('あ％％％い', [[1, 2]]).fallbacks).toEqual(['highlight_split']);
        expect(marks(letterPieces('あ％％％い', [[1, 4]]).pieces)).toEqual(['％％％']);
    });

    it('survives no highlights and an empty text', () => {
        expect(letterPieces('あい', []).pieces).toEqual([{ kind: 'text', text: 'あい' }]);
        expect(letterPieces('', []).pieces).toEqual([]);
        expect(letterPieces('あい', undefined as unknown as []).pieces).toEqual([{ kind: 'text', text: 'あい' }]);
    });

    it('never cuts an emoji that is more than one code point: VS16, a skin tone, a ZWJ sequence', () => {
        // あ❤️い: ❤ U+2764 then VS16 U+FE0F at 2.
        expect(letterPieces('あ\u2764\uFE0Fい', [[0, 2]]).fallbacks).toEqual(['highlight_split']);
        expect(letterPieces('あ\u2764\uFE0Fい', [[0, 3]]).pieces.map((p) => p.kind)).toEqual(['mark', 'text']);
        // あ👍🏽い: the tone (a surrogate pair) after the thumb.
        expect(letterPieces('あ👍🏽い', [[0, 3]]).fallbacks).toEqual(['highlight_split']);
        // あ👩‍👧い: woman, ZWJ, girl.
        expect(letterPieces('あ👩\u200d👧い', [[3, 7]]).fallbacks).toEqual(['highlight_split']);
        expect(letterPieces('あ👩\u200d👧い', [[1, 6]]).pieces.map((p) => p.text)).toEqual(['あ', '👩\u200d👧', 'い']);
    });
});

describe('letterPieces without Intl.Segmenter', () => {
    afterEach(() => { vi.unstubAllGlobals(); });

    it('still never cuts a surrogate pair (the older guard), though it cannot see a cluster', () => {
        vi.stubGlobal('Intl', { ...Intl, Segmenter: undefined });
        expect(letterPieces('あ👍い', [[0, 2]]).fallbacks).toEqual(['highlight_split']);
        expect(letterPieces('あ👍い', [[0, 3]]).fallbacks).toEqual([]);
        // VS16 is one code unit: without the segmenter a cut before it is not seen.
        expect(letterPieces('あ\u2764\uFE0Fい', [[0, 2]]).fallbacks).toEqual([]);
    });
});

describe('letterLines', () => {
    it('cuts the pieces at each served line break: one block per line, an empty line kept', () => {
        const { pieces } = letterPieces('あい\n\nうえ\nお', [[1, 5]]);
        expect(letterLines(pieces)).toEqual([
            [{ kind: 'text', text: 'あ' }, { kind: 'mark', text: 'い' }],
            [],
            [{ kind: 'mark', text: 'う' }, { kind: 'text', text: 'え' }],
            [{ kind: 'text', text: 'お' }],
        ]);
    });

    it('splits a highlight over two lines into one mark per line, in order', () => {
        const { pieces } = letterPieces('あい\nうえ', [[0, 5]]);
        expect(letterLines(pieces)).toEqual([[{ kind: 'mark', text: 'あい' }], [{ kind: 'mark', text: 'うえ' }]]);
    });

    it('keeps the cut mark on its own line and an empty text as no line', () => {
        expect(letterLines(letterPieces('あ\n\n（中略）\n\nい', []).pieces)).toEqual([
            [{ kind: 'text', text: 'あ' }], [], [{ kind: 'elided', text: '（中略）' }], [], [{ kind: 'text', text: 'い' }],
        ]);
        expect(letterLines([])).toEqual([]);
    });

    it('draws no empty block for line breaks at the very end of the text', () => {
        expect(letterLines(letterPieces('あ\nい\n', []).pieces)).toEqual([[{ kind: 'text', text: 'あ' }], [{ kind: 'text', text: 'い' }]]);
        expect(letterLines(letterPieces('あ\n\n\n', [[0, 2]]).pieces)).toEqual([[{ kind: 'mark', text: 'あ' }]]);
    });

    // Invented text only. Her runs of empty lines (Ref §B.9.2): one empty line is drawn per run.
    const lines = (t: string, marks: Array<[number, number]> = []) => letterLines(letterPieces(t, marks).pieces);

    it('draws a run of two empty lines as one', () => {
        expect(lines('あ\n\n\nい')).toEqual([[{ kind: 'text', text: 'あ' }], [], [{ kind: 'text', text: 'い' }]]);
    });

    it('draws a run of eighteen empty lines before the last line as one', () => {
        expect(lines(`あ\nい${'\n'.repeat(19)}またね`)).toEqual([
            [{ kind: 'text', text: 'あ' }], [{ kind: 'text', text: 'い' }], [], [{ kind: 'text', text: 'またね' }],
        ]);
    });

    it('counts a line of only spaces, tabs or ideographic spaces as empty', () => {
        expect(lines('あ\n \n\t\n\u3000\u3000\nい')).toEqual([[{ kind: 'text', text: 'あ' }], [], [{ kind: 'text', text: 'い' }]]);
        expect(lines('あ\n \nい')).toEqual([[{ kind: 'text', text: 'あ' }], [], [{ kind: 'text', text: 'い' }]]);
    });

    it('drops the empty lines at the very start', () => {
        expect(lines('\n\n\u3000\nあ\nい')).toEqual([[{ kind: 'text', text: 'あ' }], [{ kind: 'text', text: 'い' }]]);
    });

    it('keeps one mark per remaining line when a highlight spans a collapsed run', () => {
        // 'あい\n\n\n\nうえ': the mark runs from い to う over four line breaks.
        expect(lines('あい\n\n\n\nうえ', [[1, 7]])).toEqual([
            [{ kind: 'text', text: 'あ' }, { kind: 'mark', text: 'い' }],
            [],
            [{ kind: 'mark', text: 'う' }, { kind: 'text', text: 'え' }],
        ]);
    });
});

describe('collapseBlankRuns', () => {
    it('drops the ends and keeps one of each inner run, for any kind of line', () => {
        expect(collapseBlankRuns(['', ' ', 'a', '', '', 'b', '', 'c', '', ''], isBlankLine)).toEqual(['a', '', 'b', '', 'c']);
        expect(collapseBlankRuns(['', '\u3000'], isBlankLine)).toEqual([]);
        expect(isBlankLine(' \t\u3000')).toBe(true);
        expect(isBlankLine(' あ')).toBe(false);
    });
});
