/**
 * Formatters the recap slides share (pure; the slides call `t`).
 *
 * Years are always a `{{year}}` parameter (the payload's year), never part of the copy. The
 * payload's dates are JST calendar dates (`YYYY-MM-DD`), shown as they are, never shifted.
 */
import type { TFunction } from 'i18next';
import { replaceNickname } from '../../messages/utils/nickname';

/** An i18n key and its parameters, for the slide to pass to `t`. */
export interface CopyLine {
    key: string;
    params?: Record<string, string | number>;
}

/** Her raw text with the nickname placeholder (`%%%` / `％％％`) replaced. */
export function withNickname(text: string, nickname: string): string {
    return replaceNickname(text, nickname);
}

/** `YYYY-MM-DD` (a JST calendar day) as a localized month and day, or null. */
export function formatMonthDay(day: string, lang: string): string | null {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
    if (!m) return null;
    const date = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    return new Intl.DateTimeFormat(lang, { month: 'long', day: 'numeric', timeZone: 'UTC' }).format(date);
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
