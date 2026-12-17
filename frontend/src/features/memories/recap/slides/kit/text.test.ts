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

describe('tokens', () => {
    it('keeps a placeholder of either form as one token, else single code points', () => {
        expect(tokens('%%%ちゃん👍🏻')).toEqual(['%%%', 'ち', 'ゃ', 'ん', '👍', '🏻']);
        expect(tokens('また％％％')).toEqual(['ま', 'た', '％％％']);
        expect(tokens('')).toEqual([]);
    });
});
