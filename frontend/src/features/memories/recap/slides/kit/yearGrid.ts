/**
 * The year map's calendar (Ref §B.3): one row per month of the map, 31 slots per row, each slot a
 * day in one state. Every fact is served — the counts and their heat cut points, the days not
 * subscribed, the ★ days, the pins — and only drawn here; nothing is recounted. Dates stay the
 * served JST `YYYY-MM-DD` strings and are compared as strings, never passed through a time zone.
 */
import type { RecapPeriod, YearMapData } from '../../api';

/**
 * What a day slot shows:
 * - `missing`: the date does not exist (the 30th of February); the slot keeps its column, empty.
 * - `outside`: before the period, or after the end of a period that ended (drawn as a faint dot,
 *   so it never reads as a date that does not exist).
 * - `future`: after the end of a period still running and later than the year's last day so far
 *   (`period.open_to`, served: the grid never computes "today"): the day has not come yet. A day
 *   that has passed is never `future`, nor any day after an ended period (nothing more is to
 *   come). After the end of a period still running, a day up to `open_to` is `off` when the served
 *   `off` list holds it (a day after `period.end` the fan was not subscribed, recorded or proven by
 *   a later start), else `none` (she has been quiet since). `period.ended` is the backend's shared
 *   decision, read as is; see `coverTailCopy`.
 * - `heat`: she wrote that day (`level` 1–4).
 * - `off`: the fan was not subscribed that day (inside the period, or in a running period's tail).
 * - `none`: subscribed, and no message from her.
 */
export type DayState = 'missing' | 'outside' | 'future' | 'heat' | 'off' | 'none';
export type HeatLevel = 1 | 2 | 3 | 4;

export interface DaySlot {
    date: string;
    state: DayState;
    /** Set for `heat`. */
    level: HeatLevel | null;
    /** A pinned day's card number, over its state; null on an `outside` or `future` day. */
    pin: number | null;
    /** A day the fan starred one of her messages; never set on an `outside` or `future` day. */
    star: boolean;
}

export interface MonthRow {
    month: number;
    days: DaySlot[];
}

/**
 * Which legend items the map needs: only what the reader can see on it. A pinned day is drawn in
 * ink, so its state does not count; its ★ still shows, so the ★ does.
 */
export interface Legend {
    none: boolean;
    off: boolean;
    star: boolean;
    future: boolean;
    outside: boolean;
}

/** Codes for data the grid could not place (logged by the slide, `recap_play` `data_fallback`). */
export type GridFallback = 'no_period' | 'bad_date' | 'bad_star' | 'bad_months' | 'bad_quartiles' | 'bad_open_to';

const NO_LEGEND: Legend = { none: false, off: false, star: false, future: false, outside: false };

export interface YearGrid {
    rows: MonthRow[];
    legend: Legend;
    fallbacks: GridFallback[];
}

/** Whether the served heat cut points can be used: exactly three finite numbers, never falling. */
export const usableQuartiles = (quartiles: readonly number[]): boolean =>
    quartiles.length === 3
    && quartiles.every((q) => Number.isFinite(q))
    && quartiles[0] <= quartiles[1] && quartiles[1] <= quartiles[2];

/**
 * The heat step of a day's count against the served cut points; a count at a cut takes the lower
 * step: ≤ q0 → 1, ≤ q1 → 2, ≤ q2 → 3, else 4. So the darkest step holds only the days above the
 * top cut, and tied cuts read light (`[1, 1, 1]`: one message → 1, more → 4). Without usable cuts
 * (`usableQuartiles`) every message day takes the lightest step.
 */
export function heatLevel(n: number, quartiles: readonly number[]): HeatLevel {
    if (!usableQuartiles(quartiles)) return 1;
    if (n <= quartiles[0]) return 1;
    if (n <= quartiles[1]) return 2;
    if (n <= quartiles[2]) return 3;
    return 4;
}

const pad2 = (n: number) => String(n).padStart(2, '0');

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Days in a month of the proleptic calendar; UTC, so no local time zone is involved. */
const daysInMonth = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();

/**
 * The map's rows for `year`. Without a period every existing day is drawn as inside it (no
 * before / after / not-yet states) and `no_period` is reported; a pin whose date has no slot on
 * the map, or falls on an `outside` or `future` day, reports `bad_date`, a ★ day the same
 * `bad_star` (both are dropped); a month range that
 * cannot be drawn gives no rows and `bad_months`; cut points that cannot be used report
 * `bad_quartiles` (every message day then takes the lightest step); a `period.open_to` that is not
 * a `YYYY-MM-DD` on or after `period.end` reports `bad_open_to`, and every day after the end is
 * then drawn `outside` (never `future`).
 */
export function yearGrid(
    data: YearMapData, year: number, period: RecapPeriod | null, pins: readonly { date: string; number: number }[],
): YearGrid {
    const fallbacks: GridFallback[] = [];
    if (!period) fallbacks.push('no_period');
    const openTo = period && typeof period.open_to === 'string' && DAY.test(period.open_to)
        && period.open_to >= period.end ? period.open_to : null;
    if (period && openTo === null) fallbacks.push('bad_open_to');
    if (!usableQuartiles(data.quartiles)) fallbacks.push('bad_quartiles');
    const from = data.month_from;
    const to = data.month_to;
    if (!(Number.isInteger(from) && Number.isInteger(to) && from >= 1 && to <= 12 && from <= to)) {
        return { rows: [], legend: { ...NO_LEGEND }, fallbacks: [...fallbacks, 'bad_months'] };
    }
    const off = new Set(data.off);
    const stars = new Set(data.star_days);
    const pinOf = new Map(pins.map((p) => [p.date, p.number]));
    const legend: Legend = { ...NO_LEGEND };
    const drawn = new Set<string>();
    const starred = new Set<string>();

    const stateOf = (date: string): Omit<DaySlot, 'date' | 'pin' | 'star'> => {
        if (period && date < period.start) return { state: 'outside', level: null };
        if (period && date > period.end) {
            if (period.ended || openTo === null) return { state: 'outside', level: null };
            if (date > openTo) return { state: 'future', level: null };
            if (off.has(date)) return { state: 'off', level: null };
            return { state: 'none', level: null };
        }
        const n = data.counts[date];
        if (n) return { state: 'heat', level: heatLevel(n, data.quartiles) };
        if (off.has(date)) return { state: 'off', level: null };
        return { state: 'none', level: null };
    };

    const rows: MonthRow[] = [];
    for (let month = from; month <= to; month += 1) {
        const last = daysInMonth(year, month);
        const days: DaySlot[] = [];
        for (let day = 1; day <= 31; day += 1) {
            const date = `${year}-${pad2(month)}-${pad2(day)}`;
            if (day > last) {
                days.push({ date, state: 'missing', level: null, pin: null, star: false });
                continue;
            }
            const base = stateOf(date);
            const inside = base.state !== 'outside' && base.state !== 'future';
            const slot: DaySlot = {
                date, ...base,
                pin: inside ? pinOf.get(date) ?? null : null,
                star: inside && stars.has(date),
            };
            if (slot.pin !== null) drawn.add(date);
            if (slot.star) starred.add(date);
            // Only what is drawn: a pinned day shows the ink, not its state.
            if (slot.pin === null && slot.state !== 'heat' && slot.state !== 'missing') legend[slot.state] = true;
            if (slot.star) legend.star = true;
            days.push(slot);
        }
        rows.push({ month, days });
    }
    if (pins.some((p) => !drawn.has(p.date))) fallbacks.push('bad_date');
    if (data.star_days.some((d) => !starred.has(d))) fallbacks.push('bad_star');
    return { rows, legend, fallbacks };
}
