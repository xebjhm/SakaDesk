import { describe, it, expect } from 'vitest';
import i18n from '../../../i18n';
import {
    clockOfMinutes, clockOfTime, durationOfSeconds, formatCount, hourLabel, monthDay, monthDaySlash, withNickname,
} from './recapCopy';

const tOf = (lng: string) => i18n.getFixedT(lng);

describe('recapCopy', () => {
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

    it.each([
        ['zh-TW', ['深夜 12 點', '深夜 1 點', '深夜 4 點', '早上 5 點', '早上 11 點', '中午 12 點', '下午 1 點', '下午 5 點', '晚上 6 點', '晚上 11 點']],
        ['ja', ['夜中の12時', '深夜1時', '深夜4時', '朝5時', '朝11時', 'お昼の12時', '午後1時', '午後5時', '夜6時', '夜11時']],
        ['en', ['12 midnight', '1 a.m.', '4 a.m.', '5 a.m.', '11 a.m.', '12 noon', '1 p.m.', '5 p.m.', '6 p.m.', '11 p.m.']],
        ['zh-CN', ['深夜 12 点', '深夜 1 点', '深夜 4 点', '早上 5 点', '早上 11 点', '中午 12 点', '下午 1 点', '下午 5 点', '晚上 6 点', '晚上 11 点']],
        ['yue', ['深夜 12 點', '凌晨 1 點', '凌晨 4 點', '朝早 5 點', '朝早 11 點', '中午 12 點', '下晝 1 點', '下晝 5 點', '夜晚 6 點', '夜晚 11 點']],
    ] as const)('%s names both ends of every band exactly', (lng, want) => {
        const t = tOf(lng);
        expect([0, 1, 4, 5, 11, 12, 13, 17, 18, 23].map((h) => hourLabel(h, t))).toEqual(want);
    });
});
