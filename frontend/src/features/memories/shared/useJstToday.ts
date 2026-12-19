import { useEffect, useState } from 'react';
import { formatJstDate, msUntilNextJstDay } from './jst';

/** A little past midnight, so the timer never reads the old day on a clock that fires early. */
const TURNOVER_SLACK_MS = 50;

/**
 * Today in Japan as `YYYY-MM-DD`, kept current while the view stays open: re-read at the next JST
 * midnight (a timer, re-armed each day) and whenever the window becomes visible again (a machine
 * that slept through midnight fires no timer on time).
 */
export function useJstToday(): string {
    const [today, setToday] = useState(() => formatJstDate(new Date()));
    useEffect(() => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const read = () => setToday(formatJstDate(new Date()));
        const arm = () => {
            clearTimeout(timer);
            timer = setTimeout(() => {
                read();
                arm();
            }, msUntilNextJstDay() + TURNOVER_SLACK_MS);
        };
        const onVisibility = () => {
            if (document.visibilityState !== 'visible') return;
            read();
            arm();
        };
        arm();
        document.addEventListener('visibilitychange', onVisibility);
        return () => {
            clearTimeout(timer);
            document.removeEventListener('visibilitychange', onVisibility);
        };
    }, []);
    return today;
}
