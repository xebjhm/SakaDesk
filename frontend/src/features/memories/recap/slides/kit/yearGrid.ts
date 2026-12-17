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
 * - `outside`: before the period, or after the end of a period that ended; an empty slot.
 * - `future`: after the end of a period still running: the day has not come yet.
 * - `heat`: she wrote that day (`level` 1–4).
 * - `off`: the fan was not subscribed that day.
 * - `none`: subscribed, and no message from her.
 */
export type DayState = 'missing' | 'outside' | 'future' | 'heat' | 'off' | 'none';
export type HeatLevel = 1 | 2 | 3 | 4;

export interface DaySlot {
    date: string;
    state: DayState;
    /** Set for `heat`. */
    level: HeatLevel | null;
    /** A pinned day's card number, over whatever its state is. */
    pin: number | null;
    /** A day the fan starred one of her messages. */
    star: boolean;
}

export interface MonthRow {
    month: number;
    days: DaySlot[];
}

/** Which legend items the map needs: only states that occur on it. */
export interface Legend {
    none: boolean;
    off: boolean;
    star: boolean;
    future: boolean;
}

/** Codes for data the grid could not place (logged by the slide, `recap_play` `data_fallback`). */
export type GridFallback = 'no_period' | 'bad_date' | 'bad_months';

export interface YearGrid {
    rows: MonthRow[];
    legend: Legend;
    fallbacks: GridFallback[];
}

/** The heat step of a day's count against the served cut points: < q0 → 1, < q1 → 2, < q2 → 3, else 4. */
export function heatLevel(n: number, quartiles: readonly number[]): HeatLevel {
    if (n < (quartiles[0] ?? 0)) return 1;
    if (n < (quartiles[1] ?? 0)) return 2;
    if (n < (quartiles[2] ?? 0)) return 3;
    return 4;
}

const pad2 = (n: number) => String(n).padStart(2, '0');

/** Days in a month of the proleptic calendar; UTC, so no local time zone is involved. */
const daysInMonth = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();

/**
 * The map's rows for `year`. Without a period every existing day is drawn as inside it (no
 * before / after / not-yet states) and `no_period` is reported; a pin whose date has no slot on
 * the map reports `bad_date`; a month range that cannot be drawn gives no rows and `bad_months`.
 */
export function yearGrid(
    data: YearMapData, year: number, period: RecapPeriod | null, pins: readonly { date: string; number: number }[],
): YearGrid {
    const fallbacks: GridFallback[] = [];
    if (!period) fallbacks.push('no_period');
    const from = data.month_from;
    const to = data.month_to;
    if (!(Number.isInteger(from) && Number.isInteger(to) && from >= 1 && to <= 12 && from <= to)) {
        return { rows: [], legend: { none: false, off: false, star: false, future: false }, fallbacks: [...fallbacks, 'bad_months'] };
    }
    const off = new Set(data.off);
    const stars = new Set(data.star_days);
    const pinOf = new Map(pins.map((p) => [p.date, p.number]));
    const legend: Legend = { none: false, off: false, star: false, future: false };
    const drawn = new Set<string>();

    const stateOf = (date: string): Omit<DaySlot, 'date' | 'pin' | 'star'> => {
        if (period && date < period.start) return { state: 'outside', level: null };
        if (period && date > period.end) return { state: period.ended ? 'outside' : 'future', level: null };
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
            if (slot.state === 'none') legend.none = true;
            if (slot.state === 'off') legend.off = true;
            if (slot.state === 'future') legend.future = true;
            if (slot.star) legend.star = true;
            days.push(slot);
        }
        rows.push({ month, days });
    }
    if (pins.some((p) => !drawn.has(p.date))) fallbacks.push('bad_date');
    return { rows, legend, fallbacks };
}
