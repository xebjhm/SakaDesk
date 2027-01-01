/**
 * Fetches `/api/sync/first-status` and holds the first-sync gate decision
 * (`decideGate` in `../firstSyncGate`).
 *
 * It asks once the sign-in check is complete, again when the signed-in groups or
 * `isConfigured` change, and on `refresh()`. Only one request is out at a time,
 * so answers apply in the order they were asked. A call that arrives while one
 * is out makes another request after it, and resolves only when that one has
 * been answered (or has failed).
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

interface Answer {
    /** The last successful response; null when none has arrived or the last request failed. */
    status: FirstStatusResponse | null;
    failed: boolean;
    /** `isConfigured` when the request was made: an answer from before a change is not used. */
    askedAs: boolean;
}

const CHECKING: GateDecision = { state: 'checking', services: [], leftOutRooms: {} };

export function useFirstSyncGate({ authCheckComplete, isConfigured, connectedServices }: {
    authCheckComplete: boolean;
    isConfigured: boolean | null;
    connectedServices: string[];
}): GateDecision & { refresh: () => Promise<void> } {
    const [answer, setAnswer] = useState<Answer | null>(null);
    const unmountSignal = useUnmountSignal();
    // By content, not identity: a new array with the same groups asks nothing.
    const connectedKey = connectedServices.join('|');

    const ready = authCheckComplete && isConfigured !== null;
    const readyRef = useRef(ready);
    const isConfiguredRef = useRef(isConfigured);
    readyRef.current = ready;
    isConfiguredRef.current = isConfigured;

    /** Counts the calls to `refresh`; the loop runs until it has served the latest. */
    const wantedRef = useRef(0);
    const runningRef = useRef<Promise<void> | null>(null);

    const refresh = useCallback((): Promise<void> => {
        if (!readyRef.current) return Promise.resolve();
        wantedRef.current += 1;
        if (runningRef.current) return runningRef.current;

        const run = async () => {
            let served: number;
            do {
                served = wantedRef.current;
                const askedAs = isConfiguredRef.current === true;
                const result = await pollJson<FirstStatusResponse>('first_sync_status', '/api/sync/first-status', {
                    signal: unmountSignal(),
                    // The backend may read the archive before it answers, and a
                    // timeout here would open the gate at start-up.
                    timeoutMs: SIDEBAR_POLL_TIMEOUT_MS,
                    // Never `skipped`: this hook does not overlap its own requests.
                    replace: true,
                });
                if (result.status === 'ok') {
                    setAnswer({ status: result.data, failed: false, askedAs });
                } else if (result.status !== 'aborted') {
                    setAnswer({ status: null, failed: true, askedAs });
                }
            } while (served !== wantedRef.current);
            runningRef.current = null;
        };
        runningRef.current = run();
        return runningRef.current;
    }, [unmountSignal]);

    useEffect(() => {
        void refresh();
    }, [ready, isConfigured, connectedKey, refresh]);

    /** The last committed decision: what `decideGate` holds on to. */
    const previousRef = useRef<GateDecision>();
    const usable = answer && answer.askedAs === isConfigured ? answer : null;
    const decision = useMemo(
        () => ready
            ? decideGate({
                status: usable?.status ?? null,
                failed: usable?.failed ?? false,
                connectedServices: connectedKey ? connectedKey.split('|') : [],
                isConfigured: isConfigured === true,
                previous: previousRef.current,
            })
            : CHECKING,
        [ready, isConfigured, connectedKey, usable],
    );

    const loggedRef = useRef<string>();
    /** The gate is locked on an earlier answer: the latest request failed or answered `unknown`. */
    const keptRef = useRef(false);
    useEffect(() => {
        previousRef.current = decision;
        if (decision.state === 'checking') return;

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
        let state: string = decision.state === 'open' ? 'opened' : decision.state;
        let reason: string | undefined;
        if (decision.state === 'open' && isConfigured) {
            if (usable?.failed) reason = 'status_failed';
            else if (connectedKey.split('|').some(s => usable?.status?.services[s]?.status === 'unknown')) {
                reason = 'status_unknown';
            }
            if (reason) state = 'unknown';
        }
        if (loggedRef.current === state) return;
        loggedRef.current = state;
        clientLog('first_sync_gate', { state, services: decision.services.length, ...(reason && { reason }) });
    }, [decision, isConfigured, connectedKey, usable]);

    return useMemo(() => ({ ...decision, refresh }), [decision, refresh]);
}
