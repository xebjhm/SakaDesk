/**
 * Formatters and text-fit steps the recap slides share. Pure: a formatter that needs a string
 * takes the slide's `t`; the others return an i18n key and its parameters for the slide to pass
 * to `t`.
 *
 * Years are always a `{{year}}` parameter (the payload's year), never part of the copy. The
 * payload's dates are JST calendar dates (`YYYY-MM-DD`), shown as they are, never shifted.
 */
import type { TFunction } from 'i18next';
import { isNicknamePlaceholder } from '../../messages/utils/nickname';
import type {
    FirstWordsData, ForYouData, HerDayData, LetterData, MonthsData, RecapAskTopic, RecapCareTopic, RecapMessageType, RecapPeriod, RecapPhase,
    RecapPhoto, RemindersData, SentenceData, StarsData, VoiceData, YearMapData, YearMapPin, YouData,
} from './api';
import { dlen } from './slides/kit/text';
import { SENTENCE_PITCH } from './slides/kit/stage';

/** An i18n key and its parameters, for the slide to pass to `t`. */
export interface CopyLine {
    key: string;
    params?: Record<string, string | number>;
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
 * read as the span's length. A span that cannot be counted (a malformed date) takes the plain
 * form, and `fallback` names it (`bad_period`) for the slide's breadcrumb.
 */
export function coverPeriodCopy(period: RecapPeriod, t: TFunction): CopyLine & { fallback: 'bad_period' | null } {
    const span = daysInclusive(period.start, period.end);
    const gap = period.days_subscribed < span;
    return {
        key: gap ? 'recap.cover.periodSubscribed' : 'recap.cover.period',
        params: { start: monthDay(period.start, t), end: monthDay(period.end, t), count: period.days_subscribed },
        fallback: Number.isNaN(span) ? 'bad_period' : null,
    };
}

/**
 * The cover's closing line: "until" when `period.ended`; "keeps growing" while the recap is still
 * partial; nothing on a final recap whose period ran to its end. `period.ended` is the backend's
 * shared decision (`reach.period_ended`): in the year that contains today it means the fan no longer
 * receives her messages (the server reports the subscription ended, or she graduated), whatever
 * her silence. For a past year in which she never wrote again after `period.end`: ended when the
 * fan no longer receives her messages; open when the server explicitly states the subscription
 * active now and no later subscription start is known; otherwise, and whenever she wrote again,
 * more than 21 days of silence before Dec 31. `reach.period_ended` is the one full description.
 */
export function coverTailCopy(period: RecapPeriod, phase: RecapPhase, year: number, t: TFunction): CopyLine | null {
    if (period.ended) return { key: 'recap.cover.tailEnded', params: { end: monthDay(period.end, t) } };
    if (phase === 'partial') return { key: 'recap.cover.tailOngoing', params: { yearEnd: monthDay(`${year}-12-31`, t) } };
    return null;
}

/**
 * The cover's hint: about how many minutes the show runs. `showMs` is the slides' time on screen
 * as the player will play them (`showDurationMs` over the registry), rounded up to whole
 * minutes, at least one.
 */
export function coverHintCopy(showMs: number): CopyLine {
    return { key: 'recap.cover.hint', params: { count: Math.max(1, Math.ceil(showMs / 60_000)) } };
}

/** A month of the recap's year as a film-strip caption (zh-TW `2月`, en `Feb`; `recap.cover.filmMonth`). */
export function filmMonth(month: number, year: number, t: TFunction): string {
    return t('recap.cover.filmMonth', {
        month, date: new Date(Date.UTC(year, month - 1, 1)),
        formatParams: { date: { month: 'short', timeZone: 'UTC' } },
    });
}

/**
 * The first-words date numeral (zh-TW `1 月 2 日`, en `Jan 2`: short, it is set at 84 px;
 * `recap.firstWords.date`). A date that does not parse is drawn as served, and `fallback` names
 * it (`bad_date`) for the slide's breadcrumb.
 */
export function firstWordsDate(date: string, t: TFunction): { text: string; fallback: 'bad_date' | null } {
    const m = DAY.exec(date);
    if (!m) return { text: date, fallback: 'bad_date' };
    const month = Number(m[2]);
    const day = Number(m[3]);
    const text = t('recap.firstWords.date', {
        month, day, date: new Date(Date.UTC(Number(m[1]), month - 1, day)),
        formatParams: { date: { month: 'short', day: 'numeric', timeZone: 'UTC' } },
    });
    return { text, fallback: null };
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
const RANGE_MIN_MINUTES = 90;

/** The her_day title: the peak hour, named for its part of the day; none without a peak (`herDayDrawable`). */
export function herDayTitleCopy(data: { peak_hour: number | null }, t: TFunction): CopyLine | null {
    return data.peak_hour === null ? null : { key: 'recap.herDay.title', params: { hour: hourLabel(data.peak_hour, t) } };
}

/**
 * Her usual hours: "from … to …" when her median first and last messages are at least 90 minutes
 * apart, else "around" the first; nothing without a first median. The medians may pass 24 h
 * (a message before 5:00 belongs to the day before); the clock wraps them.
 */
export function herDayTimeCopy(data: Pick<HerDayData, 'first_median_min' | 'last_median_min'>): CopyLine | null {
    const first = data.first_median_min;
    const last = data.last_median_min;
    if (first === null) return null;
    if (last !== null && last - first >= RANGE_MIN_MINUTES) {
        return { key: 'recap.herDay.range', params: { first: clockOfMinutes(first), last: clockOfMinutes(last) } };
    }
    return { key: 'recap.herDay.around', params: { first: clockOfMinutes(first) } };
}

/** One greeting sentence by which of her morning and night counts are served (each is null below its threshold). */
export function herDayGreetCopy(data: Pick<HerDayData, 'ohayo_days' | 'oyasumi_days'>): CopyLine | null {
    const morning = data.ohayo_days;
    const night = data.oyasumi_days;
    const { ohayo, oyasumi } = HER_GREETINGS;
    if (morning !== null && night !== null) return { key: 'recap.herDay.greetBoth', params: { morning, night, ohayo, oyasumi } };
    if (morning !== null) return { key: 'recap.herDay.greetMorningOnly', params: { count: morning, ohayo } };
    if (night !== null) return { key: 'recap.herDay.greetNightOnly', params: { count: night, oyasumi } };
    return null;
}

/** The evenings she said また明日, when that count is served. */
export function herDayMataCopy(data: Pick<HerDayData, 'mata_ashita_days'>): CopyLine | null {
    const count = data.mata_ashita_days;
    return count === null ? null : { key: 'recap.herDay.mataAshita', params: { count, phrase: HER_GREETINGS.mataAshita } };
}

/**
 * The line that stands in for her phrase cards: only when no phrase is served and neither the
 * greeting line nor the また明日 line is drawn (the rule knows no sentence of hers came back often
 * enough, not that she has no greeting, so it never sits under a greeting count).
 */
export function herDayNoPhraseCopy(
    data: Pick<HerDayData, 'ohayo_days' | 'oyasumi_days' | 'mata_ashita_days'> & { phrases: readonly unknown[] },
): CopyLine | null {
    if (data.phrases.length > 0 || herDayGreetCopy(data) !== null || herDayMataCopy(data) !== null) return null;
    return { key: 'recap.herDay.noPhrase' };
}

const isHour = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 23;

/**
 * her_day's served data made drawable, with a reason code for each field that was not:
 * `bad_hours` (not 24 counts that are whole numbers of at least 0: each bad entry draws as 0, a
 * missing one too), `bad_peak_hour` (not a whole hour 0–23: the busiest of the drawable hours
 * stands in, or no title when she wrote in none, `peak_hour` null), `bad_phrase_hour` (a card
 * whose hour is not 0–23 keeps its words and count, without the hour stamp and the marked bar,
 * `hour` null), `bad_median` (a median that is not a finite number is left out). Apart from the
 * peak hour computed from the drawable hours, nothing is repaired into a value the backend did
 * not mean: a dropped field draws nothing.
 */
export function herDayDrawable(data: HerDayData): {
    data: Omit<HerDayData, 'peak_hour' | 'phrases'> & {
        peak_hour: number | null; phrases: Array<{ text: string; count: number; hour: number | null }>;
    };
    fallbacks: string[];
} {
    const fallbacks: string[] = [];
    const served = Array.isArray(data.hours) ? data.hours : [];
    const hours = Array.from({ length: 24 }, (_, h) => {
        const n = served[h];
        return typeof n === 'number' && Number.isInteger(n) && n >= 0 ? n : 0;
    });
    if (served.length !== 24 || hours.some((n, h) => n !== served[h])) fallbacks.push('bad_hours');
    let peak: number | null = data.peak_hour;
    if (!isHour(peak)) {
        fallbacks.push('bad_peak_hour');
        const top = Math.max(...hours);
        peak = top > 0 ? hours.indexOf(top) : null;
    }
    const phrases = (Array.isArray(data.phrases) ? data.phrases : []).map((p) => ({ ...p, hour: isHour(p.hour) ? p.hour : null }));
    if (phrases.some((p) => p.hour === null)) fallbacks.push('bad_phrase_hour');
    const median = (n: number | null) => (n === null || Number.isFinite(n) ? n : null);
    const first = median(data.first_median_min);
    const last = median(data.last_median_min);
    if (first !== data.first_median_min || last !== data.last_median_min) fallbacks.push('bad_median');
    return { data: { ...data, hours, peak_hour: peak, phrases, first_median_min: first, last_median_min: last }, fallbacks };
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

/**
 * One phrase of a card's label. A number is a detail, not the headline: the busiest day's count
 * and the latest message's time ride along as `detail`, which the card draws on its date line
 * (a copy line to translate, or the already-formatted clock time, drawn as is).
 */
export interface PinLabel extends CopyLine {
    detail?: CopyLine | string;
}

/** What a pin marks, as the card's label. */
export function pinLabelCopy(pin: YearMapPin): PinLabel {
    switch (pin.kind) {
        case 'top_day': return { key: 'recap.yearMap.pin.topDay', detail: { key: 'recap.yearMap.pin.topDayCount', params: { count: pin.n } } };
        case 'birthday': return { key: 'recap.yearMap.pin.birthday' };
        case 'letter': return { key: 'recap.yearMap.pin.letter', params: { count: pin.chars } };
        case 'latest': return { key: 'recap.yearMap.pin.latest', detail: clockOfTime(pin.time) };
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
    labels: PinLabel[];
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

// ---------------------------------------------------------------------------------------------
// you (Ref §B.5)

/** The big call's ladder steps, largest first; the last is its floor. */
const YOU_CALL_SIZES = [72, 60, 46, 42, 38] as const;
export type YouCallSize = (typeof YOU_CALL_SIZES)[number];
/** The width the big call is fitted to, in design px (Ref §B.5: `430 / bigLen`). */
const CALL_FIT_WIDTH = 430;
/** What the call adds around her forms, in ems: the brackets of one form, of two, of two with the arrow. */
const CALL_EXTRA = { one: 2, two: 4, shift: 5 } as const;

/** The big call: which string, and her forms in it (placeholder kept), in served order. */
export interface YouCall {
    key: 'recap.you.call.one' | 'recap.you.call.two' | 'recap.you.call.shift';
    forms: string[];
    /** The call's drawn length in ems (`bigLen`): her forms as drawn plus the brackets and arrow. */
    length: number;
    /** A code when the served forms do not fit the mode (it then draws the first form alone). */
    fallback: string | null;
}

/**
 * The big call by `mode`: one form for nickname and pronoun, two for `two`, two with the arrow
 * for `shift`. A mode that needs two forms but is served fewer draws the first alone and says so.
 */
export function youCall(data: YouData, nickname: string): YouCall | null {
    const [a, b] = data.forms;
    if (a === undefined) return null;
    const pair = data.mode === 'two' || data.mode === 'shift';
    const measure = (forms: string[]) => forms.reduce((sum, f) => sum + dlen(f, nickname), 0);
    if (pair && b !== undefined) {
        const two = data.mode === 'two';
        return {
            key: two ? 'recap.you.call.two' : 'recap.you.call.shift',
            forms: [a, b],
            length: measure([a, b]) + (two ? CALL_EXTRA.two : CALL_EXTRA.shift),
            fallback: null,
        };
    }
    return { key: 'recap.you.call.one', forms: [a], length: measure([a]) + CALL_EXTRA.one, fallback: pair ? 'bad_forms' : null };
}

/** The big call's step: the largest of 72 / 60 / 46 / 42 / 38 not above `floor(430 / bigLen)`, else 38. */
export function youCallSize(length: number): YouCallSize {
    const fit = Math.floor(CALL_FIT_WIDTH / Math.max(length, 1));
    return YOU_CALL_SIZES.find((s) => s <= fit) ?? YOU_CALL_SIZES[YOU_CALL_SIZES.length - 1];
}

/**
 * Whether the call is past its floor (wider than 430 px even at 38): then it may wrap, between
 * the forms or after the nickname, never inside the nickname.
 */
export function youCallWraps(length: number): boolean {
    return Math.floor(CALL_FIT_WIDTH / Math.max(length, 1)) < YOU_CALL_SIZES[YOU_CALL_SIZES.length - 1];
}

/** A form she writes with an honorific suffix (さん / 様 / さま). */
const HONORIFIC = /(さん|様|さま)$/;

/** The title and her forms inside it (`<f1>` / `<f2>` in the string), placeholder kept. */
export interface YouTitle extends CopyLine {
    forms: string[];
    /** A code when a served field could not be stated (the title then takes its plain variant). */
    fallback: 'no_count' | 'bad_month' | null;
}

/**
 * The you title by mode. Nickname: the form's own count (`form_counts[0]`, times she wrote it),
 * worded by the form: an honorific suffix, the bare name, or any other form of the name.
 * Shift: her early form, then the month (`shift_month`) from which the later one took over.
 * Two and pronoun: whether she used the nickname at all this period (`nickname_count`); the
 * title says only that, never how often relative to her other forms.
 * Plain variants: a nickname form served without its count says only that she called the fan
 * this (`no_count`); a shift whose month is not 1 – 12 takes the two-form title (`bad_month`).
 */
export function youTitleCopy(data: YouData, year: number, t: TFunction): YouTitle | null {
    const [a, b] = data.forms;
    if (a === undefined) return null;
    if (data.mode === 'nickname') {
        const count = data.form_counts[0];
        if (typeof count !== 'number' || !Number.isFinite(count)) return { key: 'recap.you.titlePlain', forms: [], fallback: 'no_count' };
        if (isNicknamePlaceholder(a)) return { key: 'recap.you.titleName', params: { count }, forms: [], fallback: null };
        const key = HONORIFIC.test(a) ? 'recap.you.titleHonorific' : 'recap.you.titleNickname';
        return { key, params: { count }, forms: [], fallback: null };
    }
    let fallback: YouTitle['fallback'] = null;
    if (data.mode === 'shift' && b !== undefined) {
        if (isMonth(data.shift_month)) {
            const month = t('recap.you.shiftMonth', {
                month: data.shift_month, date: new Date(Date.UTC(year, data.shift_month - 1, 1)),
                formatParams: { date: { month: 'long', timeZone: 'UTC' } },
            });
            return { key: 'recap.you.titleShift', params: { month }, forms: [a, b], fallback: null };
        }
        fallback = 'bad_month';
    }
    const none = data.nickname_count === 0;
    if ((data.mode === 'two' || data.mode === 'shift') && b !== undefined) {
        return { key: none ? 'recap.you.titleTwoNone' : 'recap.you.titleTwoRare', forms: [a, b], fallback };
    }
    return { key: none ? 'recap.you.titlePronounNone' : 'recap.you.titlePronounRare', forms: [a], fallback };
}

/**
 * The line under the title: how many times she asked about the fan when `asks` is served;
 * otherwise, for a nickname member, a pointer to her lines beside it, and for the others her
 * sentences to the fan (`you_sentences`). Never relates either count to the form counts.
 */
export function youSubCopy(data: YouData): CopyLine {
    if (data.asks) return { key: 'recap.you.asks', params: { count: data.asks.n } };
    if (data.mode === 'nickname') return { key: 'recap.you.subNickname' };
    return { key: 'recap.you.subSentences', params: { count: data.you_sentences } };
}

/** Her messages that were only the fan's name, when that count is served. */
export function youOnlyNameCopy(data: YouData): CopyLine | null {
    return data.only_name ? { key: 'recap.you.onlyName', params: { count: data.only_name.n } } : null;
}

/** The ask topics this app can name (Ref §D.3), in spec order. */
export const ASK_TOPICS: readonly RecapAskTopic[] = ['eat', 'day', 'doing', 'sleep', 'watch', 'like'];
/** Pills are drawn only from this many topics (one topic is no breakdown). */
const MIN_PILLS = 2;

/** The topic pills: the named topics in served order, only when at least two can be drawn. */
export function youAskPills(data: YouData): { pills: { key: RecapAskTopic; n: number }[]; unknown: boolean } {
    const topics = data.asks?.topics ?? [];
    const known = topics.filter((topic) => (ASK_TOPICS as readonly string[]).includes(topic.key));
    return { pills: known.length >= MIN_PILLS ? known : [], unknown: known.length < topics.length };
}

/** At most this many bubbles beside the title (spec §7.5). */
const YOU_MAX_BUBBLES = 6;

/** One bubble as drawn: a served bubble, or the name-only example (`only`, the dashed one). */
export interface YouBubbleItem {
    text: string;
    date: string;
    kind: 'form' | 'ask' | 'note' | 'only';
}

/**
 * The bubbles in served (date) order, with the name-only example merged in by its date when it
 * has a text and there is room for it (fewer than six served). An example whose date does not
 * parse goes last and is reported.
 */
export function youBubbles(data: YouData): { items: YouBubbleItem[]; fallback: string | null } {
    const items: YouBubbleItem[] = data.bubbles.slice(0, YOU_MAX_BUBBLES).map(({ text, date, kind }) => ({ text, date, kind }));
    let fallback: string | null = data.bubbles.length > YOU_MAX_BUBBLES ? 'bad_bubbles' : null;
    const only = data.only_name;
    if (only?.text && items.length < YOU_MAX_BUBBLES) {
        const date = only.date ?? '';
        const dated = DAY.test(date);
        if (!dated) fallback = 'bad_date';
        const at = dated ? items.findIndex((b) => b.date > date) : -1;
        items.splice(at === -1 ? items.length : at, 0, { text: only.text, date, kind: 'only' });
    }
    return { items, fallback };
}

/** Her bubble's text steps: 22, and 18 when the column cannot hold them at 22. */
export type YouBubbleSize = 22 | 18;

/** The bubble column's height (top 86, bottom 60) and the gap between bubbles, in design px. */
const BUBBLE_COLUMN_H = 654;
const BUBBLE_GAP = 20;
/**
 * A bubble's text width: the column (660 px: left 570, right 50) less 20 px padding and 2 px
 * border each side. An indented bubble (every third, Ref §B.5) has 44 px less. Its height without
 * the text: 14 + 16 px padding, 4 px border, the 12 px stamp line (1.7) and the 2 px under it.
 */
const BUBBLE_TEXT_W = 616;
const BUBBLE_INDENT = 44;
const BUBBLE_CHROME_H = 57;
/** Her line's leading in a bubble (`leading-normal`). */
const BUBBLE_LEADING = 1.5;
/**
 * Ems added to a line's drawn length when it is measured against a bubble: an emoji is drawn a
 * little wider than the 1 em `dlen` counts (about 1.2 em), so a line that only just fits would wrap.
 */
const BUBBLE_SLACK = 1.5;

/** Every third bubble may be indented (Ref §B.5). */
const indentSlot = (index: number) => index % 3 === 2;

/** How the bubbles are set: the text step, the most lines each bubble shows, which are indented. */
export interface YouBubbleFit {
    size: YouBubbleSize;
    lines: 1 | 2;
    /**
     * Per bubble: indented 44 px. Every third, and only when it stays one line with the indent:
     * a bubble that wraps is as wide as the column, so an indent would push it out of the column.
     */
    indent: boolean[];
    /** True only in the last resort (one line each): six lines from the backend's 40-column retry need it. */
    tight: boolean;
}

/**
 * Sets the bubbles so the column holds them: 22 when they fit at two lines at most, else 18,
 * else 18 with one line each (clamped). Lines are estimated from each text's drawn length (`dlen`).
 * The indent is decoration: only a bubble that stays on one line with it is indented.
 */
export function youBubbleFit(texts: readonly string[], nickname: string): YouBubbleFit {
    const layout = (size: number, maxLines: number) => {
        const lineCount = (width: number, w: number) => Math.min(maxLines, Math.max(1, Math.ceil(width / w)));
        let height = Math.max(0, texts.length - 1) * BUBBLE_GAP;
        const indent = texts.map((text, i) => {
            const width = (dlen(text, nickname) + BUBBLE_SLACK) * size;
            const full = lineCount(width, BUBBLE_TEXT_W);
            const indented = indentSlot(i) && full === 1 && lineCount(width, BUBBLE_TEXT_W - BUBBLE_INDENT) === 1;
            height += BUBBLE_CHROME_H + full * size * BUBBLE_LEADING;
            return indented;
        });
        return { height, indent };
    };
    for (const [size, lines] of [[22, 2], [18, 2]] as const) {
        const { height, indent } = layout(size, lines);
        if (height <= BUBBLE_COLUMN_H) return { size, lines, indent, tight: false };
    }
    return { size: 18, lines: 1, indent: layout(18, 1).indent, tight: true };
}

// ---------------------------------------------------------------------------------------------
// reminders (Ref §B.6)

/** The reminder topics this app can name (Ref §D.3). */
export const CARE_TOPICS: readonly RecapCareTopic[] = ['umbrella', 'water', 'warm', 'monday', 'easy', 'sleep', 'health', 'side'];
/** The most cards the payload carries (spec §7.6: the top four topics). */
const MAX_REMINDER_CARDS = 4;

/**
 * The cards to draw, in served order: unnamed topics left out, a repeated topic kept only the
 * first time, at most four; each omission is reported.
 */
export function reminderCards(data: RemindersData): { cards: RemindersData['cards']; fallbacks: string[] } {
    const named = data.cards.filter((card) => (CARE_TOPICS as readonly string[]).includes(card.topic));
    const known = named.filter((card, i) => named.findIndex((other) => other.topic === card.topic) === i);
    const fallbacks: string[] = [];
    if (named.length < data.cards.length) fallbacks.push('unknown_topic');
    if (known.length < named.length) fallbacks.push('dup_topic');
    if (known.length > MAX_REMINDER_CARDS) fallbacks.push('bad_cards');
    return { cards: known.slice(0, MAX_REMINDER_CARDS), fallbacks };
}

export type ReminderLineSize = 25 | 22 | 18;

/**
 * A reminder card's line by her drawn length and what the card can hold: in a one-column card
 * ≤ 17 → 25, ≤ 30 → 22, else 18 (Ref §B.6's 19, on the ladder); a card spanning both columns is
 * twice as wide, so its thresholds are doubled (≤ 34 → 25, ≤ 60 → 22).
 */
export function reminderLineSize(text: string, nickname: string, wide = false): ReminderLineSize {
    const n = dlen(text, nickname);
    const span = wide ? 2 : 1;
    if (n <= 17 * span) return 25;
    if (n <= 30 * span) return 22;
    return 18;
}

/** At most three gifts are drawn (the backend serves two or three, one per month). */
export const MAX_FOR_YOU_PRINTS = 3;

/** The gifts in served order; more than three are capped (`bad_items`). */
export function forYouItems(data: ForYouData): { items: ForYouData['items']; fallback: string | null } {
    const over = data.items.length > MAX_FOR_YOU_PRINTS;
    return { items: data.items.slice(0, MAX_FOR_YOU_PRINTS), fallback: over ? 'bad_items' : null };
}

/** The ★ kinds in the order the slide names them (Ref §B.10). */
export const STAR_KINDS: readonly RecapMessageType[] = ['picture', 'video', 'voice', 'text'];

export interface StarKind {
    type: RecapMessageType;
    n: number;
}

/**
 * The kinds the reader starred, in {@link STAR_KINDS} order: a kind absent or served as 0 is left
 * out; a kind this app cannot name (a newer backend) served above 0 is left out and flagged
 * (`unknown`); a `by_type` that is missing or not an object draws no kinds (`missing`).
 */
export function starKinds(data: StarsData): { kinds: StarKind[]; unknown: boolean; missing: boolean } {
    const served = data.by_type as Record<string, unknown> | null | undefined;
    if (!served || typeof served !== 'object') return { kinds: [], unknown: false, missing: true };
    const counted = (n: unknown): n is number => typeof n === 'number' && n > 0;
    const kinds = STAR_KINDS.flatMap((type) => {
        const n = served[type];
        return counted(n) ? [{ type, n }] : [];
    });
    const unknown = Object.entries(served).some(([key, n]) => !(STAR_KINDS as readonly string[]).includes(key) && counted(n));
    return { kinds, unknown, missing: false };
}

/**
 * Whether the served total disagrees with what else is served: the kinds do not add up to it, or
 * it is smaller than the tiles served. The slide still draws what is served; it only says so.
 */
export function starsTotalMismatch(data: StarsData): boolean {
    const served = data.by_type as Record<string, unknown> | null | undefined;
    const tiles = (data.photos?.length ?? 0) + (data.texts?.length ?? 0);
    if (data.total < tiles) return true;
    if (!served || typeof served !== 'object') return false;
    const sum = Object.values(served).reduce<number>((a, n) => a + (typeof n === 'number' ? n : 0), 0);
    return sum !== data.total;
}

/** The slide's data_fallback reasons, in a fixed order: what it could not draw as served. */
export function starsFallbacks(data: StarsData): string[] {
    const { unknown, missing } = starKinds(data);
    return [
        missing ? 'no_kinds' : null,
        unknown ? 'unknown_type' : null,
        starsTotalMismatch(data) ? 'kinds_mismatch' : null,
        starTiles(data).fallback,
    ].filter((r): r is string => r !== null);
}

/** One kind with its count (`recap.stars.kind.*`; English pluralises the word). */
export function starKindCopy(kind: StarKind): CopyLine {
    return { key: `recap.stars.kind.${kind.type}`, params: { count: kind.n } };
}

/** The title: how many moments the reader kept (the served total, every ★ of the period). */
export function starsTitleCopy(data: StarsData): CopyLine {
    return { key: 'recap.stars.title', params: { count: data.total } };
}

/** At most six tiles (Ref §B.10). */
export const MAX_STAR_TILES = 6;

export type StarTile = { kind: 'photo'; photo: RecapPhoto } | { kind: 'text'; text: string; date: string };

/** The tiles as served: the ★ photos, then her ★ texts; more than six are capped (`bad_tiles`). */
export function starTiles(data: StarsData): { tiles: StarTile[]; fallback: string | null } {
    const all: StarTile[] = [
        ...data.photos.map((photo): StarTile => ({ kind: 'photo', photo })),
        ...data.texts.map(({ text, date }): StarTile => ({ kind: 'text', text, date })),
    ];
    return { tiles: all.slice(0, MAX_STAR_TILES), fallback: all.length > MAX_STAR_TILES ? 'bad_tiles' : null };
}

/** The total's steps on the ladder, largest first (60 is the floor). */
const STARS_TOTAL_SIZES = [170, 132, 84, 72, 60] as const;
export type StarsTotalSize = (typeof STARS_TOTAL_SIZES)[number];
/** The left column the numeral and its ★ share (Ref §B.10 `.l`). */
export const STARS_TOTAL_COLUMN = 420;
/** The ★ after the numeral (64 px) and the gap before it (12 px). */
const STARS_TOTAL_MARK = 64 + 12;
/**
 * Widths in ems of the serif light numeral, a little over the drawn glyphs (a digit is about .5 em,
 * a group separator about .25 em), so a total at a boundary keeps a margin from the tiles.
 */
const TOTAL_DIGIT_EM = 0.55;
const TOTAL_SEPARATOR_EM = 0.3;

/** How wide the total `shown` (already grouped for the UI language) and its ★ are at `size`. */
export function starsTotalWidth(shown: string, size: number): number {
    const ems = Array.from(shown).reduce((w, ch) => w + (/\d/.test(ch) ? TOTAL_DIGIT_EM : TOTAL_SEPARATOR_EM), 0);
    return size * ems + STARS_TOTAL_MARK;
}

/**
 * The total's numeral: the largest step at which the grouped total and its ★ stay inside the
 * 420 px column (170 to "999", 132 to "9,999", 84 to "999,999", 72 to "9,999,999"), else 60.
 */
export function starsTotalSize(shown: string): StarsTotalSize {
    return STARS_TOTAL_SIZES.find((size) => starsTotalWidth(shown, size) <= STARS_TOTAL_COLUMN) ?? 60;
}

/** Her ★ line's steps on the stage ladder, largest first; 15 is the floor. */
const STAR_TEXT_SIZES = [22, 18, 16, 15] as const;
export type StarTextSize = (typeof STAR_TEXT_SIZES)[number];
/** The text tile's column: 224 px less its 16 px sides. */
const STAR_TEXT_COLUMN = 224 - 2 * 16;
/** The text's height room in the shorter (row) tile: 280 px less its 32 px top and 16 px bottom. */
export const STAR_TEXT_ROOM = 280 - 32 - 16;
/** The tile's line height (`leading-relaxed`). */
const STAR_TEXT_LEADING = 1.625;

/** Columns (ems, as `dlen` counts) a line of the tile holds at `size`, one short for emoji and kinsoku. */
export function starTextColumns(size: number): number {
    return Math.floor(STAR_TEXT_COLUMN / size) - 1;
}

/** Lines the tile's text room holds at `size`: the clamp, so any overflow ends in an ellipsis inside it. */
export function starTextClamp(size: number): number {
    return Math.floor(STAR_TEXT_ROOM / (size * STAR_TEXT_LEADING));
}

/**
 * Her ★ line's size and clamp: the largest step at which every served line (measured after the
 * nickname) sits whole on one line and the lines fit the tile; else 15. So a larger size never cuts
 * a phrase: with phrase breaking, a phrase wider than the line would be cut anywhere.
 */
export function starTextStep(text: string, nickname: string): { size: StarTextSize; clamp: number } {
    const lines = text.split('\n');
    const size = STAR_TEXT_SIZES.find((step) => step === 15
        || (lines.length <= starTextClamp(step) && lines.every((line) => dlen(line, nickname) <= starTextColumns(step)))) ?? 15;
    return { size, clamp: starTextClamp(size) };
}

// ---------------------------------------------------------------------------------------------
// voice (Ref §B.8)

/**
 * The night the backend counts (`recap_slides_year.slide_voice`: 22:00–03:59 JST), so the night
 * line names exactly that span. Change both together.
 */
export const VOICE_NIGHT_FROM = 10;
export const VOICE_NIGHT_TO = 4;

/** What the call is doing: rings until answered, then plays, is paused by the reader, or is over. */
export type VoiceCallState = 'ringing' | 'playing' | 'paused' | 'ended' | 'declined' | 'failed' | 'unavailable';

/** "Over the year, she called you {count} times" (her voice messages: this app calls them her calls). */
export function voiceTitleCopy(data: VoiceData): CopyLine {
    return { key: 'recap.voice.title', params: { count: data.count } };
}

const isPositiveInt = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n > 0;

/**
 * How many came late at night: only for a served count above zero (null below the backend's three).
 * When it equals the calls, every one of them did, and the line says so (`nightAll`).
 */
export function voiceNightCopy(data: VoiceData): CopyLine | null {
    if (!isPositiveInt(data.night_count)) return null;
    const span = { from: VOICE_NIGHT_FROM, to: VOICE_NIGHT_TO };
    if (data.night_count === data.count) return { key: 'recap.voice.nightAll', params: span };
    return { key: 'recap.voice.night', params: { count: data.night_count, ...span } };
}

/**
 * Whole seconds as the UI language says a length of time: seconds alone under a minute, then
 * minutes and seconds, then hours, minutes and seconds; a unit that is zero is left out (`2 分`,
 * `1 小時 5 秒`). Numbers are plain in every language (`1 分 5 秒`, never a timer's `05`). `long`
 * is the sentence form (English "1 minute 5 seconds"); `short` the status line's ("1 min 5 sec").
 */
export function voiceDuration(seconds: number, t: TFunction, form: 'long' | 'short' = 'long'): string {
    const whole = Math.max(0, Math.floor(seconds));
    const h = Math.floor(whole / 3600);
    const m = Math.floor((whole % 3600) / 60);
    const s = whole % 60;
    const base = form === 'long' ? 'recap.voice.duration' : 'recap.voice.durationShort';
    const parts: string[] = [];
    if (h > 0) parts.push(t(`${base}.hours`, { count: h }));
    if (m > 0) parts.push(t(`${base}.minutes`, { count: m }));
    if (s > 0 || parts.length === 0) parts.push(t(`${base}.seconds`, { count: s }));
    return parts.reduce((a, b) => t('recap.voice.duration.join', { a, b }));
}

/** "The longest call: {date}, {duration}." */
export function voiceLongestCopy(data: VoiceData, t: TFunction): CopyLine {
    return {
        key: 'recap.voice.longest',
        params: { date: monthDay(data.longest.date, t), duration: voiceDuration(data.longest.seconds, t) },
    };
}

const CLOCK = /^\d{2}:\d{2}$/;
const hasClock = (time: unknown): time is string => typeof time === 'string' && CLOCK.test(time);

/** The call card's status: its date, its time when served as a clock, its length when above zero. */
export function voiceStatusCopy(pick: VoiceData['pick'], t: TFunction): CopyLine {
    const date = monthDay(pick.date, t);
    const time = hasClock(pick.time) ? clockOfTime(pick.time) : null;
    const duration = isPositiveInt(pick.seconds) ? voiceDuration(pick.seconds, t, 'short') : null;
    if (time !== null && duration !== null) return { key: 'recap.voice.status', params: { date, time, duration } };
    if (duration !== null) return { key: 'recap.voice.statusNoTime', params: { date, duration } };
    if (time !== null) return { key: 'recap.voice.statusNoDuration', params: { date, time } };
    return { key: 'recap.voice.statusDateOnly', params: { date } };
}

/**
 * The line under the buttons: while ringing, which call answering plays (the reader's ★ or the
 * longest); then what the call is doing. Names the action, never a colour.
 */
export function voiceHintCopy(why: VoiceData['pick']['why'], state: VoiceCallState): CopyLine {
    switch (state) {
        case 'ringing':
            return { key: why === 'star' ? 'recap.voice.hintStar' : why === 'longest' ? 'recap.voice.hintLongest' : 'recap.voice.hintPlain' };
        case 'playing':
            return { key: 'recap.voice.hintPlaying' };
        case 'paused':
            return { key: 'recap.voice.hintPaused' };
        case 'ended':
        case 'declined':
            return { key: 'recap.voice.hintEnded' };
        default:
            return { key: 'recap.voice.hintUnavailable' };
    }
}

/** The call's audio, or null when none is served. */
export function voiceMediaUrl(pick: VoiceData['pick']): string | null {
    return typeof pick.media_url === 'string' && pick.media_url !== '' ? pick.media_url : null;
}

/**
 * What the slide draws differently from the payload, by code: no audio to play (`no_media`), a
 * night count the contract never serves (`bad_night`: 0 or not a whole number) or above the calls
 * (`night_mismatch`, drawn as served), a pick without a clock time (`no_time`) or a length
 * (`no_seconds`), an unknown pick reason (`bad_why`), more minutes than a year holds
 * (`bad_minutes`, drawn at the ladder's last step).
 */
export function voiceFallbacks(data: VoiceData): string[] {
    const out: string[] = [];
    if (voiceMediaUrl(data.pick) === null) out.push('no_media');
    const night = data.night_count;
    if (night !== null && !isPositiveInt(night)) out.push('bad_night');
    else if (night !== null && night > data.count) out.push('night_mismatch');
    if (!hasClock(data.pick.time)) out.push('no_time');
    if (!isPositiveInt(data.pick.seconds)) out.push('no_seconds');
    if (data.pick.why !== 'star' && data.pick.why !== 'longest') out.push('bad_why');
    if (data.minutes > VOICE_YEAR_MINUTES) out.push('bad_minutes');
    return out;
}

/** A leap year's minutes (366 × 24 × 60): the ceiling for any year's calls, none can run longer. */
export const VOICE_YEAR_MINUTES = 366 * 24 * 60;
/**
 * The minutes numeral's steps, largest first: what a value up to a year's minutes needs in the
 * widest unit ("minutes": 84 holds "527,040"); 84 is also the fall-back for anything larger.
 */
export const VOICE_MINUTES_SIZES = [170, 132, 84] as const;
export type VoiceMinutesSize = (typeof VOICE_MINUTES_SIZES)[number];
/** The left column the numeral and its unit share (Ref §B.8 `.l`). */
export const VOICE_MINUTES_COLUMN = 520;
/** The unit's size (Ref §B.8 `small`, 30) and the gap before it (a space at 30 and 4 px). */
const VOICE_UNIT_SIZE = 30;
const VOICE_UNIT_GAP = 14;

/** How wide the grouped minutes `shown` at `size`, the gap and the `unit` at 30 are. */
export function voiceMinutesWidth(shown: string, unit: string, size: number): number {
    const ems = Array.from(shown).reduce((w, ch) => w + (/\d/.test(ch) ? TOTAL_DIGIT_EM : TOTAL_SEPARATOR_EM), 0);
    return size * ems + VOICE_UNIT_GAP + dlen(unit, '') * VOICE_UNIT_SIZE;
}

/**
 * The minutes numeral: the largest step at which the grouped minutes, the gap and the unit (the UI
 * language's word, longest in English) stay inside the 520 px column, else 84. With 分鐘: 170 to
 * "9,999", 132 to "99,999", 84 above; with "minutes": 170 to "999", 132 to "9,999", 84 above
 * (a year's "527,040" fits at 84 with room to spare).
 */
export function voiceMinutesSize(shown: string, unit: string): VoiceMinutesSize {
    return VOICE_MINUTES_SIZES.find((size) => voiceMinutesWidth(shown, unit, size) <= VOICE_MINUTES_COLUMN) ?? 84;
}

// ---------------------------------------------------------------------------------------------
// letter (Ref §B.9)

/** The letter's time on screen (spec §3), and the short notes' (Ref §E.8 as decided). */
export const LETTER_MS = 14000;
export const NOTES_MS = 8000;

/** The registry's duration: 14 s to read a letter, the default 8 s for two or three notes. */
export function letterDurationMs(data: LetterData): number {
    return data.mode === 'letter' ? LETTER_MS : NOTES_MS;
}

/** A piece of a date numeral: a number (or an English date) at full size, or a small unit beside it. */
export interface DatePart {
    text: string;
    small: boolean;
}

const SMALL = /<small>([^<]*)<\/small>/g;

/** An interpolated string cut at its `<small>` tags (the tags hold the copy's own words only). */
function smallParts(text: string): DatePart[] {
    const parts: DatePart[] = [];
    let last = 0;
    for (const m of text.matchAll(SMALL)) {
        const at = m.index ?? 0;
        if (at > last) parts.push({ text: text.slice(last, at), small: false });
        parts.push({ text: m[1], small: true });
        last = at + m[0].length;
    }
    if (last < text.length) parts.push({ text: text.slice(last), small: false });
    return parts;
}

/**
 * The letter's day as its large numeral (`recap.letter.date`): zh / ja / yue the month and day
 * with small 月 / 日, English the short month and the day (`Sep 15`), so it stays inside the
 * 300 px column at 60. Null for a date that does not parse.
 */
export function letterDate(date: string, t: TFunction): DatePart[] | null {
    const m = DAY.exec(date);
    if (!m) return null;
    const month = Number(m[2]);
    const day = Number(m[3]);
    return smallParts(t('recap.letter.date', {
        month, day, date: new Date(Date.UTC(Number(m[1]), month - 1, day)),
        formatParams: { date: { month: 'short', day: 'numeric', timeZone: 'UTC' } },
    }));
}

/**
 * The letter's title: the served `chars` (every character of the whole letter as she typed it,
 * spaces and the nickname not counted). A count that is not a whole number above 0 takes the
 * plain title (`bad_chars`); the frontend never recounts.
 */
export function letterTitleCopy(data: Extract<LetterData, { mode: 'letter' }>): CopyLine & { fallback: string | null } {
    if (!Number.isInteger(data.chars) || data.chars <= 0) return { key: 'recap.letter.titlePlain', fallback: 'bad_chars' };
    return { key: 'recap.letter.title', params: { count: data.chars }, fallback: null };
}

/**
 * The polaroid's caption: the photo's own year and month (`recap.letter.polaroid`; the photo may
 * come from another month than the letter), English naming the month. Null for a date that does
 * not parse.
 */
export function letterPhotoMonth(date: string, t: TFunction): string | null {
    const m = DAY.exec(date);
    if (!m) return null;
    const year = Number(m[1]);
    const month = Number(m[2]);
    return t('recap.letter.polaroid', {
        year, month, date: new Date(Date.UTC(year, month - 1, 1)),
        formatParams: { date: { year: 'numeric', month: 'long', timeZone: 'UTC' } },
    });
}

/** The backend serves two or three notes (`recap_slides_fan.NOTES` / `MIN_NOTES`). */
export const MAX_NOTES = 3;
const MIN_NOTES = 2;

/** The notes in date order (earliest first), at most three of those served; more are capped (`bad_notes`), fewer than two drawn as served (`few_notes`). */
export function letterNotes(data: Extract<LetterData, { mode: 'notes' }>): { notes: Extract<LetterData, { mode: 'notes' }>['notes']; fallback: string | null } {
    const served = Array.isArray(data.notes) ? data.notes : [];
    const fallback = served.length > MAX_NOTES ? 'bad_notes' : served.length < MIN_NOTES ? 'few_notes' : null;
    // Date order, earliest first: they are served in score order, and nothing on the slide ranks
    // them. Stable, so notes of one day keep their served order.
    const notes = served.slice(0, MAX_NOTES).map((note, i) => ({ note, i }))
        .sort((a, b) => String(a.note.date).localeCompare(String(b.note.date)) || a.i - b.i)
        .map(({ note }) => note);
    return { notes, fallback };
}

// ---------------------------------------------------------------------------------------------
// sentence (Ref §B.11)

/**
 * The day under her name (the sentence slide; the year poster's foot): the message's own JST date as
 * served (`recap_slides_base.line_json`).
 * zh / ja / yue the reference's stamp `2026 . 08 . 25` (year first, so it reads only one way);
 * English the written date (`August 25, 2026`), since a dotted numeric stamp reads as a version
 * there. Null for a date that does not parse.
 */
export function sentenceDate(date: string, t: TFunction): string | null {
    const m = DAY.exec(date);
    if (!m) return null;
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    return t('recap.sentence.date', {
        year, mm: m[2], dd: m[3], date: new Date(Date.UTC(year, month - 1, day)),
        formatParams: { date: { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' } },
    });
}

/**
 * What the slide draws under her name, and what it could not draw as served (codes, for
 * `data_fallback`). Sentence mode: the date (none when it is null; `bad_date` when it does not
 * parse) and the ★ label when its message is starred (`favorited`). Phrase mode: how many times
 * she wrote the phrase (`phrase_count`: her sentences of the year with the phrase's key,
 * `recap_text._read_message` / `_phrases`), plain without a number when it is not a whole number
 * above 0 (`bad_count`); a phrase belongs to no message, so no date and no ★ label.
 */
export function sentenceMeta(data: SentenceData, t: TFunction): {
    date: string | null; count: CopyLine | null; starred: boolean; fallbacks: string[];
} {
    if (data.mode === 'phrase') {
        const n = data.phrase_count;
        const ok = typeof n === 'number' && Number.isInteger(n) && n > 0;
        return {
            date: null,
            count: ok ? { key: 'recap.sentence.times', params: { count: n } } : { key: 'recap.sentence.timesPlain' },
            starred: false,
            fallbacks: ok ? [] : ['bad_count'],
        };
    }
    const served = data.sentence.date;
    const date = typeof served === 'string' ? sentenceDate(served, t) : null;
    return {
        date,
        count: null,
        starred: data.sentence.favorited === true,
        fallbacks: typeof served === 'string' && date === null ? ['bad_date'] : [],
    };
}

/** The vertical sentence's block (Ref §B.11.1): top 84, at most 650 tall, 84 in from the stage's edge on its side. */
const SENTENCE_BLOCK_H = 650;
/** A glyph's advance with `tracking-stage-vertical`, in ems (the column pitch is `SENTENCE_PITCH`, `slides/kit/stage.ts`). */
const SENTENCE_ADVANCE = 1.08;

/**
 * How much room `lines` (from `vsplit`, set at `size`) take: the block's width (one pitch per
 * column) and its longest column, measured as drawn (`dlen` with the nickname). `tall` when the
 * longest column would pass the block's 650 px: `vsplit` floors its size at 25 and never cuts a
 * long run (thirty ー, a row of letters), so a sentence the backend serves (up to 120 characters)
 * can be tall. The block then wraps the column into one more, breaking a run with no break point
 * at its edge (`break-words`), and the slide logs `long_sentence`.
 */
export function sentenceBlock(lines: readonly string[], size: number, nickname: string): { width: number; height: number; tall: boolean } {
    const widest = Math.max(0, ...lines.map((line) => dlen(line, nickname)));
    const height = widest * size * SENTENCE_ADVANCE;
    return { width: lines.length * SENTENCE_PITCH * size, height, tall: height > SENTENCE_BLOCK_H };
}
