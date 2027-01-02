/**
 * The one starter of first syncs: a blocking sequence for the groups the first-sync gate holds.
 *
 * It starts each group once per lock: when the gate locks it (start-up, a sign-in, a refresh that
 * newly lists it). A run that ends with the group still locked is not started again by itself; the
 * sync screen's "try again" (`retry`) is the way on. A sequence that already runs counts as the start of every
 * group in it. A group locked while another sequence runs waits for that one to end, and one that
 * is not connected (its token is being renewed, or it needs a new login) waits until it is. Losing
 * the connection for a while during the sequence it is in does not count as a new chance to start.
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
    /**
     * "Try again": starts every locked group that can sync, whatever was started before (or joins
     * the sequence that runs, like every start). False when no locked group can sync now.
     */
    retry: () => boolean;
    /**
     * The locked groups whose first sync was started in their current lock. What the progress store
     * holds for any other one is the end of an earlier run.
     */
    ran: string[];
} {
    /** Groups whose first sync was started in their current lock. */
    const startedRef = useRef(new Set<string>());
    /** The groups of the last start, until the followed sequence shows which of them are in it. */
    const requestedRef = useRef<string[]>([]);
    /** The locked groups that can sync now. */
    const lockedRef = useRef<string[]>([]);
    const seenSequenceRef = useRef<string[] | null>(null);
    const startRef = useRef(start);
    useEffect(() => { startRef.current = start; }, [start]);

    const { state, services } = gate;
    useEffect(() => {
        const started = startedRef.current;
        const locked = state === 'locked' ? services.filter(service => connectedServices.includes(service)) : [];
        // A group that left the gate, or lost its connection, starts again the next time it can. Not
        // one that is still held while the followed sequence has it: that run is its start.
        const inSequence = (service: string) =>
            state === 'locked' && services.includes(service) && !!followedSequence?.includes(service);
        for (const service of lockedRef.current) {
            if (!locked.includes(service) && !inSequence(service)) started.delete(service);
        }
        // That ends with the sequence: a group still held but not connected then starts once it is.
        if (!followedSequence && state === 'locked') {
            for (const service of seenSequenceRef.current ?? []) {
                if (services.includes(service) && !locked.includes(service)) started.delete(service);
            }
        }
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

    // The groups started in their current lock. Unlike `startedRef` a group stays here when it loses
    // its connection, and goes only when it leaves the gate. After the effect above, so a start it
    // just made counts.
    const [ranGroups, setRanGroups] = useState<string[]>([]);
    useEffect(() => {
        const gated = state === 'locked' ? services : [];
        setRanGroups(previous => {
            const next = gated.filter(service => previous.includes(service) || startedRef.current.has(service));
            return next.join('|') === previous.join('|') ? previous : next;
        });
    }, [state, services, connectedServices, held, followedSequence]);
    // Read against the groups locked now: in the render in which one leaves, it no longer counts.
    const ran = state === 'locked' ? services.filter(service => ranGroups.includes(service)) : [];

    const allowStart = useCallback((service: string) => { startedRef.current.delete(service); }, []);
    const retry = useCallback((): boolean => {
        const ready = lockedRef.current;
        if (ready.length === 0) return false;
        ready.forEach(service => startedRef.current.add(service));
        requestedRef.current = ready;
        void startRef.current(ready);
        return true;
    }, []);
    return { allowStart, retry, ran };
}
