/**
 * The her_day chart's geometry (Ref §B.2): her day runs from 5:00 to 4:00 of the next, as 24
 * columns whose heights are her messages per hour against her busiest hour's, in design px.
 */

/** The columns left to right: 5 … 23, then 0 … 4 (a message before 5:00 belongs to the night before). */
export const HOUR_ORDER: readonly number[] = [...Array.from({ length: 19 }, (_, i) => i + 5), 0, 1, 2, 3, 4];

/** The peak hour's bar height and the floor every hour keeps, so an empty hour still shows its place. */
export const BAR_MAX = 250;
export const BAR_MIN = 3;

/** A column's label: the hour's number, midnight as `24` (the end of her day, not its start). */
export function hourTick(hour: number): string {
    return hour === 0 ? '24' : String(hour);
}

/**
 * The bar of `hour`: its share of her busiest hour's messages × 250, at least 3. Scaled against
 * the largest of `hours` (not the served `peak_hour`), so no bar can outgrow the chart; the
 * marked peak stays the served one.
 */
export function barHeight(hours: readonly number[], hour: number): number {
    const top = Math.max(0, ...hours.filter((n) => Number.isFinite(n)));
    if (top <= 0) return BAR_MIN;
    return Math.min(BAR_MAX, Math.max(BAR_MIN, Math.round(((hours[hour] ?? 0) / top) * BAR_MAX)));
}

/** The bars drawn white: the peak and each phrase card's hour (a missing one marks nothing), only where she wrote at all. */
export function markedHours(hours: readonly number[], peak: number | null, phrases: readonly { hour: number | null }[]): Set<number> {
    return new Set([peak, ...phrases.map((p) => p.hour)].filter((h): h is number => h !== null && (hours[h] ?? 0) > 0));
}
