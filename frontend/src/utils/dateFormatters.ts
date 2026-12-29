// src/utils/dateFormatters.ts
// Shared timezone-consistent date helpers.
import { dateTimeFormat } from './intlCache';

/**
 * Format a timestamp (ISO string or Date) as a LOCAL calendar date "YYYY-MM-DD".
 *
 * SD-FE-CORE-02 (Theme C): message timestamps are stored as UTC ("...Z"), but
 * message bubbles render LOCAL time (`new Date(ts).getFullYear()/...`) and the
 * date-search calendar buckets by local date (backend `_local_date` + the
 * gallery-mode `formatLocalDate`). Bucketing/matching by the raw UTC prefix
 * (`timestamp.slice(0, 10)` / `startsWith`) put dots and jumps on the wrong day
 * near midnight for any non-UTC user (e.g. a JST idol message at 08:00 JST =
 * 23:00Z the previous day). Convert to the machine's local zone before slicing.
 *
 * Invalid timestamps yield an empty string so callers can skip them (rather than
 * throwing or matching everything).
 */
export function toLocalDateStr(timestamp: string | Date): string {
  const d = toValidDate(timestamp);
  if (!d) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * The Date of a timestamp (ISO string or Date), or null when it cannot be parsed, so a
 * caller can skip it instead of formatting an Invalid Date (Intl throws a RangeError).
 */
export function toValidDate(timestamp: string | Date): Date | null {
  const d = timestamp instanceof Date ? timestamp : new Date(timestamp);
  return Number.isNaN(d.getTime()) ? null : d;
}

export type DatePillKey = 'date.today' | 'date.yesterday';

function isSameLocalDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear()
    && a.getMonth() === b.getMonth()
    && a.getDate() === b.getDate();
}

/**
 * Label for the floating date pill in timelines.
 *
 * Today / Yesterday come from i18n; otherwise month + day + weekday in the UI
 * locale, with the year added whenever the date is not in `now`'s year.
 * Compares local calendar days (timestamps stay UTC until display).
 */
export function formatDatePillLabel(
  date: Date,
  now: Date,
  locale: string,
  t: (key: DatePillKey) => string,
): string {
  if (isSameLocalDay(date, now)) return t('date.today');
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (isSameLocalDay(date, yesterday)) return t('date.yesterday');
  const options: Intl.DateTimeFormatOptions = { month: 'long', day: 'numeric', weekday: 'short' };
  if (date.getFullYear() !== now.getFullYear()) options.year = 'numeric';
  return dateTimeFormat(locale, options).format(date);
}

/** Local midnight of a "YYYY-MM-DD" from toLocalDateStr; null for anything else. */
export function fromLocalDateStr(date: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}

/**
 * Blog date styles: card and older/newer (short), rail tooltip (medium), reader (long, with the
 * time), reader when only the day is known (longDay).
 */
export type BlogDateStyle = 'short' | 'medium' | 'long' | 'longDay';

const BLOG_DATE_OPTIONS: Record<BlogDateStyle, Intl.DateTimeFormatOptions> = {
  short: { month: 'short', day: 'numeric' },
  medium: { year: 'numeric', month: 'short', day: 'numeric' },
  long: { year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' },
  longDay: { year: 'numeric', month: 'long', day: 'numeric' },
};

/**
 * A blog date in the app language (pass i18n.language). '' for an invalid date; an
 * invalid locale tag falls back to the runtime default.
 */
export function formatBlogDate(date: Date, locale: string | undefined, style: BlogDateStyle): string {
  if (Number.isNaN(date.getTime())) return '';
  try {
    return dateTimeFormat(locale, BLOG_DATE_OPTIONS[style]).format(date);
  } catch {
    return dateTimeFormat(undefined, BLOG_DATE_OPTIONS[style]).format(date);
  }
}

/** What a blog row says about its date (`date_only`: only the day is known, absent means false). */
export interface BlogRowDate {
  published_at: string;
  date_only?: boolean;
}

/**
 * The Japan calendar day "YYYY-MM-DD" of a row whose time is not known; null for a row with an
 * exact time (and for a value that does not start with a date).
 */
export function blogDayOnly(row: BlogRowDate): string | null {
  if (!row.date_only) return null;
  const day = row.published_at.slice(0, 10);
  return fromLocalDateStr(day) ? day : null;
}

/**
 * The Date whose LOCAL calendar fields (year, month, day) a blog row is shown and grouped under.
 * An exact time converts to the PC's time zone as usual. A row with only a day gives that same
 * day in every time zone (local noon, a placeholder: never show its time).
 */
export function blogRowDate(row: BlogRowDate): Date {
  const day = blogDayOnly(row);
  const date = day === null ? null : fromLocalDateStr(day);
  if (!date) return new Date(row.published_at);
  date.setHours(12);
  return date;
}

/** `formatBlogDate` for a blog row: a row with only a day never shows a time, in any style. */
export function formatBlogRowDate(row: BlogRowDate, locale: string | undefined, style: BlogDateStyle): string {
  const dayOnly = blogDayOnly(row) !== null;
  return formatBlogDate(blogRowDate(row), locale, dayOnly && style === 'long' ? 'longDay' : style);
}

/**
 * `blogRowDate` for a blog search result, which carries no `date_only`: exactly 0:00:00 in Japan
 * is read as a day without a time. A post of which only the day is known is stored that way, and
 * a post really published at that second then shows its Japan day, which is still true. Every
 * other time converts to the PC's time zone as usual.
 */
export function blogSearchResultDate(publishedAt: string): Date {
  return blogRowDate({ published_at: publishedAt, date_only: /^\d{4}-\d{2}-\d{2}T00:00:00\+09:00$/.test(publishedAt) });
}
