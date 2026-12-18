import type { CalendarDay } from '../types';

/** Days of the month that kept a photo (the calendar's quiet line count); a day with messages only does not count. */
export function calendarPhotoDays(days: readonly CalendarDay[]): number {
    return days.filter((d) => d.photo !== null).length;
}
