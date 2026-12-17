/**
 * The months slide's own clock (Ref §B.4.5), pure: which month is playing, or the closing grid,
 * at a given time on the slide. The player's timer and this clock read the same constants
 * ({@link monthsDurationMs} is the registry's duration), so the grid always takes the last
 * {@link MONTHS_GRID_MS} of the slide, however the time was paused in between.
 */

/** Each month is shown alone for this long. */
export const MONTH_STEP_MS = 1500;
/** The closing grid's share of the slide: every month together, before the player steps on. */
export const MONTHS_GRID_MS = 2000;

/** A year has twelve months: the slide never plays or draws more cells than this. */
export const MAX_MONTHS = 12;

/** The number of months the slide plays and draws for `cells` served cells (at most {@link MAX_MONTHS}). */
export function monthsShown(cells: number): number {
    return Math.min(MAX_MONTHS, Math.max(0, cells));
}

/** The slide's time on screen for `cells` served cells: each month shown in turn, then the grid. */
export function monthsDurationMs(cells: number): number {
    return MONTH_STEP_MS * monthsShown(cells) + MONTHS_GRID_MS;
}

/** What the slide shows: one month (its index in `cells`) or the whole grid. */
export type MonthsPhase = { kind: 'month'; index: number } | { kind: 'grid' };

/**
 * The phase `elapsedMs` into the slide. A month owns `[i × step, (i + 1) × step)`; from
 * `cells × step` on (and with no cells at all) the grid shows. Negative time is the first month.
 */
export function monthsPhaseAt(elapsedMs: number, cells: number): MonthsPhase {
    if (cells <= 0 || elapsedMs >= cells * MONTH_STEP_MS) return { kind: 'grid' };
    return { kind: 'month', index: Math.max(0, Math.floor(elapsedMs / MONTH_STEP_MS)) };
}

/** The next time after `elapsedMs` at which the phase changes, or null once the grid shows. */
export function nextMonthsChange(elapsedMs: number, cells: number): number | null {
    if (monthsPhaseAt(elapsedMs, cells).kind === 'grid') return null;
    return (Math.floor(Math.max(0, elapsedMs) / MONTH_STEP_MS) + 1) * MONTH_STEP_MS;
}
