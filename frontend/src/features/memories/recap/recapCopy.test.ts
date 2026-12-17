import { describe, it, expect } from 'vitest';
import i18n from '../../../i18n';
import {
    bubbleSize, clockOfMinutes, clockOfTime, coverHintCopy, coverPeriodCopy, coverTailCopy, daysInclusive, durationOfSeconds,
    filmMonth, firstWordsDate, firstWordsSubCopy, firstWordsTitleCopy, formatCount, hourLabel, monthDay, monthDaySlash, withNickname,
} from './recapCopy';
import type { FirstWordsData, RecapPeriod } from './api';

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

const PERIOD: RecapPeriod = {
    start: '2026-01-01', end: '2026-12-08', ended: true, days_subscribed: 342, days_with_messages: 195, messages: 224,
};
const FIRST: FirstWordsData = { text: 'あけましておめでとう🎍', date: '2026-01-01', time: '00:00', new_year: true, count_from: 224 };

describe('cover copy', () => {
    it('counts a span with both ends', () => {
        expect(daysInclusive('2026-01-01', '2026-12-08')).toBe(342);
        expect(daysInclusive('2026-03-01', '2026-03-01')).toBe(1);
        expect(daysInclusive('2024-02-28', '2024-03-01')).toBe(3);
        expect(daysInclusive('soon', '2026-03-01')).toBeNaN();
    });

    it('says the plain day count when every day of the span was subscribed', () => {
        expect(coverPeriodCopy(PERIOD, tOf('zh-TW'))).toEqual({
            key: 'recap.cover.period', params: { start: '1 月 1 日', end: '12 月 8 日', count: 342 },
        });
    });

    it('says "subscribed" when the span is longer than the subscribed days', () => {
        expect(coverPeriodCopy({ ...PERIOD, days_subscribed: 341 }, tOf('zh-TW')).key).toBe('recap.cover.periodSubscribed');
    });

    it('closes with "until" when ended, "keeps growing" while partial, nothing on a final open period', () => {
        const t = tOf('zh-TW');
        expect(coverTailCopy(PERIOD, 'final', 2026, t)).toEqual({ key: 'recap.cover.tailEnded', params: { end: '12 月 8 日' } });
        expect(coverTailCopy(PERIOD, 'partial', 2026, t)?.key).toBe('recap.cover.tailEnded');
        expect(coverTailCopy({ ...PERIOD, ended: false }, 'partial', 2026, t)).toEqual({
            key: 'recap.cover.tailOngoing', params: { yearEnd: '12 月 31 日' },
        });
        expect(coverTailCopy({ ...PERIOD, ended: false }, 'final', 2026, t)).toBeNull();
    });

    it('estimates the show in whole minutes, at least one', () => {
        expect(coverHintCopy(12)).toEqual({ key: 'recap.cover.hint', params: { count: 2 } });
        expect(coverHintCopy(5)).toEqual({ key: 'recap.cover.hint', params: { count: 1 } });
        expect(coverHintCopy(1)).toEqual({ key: 'recap.cover.hint', params: { count: 1 } });
        expect(coverHintCopy(0)).toEqual({ key: 'recap.cover.hint', params: { count: 1 } });
    });

    it.each([
        ['zh-TW', '2月'], ['ja', '2月'], ['en', 'Feb'], ['zh-CN', '2月'], ['yue', '2月'],
    ])('%s: names a film month', (lng, feb) => {
        expect(filmMonth(2, 2026, tOf(lng))).toBe(feb);
    });
});

describe('first-words copy', () => {
    it.each([
        ['zh-TW', '1 月 2 日'], ['ja', '1月2日'], ['en', 'Jan 2'], ['zh-CN', '1 月 2 日'], ['yue', '1 月 2 日'],
    ])('%s: the date numeral, short', (lng, text) => {
        expect(firstWordsDate('2026-01-02', tOf(lng))).toBe(text);
        expect(firstWordsDate('soon', tOf(lng))).toBe('soon');
    });

    it('titles by new_year', () => {
        expect(firstWordsTitleCopy(FIRST, 2026)).toEqual({ key: 'recap.firstWords.titleNewYear', params: { year: 2026 } });
        expect(firstWordsTitleCopy({ ...FIRST, new_year: false }, 2026)).toEqual({ key: 'recap.firstWords.title' });
    });

    it('counts from that line to the period end', () => {
        expect(firstWordsSubCopy(FIRST, PERIOD, tOf('zh-TW'))).toEqual({
            key: 'recap.firstWords.sub', params: { end: '12 月 8 日', count: 224 },
        });
    });

    it('sizes the bubble on the ladder by drawn length', () => {
        expect(bubbleSize('あ'.repeat(12), 'ゆき')).toBe(46);
        expect(bubbleSize('あ'.repeat(13), 'ゆき')).toBe(38);
        expect(bubbleSize('あ'.repeat(30), 'ゆき')).toBe(38);
        expect(bubbleSize('あ'.repeat(31), 'ゆき')).toBe(30);
        expect(bubbleSize('あ'.repeat(56), 'ゆき')).toBe(30);
        expect(bubbleSize('あ'.repeat(57), 'ゆき')).toBe(22);
        // ASCII is narrow (0.55): 20 letters are 11 wide.
        expect(bubbleSize('a'.repeat(20), 'ゆき')).toBe(46);
        // The placeholder is the drawn name: 10 + 2 = 12, 10 + 5 = 15; a blank nickname draws the 5-wide mask.
        expect(bubbleSize('%%%' + 'あ'.repeat(10), 'ゆき')).toBe(46);
        expect(bubbleSize('%%%' + 'あ'.repeat(10), 'ゆきちゃん')).toBe(38);
        expect(bubbleSize('%%%' + 'あ'.repeat(10), ' ')).toBe(38);
    });
});
