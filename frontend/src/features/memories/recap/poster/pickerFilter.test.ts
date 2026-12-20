import { describe, it, expect } from 'vitest';
import { FILTER_MAX, storedFilter } from './pickerFilter';

describe('storedFilter', () => {
    it('sends the fan\'s own nickname as the placeholder, and the filter as typed without one', () => {
        expect(storedFilter('ゆきへ', 'ゆき')).toBe('%%%へ');
        expect(storedFilter('ゆきへ', '')).toBe('ゆきへ');
        expect(storedFilter('ゆきへ', '  ')).toBe('ゆきへ');
    });

    it('sends the half-width placeholder for the nickname, and a typed full-width one as typed (the route folds both)', () => {
        // The sentences route matches on NFKC text, which folds ％％％ to %%% on the line and the
        // filter alike (`recap_choice.filter_sentences`): either form here finds either form stored.
        expect(storedFilter('ゆきへ', 'ゆき')).toBe('%%%へ');
        expect(storedFilter('％％％へ', 'ゆき')).toBe('％％％へ');
        expect(storedFilter('％％％へ', '')).toBe('％％％へ');
        expect('％％％へ'.normalize('NFKC')).toBe(storedFilter('ゆきへ', 'ゆき'));
    });

    it('cuts to the route\'s limit', () => {
        const typed = `ゆ${'あ'.repeat(38)}ゆ`;
        expect(storedFilter(typed, 'ゆ')).toBe(`%%%${'あ'.repeat(37)}`);
        expect(storedFilter(typed, 'ゆ')).toHaveLength(FILTER_MAX);
    });

    it('never cuts an emoji in half: a pair straddling the limit is dropped whole', () => {
        // 3 + 36 + 2 = 41 units after the placeholder: the cut falls inside the emoji
        const typed = `ゆ${'あ'.repeat(36)}🌸`;
        const sent = storedFilter(typed, 'ゆ');
        expect(sent).toBe(`%%%${'あ'.repeat(36)}`);
        expect(() => encodeURIComponent(sent)).not.toThrow();
        // an emoji that fits whole is kept
        expect(storedFilter(`ゆ${'あ'.repeat(35)}🌸`, 'ゆ')).toBe(`%%%${'あ'.repeat(35)}🌸`);
    });
});
