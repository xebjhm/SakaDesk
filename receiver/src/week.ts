/**
 * ISO weeks in UTC, written `2026-W53`. Written this way they sort as text in the
 * order of time, which the store relies on.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;

/** How long a note is kept after its week has ended. */
export const KEEP_DAYS = 90;

/** The week a moment falls in. */
export function isoWeek(ms: number): string {
  const date = new Date(ms);
  // A week belongs to the year its Thursday is in; Monday is day 0 here.
  const weekday = (date.getUTCDay() + 6) % 7;
  const thursday = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - weekday + 3);
  const year = new Date(thursday).getUTCFullYear();
  const week = Math.floor((thursday - Date.UTC(year, 0, 1)) / WEEK_MS) + 1;
  return `${year}-W${String(week).padStart(2, '0')}`;
}

/**
 * The weeks a note may be about: the last finished one, and on a Monday (the
 * first day of a week) also the one before it.
 */
export function acceptedWeeks(now: number): string[] {
  const last = isoWeek(now - WEEK_MS);
  return new Date(now).getUTCDay() === 1 ? [last, isoWeek(now - 2 * WEEK_MS)] : [last];
}

/**
 * The oldest week whose notes are still kept. A week before it ended 90 days ago
 * or longer.
 */
export function oldestKeptWeek(now: number): string {
  return isoWeek(now - KEEP_DAYS * DAY_MS);
}
