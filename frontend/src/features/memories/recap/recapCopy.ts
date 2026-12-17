/**
 * Formatters the recap slides share (pure; the slides call `t`).
 *
 * Years are always a `{{year}}` parameter (the payload's year), never part of the copy. The
 * payload's dates are JST calendar dates (`YYYY-MM-DD`), shown as they are, never shifted.
 */
import type { TFunction } from 'i18next';
import { replaceNickname } from '../../messages/utils/nickname';
import type { FirstWordsData, HerDayData, MonthsData, RecapPeriod, RecapPhase, YearMapData, YearMapPin } from './api';
import { dlen } from './slides/kit/text';

/** An i18n key and its parameters, for the slide to pass to `t`. */
export interface CopyLine {
    key: string;
    params?: Record<string, string | number>;
}

/** Her raw text with the nickname placeholder (`%%%` / `％％％`) replaced. */
export function withNickname(text: string, nickname: string): string {
    return replaceNickname(text, nickname);
}

/** A count grouped in the UI language ("1,240"). */
export function formatCount(n: number, lang: string): string {
    return new Intl.NumberFormat(lang).format(n);
}

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const pad2 = (n: number) => String(n).padStart(2, '0');

/**
 * A served `YYYY-MM-DD` as the UI language's month and day (zh-TW `10 月 14 日`, en
 * `October 14`; `recap.common.monthDay`). A malformed date is returned as it came.
 */
export function monthDay(date: string, t: TFunction): string {
    const m = DAY.exec(date);
    if (!m) return date;
    const month = Number(m[2]);
    const day = Number(m[3]);
    // English names the month: i18next's datetime formatter in UTC, so the JST day is not shifted.
    return t('recap.common.monthDay', {
        month, day, date: new Date(Date.UTC(Number(m[1]), month - 1, day)),
        formatParams: { date: { month: 'long', day: 'numeric', timeZone: 'UTC' } },
    });
}

/** A served `YYYY-MM-DD` as `M/D` (stamps under her words); a malformed date is returned as it came. */
export function monthDaySlash(date: string): string {
    const m = DAY.exec(date);
    return m ? `${Number(m[2])}/${Number(m[3])}` : date;
}

/** Minutes from 0:00 as `H:MM`, wrapped at 24 h (the day medians run past midnight, up to 1739). */
export function clockOfMinutes(min: number): string {
    const whole = Math.floor(min);
    return `${Math.floor(whole / 60) % 24}:${pad2(whole % 60)}`;
}

/** A served JST `HH:MM` as `H:MM`; anything else is returned as it came. */
export function clockOfTime(hhmm: string): string {
    const m = /^(\d{2}):(\d{2})$/.exec(hhmm);
    return m ? `${Number(m[1])}:${m[2]}` : hhmm;
}

/** Seconds as minutes and zero-padded seconds (zh-TW `2 分 05 秒`; `recap.common.duration`). */
export function durationOfSeconds(seconds: number, t: TFunction): string {
    const whole = Math.floor(seconds);
    return t('recap.common.duration', { m: Math.floor(whole / 60), ss: pad2(whole % 60) });
}

/**
 * An hour of the day (0–23) named with its part of the day and its 12-hour number (zh-TW
 * `深夜 12 點`, `早上 5 點`, `下午 1 點`; `recap.common.hour.*`). 0 is midnight, 1–4 late night,
 * 5–11 morning, 12 noon, 13–17 afternoon, 18–23 evening.
 */
export function hourLabel(hour: number, t: TFunction): string {
    const h = ((Math.floor(hour) % 24) + 24) % 24;
    const twelve = h % 12 === 0 ? 12 : h % 12;
    const part = h === 0 ? 'midnight' : h < 5 ? 'lateNight' : h < 12 ? 'morning' : h === 12 ? 'noon' : h < 18 ? 'afternoon' : 'evening';
    return t(`recap.common.hour.${part}`, { h: twelve });
}

// ---------------------------------------------------------------------------------------------
// cover (Ref §B.0) and first_words (Ref §B.1)

/** Days from `start` to `end`, both counted (served `YYYY-MM-DD`); NaN for a malformed date. */
export function daysInclusive(start: string, end: string): number {
    const a = DAY.exec(start);
    const b = DAY.exec(end);
    if (!a || !b) return Number.NaN;
    const utc = (m: RegExpExecArray) => Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return Math.round((utc(b) - utc(a)) / 86_400_000) + 1;
}

/**
 * The cover's period line. The "subscribed" form when the fan was not subscribed on every day
 * from `start` to `end` (the span is longer than `days_subscribed`), so the count is never
 * read as the span's length.
 */
export function coverPeriodCopy(period: RecapPeriod, t: TFunction): CopyLine {
    const gap = period.days_subscribed < daysInclusive(period.start, period.end);
    return {
        key: gap ? 'recap.cover.periodSubscribed' : 'recap.cover.period',
        params: { start: monthDay(period.start, t), end: monthDay(period.end, t), count: period.days_subscribed },
    };
}

/**
 * The cover's closing line: "until" when the subscription ended in the year; "keeps growing"
 * while the recap is still partial; nothing on a final recap whose period ran to its end.
 */
export function coverTailCopy(period: RecapPeriod, phase: RecapPhase, year: number, t: TFunction): CopyLine | null {
    if (period.ended) return { key: 'recap.cover.tailEnded', params: { end: monthDay(period.end, t) } };
    if (phase === 'partial') return { key: 'recap.cover.tailOngoing', params: { yearEnd: monthDay(`${year}-12-31`, t) } };
    return null;
}

/** Seconds a timed slide shows by default (spec §3); the cover's hint estimates the show from it. */
const SLIDE_SECONDS = 8;

/**
 * The cover's hint: about how many minutes the show runs, from the number of slides after the
 * cover at the default duration, rounded up, at least one.
 */
export function coverHintCopy(slideCount: number): CopyLine {
    const timed = Math.max(0, slideCount - 1);
    return { key: 'recap.cover.hint', params: { count: Math.max(1, Math.ceil((timed * SLIDE_SECONDS) / 60)) } };
}

/** A month of the recap's year as a film-strip caption (zh-TW `2月`, en `Feb`; `recap.cover.filmMonth`). */
export function filmMonth(month: number, year: number, t: TFunction): string {
    return t('recap.cover.filmMonth', {
        month, date: new Date(Date.UTC(year, month - 1, 1)),
        formatParams: { date: { month: 'short', timeZone: 'UTC' } },
    });
}

/** The first-words date numeral (zh-TW `1 月 2 日`, en `Jan 2`: short, it is set at 84 px; `recap.firstWords.date`). */
export function firstWordsDate(date: string, t: TFunction): string {
    const m = DAY.exec(date);
    if (!m) return date;
    const month = Number(m[2]);
    const day = Number(m[3]);
    return t('recap.firstWords.date', {
        month, day, date: new Date(Date.UTC(Number(m[1]), month - 1, day)),
        formatParams: { date: { month: 'short', day: 'numeric', timeZone: 'UTC' } },
    });
}

/** The first-words title: the year's first words when they came in the New Year, else the fan's first. */
export function firstWordsTitleCopy(data: FirstWordsData, year: number): CopyLine {
    return data.new_year ? { key: 'recap.firstWords.titleNewYear', params: { year } } : { key: 'recap.firstWords.title' };
}

/** The first-words sub-line: her messages from that one to the period's end. */
export function firstWordsSubCopy(data: FirstWordsData, period: RecapPeriod, t: TFunction): CopyLine {
    return { key: 'recap.firstWords.sub', params: { end: monthDay(period.end, t), count: data.count_from } };
}

/** The first-words bubble's ladder steps, largest first. */
export type BubbleSize = 46 | 38 | 30 | 22;

/**
 * The first-words bubble's type size from her text's drawn length (`dlen`, the nickname in place
 * of the placeholder): ≤ 12 → 46, ≤ 30 → 38, ≤ 56 → 30, else 22.
 */
export function bubbleSize(text: string, nickname: string): BubbleSize {
    const n = dlen(text, nickname);
    if (n <= 12) return 46;
    if (n <= 30) return 38;
    if (n <= 56) return 30;
    return 22;
}

// ---------------------------------------------------------------------------------------------
// her_day (Ref §B.2) and year_map (Ref §B.3)

/**
 * Her greetings the backend counts (`ohayo_days`, `oyasumi_days`, `mata_ashita_days`). They are her
 * words, never translated: a sentence carries one as a parameter inside a `<ja>` tag, which the
 * slide draws with `lang="ja"` in the reading serif.
 */
export const HER_GREETINGS = { ohayo: 'おはよう', oyasumi: 'おやすみ', mataAshita: 'また明日' } as const;

/** Minutes between her median first and last message from which her day is told as a range. */
export const RANGE_MIN_MINUTES = 90;

/** The her_day title: the peak hour, named for its part of the day. */
export function herDayTitleCopy(data: HerDayData, t: TFunction): CopyLine {
    return { key: 'recap.herDay.title', params: { hour: hourLabel(data.peak_hour, t) } };
}

/**
 * Her usual hours: "from … to …" when her median first and last messages are at least 90 minutes
 * apart, else "around" the first; nothing without a first median. The medians may pass 24 h
 * (a message before 5:00 belongs to the day before); the clock wraps them.
 */
export function herDayTimeCopy(data: HerDayData): CopyLine | null {
    const first = data.first_median_min;
    const last = data.last_median_min;
    if (first === null) return null;
    if (last !== null && last - first >= RANGE_MIN_MINUTES) {
        return { key: 'recap.herDay.range', params: { first: clockOfMinutes(first), last: clockOfMinutes(last) } };
    }
    return { key: 'recap.herDay.around', params: { first: clockOfMinutes(first) } };
}

/** One greeting sentence by which of her morning and night counts are served (each is null below its threshold). */
export function herDayGreetCopy(data: HerDayData): CopyLine | null {
    const morning = data.ohayo_days;
    const night = data.oyasumi_days;
    const { ohayo, oyasumi } = HER_GREETINGS;
    if (morning !== null && night !== null) return { key: 'recap.herDay.greetBoth', params: { morning, night, ohayo, oyasumi } };
    if (morning !== null) return { key: 'recap.herDay.greetMorningOnly', params: { count: morning, ohayo } };
    if (night !== null) return { key: 'recap.herDay.greetNightOnly', params: { count: night, oyasumi } };
    return null;
}

/** The evenings she said また明日, when that count is served. */
export function herDayMataCopy(data: HerDayData): CopyLine | null {
    const count = data.mata_ashita_days;
    return count === null ? null : { key: 'recap.herDay.mataAshita', params: { count, phrase: HER_GREETINGS.mataAshita } };
}

/** The line that stands in for her phrase cards when none is served. */
export function herDayNoPhraseCopy(data: HerDayData): CopyLine | null {
    return data.phrases.length === 0 ? { key: 'recap.herDay.noPhrase' } : null;
}

/** The year map's foot: the period's subscribed days, the days with her messages and her messages. */
export function yearMapFootCopy(data: YearMapData, period: RecapPeriod): CopyLine {
    return {
        key: data.off.length > 0 ? 'recap.yearMap.footSubscribed' : 'recap.yearMap.foot',
        params: { days: period.days_subscribed, present: period.days_with_messages, count: period.messages },
    };
}

/** A month row's label (zh-TW `2月`, en `Feb`; `recap.yearMap.month`). */
export function yearMapMonth(month: number, year: number, t: TFunction): string {
    return t('recap.yearMap.month', {
        month, date: new Date(Date.UTC(year, month - 1, 1)),
        formatParams: { date: { month: 'short', timeZone: 'UTC' } },
    });
}

/** The message the `thousandth` pin marks. */
const THOUSANDTH = 1000;

/** What a pin marks, as the card's label. */
export function pinLabelCopy(pin: YearMapPin): CopyLine {
    switch (pin.kind) {
        case 'top_day': return { key: 'recap.yearMap.pin.topDay', params: { count: pin.n } };
        case 'birthday': return { key: 'recap.yearMap.pin.birthday' };
        case 'letter': return { key: 'recap.yearMap.pin.letter', params: { count: pin.chars } };
        case 'latest': return { key: 'recap.yearMap.pin.latest', params: { time: clockOfTime(pin.time) } };
        case 'quiet': return { key: 'recap.yearMap.pin.quiet' };
        case 'thousandth': return { key: 'recap.yearMap.pin.thousandth', params: { n: THOUSANDTH } };
        case 'first': return { key: 'recap.yearMap.pin.first' };
    }
}

/** One pin card: every pin of one date, numbered in served (date) order. */
export interface PinCard {
    date: string;
    /** 1-based; the same number is drawn in the day's cell. */
    number: number;
    labels: CopyLine[];
    /** Her line of that day: the first quote served among the date's pins, placeholder kept. */
    quote: string | null;
    /** A collective quiet day: the card says why instead of quoting her. */
    quiet: boolean;
}

/** The pin cards: pins that share a date merge into one card (labels in order, the first served quote). */
export function yearMapPinCards(pins: readonly YearMapPin[]): PinCard[] {
    const cards: PinCard[] = [];
    for (const pin of pins) {
        let card = cards.find((c) => c.date === pin.date);
        if (!card) {
            card = { date: pin.date, number: cards.length + 1, labels: [], quote: null, quiet: false };
            cards.push(card);
        }
        card.labels.push(pinLabelCopy(pin));
        if (card.quote === null && pin.quote !== null) card.quote = pin.quote;
        if (pin.kind === 'quiet') card.quiet = true;
    }
    return cards;
}

// ---------------------------------------------------------------------------------------------
// months (Ref §B.4)

/** A whole year of months: the chapter is named "twelve months" only then. */
const FULL_YEAR_MONTHS = 12;

/** A month number the slide can name (1–12). */
export function isMonth(month: number): boolean {
    return Number.isInteger(month) && month >= 1 && month <= FULL_YEAR_MONTHS;
}

/** The months slide's chapter line: "twelve months" for a full year, else the number of months shown. */
export function monthsEyebrowCopy(data: MonthsData): CopyLine {
    const count = data.cells.length;
    return count === FULL_YEAR_MONTHS ? { key: 'recap.months.eyebrow' } : { key: 'recap.months.eyebrowCount', params: { count } };
}

/** A month's label in two parts: the numeral and the small word after it; either may be empty. */
export interface MonthLabel {
    numeral: string;
    suffix: string;
}

/** The small word inside a month label (`<small>…</small>`). */
const LABEL_SMALL = /^([^<]*)<small>([^<]*)<\/small>$/;

/**
 * How a month is labelled in the UI language (`recap.months.label`), for every place the months
 * slide names a month (the playing numeral, the grid tile, the strip): zh / ja / yue the numeral
 * with a small `月` (`<small>` in the string), English the short name alone (`Apr`), so no number
 * stands beside a name and reads as a date. A month that is not 1–12 is its bare number.
 */
export function monthLabel(month: number, year: number, t: TFunction): MonthLabel {
    if (!isMonth(month)) return { numeral: String(month), suffix: '' };
    const text = t('recap.months.label', {
        month, date: new Date(Date.UTC(year, month - 1, 1)),
        formatParams: { date: { month: 'short', timeZone: 'UTC' } },
    });
    const m = LABEL_SMALL.exec(text);
    return m ? { numeral: m[1], suffix: m[2] } : { numeral: text, suffix: '' };
}

/** `Intl.ListFormat` (ES2021; the app's TypeScript lib stops at ES2020, its Chromium has it). */
const ListFormat = (Intl as unknown as {
    ListFormat: new (lang: string, options: { type: 'conjunction' }) => { format(items: string[]): string };
}).ListFormat;

/**
 * The slide's one accessible summary: which months it shows, named in full and listed in the UI
 * language (`recap.months.summary`). A month that is not 1–12 cannot be named and is left out.
 */
export function monthsSummaryCopy(data: MonthsData, year: number, lang: string): CopyLine {
    const name = new Intl.DateTimeFormat(lang, { month: 'long', timeZone: 'UTC' });
    const named = data.cells.filter((c) => isMonth(c.month)).map((c) => name.format(new Date(Date.UTC(year, c.month - 1, 1))));
    return {
        key: 'recap.months.summary',
        params: { count: named.length, months: new ListFormat(lang, { type: 'conjunction' }).format(named) },
    };
}
