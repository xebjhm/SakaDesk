import { describe, it, expect } from 'vitest';
import i18n from '../../../i18n';
import {
    clockOfMinutes, clockOfTime, durationOfSeconds, formatCount, formatMonthDay, hourLabel, monthDay, monthDaySlash, withNickname,
} from './recapCopy';

const LANGS = ['zh-TW', 'ja', 'en', 'zh-CN', 'yue'] as const;
const tOf = (lng: string) => i18n.getFixedT(lng);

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

describe('monthDay', () => {
    it.each([
        ['zh-TW', '10 月 14 日', '1 月 9 日'],
        ['ja', '10月14日', '1月9日'],
        ['en', 'October 14', 'January 9'],
        ['zh-CN', '10 月 14 日', '1 月 9 日'],
        ['yue', '10 月 14 日', '1 月 9 日'],
    ])('%s: a JST day, never shifted', (lng, oct, jan) => {
        expect(monthDay('2026-10-14', tOf(lng))).toBe(oct);
        expect(monthDay('2027-01-09', tOf(lng))).toBe(jan);
        expect(monthDay('2026-12-31', tOf(lng))).toContain('31');
    });

    it('returns a malformed date unchanged', () => {
        expect(monthDay('soon', tOf('en'))).toBe('soon');
    });
});

describe('monthDaySlash', () => {
    it('is M/D without zero padding', () => {
        expect(monthDaySlash('2026-10-14')).toBe('10/14');
        expect(monthDaySlash('2026-01-09')).toBe('1/9');
        expect(monthDaySlash('soon')).toBe('soon');
    });
});

describe('clockOfMinutes', () => {
    it('is H:MM of the minutes, past 24 h wrapped (medians run to 1739)', () => {
        expect(clockOfMinutes(300)).toBe('5:00');
        expect(clockOfMinutes(65)).toBe('1:05');
        expect(clockOfMinutes(1439)).toBe('23:59');
        expect(clockOfMinutes(1440)).toBe('0:00');
        expect(clockOfMinutes(1500)).toBe('1:00');
        expect(clockOfMinutes(1739)).toBe('4:59');
    });
});

describe('clockOfTime', () => {
    it('shows a served HH:MM as H:MM', () => {
        expect(clockOfTime('07:05')).toBe('7:05');
        expect(clockOfTime('00:30')).toBe('0:30');
        expect(clockOfTime('23:40')).toBe('23:40');
        expect(clockOfTime('late')).toBe('late');
    });
});

describe('durationOfSeconds', () => {
    it.each([
        ['zh-TW', '2 分 05 秒', '0 分 45 秒'],
        ['ja', '2分05秒', '0分45秒'],
        ['en', '2 min 05 sec', '0 min 45 sec'],
        ['zh-CN', '2 分 05 秒', '0 分 45 秒'],
        ['yue', '2 分 05 秒', '0 分 45 秒'],
    ])('%s: minutes and zero-padded seconds', (lng, long, short) => {
        expect(durationOfSeconds(125, tOf(lng))).toBe(long);
        expect(durationOfSeconds(45, tOf(lng))).toBe(short);
    });

    it('rounds a fractional second down and keeps hours as minutes', () => {
        expect(durationOfSeconds(59.9, tOf('zh-TW'))).toBe('0 分 59 秒');
        expect(durationOfSeconds(3725, tOf('zh-TW'))).toBe('62 分 05 秒');
    });
});

describe('hourLabel', () => {
    it('reads the zh-TW reference strings for each part of the day', () => {
        const t = tOf('zh-TW');
        expect([0, 1, 4, 5, 11, 12, 13, 17, 18, 23].map((h) => hourLabel(h, t))).toEqual([
            '深夜 12 點', '深夜 1 點', '深夜 4 點', '早上 5 點', '早上 11 點', '中午 12 點',
            '下午 1 點', '下午 5 點', '晚上 6 點', '晚上 11 點',
        ]);
    });

    it.each(LANGS)('%s names every hour with its 12-hour number and no raw key', (lng) => {
        const t = tOf(lng);
        for (let h = 0; h < 24; h += 1) {
            const label = hourLabel(h, t);
            expect(label, `${lng} ${h}`).not.toContain('recap.');
            expect(label, `${lng} ${h}`).toContain(String(h % 12 === 0 ? 12 : h % 12));
        }
        expect(hourLabel(0, t)).not.toBe(hourLabel(12, t));
    });
});
