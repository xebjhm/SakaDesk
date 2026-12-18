import { dateTimeFormat } from '../../../utils/intlCache';

type T = (key: string, opts?: Record<string, unknown>) => string;

/**
 * The month heading's phrase ("11 月 2026", "November 2026") for `YYYY-MM`, and the month name it
 * used (the figure when the phrase does not carry the month number, as in English).
 */
export function monthHeadingParts(t: T, month: string, language: string): { phrase: string; monthName: string } {
    const [year, m] = month.split('-').map(Number);
    const monthName = dateTimeFormat(language, { month: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(year, m - 1, 1)));
    return { phrase: t('memories.paper.monthHeading', { month: m, monthName, year }), monthName };
}

/** The month heading's phrase for `YYYY-MM`. */
export function monthHeadingPhrase(t: T, month: string, language: string): string {
    return monthHeadingParts(t, month, language).phrase;
}
