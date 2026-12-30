const DAY_MS = 86_400_000;

/** The number of the Monday-to-Sunday week (UTC) `at` falls in, counted from the one of 1 January 1970 (a Thursday). */
export function utcWeek(at: number): number {
    return Math.floor((Math.floor(at / DAY_MS) + 3) / 7);
}

/** The Monday and the Sunday (midnight UTC) of an ISO week written `2026-W53`, or null for anything else (W53 in a year that has none too). */
export function isoWeekDays(week: string): { monday: Date; sunday: Date } | null {
    const match = /^(\d{4})-W(\d{2})$/.exec(week);
    if (!match) return null;
    const number = Number(match[2]);
    if (number < 1) return null;
    // The week that holds 4 January is week 1.
    const fourth = new Date(Date.UTC(Number(match[1]), 0, 4));
    const firstMonday = fourth.getTime() - ((fourth.getUTCDay() + 6) % 7) * DAY_MS;
    const monday = firstMonday + (number - 1) * 7 * DAY_MS;
    // A week belongs to the year its Thursday is in.
    if (new Date(monday + 3 * DAY_MS).getUTCFullYear() !== Number(match[1])) return null;
    return { monday: new Date(monday), sunday: new Date(monday + 6 * DAY_MS) };
}
