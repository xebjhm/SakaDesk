import { useCallback, useEffect, useRef, useState } from 'react';
import type { BlogRest } from '../resting';

/** The clock is read at least this often: a timer stands still while the PC sleeps. */
const CHECK_MS = 60_000;

/**
 * The rest of the group on screen while it lasts, else null: a rest that is over is never kept,
 * and one that ends goes away by itself. `onEnd` is called once for each rest that ends while it
 * is held, not for one that is replaced or cleared.
 */
export function useBlogRest(onEnd: () => void): [BlogRest | null, (rest: BlogRest | null) => void] {
    const [rest, setRest] = useState<BlogRest | null>(null);
    const onEndRef = useRef(onEnd);
    onEndRef.current = onEnd;

    const applyRest = useCallback((next: BlogRest | null) => {
        setRest(next && next.until > Date.now() ? next : null);
    }, []);

    useEffect(() => {
        if (!rest) return;
        let timer: ReturnType<typeof setTimeout>;
        const wait = () => {
            timer = setTimeout(() => {
                if (rest.until > Date.now()) {
                    wait();
                    return;
                }
                setRest(null);
                onEndRef.current();
            }, Math.min(Math.max(rest.until - Date.now(), 0), CHECK_MS));
        };
        wait();
        return () => clearTimeout(timer);
    }, [rest]);

    return [rest, applyRest];
}
