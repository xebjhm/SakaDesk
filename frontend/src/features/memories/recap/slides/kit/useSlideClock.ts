/**
 * A slide's own clock: the time the slide has been playing, counted from mount, held while it
 * is not running and resumed from where it stopped. It keeps time exactly like the player's
 * timer (wall time from `Date.now()`, banked on pause), so a slide that plays out in steps (the
 * months) stays in step with the progress bar through any pause. A restart remounts the slide
 * (the player keys each visit), so the clock starts again at zero.
 *
 * It re-renders only when the slide's look changes: `nextChange(elapsed)` names the next moment
 * that matters (or null for none), and a timer wakes it then. No animation frame, no polling.
 */
import { createContext, useContext, useEffect, useRef, useState } from 'react';

/**
 * A fixed time on the slide's clock, for the dev-only gallery (`&at=<ms>`): the clock reads this
 * value and never runs, so a played-out state can be looked at and photographed. Null (the
 * default, and always in the app) lets the clock run. Read only in a dev build (below), so a
 * production build drops it with the gallery.
 */
export const SlideClockAt = /* @__PURE__ */ createContext<number | null>(null);

/** The gallery's fixed time in a dev build; in a production build nothing (the branch is compiled out). */
const useFixedTime: () => number | null = import.meta.env.DEV
    ? function useFixedTimeDev() { return useContext(SlideClockAt); }
    : function useNoFixedTime() { return null; };

/**
 * The gallery's fixed time (`&at`) or null, for a slide whose motion is CSS animations rather
 * than a clock (the letter): it draws its animations at that time, held. Always null in a
 * production build.
 */
export const useSlideClockAt: () => number | null = useFixedTime;

/**
 * Milliseconds the slide has played. `running` false holds the clock (paused, `still`, reduced
 * motion); true runs it from the time banked so far.
 */
export function useSlideClock(running: boolean, nextChange: (elapsedMs: number) => number | null): number {
    const fixed = useFixedTime();
    const [elapsed, setElapsed] = useState(0);
    // Time banked by earlier runs of this mount (each pause adds what was played).
    const banked = useRef(0);
    const next = useRef(nextChange);
    next.current = nextChange;
    const live = running && fixed === null;

    useEffect(() => {
        if (!live) return undefined;
        const started = Date.now();
        let timer: ReturnType<typeof setTimeout> | undefined;
        const wake = () => {
            const now = banked.current + (Date.now() - started);
            setElapsed(now);
            const at = next.current(now);
            if (at !== null) timer = setTimeout(wake, Math.max(0, at - now));
        };
        wake();
        return () => {
            clearTimeout(timer);
            banked.current += Date.now() - started;
            setElapsed(banked.current);
        };
    }, [live]);

    return fixed ?? elapsed;
}
