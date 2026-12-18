import { dateTimeFormat } from '../../../utils/intlCache';

type T = (key: string, opts?: Record<string, unknown>) => string;

/** The month heading's phrase ("11 月 2026", "November 2026") for `YYYY-MM`. */
export function monthHeadingPhrase(t: T, month: string, language: string): string {
    const [year, m] = month.split('-').map(Number);
    const monthName = dateTimeFormat(language, { month: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(year, m - 1, 1)));
    return t('memories.paper.monthHeading', { month: m, monthName, year });
}
