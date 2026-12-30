import { describe, it, expect } from 'vitest';
import { FACE_MAX, insideKaomoji } from './kaomoji';
import { tokens } from './text';

/** The pieces of `text` no cut may enter, as strings (single tokens left out). */
function kept(text: string): string[] {
    const tok = tokens(text);
    const inside = insideKaomoji(tok);
    const out: string[] = [];
    tok.forEach((t, i) => {
        if (!inside.has(i)) return;
        if (inside.has(i - 1)) out[out.length - 1] += t;
        else out.push(tok[i - 1] + t);
    });
    return out;
}

describe('insideKaomoji', () => {
    it.each([
        '( \u00A8\u032E )', "(\u02F6'\u1D55'\u02F6)", '(・∀・)', '（ ； ； ）', '( ^_^ )', '\uA4B0\u1422. .\u1422\uA4B1', '\u208D\u1422. \u032B .\u1422\u208E',
        '\u02D8\u0348\u1D55\u02D8\u0348', '\u1420( \u00A8\u032E )\u141F', '\uA4B0 \u00A8\u032E \uA4B1\u2E1D', '\u1422. \u032B .\u1422',
    ])('keeps %s whole between her words', (face) => {
        expect(kept(`あした${face}またね`)).toEqual([face]);
    });

    it.each(['(笑)', '(今日も！)', '（ハオ）', '(明日・あさって)', '(2025/12/2)', '(%%%)', '()', '｢MV｣を見た', 'ね、。…！？', '5／10'])('takes %s for words', (text) => {
        expect(kept(`あした${text}またね`)).toEqual([]);
    });

    it('does not tie a sign to the emoji before it, nor to its selector or skin tone', () => {
        expect(kept('だよ\u263A\uFE0F\u0DC6.*またね')).toEqual(['\u0DC6.*']);
        expect(kept('だよ\u{1FAF6}\u{1F3FB}\u27E1.またね')).toEqual(['\u27E1.']);
        expect(kept('だよ\u{1F495}\uFE0E( \u00A8\u032E )')).toEqual(['( \u00A8\u032E )']);
        // An invisible direction mark is no sign.
        expect(kept('だよ\u263A\uFE0F\u202Aまたね')).toEqual([]);
    });

    it('leaves a run or brackets longer than a face alone', () => {
        const long = '\u1D55'.repeat(FACE_MAX + 1);
        expect(kept(long)).toEqual([]);
        expect(kept(`(${long})`)).toEqual([]);
        expect(kept('\u1D55'.repeat(FACE_MAX))).toEqual(['\u1D55'.repeat(FACE_MAX)]);
    });

    it('reads the innermost brackets, and nothing from an unclosed one', () => {
        expect(kept('(あしたも(^^)またね)')).toEqual(['(^^)']);
        expect(kept('あした(またね')).toEqual([]);
    });
});
