import { describe, it, expect } from 'vitest';
import i18n from '../../../i18n';
import {
    bubbleSize, clockOfMinutes, clockOfTime, coverHintCopy, coverPeriodCopy, coverTailCopy, daysInclusive,
    filmMonth, firstWordsDate, firstWordsSubCopy, firstWordsTitleCopy, formatCount, hourLabel, monthDay, monthDaySlash,
    HER_GREETINGS, herDayDrawable, herDayGreetCopy, herDayMataCopy, herDayNoPhraseCopy, herDayTimeCopy, herDayTitleCopy,
    pinLabelCopy, yearMapFootCopy, yearMapMonth, yearMapPinCards,
    isMonth, monthLabel, monthsEyebrowCopy, monthsSummaryCopy,
    youAskPills, youBubbleFit, youBubbles, youCall, youCallSize, youCallWraps, youOnlyNameCopy, youSubCopy, youTitleCopy,
    reminderCards, reminderLineSize,
    forYouItems, starKindCopy, starKinds, starTiles, starsTitleCopy, starsTotalSize, MAX_FOR_YOU_PRINTS, MAX_STAR_TILES, STAR_KINDS,
    starsFallbacks, starsTotalMismatch, starsTotalWidth, starTextClamp, starTextColumns, starTextStep, STARS_TOTAL_COLUMN, STAR_TEXT_ROOM,
    voiceDuration, voiceFallbacks, voiceHintCopy, voiceLongestCopy, voiceMediaUrl, voiceMinutesSize, voiceMinutesWidth, voiceNightCopy,
    voiceStatusCopy, voiceTitleCopy, VOICE_MINUTES_COLUMN, VOICE_MINUTES_SIZES, VOICE_YEAR_MINUTES, VOICE_NIGHT_FROM, VOICE_NIGHT_TO,
    letterDate, letterDurationMs, letterNotes, letterPhotoMonth, letterTitleCopy, LETTER_MS, MAX_NOTES, NOTES_MS,
} from './recapCopy';
import type {
    FirstWordsData, ForYouData, HerDayData, LetterData, MonthsData, RecapPeriod, RemindersData, StarsData, VoiceData, YearMapData, YearMapPin, YouData,
} from './api';
import { recapCase, slideOf } from './__fixtures__/v8';

const tOf = (lng: string) => i18n.getFixedT(lng);

describe('recapCopy', () => {
    it('groups a count in the UI language', () => {
        expect(formatCount(1240, 'ja')).toBe('1,240');
        expect(formatCount(1240, 'en')).toBe('1,240');
        expect(formatCount(7, 'zh-TW')).toBe('7');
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
    start: '2026-01-01', end: '2026-12-08', ended: true, open_to: '2026-12-31', days_subscribed: 342, days_with_messages: 195, messages: 224,
};
const FIRST: FirstWordsData = { text: 'あけましておめでとう🎍', date: '2026-01-01', time: '00:00', new_year: true, count_from: 224, message_id: 1, member_path: 'svc/messages/1 room' };

describe('cover copy', () => {
    it('counts a span with both ends', () => {
        expect(daysInclusive('2026-01-01', '2026-12-08')).toBe(342);
        expect(daysInclusive('2026-03-01', '2026-03-01')).toBe(1);
        expect(daysInclusive('2024-02-28', '2024-03-01')).toBe(3);
        expect(daysInclusive('soon', '2026-03-01')).toBeNaN();
    });

    it('says the plain day count when every day of the span was subscribed', () => {
        expect(coverPeriodCopy(PERIOD, tOf('zh-TW'))).toEqual({
            key: 'recap.cover.period', params: { start: '1 月 1 日', end: '12 月 8 日', count: 342 }, fallback: null,
        });
    });

    it('falls back to the plain form on a span it cannot count, and says so by code', () => {
        const t = tOf('zh-TW');
        expect(coverPeriodCopy({ ...PERIOD, start: 'soon', days_subscribed: 1 }, t)).toMatchObject({ key: 'recap.cover.period', fallback: 'bad_period' });
        expect(coverPeriodCopy({ ...PERIOD, end: '2026-13', days_subscribed: 1 }, t).fallback).toBe('bad_period');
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

    it('estimates the show from its time on screen, in whole minutes rounded up, at least one', () => {
        expect(coverHintCopy(120_000)).toEqual({ key: 'recap.cover.hint', params: { count: 2 } });
        expect(coverHintCopy(120_001)).toEqual({ key: 'recap.cover.hint', params: { count: 3 } });
        expect(coverHintCopy(60_000)).toEqual({ key: 'recap.cover.hint', params: { count: 1 } });
        expect(coverHintCopy(8_000)).toEqual({ key: 'recap.cover.hint', params: { count: 1 } });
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
        expect(firstWordsDate('2026-01-02', tOf(lng))).toEqual({ text, fallback: null });
        // A date that does not parse is drawn as served, and named by code for the log.
        expect(firstWordsDate('soon', tOf(lng))).toEqual({ text: 'soon', fallback: 'bad_date' });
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

const DAY_DATA: HerDayData = {
    hours: Array.from({ length: 24 }, (_, h) => (h === 21 ? 30 : 1)),
    peak_hour: 21,
    first_median_min: 1282,
    last_median_min: 1287,
    ohayo_days: null,
    oyasumi_days: null,
    mata_ashita_days: null,
    phrases: [{ text: '今日もおつかれさま🌙', count: 22, hour: 21 }],
};

describe('her_day copy', () => {
    it('titles the slide with the peak hour named for its part of the day', () => {
        expect(herDayTitleCopy(DAY_DATA, tOf('zh-TW'))).toEqual({ key: 'recap.herDay.title', params: { hour: '晚上 9 點' } });
        expect(herDayTitleCopy({ ...DAY_DATA, peak_hour: 0 }, tOf('zh-TW'))?.params).toEqual({ hour: '深夜 12 點' });
        expect(herDayTitleCopy({ ...DAY_DATA, peak_hour: 12 }, tOf('zh-TW'))?.params).toEqual({ hour: '中午 12 點' });
        expect(herDayTitleCopy({ peak_hour: null }, tOf('zh-TW'))).toBeNull();
    });

    it('speaks of a range from 90 minutes between the medians, of "around" below it', () => {
        expect(herDayTimeCopy({ ...DAY_DATA, first_median_min: 430, last_median_min: 520 })).toEqual({
            key: 'recap.herDay.range', params: { first: '7:10', last: '8:40' },
        });
        expect(herDayTimeCopy({ ...DAY_DATA, first_median_min: 430, last_median_min: 519 })).toEqual({
            key: 'recap.herDay.around', params: { first: '7:10' },
        });
    });

    it('wraps a median past midnight (the day runs to 4:59 of the next)', () => {
        expect(herDayTimeCopy({ ...DAY_DATA, first_median_min: 430, last_median_min: 1500 })).toEqual({
            key: 'recap.herDay.range', params: { first: '7:10', last: '1:00' },
        });
    });

    it('says nothing of her hours without medians', () => {
        expect(herDayTimeCopy({ ...DAY_DATA, first_median_min: null, last_median_min: null })).toBeNull();
        // Only the first one served: the "around" form, which needs nothing else.
        expect(herDayTimeCopy({ ...DAY_DATA, last_median_min: null })).toEqual({ key: 'recap.herDay.around', params: { first: '21:22' } });
    });

    it('chooses one greeting sentence by which counts are served, her words as she wrote them', () => {
        expect(herDayGreetCopy({ ...DAY_DATA, ohayo_days: 120, oyasumi_days: 98 })).toEqual({
            key: 'recap.herDay.greetBoth',
            params: { morning: 120, night: 98, ohayo: HER_GREETINGS.ohayo, oyasumi: HER_GREETINGS.oyasumi },
        });
        expect(herDayGreetCopy({ ...DAY_DATA, ohayo_days: 12 })).toEqual({
            key: 'recap.herDay.greetMorningOnly', params: { count: 12, ohayo: 'おはよう' },
        });
        expect(herDayGreetCopy({ ...DAY_DATA, oyasumi_days: 10 })).toEqual({
            key: 'recap.herDay.greetNightOnly', params: { count: 10, oyasumi: 'おやすみ' },
        });
        expect(herDayGreetCopy(DAY_DATA)).toBeNull();
    });

    it('says また明日 only when its count is served', () => {
        expect(herDayMataCopy({ ...DAY_DATA, mata_ashita_days: 30 })).toEqual({
            key: 'recap.herDay.mataAshita', params: { count: 30, phrase: 'また明日' },
        });
        expect(herDayMataCopy(DAY_DATA)).toBeNull();
    });

    it('says she has no set catchphrase only with no phrase and no greeting or また明日 line', () => {
        expect(herDayNoPhraseCopy({ ...DAY_DATA, phrases: [] })).toEqual({ key: 'recap.herDay.noPhrase' });
        expect(herDayNoPhraseCopy(DAY_DATA)).toBeNull();
        expect(herDayNoPhraseCopy({ ...DAY_DATA, phrases: [], ohayo_days: 40 })).toBeNull();
        expect(herDayNoPhraseCopy({ ...DAY_DATA, phrases: [], oyasumi_days: 12 })).toBeNull();
        expect(herDayNoPhraseCopy({ ...DAY_DATA, phrases: [], mata_ashita_days: 31 })).toBeNull();
    });

    it('keeps served her_day data as it is when it is drawable', () => {
        expect(herDayDrawable(DAY_DATA)).toEqual({ data: DAY_DATA, fallbacks: [] });
    });

    it('guards malformed hours, peak, phrase hours and medians, one code each', () => {
        const bad = {
            ...DAY_DATA,
            hours: [...DAY_DATA.hours.slice(0, 20), Number.NaN, 30.5, -2],
            peak_hour: Number.NaN,
            first_median_min: Number.NaN,
            phrases: [{ text: 'おつかれさま🌙', count: 22, hour: 25 }, { text: 'またね', count: 9, hour: 7 }],
        };
        const { data, fallbacks } = herDayDrawable(bad);
        expect(fallbacks).toEqual(['bad_hours', 'bad_peak_hour', 'bad_phrase_hour', 'bad_median']);
        expect(data.hours).toHaveLength(24);
        expect(data.hours.slice(20)).toEqual([0, 0, 0, 0]);
        expect(data.peak_hour).toBe(0); // the busiest drawable hour (every other hour holds 1)
        expect(data.phrases.map((p) => p.hour)).toEqual([null, 7]);
        expect(data.first_median_min).toBeNull();
        expect(data.last_median_min).toBe(1287);
        expect(herDayDrawable({ ...DAY_DATA, hours: new Array(24).fill(0), peak_hour: -1 }).data.peak_hour).toBeNull();
        expect(herDayDrawable({ ...DAY_DATA, peak_hour: 1.5 }).fallbacks).toEqual(['bad_peak_hour']);
        expect(herDayDrawable({ ...DAY_DATA, hours: 'x' as unknown as number[], phrases: null as unknown as [] }).fallbacks)
            .toEqual(['bad_hours']);
    });
});

const MAP_DATA: YearMapData = {
    month_from: 1, month_to: 12, counts: { '2026-01-01': 1 }, quartiles: [1, 2, 3], off: [], star_days: [], pins: [],
};

describe('year_map copy', () => {
    it('foots the map with the period\'s days and messages', () => {
        expect(yearMapFootCopy(MAP_DATA, PERIOD)).toEqual({
            key: 'recap.yearMap.foot', params: { days: 342, present: 195, count: 224 },
        });
    });

    it('says "subscribed" days when some days were not subscribed', () => {
        expect(yearMapFootCopy({ ...MAP_DATA, off: ['2026-05-11'] }, PERIOD).key).toBe('recap.yearMap.footSubscribed');
    });

    it.each([
        ['zh-TW', '2月'], ['ja', '2月'], ['en', 'Feb'], ['zh-CN', '2月'], ['yue', '2月'],
    ])('%s: names a month row', (lng, feb) => {
        expect(yearMapMonth(2, 2026, tOf(lng))).toBe(feb);
    });

    it.each([
        [{ date: '2026-05-05', kind: 'top_day', quote: null, n: 12 }, { key: 'recap.yearMap.pin.topDay', detail: { key: 'recap.yearMap.pin.topDayCount', params: { count: 12 } } }],
        [{ date: '2026-04-15', kind: 'birthday', quote: null }, { key: 'recap.yearMap.pin.birthday' }],
        [{ date: '2026-09-15', kind: 'letter', quote: null, chars: 1640 }, { key: 'recap.yearMap.pin.letter', params: { count: 1640 } }],
        [{ date: '2026-09-03', kind: 'latest', quote: null, time: '03:15' }, { key: 'recap.yearMap.pin.latest', detail: '3:15' }],
        [{ date: '2026-07-28', kind: 'quiet', quote: null }, { key: 'recap.yearMap.pin.quiet' }],
        [{ date: '2026-10-17', kind: 'thousandth', quote: null }, { key: 'recap.yearMap.pin.thousandth', params: { n: 1000 } }],
        [{ date: '2026-01-01', kind: 'first', quote: null }, { key: 'recap.yearMap.pin.first' }],
    ] as Array<[YearMapPin, unknown]>)('labels a %o pin', (pin, want) => {
        expect(pinLabelCopy(pin)).toEqual(want);
    });

    it('merges the pins of one date into one card: labels in order, the first quote that is served', () => {
        const pins: YearMapPin[] = [
            { date: '2026-01-01', kind: 'first', quote: null, message_id: 1, member_path: 'svc/messages/1 room' },
            { date: '2026-05-05', kind: 'top_day', quote: null, n: 3, message_id: null, member_path: null },
            { date: '2026-05-05', kind: 'birthday', quote: 'おめでとう%%%🎂', message_id: null, member_path: null },
            { date: '2026-05-05', kind: 'thousandth', quote: 'ありがとう', message_id: 1, member_path: 'svc/messages/1 room' },
            { date: '2026-07-28', kind: 'quiet', quote: null, message_id: null, member_path: null },
        ];
        expect(yearMapPinCards(pins)).toEqual([
            { date: '2026-01-01', number: 1, labels: [{ key: 'recap.yearMap.pin.first' }], quote: null, quiet: false },
            {
                date: '2026-05-05', number: 2, quote: 'おめでとう%%%🎂', quiet: false,
                labels: [
                    { key: 'recap.yearMap.pin.topDay', detail: { key: 'recap.yearMap.pin.topDayCount', params: { count: 3 } } },
                    { key: 'recap.yearMap.pin.birthday' },
                    { key: 'recap.yearMap.pin.thousandth', params: { n: 1000 } },
                ],
            },
            { date: '2026-07-28', number: 3, labels: [{ key: 'recap.yearMap.pin.quiet' }], quote: null, quiet: true },
        ]);
        expect(yearMapPinCards([])).toEqual([]);
    });
});

describe('months copy', () => {
    const cells = (months: number[]): MonthsData['cells'] => months.map((month) => ({ month, photo: null, line: null }));

    it('names the chapter "twelve months" for a full year, and counts the months otherwise', () => {
        expect(monthsEyebrowCopy({ cells: cells([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]) })).toEqual({ key: 'recap.months.eyebrow' });
        expect(monthsEyebrowCopy({ cells: cells([2, 3, 4, 6, 7, 8, 9, 10, 11]) })).toEqual({ key: 'recap.months.eyebrowCount', params: { count: 9 } });
        expect(monthsEyebrowCopy({ cells: cells([5]) })).toEqual({ key: 'recap.months.eyebrowCount', params: { count: 1 } });
    });

    it('knows a month of the year', () => {
        expect([0, 1, 12, 13, 2.5, Number.NaN].map(isMonth)).toEqual([false, true, true, false, false, false]);
    });

    it.each([
        ['zh-TW', '3', '月'], ['ja', '3', '月'], ['zh-CN', '3', '月'], ['yue', '3', '月'], ['en', 'Mar', ''],
    ])('%s: labels a month as a numeral and a small word, or as its name alone', (lng, numeral, suffix) => {
        expect(monthLabel(3, 2026, tOf(lng))).toEqual({ numeral, suffix });
    });

    it('never puts a number beside an English month name (it would read as a date)', () => {
        for (let m = 1; m <= 12; m += 1) expect(Object.values(monthLabel(m, 2026, tOf('en'))).join('')).not.toMatch(/\d/);
    });

    it('labels a month it cannot name by its bare number', () => {
        expect(monthLabel(13, 2026, tOf('en'))).toEqual({ numeral: '13', suffix: '' });
        expect(monthLabel(0, 2026, tOf('zh-TW'))).toEqual({ numeral: '0', suffix: '' });
    });

    it.each([
        ['zh-TW', '這一年的 3 個月：1月、2月和10月'],
        ['en', '3 months of the year: January, February, and October'],
        ['ja', 'この一年の 3 か月：1月、2月、10月'],
    ])('%s: sums the slide up as the months it shows', (lng, want) => {
        const line = monthsSummaryCopy({ cells: cells([1, 2, 10]) }, 2026, lng);
        expect(line.key).toBe('recap.months.summary');
        expect(tOf(lng)(line.key, line.params)).toBe(want);
    });

    it('leaves a month it cannot name out of the summary', () => {
        expect(monthsSummaryCopy({ cells: cells([1, 14]) }, 2026, 'en').params).toEqual({ count: 1, months: 'January' });
    });
});

describe('you copy', () => {
    const youOf = (name: Parameters<typeof recapCase>[0], patch: Partial<YouData> = {}): YouData =>
        ({ ...slideOf(recapCase(name), 'you'), ...patch }) as YouData;
    const t = tOf('zh-TW');

    it('the call: one form (nickname, pronoun), two side by side, two with the arrow; its drawn length', () => {
        expect(youCall(youOf('full_final'), 'ゆき')).toEqual({ key: 'recap.you.call.one', forms: ['%%%'], length: 4, fallback: null });
        expect(youCall(youOf('pronoun_notes'), 'ゆき')).toMatchObject({ key: 'recap.you.call.one', forms: ['きみ'], length: 4 });
        expect(youCall(youOf('two_forms'), 'ゆき')).toMatchObject({ key: 'recap.you.call.two', forms: ['きみ', 'あなた'], length: 9 });
        expect(youCall(youOf('shift_resubscribed'), 'ゆき')).toMatchObject({ key: 'recap.you.call.shift', forms: ['きみ', 'あなた'], length: 10 });
        // The placeholder is measured as drawn: the mask (5) when the nickname is blank.
        expect(youCall(youOf('full_final'), '')?.length).toBe(7);
        expect(youCall(youOf('two_forms', { forms: ['きみ'] }), 'ゆき')).toMatchObject({ key: 'recap.you.call.one', fallback: 'bad_forms' });
        expect(youCall(youOf('full_final', { forms: [] }), 'ゆき')).toBeNull();
    });

    it.each([
        [4, 72], [5.97, 72], [6, 60], [7.16, 60], [7.2, 46], [9.34, 46], [9.4, 42], [10.2, 42], [10.3, 38], [11.3, 38], [11.4, 38], [30, 38],
    ])('the call at bigLen %f is set at %i', (length, size) => {
        expect(youCallSize(length)).toBe(size);
    });

    it('the call wraps only past its floor (wider than 430 px at 38)', () => {
        expect(youCallWraps(11.3)).toBe(false);
        expect(youCallWraps(11.4)).toBe(true);
    });

    it('the title of a nickname member: by the form, with the form\'s own count', () => {
        const nick = (form: string) => youTitleCopy(youOf('full_final', { forms: [form], form_counts: [12], nickname_count: 40 }), 2026, t);
        expect(nick('%%%')).toEqual({ key: 'recap.you.titleName', params: { count: 12 }, forms: [], fallback: null });
        expect(nick('％％％')?.key).toBe('recap.you.titleName');
        expect(nick('%%%さん')?.key).toBe('recap.you.titleHonorific');
        expect(nick('%%%様')?.key).toBe('recap.you.titleHonorific');
        expect(nick('%%%ちゃん')?.key).toBe('recap.you.titleNickname');
        expect(nick('ねぇ%%%')?.key).toBe('recap.you.titleNickname');
    });

    it('a nickname form served without its count takes the plain title, reported (never nickname_count)', () => {
        const bare = youOf('full_final', { forms: ['%%%'], form_counts: [], nickname_count: 40 });
        expect(youTitleCopy(bare, 2026, t)).toEqual({ key: 'recap.you.titlePlain', forms: [], fallback: 'no_count' });
    });

    it('the title of a shift: both forms and the month the second took over', () => {
        expect(youTitleCopy(youOf('shift_resubscribed'), 2026, t)).toEqual({
            key: 'recap.you.titleShift', params: { month: '6 月' }, forms: ['きみ', 'あなた'], fallback: null,
        });
        expect(youTitleCopy(youOf('shift_resubscribed', { shift_month: 1 }), 2026, t)?.key).toBe('recap.you.titleShift');
        expect(youTitleCopy(youOf('shift_resubscribed', { shift_month: 12 }), 2026, t)?.key).toBe('recap.you.titleShift');
        expect(youTitleCopy(youOf('shift_resubscribed'), 2026, tOf('en'))?.params).toEqual({ month: 'June' });
        expect(youTitleCopy(youOf('shift_resubscribed'), 2026, tOf('ja'))?.params).toEqual({ month: '6月' });
    });

    it.each([0, 13, 6.5, Number.NaN])('a shift month of %s is not named: the two-form title, reported', (month) => {
        const odd = youTitleCopy(youOf('shift_resubscribed', { shift_month: month }), 2026, t);
        expect(odd).toEqual({ key: 'recap.you.titleTwoRare', forms: ['きみ', 'あなた'], fallback: 'bad_month' });
        expect(youTitleCopy(youOf('shift_resubscribed', { shift_month: 0, nickname_count: 0 }), 2026, t)?.key).toBe('recap.you.titleTwoNone');
    });

    it('the title of two forms and of a pronoun: "none" when nickname_count is 0, else the plain "also"', () => {
        expect(youTitleCopy(youOf('two_forms'), 2026, t)).toEqual({ key: 'recap.you.titleTwoRare', forms: ['きみ', 'あなた'], fallback: null });
        expect(youTitleCopy(youOf('two_forms', { nickname_count: 0 }), 2026, t)?.key).toBe('recap.you.titleTwoNone');
        expect(youTitleCopy(youOf('pronoun_notes'), 2026, t)).toEqual({ key: 'recap.you.titlePronounRare', forms: ['きみ'], fallback: null });
        expect(youTitleCopy(youOf('pronoun_notes', { nickname_count: 0 }), 2026, t)?.key).toBe('recap.you.titlePronounNone');
        // A two-form mode served one form reads as that one form.
        expect(youTitleCopy(youOf('two_forms', { forms: ['きみ'] }), 2026, t)?.key).toBe('recap.you.titlePronounRare');
        expect(youTitleCopy(youOf('full_final', { forms: [] }), 2026, t)).toBeNull();
    });

    it('the line under the title: asks when served, else by mode', () => {
        expect(youSubCopy(youOf('shift_resubscribed'))).toEqual({ key: 'recap.you.asks', params: { count: 12 } });
        expect(youSubCopy(youOf('full_final'))).toEqual({ key: 'recap.you.subNickname' });
        expect(youSubCopy(youOf('two_forms'))).toEqual({ key: 'recap.you.subSentences', params: { count: 20 } });
        expect(youSubCopy(youOf('pronoun_notes'))).toEqual({ key: 'recap.you.subSentences', params: { count: 8 } });
    });

    it('the name-only line exactly when only_name is served', () => {
        expect(youOnlyNameCopy(youOf('shift_resubscribed'))).toEqual({ key: 'recap.you.onlyName', params: { count: 2 } });
        expect(youOnlyNameCopy(youOf('two_forms'))).toEqual({ key: 'recap.you.onlyName', params: { count: 3 } });
        expect(youOnlyNameCopy(youOf('full_final'))).toBeNull();
    });

    it('the pills: two or more named topics in served order; an unknown key is left out and flagged', () => {
        expect(youAskPills(youOf('shift_resubscribed'))).toEqual({ pills: [{ key: 'eat', n: 4 }, { key: 'sleep', n: 3 }], unknown: false });
        expect(youAskPills(youOf('full_final'))).toEqual({ pills: [], unknown: false });
        expect(youAskPills(youOf('full_final', { asks: { n: 10, topics: [{ key: 'eat', n: 4 }] } }))).toEqual({ pills: [], unknown: false });
        const odd = youOf('full_final', { asks: { n: 10, topics: [{ key: 'eat', n: 4 }, { key: 'new' as never, n: 3 }] } });
        expect(youAskPills(odd)).toEqual({ pills: [], unknown: true });
    });

    it('the bubbles: served order; the name-only example by its date while fewer than six', () => {
        const five = slideOf(recapCase('full_final'), 'you').bubbles.slice(0, 5);
        const only = (date: string | null, text: string | null = '%%%ー！') => youOf('full_final', { bubbles: five, only_name: { n: 3, text, date, message_id: null, member_path: null } });
        expect(youBubbles(only('2026-05-01')).items.map((b) => b.kind)).toEqual(['form', 'form', 'only', 'form', 'form', 'form']);
        expect(youBubbles(only('2026-01-01')).items[0]).toEqual({ text: '%%%ー！', date: '2026-01-01', kind: 'only' });
        expect(youBubbles(only('2026-12-31')).items[5].kind).toBe('only');
        expect(youBubbles(only(null, null)).items).toHaveLength(5);
        // A date that does not parse: the example goes last, reported.
        expect(youBubbles(only('soon'))).toMatchObject({ fallback: 'bad_date' });
        expect(youBubbles(only('soon')).items[5].kind).toBe('only');
        // Six served: no room for the example.
        expect(youBubbles(youOf('shift_resubscribed')).items.map((b) => b.kind)).not.toContain('only');
        expect(youBubbles(youOf('shift_resubscribed')).fallback).toBeNull();
    });

    it('the bubbles\' step: 22 while the column holds them, else 18, else one line each', () => {
        const lines = (n: number, width: number) => Array.from({ length: n }, () => 'あ'.repeat(width));
        const every3rd = [false, false, true, false, false, true];
        // 24 wide: room for the indent at 22 (25.5 × 22 = 561 ≤ 572).
        expect(youBubbleFit(lines(6, 24), 'ゆき')).toEqual({ size: 22, lines: 2, indent: every3rd, tight: false });
        // 26 wide (the served most): one line at 22 only without the indent, so none is indented.
        expect(youBubbleFit(lines(6, 26), 'ゆき')).toEqual({ size: 22, lines: 2, indent: [false, false, false, false, false, false], tight: false });
        // 40 wide: two lines, as wide as the column; an indent would push it out, so it is not indented.
        expect(youBubbleFit(lines(4, 40), 'ゆき')).toEqual({ size: 22, lines: 2, indent: [false, false, false, false], tight: false });
        // The boundary: 24 wide fits one indented line at 22 (25.5 × 22 = 561 ≤ 572), 25 does not (583).
        expect(youBubbleFit([...lines(2, 10), 'あ'.repeat(24)], 'ゆき').indent).toEqual([false, false, true]);
        expect(youBubbleFit([...lines(2, 10), 'あ'.repeat(25)], 'ゆき').indent).toEqual([false, false, false]);
        expect(youBubbleFit(lines(6, 30), 'ゆき')).toMatchObject({ size: 18, lines: 2, tight: false });
        expect(youBubbleFit(lines(6, 40), 'ゆき')).toMatchObject({ size: 18, lines: 1, tight: true });
        // Measured as drawn: a long nickname widens a line.
        expect(youBubbleFit(Array.from({ length: 6 }, () => '%%%' + 'あ'.repeat(20)), 'Alexandria Rose').size).toBe(18);
    });
});

describe('reminders copy', () => {
    const card = (topic: string): RemindersData['cards'][number] => ({ topic: topic as never, n: 3, text: 'あ', date: '2026-03-13', message_id: 1, member_path: 'svc/messages/1 room' });

    it('draws the named topics in served order, at most four, reporting what it leaves out', () => {
        expect(reminderCards({ cards: ['umbrella', 'water', 'warm'].map(card) })).toEqual({ cards: ['umbrella', 'water', 'warm'].map(card), fallbacks: [] });
        expect(reminderCards({ cards: ['umbrella', 'snow', 'warm'].map(card) })).toEqual({ cards: ['umbrella', 'warm'].map(card), fallbacks: ['unknown_topic'] });
        expect(reminderCards({ cards: ['umbrella', 'water', 'warm', 'monday', 'easy'].map(card) }))
            .toEqual({ cards: ['umbrella', 'water', 'warm', 'monday'].map(card), fallbacks: ['bad_cards'] });
    });

    it('keeps a repeated topic only the first time, reported', () => {
        const first = { ...card('water'), n: 9 };
        expect(reminderCards({ cards: [card('umbrella'), first, card('warm'), card('water')] }))
            .toEqual({ cards: [card('umbrella'), first, card('warm')], fallbacks: ['dup_topic'] });
    });

    it.each([
        ['あ'.repeat(17), 25], ['あ'.repeat(18), 22], ['あ'.repeat(30), 22], ['あ'.repeat(31), 18],
    ])('sizes her line %s by its drawn length → %i', (text, size) => {
        expect(reminderLineSize(text, 'ゆき')).toBe(size);
        expect(reminderLineSize(text, 'ゆき', false)).toBe(size);
    });

    it.each([
        ['あ'.repeat(34), 25], ['あ'.repeat(35), 22], ['あ'.repeat(60), 22], ['あ'.repeat(61), 18],
    ])('in a card spanning both columns (twice as wide) sizes %s → %i', (text, size) => {
        expect(reminderLineSize(text, 'ゆき', true)).toBe(size);
    });

    it('measures the nickname as drawn', () => {
        const text = '%%%' + 'あ'.repeat(15);
        expect(reminderLineSize(text, 'ゆき')).toBe(25);
        expect(reminderLineSize(text, '')).toBe(22);
    });
});

describe('for_you selectors', () => {
    const served = () => slideOf(recapCase('full_final'), 'for_you');

    it('draws the served gifts in the served order', () => {
        const data = served();
        expect(forYouItems(data)).toEqual({ items: data.items, fallback: null });
    });

    it('caps more than three at three and says so', () => {
        const data = served();
        const items = [...data.items, ...data.items];
        const out = forYouItems({ ...data, items } as ForYouData);
        expect(MAX_FOR_YOU_PRINTS).toBe(3);
        expect(out.items).toEqual(items.slice(0, 3));
        expect(out.fallback).toBe('bad_items');
    });
});

describe('stars selectors', () => {
    const served = () => slideOf(recapCase('shift_resubscribed'), 'stars');
    const stars = (patch: Partial<StarsData>): StarsData => ({ ...served(), ...patch });

    it('names the kinds present, in the order picture, video, voice, text', () => {
        expect(STAR_KINDS).toEqual(['picture', 'video', 'voice', 'text']);
        // Served as {picture, text, voice}: drawn picture, voice, text.
        expect(starKinds(served())).toEqual({ kinds: [{ type: 'picture', n: 2 }, { type: 'voice', n: 1 }, { type: 'text', n: 3 }], unknown: false, missing: false });
        expect(starKinds(stars({ by_type: { text: 4, video: 1, voice: 2, picture: 9 } })).kinds.map((k) => k.type))
            .toEqual(['picture', 'video', 'voice', 'text']);
    });

    it('leaves out a kind served as zero, and an unknown kind (flagged only when counted)', () => {
        expect(starKinds(stars({ by_type: { picture: 5, video: 0 } }))).toEqual({ kinds: [{ type: 'picture', n: 5 }], unknown: false, missing: false });
        const odd = { picture: 5, sticker: 2 } as unknown as StarsData['by_type'];
        expect(starKinds(stars({ by_type: odd }))).toEqual({ kinds: [{ type: 'picture', n: 5 }], unknown: true, missing: false });
        const oddZero = { picture: 5, sticker: 0 } as unknown as StarsData['by_type'];
        expect(starKinds(stars({ by_type: oddZero })).unknown).toBe(false);
    });

    it('draws no kinds for a missing by_type, without throwing', () => {
        for (const by_type of [null, undefined] as unknown as StarsData['by_type'][]) {
            expect(starKinds(stars({ by_type }))).toEqual({ kinds: [], unknown: false, missing: true });
            expect(starsFallbacks(stars({ by_type }))).toEqual(['no_kinds']);
        }
    });

    it('notices a total at odds with the kinds or the tiles', () => {
        // Served: picture 2 + text 3 + voice 1 = 6, five tiles.
        expect(starsTotalMismatch(served())).toBe(false);
        expect(starsTotalMismatch(stars({ total: 7 }))).toBe(true);
        expect(starsTotalMismatch(stars({ total: 4, by_type: { picture: 4 } }))).toBe(true);
        expect(starsFallbacks(served())).toEqual([]);
        expect(starsFallbacks(stars({ total: 7 }))).toEqual(['kinds_mismatch']);
        const odd = { picture: 2, text: 3, voice: 1, sticker: 2 } as unknown as StarsData['by_type'];
        expect(starsFallbacks(stars({ by_type: odd, total: 8 }))).toEqual(['unknown_type']);
    });

    it('says each kind with its count as a parameter', () => {
        expect(starKindCopy({ type: 'voice', n: 3 })).toEqual({ key: 'recap.stars.kind.voice', params: { count: 3 } });
        expect(tOf('zh-TW')('recap.stars.kind.picture', { count: 1240 })).toBe('照片 1,240');
        expect(tOf('en')('recap.stars.kind.picture', { count: 1 })).toBe('1 photo');
        expect(tOf('en')('recap.stars.kind.text', { count: 4 })).toBe('4 text messages');
    });

    it('titles the slide with the served total', () => {
        expect(starsTitleCopy(served())).toEqual({ key: 'recap.stars.title', params: { count: 6 } });
        expect(tOf('zh-TW')('recap.stars.title', { count: 1240 })).toBe('這一年，你留下了\n1,240 個瞬間。');
    });

    it('lays the tiles out as served: the photos, then her texts', () => {
        const data = served();
        const { tiles, fallback } = starTiles(data);
        expect(fallback).toBeNull();
        expect(tiles.map((t) => t.kind)).toEqual(['photo', 'photo', 'text', 'text', 'text']);
        expect(tiles[0]).toEqual({ kind: 'photo', photo: data.photos[0] });
        expect(tiles[2]).toEqual({ kind: 'text', text: data.texts[0].text, date: data.texts[0].date });
    });

    it('caps the tiles at six and says so', () => {
        const data = served();
        const out = starTiles({ ...data, photos: [...data.photos, ...data.photos, ...data.photos] });
        expect(MAX_STAR_TILES).toBe(6);
        expect(out.tiles.map((t) => t.kind)).toEqual(['photo', 'photo', 'photo', 'photo', 'photo', 'photo']);
        expect(out.fallback).toBe('bad_tiles');
    });

    it.each([
        ['5', 170], ['999', 170], ['1,000', 132], ['9,999', 132], ['10,000', 84], ['999,999', 84],
        ['1,000,000', 72], ['9,999,999', 72], ['10,000,000', 60],
    ] as const)('sizes a total of %s at %i, the largest step that keeps it and its ★ in the column', (shown, size) => {
        expect(starsTotalSize(shown)).toBe(size);
        expect(starsTotalWidth(shown, size)).toBeLessThanOrEqual(STARS_TOTAL_COLUMN);
        // The step above it would not fit (170 is the top).
        const above = { 132: 170, 84: 132, 72: 84, 60: 72 } as Record<number, number>;
        if (above[size]) expect(starsTotalWidth(shown, above[size])).toBeGreaterThan(STARS_TOTAL_COLUMN);
    });

    it('measures a total as grouped: digits wider than separators, plus the ★ and its gap', () => {
        expect(starsTotalWidth('1,240', 100)).toBeCloseTo(100 * (4 * 0.55 + 0.3) + 76);
    });
});

describe('starTextStep', () => {
    it('holds a step\'s columns, one short for emoji and kinsoku', () => {
        expect([22, 18, 16, 15].map(starTextColumns)).toEqual([7, 9, 11, 11]);
    });

    it('clamps each step at the lines the row tile\'s text room holds, ending inside it', () => {
        expect([22, 18, 16, 15].map(starTextClamp)).toEqual([6, 7, 8, 9]);
        for (const size of [22, 18, 16, 15]) {
            expect(starTextClamp(size) * size * 1.625).toBeLessThanOrEqual(STAR_TEXT_ROOM);
            expect((starTextClamp(size) + 1) * size * 1.625).toBeGreaterThan(STAR_TEXT_ROOM);
        }
    });

    it.each([
        ['7 ems: whole at 22', 'あ'.repeat(7), 22],
        ['8 ems: too wide for 22, whole at 18', 'あ'.repeat(8), 18],
        ['9 ems: whole at 18', 'あ'.repeat(9), 18],
        ['10 ems: whole at 16', 'あ'.repeat(10), 16],
        ['the short line of 11 ems (emoji 1): whole at 16, never cut at 22', 'あしたもがんばろうね☀️', 16],
        ['12 ems: 15, where it may wrap', 'あ'.repeat(12), 15],
        ['short served lines stay large', 'ただいま\nおなかすいた', 22],
        ['one served line too wide sets the size', 'あ\n' + 'い'.repeat(9), 18],
        ['more served lines than 22 holds (6)', Array(7).fill('あ').join('\n'), 18],
        ['more served lines than any step holds', Array(10).fill('あ').join('\n'), 15],
    ] as const)('%s', (_label, text, size) => {
        expect(starTextStep(text, 'ゆき')).toEqual({ size, clamp: starTextClamp(size) });
    });

    it('measures the nickname as drawn: the line with it must sit whole too', () => {
        // ゆき (2) + 5 = 7 → 22; the mask (5 ems) makes it 10 → 16.
        expect(starTextStep('%%%' + 'あ'.repeat(5), 'ゆき').size).toBe(22);
        expect(starTextStep('%%%' + 'あ'.repeat(5), '').size).toBe(16);
        // A long Latin name (8.25 ems) and a comma: 9.25 → 16.
        expect(starTextStep('%%%、', 'Alexandria Rose').size).toBe(16);
    });
});

describe('voice copy', () => {
    const voice = (): VoiceData => slideOf(recapCase('full_final'), 'voice');
    const pickOf = (patch: Partial<VoiceData['pick']>): VoiceData['pick'] => ({ ...voice().pick, ...patch });

    it('the title carries the served count; the night line is drawn only for a count above zero', () => {
        expect(voiceTitleCopy(voice())).toEqual({ key: 'recap.voice.title', params: { count: 6 } });
        // The backend counts 22:00–03:59 (recap_slides_year.py): the line says exactly that span.
        expect(VOICE_NIGHT_FROM).toBe(10);
        expect(VOICE_NIGHT_TO).toBe(4);
        expect(voiceNightCopy({ ...voice(), night_count: 4 })).toEqual({ key: 'recap.voice.night', params: { count: 4, from: 10, to: 4 } });
        // Every call at night: said directly, still only what the two counts say.
        expect(voiceNightCopy({ ...voice(), count: 6, night_count: 6 })).toEqual({ key: 'recap.voice.nightAll', params: { from: 10, to: 4 } });
        expect(voiceNightCopy({ ...voice(), night_count: null })).toBeNull();
        // Never "0 of them": a served 0 (outside the contract) draws no line.
        expect(voiceNightCopy({ ...voice(), night_count: 0 })).toBeNull();
        expect(voiceNightCopy({ ...voice(), night_count: 2.5 })).toBeNull();
    });

    it('formats a duration in plain numbers: seconds alone under a minute, minutes and seconds, hours when an hour or more', () => {
        const zh = tOf('zh-TW');
        const en = tOf('en');
        const ja = tOf('ja');
        expect(voiceDuration(45, zh)).toBe('45 秒');
        expect(voiceDuration(5, zh)).toBe('5 秒');
        expect(voiceDuration(65, zh)).toBe('1 分 5 秒');
        expect(voiceDuration(120, zh)).toBe('2 分');
        expect(voiceDuration(3600, zh)).toBe('1 小時');
        expect(voiceDuration(3725, zh)).toBe('1 小時 2 分 5 秒');
        expect(voiceDuration(7325, tOf('yue'))).toBe('2 個鐘 2 分 5 秒');
        expect(voiceDuration(7325, tOf('zh-CN'))).toBe('2 小时 2 分 5 秒');
        expect(voiceDuration(3605, zh)).toBe('1 小時 5 秒');
        expect(voiceDuration(65, ja)).toBe('1分5秒');
        expect(voiceDuration(3725, ja)).toBe('1時間2分5秒');
        expect(voiceDuration(1, en)).toBe('1 second');
        expect(voiceDuration(45, en)).toBe('45 seconds');
        expect(voiceDuration(61, en)).toBe('1 minute 1 second');
        expect(voiceDuration(65, en)).toBe('1 minute 5 seconds');
        expect(voiceDuration(7325, en)).toBe('2 hours 2 minutes 5 seconds');
        expect(voiceDuration(65, en, 'short')).toBe('1 min 5 sec');
        expect(voiceDuration(3725, en, 'short')).toBe('1 hr 2 min 5 sec');
        expect(voiceDuration(65, zh, 'short')).toBe('1 分 5 秒');
        expect(voiceDuration(7325, ja, 'short')).toBe('2時間2分5秒');
        // Whole seconds as served; a fraction is dropped, never rounded up.
        expect(voiceDuration(59.9, zh)).toBe('59 秒');
        expect(voiceDuration(0, en)).toBe('0 seconds');
    });

    it('the longest line names its date and duration', () => {
        expect(voiceLongestCopy(voice(), tOf('zh-TW'))).toEqual({ key: 'recap.voice.longest', params: { date: '3 月 20 日', duration: '1 分 5 秒' } });
    });

    it('the status line uses the served time when it is a clock, and the duration when it is above zero', () => {
        const zh = tOf('zh-TW');
        expect(voiceStatusCopy(pickOf({}), zh)).toEqual({ key: 'recap.voice.status', params: { date: '3 月 20 日', time: '23:30', duration: '1 分 5 秒' } });
        expect(voiceStatusCopy(pickOf({ time: '07:05' }), zh).params?.time).toBe('7:05');
        expect(voiceStatusCopy(pickOf({ time: null as unknown as string }), zh)).toEqual({ key: 'recap.voice.statusNoTime', params: { date: '3 月 20 日', duration: '1 分 5 秒' } });
        expect(voiceStatusCopy(pickOf({ time: '' }), zh).key).toBe('recap.voice.statusNoTime');
        expect(voiceStatusCopy(pickOf({ seconds: 0 }), zh)).toEqual({ key: 'recap.voice.statusNoDuration', params: { date: '3 月 20 日', time: '23:30' } });
        expect(voiceStatusCopy(pickOf({ seconds: 0, time: '' }), zh)).toEqual({ key: 'recap.voice.statusDateOnly', params: { date: '3 月 20 日' } });
        expect(voiceStatusCopy(pickOf({}), tOf('en')).params?.duration).toBe('1 min 5 sec');
    });

    it('the hint follows the call: the pick\'s reason while ringing, then what the call is doing', () => {
        expect(voiceHintCopy('star', 'ringing').key).toBe('recap.voice.hintStar');
        expect(voiceHintCopy('longest', 'ringing').key).toBe('recap.voice.hintLongest');
        expect(voiceHintCopy('other' as 'star', 'ringing').key).toBe('recap.voice.hintPlain');
        expect(voiceHintCopy('star', 'playing').key).toBe('recap.voice.hintPlaying');
        expect(voiceHintCopy('star', 'paused').key).toBe('recap.voice.hintPaused');
        expect(voiceHintCopy('star', 'ended').key).toBe('recap.voice.hintEnded');
        expect(voiceHintCopy('star', 'declined').key).toBe('recap.voice.hintEnded');
        expect(voiceHintCopy('longest', 'failed').key).toBe('recap.voice.hintUnavailable');
        expect(voiceHintCopy('longest', 'unavailable').key).toBe('recap.voice.hintUnavailable');
    });

    it('the media URL is the served one, or none when it is empty', () => {
        expect(voiceMediaUrl(pickOf({}))).toMatch(/^\/api\/content\/media\//);
        expect(voiceMediaUrl(pickOf({ media_url: '' }))).toBeNull();
        expect(voiceMediaUrl(pickOf({ media_url: null as unknown as string }))).toBeNull();
    });

    it('names what it could not draw as served, by code', () => {
        expect(voiceFallbacks(voice())).toEqual([]);
        expect(voiceFallbacks({ ...voice(), pick: pickOf({ media_url: '' }) })).toEqual(['no_media']);
        expect(voiceFallbacks({ ...voice(), night_count: 0 })).toEqual(['bad_night']);
        expect(voiceFallbacks({ ...voice(), night_count: 9 })).toEqual(['night_mismatch']);
        expect(voiceFallbacks({ ...voice(), pick: pickOf({ time: '' }) })).toEqual(['no_time']);
        expect(voiceFallbacks({ ...voice(), pick: pickOf({ seconds: 0 }) })).toEqual(['no_seconds']);
        expect(voiceFallbacks({ ...voice(), pick: pickOf({ why: 'other' as 'star' }) })).toEqual(['bad_why']);
        // No year holds more minutes than it has: drawn at the last step, with a breadcrumb.
        expect(VOICE_YEAR_MINUTES).toBe(527_040);
        expect(voiceFallbacks({ ...voice(), minutes: 527_040 })).toEqual([]);
        expect(voiceFallbacks({ ...voice(), minutes: 527_041 })).toEqual(['bad_minutes']);
    });
});

describe('voiceMinutesSize', () => {
    // The unit beside the numeral is the UI language's: 分鐘 (2 ems), 分 (1), minutes (7 Latin letters).
    // The ladder covers a year's minutes (527,040) in every unit; 84 is the last step.
    it('keeps only the steps a year can need', () => {
        expect(VOICE_MINUTES_SIZES).toEqual([170, 132, 84]);
    });

    it.each([
        ['分鐘', '9,999', 170], ['分鐘', '10,000', 132], ['分鐘', '99,999', 132], ['分鐘', '100,000', 84],
        ['分鐘', '527,040', 84],
        ['分', '9,999', 170], ['分', '10,000', 132], ['分', '527,040', 132],
        ['minutes', '999', 170], ['minutes', '1,000', 132], ['minutes', '9,999', 132], ['minutes', '10,000', 84],
        ['minutes', '527,040', 84],
    ] as const)('%s %s → %i', (unit, shown, size) => {
        expect(voiceMinutesSize(shown, unit)).toBe(size);
        expect(voiceMinutesWidth(shown, unit, size)).toBeLessThanOrEqual(VOICE_MINUTES_COLUMN);
        const above = { 132: 170, 84: 132 } as Record<number, number>;
        if (above[size]) expect(voiceMinutesWidth(shown, unit, above[size])).toBeGreaterThan(VOICE_MINUTES_COLUMN);
    });

    it('anything larger than a year still draws, at the last step', () => {
        expect(voiceMinutesSize('99,999,999', 'minutes')).toBe(84);
    });

    it('measures the numeral as grouped, plus the gap and the unit at 30', () => {
        expect(voiceMinutesWidth('1,240', '分鐘', 100)).toBeCloseTo(100 * (4 * 0.55 + 0.3) + 14 + 2 * 30);
    });
});

describe('letter copy', () => {
    type Letter = Extract<LetterData, { mode: 'letter' }>;
    type Notes = Extract<LetterData, { mode: 'notes' }>;
    const letter = (): Letter => slideOf(recapCase('full_final'), 'letter') as Letter;
    const notes = (): Notes => slideOf(recapCase('notes_mode'), 'letter') as Notes;

    it('plays a letter for 14 s and notes for 8 s', () => {
        expect(LETTER_MS).toBe(14000);
        expect(NOTES_MS).toBe(8000);
        expect(letterDurationMs(letter())).toBe(14000);
        expect(letterDurationMs(notes())).toBe(8000);
    });

    it.each([
        ['zh-TW', '9月15日', [false, true, false, true]],
        ['ja', '9月15日', [false, true, false, true]],
        ['zh-CN', '9月15日', [false, true, false, true]],
        ['yue', '9月15日', [false, true, false, true]],
        ['en', 'Sep 15', [false]],
    ] as const)('names the letter\'s day in %s with its units small', (lng, joined, smalls) => {
        const parts = letterDate('2026-09-15', tOf(lng))!;
        expect(parts.map((p) => p.text).join('')).toBe(joined);
        expect(parts.map((p) => p.small)).toEqual(smalls);
    });

    it('draws no day for a date that does not parse', () => {
        expect(letterDate('2026-9-15', tOf('zh-TW'))).toBeNull();
        expect(letterDate('', tOf('en'))).toBeNull();
    });

    it('states the served character count, or a plain title for a count that cannot be shown', () => {
        expect(letterTitleCopy(letter())).toEqual({ key: 'recap.letter.title', params: { count: 164 }, fallback: null });
        expect(letterTitleCopy({ ...letter(), chars: 0 })).toEqual({ key: 'recap.letter.titlePlain', fallback: 'bad_chars' });
        expect(letterTitleCopy({ ...letter(), chars: 12.5 })).toEqual({ key: 'recap.letter.titlePlain', fallback: 'bad_chars' });
    });

    it.each([
        ['zh-TW', '2026 ・ 10 月'], ['zh-CN', '2026 ・ 10 月'], ['yue', '2026 ・ 10 月'], ['ja', '2026年10月'], ['en', 'October 2026'],
    ] as const)('captions the polaroid with the photo\'s own month in %s', (lng, caption) => {
        expect(letterPhotoMonth('2026-10-14', tOf(lng))).toBe(caption);
    });

    it('leaves the polaroid uncaptioned for a photo date that does not parse', () => {
        expect(letterPhotoMonth('soon', tOf('zh-TW'))).toBeNull();
    });

    it('draws the served notes, at most three, and names what it could not draw as served', () => {
        const byDate = <T extends { date: string }>(list: T[]) => [...list].sort((a, b) => a.date.localeCompare(b.date));
        expect(letterNotes(notes())).toEqual({ notes: byDate(notes().notes), fallback: null });
        const four = [...notes().notes, ...notes().notes];
        expect(MAX_NOTES).toBe(3);
        expect(letterNotes({ ...notes(), notes: four })).toEqual({ notes: byDate(four.slice(0, 3)), fallback: 'bad_notes' });
        expect(letterNotes({ ...notes(), notes: notes().notes.slice(0, 1) })).toEqual({ notes: notes().notes.slice(0, 1), fallback: 'few_notes' });
        expect(letterNotes({ ...notes(), notes: [] })).toEqual({ notes: [], fallback: 'few_notes' });
    });

    it('draws the notes in date order, earliest first (served in score order; nothing ranks them)', () => {
        const n = (text: string, date: string) => ({ text, date, message_id: 1, member_path: 'svc/messages/1 room' });
        const served = [n('c', '2026-11-02'), n('a', '2026-03-08'), n('b', '2026-06-21')];
        expect(letterNotes({ mode: 'notes', notes: served }).notes.map((x) => x.text)).toEqual(['a', 'b', 'c']);
        // Stable: same-day notes keep their served order.
        const tie = [n('x', '2026-05-01'), n('y', '2026-05-01'), n('w', '2026-01-01')];
        expect(letterNotes({ mode: 'notes', notes: tie }).notes.map((x) => x.text)).toEqual(['w', 'x', 'y']);
        // The cap keeps the first three served, then orders them.
        expect(letterNotes({ mode: 'notes', notes: [...served, n('d', '2026-01-01')] }).notes.map((x) => x.text)).toEqual(['a', 'b', 'c']);
        // The served array is not changed.
        expect(served.map((x) => x.text)).toEqual(['c', 'a', 'b']);
    });
});
