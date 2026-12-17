/**
 * Formatters the recap slides share (pure; the slides call `t`).
 *
 * Years are always a `{{year}}` parameter (the payload's year), never part of the copy. The
 * payload's dates are JST calendar dates (`YYYY-MM-DD`), shown as they are, never shifted.
 */
import type { TFunction } from 'i18next';
import { replaceNickname } from '../../messages/utils/nickname';
import type { FirstWordsData, RecapPeriod, RecapPhase } from './api';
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
