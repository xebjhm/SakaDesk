import { describe, it, expect } from 'vitest';
import { dlen, tokens } from './text';

describe('dlen (Ref §B "Shared text helpers")', () => {
    it('counts a CJK code point as 1 and an ASCII one as 0.55', () => {
        expect(dlen('こんにちは', '')).toBe(5);
        expect(dlen('abc', '')).toBeCloseTo(1.65);
        expect(dlen('a い', '')).toBeCloseTo(2.1);
    });

    it('counts the variation selector, the zero-width joiner and skin tones as 0', () => {
        expect(dlen('❤️', '')).toBe(1);
        expect(dlen('👍🏻', '')).toBe(1);
        expect(dlen('👨‍👩‍👧', '')).toBe(3);
    });

    it('counts a combining mark as 0: it is drawn on the character before it', () => {
        expect(dlen('に\u0741', '')).toBe(1);
        expect(dlen('\u00A8\u032E', '')).toBe(1);
        expect(dlen('か\u3099', '')).toBe(1);
        expect(dlen('\u02C3\u0323\u0323\u0325', '')).toBe(1);
    });

    it('counts a placeholder of either form as the nickname\'s own width', () => {
        expect(dlen('%%%', 'ゆき')).toBe(2);
        expect(dlen('％％％', 'ゆき')).toBe(2);
        expect(dlen('%%%ちゃん🌸', 'Yuki')).toBeCloseTo(2.2 + 4);
        expect(dlen('％％％と%%%', 'ひかり✨')).toBe(9);
    });

    it('counts two or four percent signs as ASCII, not as a placeholder', () => {
        expect(dlen('%%', 'ゆき')).toBeCloseTo(1.1);
        expect(dlen('%%%%', 'ゆき')).toBeCloseTo(2.55);
    });
});

describe('dlen of flags, keycaps, tag sequences and a blank nickname', () => {
    it('counts a flag as 1 (two regional indicators of .5), a keycap as its base, a tag sequence as its flag', () => {
        expect(dlen('🇯🇵', '')).toBe(1);
        expect(dlen('🇯🇵🇫🇷', '')).toBe(2);
        expect(dlen('1\u{FE0F}\u{20E3}', '')).toBeCloseTo(0.55);
        expect(dlen('\u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}', '')).toBe(1);
    });

    it('measures a blank nickname as the mask that is drawn (『＊＊＊』, 5 wide)', () => {
        expect(dlen('%%%', '')).toBe(5);
        expect(dlen('％％％へ', '   ')).toBe(6);
    });
});

describe('tokens', () => {
    it('keeps a placeholder of either form as one token, else single code points', () => {
        expect(tokens('%%%ちゃん👍🏻')).toEqual(['%%%', 'ち', 'ゃ', 'ん', '👍', '🏻']);
        expect(tokens('また％％％')).toEqual(['ま', 'た', '％％％']);
        expect(tokens('')).toEqual([]);
    });
});
