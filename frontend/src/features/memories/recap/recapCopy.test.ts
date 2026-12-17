import { describe, it, expect } from 'vitest';
import { formatCount, formatMonthDay, withNickname } from './recapCopy';

describe('recapCopy', () => {
    it('formats a JST calendar day as a localized month and day, never shifted', () => {
        expect(formatMonthDay('2026-10-14', 'ja')).toBe('10月14日');
        expect(formatMonthDay('2026-10-14', 'en')).toBe('October 14');
        expect(formatMonthDay('2026-01-01', 'zh-TW')).toBe('1月1日');
        expect(formatMonthDay('nope', 'ja')).toBeNull();
    });

    it('groups a count in the UI language', () => {
        expect(formatCount(1240, 'ja')).toBe('1,240');
        expect(formatCount(1240, 'en')).toBe('1,240');
        expect(formatCount(7, 'zh-TW')).toBe('7');
    });

    it('replaces the nickname placeholder (ASCII and fullwidth, literally)', () => {
        expect(withNickname('%%%、おやすみ ％％％', 'ゆき')).toBe('ゆき、おやすみ ゆき');
        expect(withNickname('%%%!', '$&')).toBe('$&!');
        expect(withNickname('%%%ー！🌙', 'ひかり✨')).toBe('ひかり✨ー！🌙');
    });
});
