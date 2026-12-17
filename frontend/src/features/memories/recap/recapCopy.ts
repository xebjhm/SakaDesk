/**
 * Formatters the recap slides share (pure; the slides call `t`).
 *
 * Years are always a `{{year}}` parameter (the payload's year), never part of the copy. The
 * payload's dates are JST calendar dates (`YYYY-MM-DD`), shown as they are, never shifted.
 */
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
