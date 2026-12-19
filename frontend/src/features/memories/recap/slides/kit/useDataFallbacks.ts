import { useEffect, useRef } from 'react';
import { logRecapPlay } from '../../../memoriesLog';

/**
 * Logs `data_fallback` once per visit for each reason code the slide reports (what it could not
 * draw as served). A slide mounts afresh on every visit, so a ref remembers what this mount has
 * logged: React's development StrictMode runs the effect twice on one mount, and the second run
 * finds the codes already logged. Codes only, never a value.
 */
export function useDataFallbacks(key: string, reasons: readonly (string | null)[]): void {
    const logged = useRef(new Set<string>());
    const codes = reasons.filter((r): r is string => r !== null).join(',');
    useEffect(() => {
        for (const reason of codes ? codes.split(',') : []) {
            if (logged.current.has(reason)) continue;
            logged.current.add(reason);
            logRecapPlay('data_fallback', { key, reason });
        }
    }, [key, codes]);
}
