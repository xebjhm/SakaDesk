/**
 * Fetches `/api/sync/first-status` and holds the first-sync gate decision
 * (`decideGate` in `../firstSyncGate`).
 *
 * It asks once the sign-in check is complete, again when the signed-in groups or
 * `isConfigured` or `outputDir` change, and on `refresh()`. Only one request is out at a time,
 * so answers apply in the order they were asked. A call that arrives while one
 * is out makes another request after it, and resolves only when that one has
 * been answered (or has failed).
 *
 * While the gate is open only because the status could not be told, it asks again by itself
 * (`UNCLEAR_RETRY_DELAYS_MS`) until an answer is definite.
 *
 * One `first_sync_gate` breadcrumb per change of what the gate shows, and one each time a locked
 * gate starts to be held only because the status could not be told (`state: locked` with a `reason`).
 *
 * @module useFirstSyncGate
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { clientLog } from '../../utils/clientLog';
import { pollJson, SIDEBAR_POLL_TIMEOUT_MS, useUnmountSignal } from '../../utils/pollJson';
import { decideGate, type FirstStatusResponse, type GateDecision } from '../firstSyncGate';

/** How a `refresh()` ended: `failed` when the status could not be read (or may not be asked for yet). */
export type StatusRead = 'answered' | 'failed';

/** Waits before each new try, each from the unclear answer before it. After the last one only a `refresh()` asks. */
export const UNCLEAR_RETRY_DELAYS_MS = [5_000, 15_000, 60_000] as const;

interface Answer {
    /** The last successful response; null when none has arrived or the last request failed. */
    status: FirstStatusResponse | null;
    failed: boolean;
    /** `isConfigured` when the request was made: an answer from before a change is not used. */
    askedAs: boolean;
    /** `outputDir` when the request was made: an answer about another folder is not used either. */
    askedFor: string | null;
}

const CHECKING: GateDecision = { state: 'checking', services: [], leftOutRooms: {} };

export function useFirstSyncGate({ authCheckComplete, isConfigured, outputDir = null, connectedServices }: {
    authCheckComplete: boolean;
    isConfigured: boolean | null;
    /** The saved output folder. */
    outputDir?: string | null;
    /** The signed-in groups, also those that cannot sync just now. */
    connectedServices: string[];
}): GateDecision & { refresh: () => Promise<StatusRead> } {
    const [answer, setAnswer] = useState<Answer | null>(null);
    const unmountSignal = useUnmountSignal();
    // By content, not identity: a new array with the same groups asks nothing.
    const connectedKey = connectedServices.join('|');

    const ready = authCheckComplete && isConfigured !== null;
    const readyRef = useRef(ready);
    const isConfiguredRef = useRef(isConfigured);
    readyRef.current = ready;
    isConfiguredRef.current = isConfigured;
    const outputDirRef = useRef(outputDir);
    outputDirRef.current = outputDir;

    /** Counts the calls to `refresh`; the loop runs until it has served the latest. */
    const wantedRef = useRef(0);
    const runningRef = useRef<Promise<StatusRead> | null>(null);

    const refresh = useCallback((): Promise<StatusRead> => {
        if (!readyRef.current) return Promise.resolve('failed');
        wantedRef.current += 1;
        if (runningRef.current) return runningRef.current;

        const run = async (): Promise<StatusRead> => {
            let served: number;
            let read: StatusRead;
            do {
                served = wantedRef.current;
                const askedAs = isConfiguredRef.current === true;
                const askedFor = outputDirRef.current;
                const result = await pollJson<FirstStatusResponse>('first_sync_status', '/api/sync/first-status', {
                    signal: unmountSignal(),
                    // The backend may read the archive before it answers, and a
                    // timeout here would open the gate at start-up.
                    timeoutMs: SIDEBAR_POLL_TIMEOUT_MS,
                    // Never `skipped`: this hook does not overlap its own requests.
                    replace: true,
                });
                read = result.status === 'ok' ? 'answered' : 'failed';
                if (result.status === 'ok') {
                    setAnswer({ status: result.data, failed: false, askedAs, askedFor });
                } else if (result.status !== 'aborted') {
                    setAnswer({ status: null, failed: true, askedAs, askedFor });
                }
            } while (served !== wantedRef.current);
            runningRef.current = null;
            return read;
        };
        runningRef.current = run();
        return runningRef.current;
    }, [unmountSignal]);

    useEffect(() => {
        void refresh();
    }, [ready, isConfigured, outputDir, connectedKey, refresh]);

    /** The last committed decision: what `decideGate` holds on to. */
    const previousRef = useRef<GateDecision>();
    const asked = answer && answer.askedAs === isConfigured ? answer : null;
    const usable = asked && asked.askedFor === outputDir ? asked : null;
    // Only the folder changed: what the gate shows stays until the new folder's answer is there.
    const folderChanged = asked !== null && usable === null;
    const decision = useMemo(
        () => ready
            ? folderChanged && previousRef.current ? previousRef.current : decideGate({
                status: usable?.status ?? null,
                failed: usable?.failed ?? false,
                connectedServices: connectedKey ? connectedKey.split('|') : [],
                isConfigured: isConfigured === true,
                previous: previousRef.current,
            })
            : CHECKING,
        [ready, isConfigured, connectedKey, usable, folderChanged],
    );

    /** Set while the gate is open only because the status could not be told. */
    let openReason: 'status_failed' | 'status_unknown' | undefined;
    if (decision.state === 'open' && isConfigured && !folderChanged) {
        if (usable?.failed) openReason = 'status_failed';
        else if (connectedKey.split('|').some(s => usable?.status?.services[s]?.status === 'unknown')) openReason = 'status_unknown';
    }

    const loggedRef = useRef<string>();
    /** The gate is locked on an earlier answer: the latest request failed or answered `unknown`. */
    const keptRef = useRef(false);
    useEffect(() => {
        previousRef.current = decision;
        if (decision.state === 'checking' || folderChanged) return;

        let keptReason: string | undefined;
        if (decision.state === 'locked') {
            if (usable?.failed) keptReason = 'status_failed';
            else if (decision.services.some(s => usable?.status?.services[s]?.status === 'unknown')) keptReason = 'status_unknown';
        }
        if (keptReason && !keptRef.current) {
            clientLog('first_sync_gate', { state: 'locked', services: decision.services.length, reason: keptReason });
        }
        keptRef.current = keptReason !== undefined;

        // The log's `unknown`: open only because the status could not be told.
        const state = openReason ? 'unknown' : decision.state === 'open' ? 'opened' : decision.state;
        if (loggedRef.current === state) return;
        loggedRef.current = state;
        clientLog('first_sync_gate', { state, services: decision.services.length, ...(openReason && { reason: openReason }) });
    }, [decision, usable, folderChanged, openReason]);

    /** How many of the waits are used up; starts again after a definite answer. */
    const retriesRef = useRef(0);
    useEffect(() => {
        if (!openReason) {
            retriesRef.current = 0;
            return;
        }
        const tried = retriesRef.current;
        if (tried >= UNCLEAR_RETRY_DELAYS_MS.length) {
            if (tried === UNCLEAR_RETRY_DELAYS_MS.length) {
                retriesRef.current += 1; // said once
                clientLog('poll_gave_up', { key: 'first_sync_status', count: tried });
            }
            return;
        }
        // `usable` is a new object for every answer: each unclear one starts the next wait.
        const timer = setTimeout(() => {
            retriesRef.current += 1;
            clientLog('poll_retry', { key: 'first_sync_status', count: retriesRef.current });
            void refresh();
        }, UNCLEAR_RETRY_DELAYS_MS[tried]);
        return () => clearTimeout(timer);
    }, [openReason, usable, refresh]);

    return useMemo(() => ({ ...decision, refresh }), [decision, refresh]);
}
