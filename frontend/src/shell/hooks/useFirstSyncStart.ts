/**
 * The one starter of first syncs: a blocking sequence for the groups the first-sync gate holds.
 *
 * It starts each group once per lock: when the gate locks it (start-up, a sign-in, a refresh that
 * newly lists it). A run that ends with the group still locked is not started again here; the sync
 * screen's "try again" is the way on. A sequence that already runs counts as the start of every
 * group in it. A group locked while another sequence runs waits for that one to end, and one that
 * is not connected (its token is being renewed, or it needs a new login) waits until it is.
 *
 * @module useFirstSyncStart
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { GateDecision } from '../firstSyncGate';

export function useFirstSyncStart({ gate, connectedServices, held, followedSequence, start }: {
    gate: GateDecision;
    /** The groups that can sync now. */
    connectedServices: string[];
    /** Not yet: an entry screen or a first-launch step is showing, or a sequence from before a reload is still looked for. */
    held: boolean;
    /** The services of the blocking sequence that is followed now (`useSync`), or null. */
    followedSequence: string[] | null;
    /** Starts one sequence of these groups, or joins the one that runs (then not all of them may be in it). */
    start: (services: string[]) => Promise<unknown>;
}): {
    /** The user signs in to this group: its first sync may start once more, also if it stayed locked. */
    allowStart: (service: string) => void;
    /** A first sync was started in the current lock. Until then the shown progress is that of an earlier run, or none. */
    ran: boolean;
} {
    /** Groups whose first sync was started in their current lock. */
    const startedRef = useRef(new Set<string>());
    /** The groups of the last start, until the followed sequence shows which of them are in it. */
    const requestedRef = useRef<string[]>([]);
    const lockedRef = useRef<string[]>([]);
    const seenSequenceRef = useRef<string[] | null>(null);
    const startRef = useRef(start);
    useEffect(() => { startRef.current = start; }, [start]);

    const { state, services } = gate;
    useEffect(() => {
        const started = startedRef.current;
        const locked = state === 'locked' ? services.filter(service => connectedServices.includes(service)) : [];
        // A group that left the gate, or lost its connection, starts again the next time it can.
        for (const service of lockedRef.current) if (!locked.includes(service)) started.delete(service);
        lockedRef.current = locked;
        // Once per sequence, not on each run: a group may leave and come back while it runs on.
        // It may also be seen before the gate has locked anything (a reload in the middle of a sync).
        if (seenSequenceRef.current !== followedSequence) {
            seenSequenceRef.current = followedSequence;
            if (followedSequence) {
                // Asked for, but another sequence is followed: not started yet.
                requestedRef.current.forEach(service => started.delete(service));
                requestedRef.current = [];
                followedSequence.forEach(service => started.add(service));
            }
        }
        if (held || followedSequence) return;
        const waiting = locked.filter(service => !started.has(service));
        if (waiting.length === 0) return;
        waiting.forEach(service => started.add(service));
        requestedRef.current = waiting;
        void startRef.current(waiting);
    }, [state, services, connectedServices, held, followedSequence]);

    // After the effect above, so a start it just made counts.
    const [ran, setRan] = useState(false);
    useEffect(() => {
        if (state !== 'locked') setRan(false);
        else if (services.some(service => startedRef.current.has(service))) setRan(true);
    }, [state, services, connectedServices, held, followedSequence]);

    const allowStart = useCallback((service: string) => { startedRef.current.delete(service); }, []);
    return { allowStart, ran };
}
