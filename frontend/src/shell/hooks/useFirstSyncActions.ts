/**
 * The buttons of the first-sync screen: try again, sign in again, report, sign out of the group on
 * show, and quit. It holds what those need between a press and its result (the sign-out question,
 * the quit that was asked for) and drops it when the gate opens. Each press leaves one
 * `gate_action` breadcrumb (a sign-out: when it is confirmed, not when the question opens); a sign-out
 * or a quit that did not happen leaves another with its `outcome`.
 *
 * @module useFirstSyncActions
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { clientLog } from '../../utils/clientLog';

/** An app that is still here this long after it was asked to quit did not quit. */
export const QUIT_WAIT_MS = 10_000;

interface SignOutQuestion {
    service: string;
    busy: boolean;
    failed: boolean;
}

export function useFirstSyncActions({ lockedServices, service, retry, signIn, report, signOut }: {
    /** The groups the sync screen holds; empty while it is not on show. */
    lockedServices: string[];
    /** The group on show: the one that "sign in again" and "sign out" mean. */
    service: string | null;
    retry: () => void;
    signIn: (service: string) => void;
    report: () => void;
    /** Ends the group's sync and its sign-in. False when it is still signed in. */
    signOut: (service: string) => Promise<boolean>;
}) {
    const [question, setQuestion] = useState<SignOutQuestion | null>(null);
    const [quit, setQuit] = useState<'idle' | 'busy' | 'unavailable'>('idle');
    const quitTimerRef = useRef<ReturnType<typeof setTimeout>>();

    const locked = lockedServices.length > 0;
    // A group that left meanwhile (its sync completed) has nothing to ask any more.
    const asked = question && lockedServices.includes(question.service) ? question : null;
    useEffect(() => {
        if (question && !asked) setQuestion(null);
    }, [question, asked]);
    useEffect(() => {
        if (!locked) setQuit('idle');
        return () => clearTimeout(quitTimerRef.current);
    }, [locked]);

    const onQuit = useCallback(async () => {
        clientLog('gate_action', { action: 'quit' });
        setQuit('busy');
        const failed = (reason: string) => {
            clearTimeout(quitTimerRef.current);
            clientLog('gate_action', { action: 'quit', outcome: 'unavailable', reason });
            setQuit('unavailable');
        };
        clearTimeout(quitTimerRef.current);
        quitTimerRef.current = setTimeout(() => failed('timeout'), QUIT_WAIT_MS);
        try {
            const res = await fetch('/api/app/quit', { method: 'POST' });
            if (!res.ok) failed(`http_${res.status}`);
        } catch {
            failed('unreachable');
        }
    }, []);

    const confirmSignOut = async () => {
        if (!asked || asked.busy) return;
        clientLog('gate_action', { action: 'sign_out' });
        setQuestion({ service: asked.service, busy: true, failed: false });
        const done = await signOut(asked.service);
        if (!done) clientLog('gate_action', { action: 'sign_out', outcome: 'failed' });
        setQuestion(done ? null : { service: asked.service, busy: false, failed: true });
    };

    return {
        onRetry: () => {
            clientLog('gate_action', { action: 'retry' });
            retry();
        },
        onSignIn: () => {
            if (service === null) return;
            clientLog('gate_action', { action: 'sign_in' });
            signIn(service);
        },
        onReport: () => {
            clientLog('gate_action', { action: 'report' });
            report();
        },
        onSignOut: () => {
            if (service === null) return;
            setQuestion({ service, busy: false, failed: false });
        },
        onQuit: () => void onQuit(),
        quit,
        /** The sign-out question, while it is asked. */
        signOutQuestion: asked && { ...asked, onConfirm: () => void confirmSignOut(), onCancel: () => setQuestion(null) },
    };
}
