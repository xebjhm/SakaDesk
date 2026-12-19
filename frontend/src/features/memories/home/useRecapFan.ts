import { fetchAlbumMonths } from '../api';
import { useMemoriesQuery } from '../shared/useMemoriesQuery';
import type { AlbumMonthSummary } from '../types';

/**
 * Up to `max` picture covers of the recap year, oldest first, spread evenly over the months that
 * have one (always the first and the last). Deterministic: the album's own covers, no new rule.
 */
export function pickFanMonths(months: readonly AlbumMonthSummary[], year: number, max = 5): AlbumMonthSummary[] {
    const pool = months
        .filter((m) => m.month.startsWith(`${year}-`) && m.cover.type === 'picture' && Boolean(m.cover.media_url))
        .sort((a, b) => a.month.localeCompare(b.month));
    if (pool.length <= max) return pool;
    return Array.from({ length: max }, (_, i) => pool[Math.floor((i * (pool.length - 1)) / (max - 1))]);
}

/**
 * The home hero's photo fan (spec 3.1): the album's cached, pre-warmed months list (`kind=all`,
 * warmed after each sync by `warm_album`), read only while the hero is shown (the recap season).
 * Logged as the album's own `album` view with `surface` `home`. No read when `year` is null.
 */
export function useRecapFan(service: string, year: number | null): AlbumMonthSummary[] {
    const months = useMemoriesQuery('album', (signal) => fetchAlbumMonths(service, { kind: 'all' }, signal), [service, year], {
        enabled: year !== null,
        count: (d) => d.months.length,
        surface: 'home',
    });
    return year !== null && months.data ? pickFanMonths(months.data.months, year) : [];
}
