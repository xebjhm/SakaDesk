/**
 * The one starter of first syncs: a blocking sequence for the groups the first-sync gate holds.
 *
 * It starts each group once per lock: when the gate locks it (start-up, a sign-in, a refresh that
 * newly lists it). A run that ends with the group still locked is not started again here; the sync
 * screen's "try again" is the way on. A sequence that already runs counts as the start of every
 * group in it. A group locked while another sequence runs waits for that one to end.
 *
 * @module useFirstSyncStart
 */

import { useCallback, useEffect, useRef } from 'react';
import type { GateDecision } from '../firstSyncGate';

export function useFirstSyncStart({ gate, held, followedSequence, start }: {
    gate: GateDecision;
    /** Not yet: an entry screen or a first-launch step is showing, or a sequence from before a reload is still looked for. */
    held: boolean;
    /** The services of the blocking sequence that is followed now (`useSync`), or null. */
    followedSequence: string[] | null;
    start: (services: string[]) => Promise<unknown>;
}): {
    /** The user signs in to this group: its first sync may start once more, also if it stayed locked. */
    allowStart: (service: string) => void;
} {
    /** Groups whose first sync was started in their current lock. */
    const startedRef = useRef(new Set<string>());
    const lockedRef = useRef<string[]>([]);
    const seenSequenceRef = useRef<string[] | null>(null);
    const startRef = useRef(start);
    useEffect(() => { startRef.current = start; }, [start]);

    const { state, services } = gate;
    useEffect(() => {
        const started = startedRef.current;
        const locked = state === 'locked' ? services : [];
        // A group that left the gate starts again the next time it is locked.
        for (const service of lockedRef.current) if (!locked.includes(service)) started.delete(service);
        lockedRef.current = locked;
        // Once per sequence, not on each run: a group may leave and come back while it runs on.
        // It may also be seen before the gate has locked anything (a reload in the middle of a sync).
        if (seenSequenceRef.current !== followedSequence) {
            seenSequenceRef.current = followedSequence;
            followedSequence?.forEach(service => started.add(service));
        }
        if (held || followedSequence) return;
        const waiting = locked.filter(service => !started.has(service));
        if (waiting.length === 0) return;
        waiting.forEach(service => started.add(service));
        void startRef.current(waiting);
    }, [state, services, held, followedSequence]);

    const allowStart = useCallback((service: string) => { startedRef.current.delete(service); }, []);
    return { allowStart };
}
