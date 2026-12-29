import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { dismissSetAside, getSetAside } from '../../core/persistence/appStateApi';
import { persisted } from '../../core/persistence/persisted';
import { breadcrumbCode } from '../../utils/breadcrumbCode';
import { clientLog } from '../../utils/clientLog';
import { useAppSettings } from './useSettings';

/**
 * `held`: the saved preferences cannot be read yet. `sign_in_run_only`: `noteSignInRunOnly` was
 * called in this run (a sign-in works now and is held for this run only). The others are the
 * backend's kinds: the file was set aside (`_partial`: what could be read was carried over;
 * `_copy_missing`: the file set aside was gone before that), or, with `settings_run_only` and
 * `app_state_run_only`, it could not even be moved and what changes in this run may not be kept.
 */
export type StartupNoticeId =
    | 'held' | 'settings' | 'settings_run_only'
    | 'app_state' | 'app_state_partial' | 'app_state_copy_missing' | 'app_state_run_only'
    | 'sign_in_run_only';

/** The set-aside kinds the user is told about; the other files need no word. */
const TOLD: readonly StartupNoticeId[] = [
    'settings', 'settings_run_only',
    'app_state', 'app_state_partial', 'app_state_copy_missing', 'app_state_run_only',
];

/** The lines this page raises itself. The backend keeps no record of them, so their dismissal is not sent to it. */
const FROM_PAGE: readonly StartupNoticeId[] = ['held', 'sign_in_run_only'];

let signInRunOnly = false;
const signInListeners = new Set<() => void>();
const subscribeSignIn = (listener: () => void) => {
    signInListeners.add(listener);
    return () => { signInListeners.delete(listener); };
};
const getSignInRunOnly = () => signInRunOnly;

function setSignInRunOnly(next: boolean): void {
    if (signInRunOnly === next) return;
    signInRunOnly = next;
    for (const listener of Array.from(signInListeners)) listener();
}

/**
 * A sign-in worked and, as far as the page knows, was not stored: it is held for this run only.
 * From this call on, `useSignInRunOnly` is true and the notice has its line about it
 * (`sign_in_run_only`, until that line is dismissed). Only the test reset sets it back.
 */
export function noteSignInRunOnly(): void {
    setSignInRunOnly(true);
}

/** Whether `noteSignInRunOnly` was called in this run. */
export function useSignInRunOnly(): boolean {
    return useSyncExternalStore(subscribeSignIn, getSignInRunOnly);
}

/** Test-only: the next test starts as a run in which `noteSignInRunOnly` was not called. */
export function resetSignInRunOnly(): void {
    setSignInRunOnly(false);
}

/**
 * What the user should know about this start, and a function that dismisses what is shown now.
 * The set-aside kinds are asked for once, after the first settings answer: reading the settings
 * is what sets a damaged settings file aside. No polling. The backend remembers `settings` across
 * restarts until it is dismissed, so a dismissal is sent there. `sign_in_run_only` comes after
 * them, from `noteSignInRunOnly`; each time it starts to be in the returned list, one
 * `startup_notice` breadcrumb is logged (kind and phase codes only; the other lines log none).
 * A dismissed line stays out of the list for as long as the component using this hook stays
 * mounted.
 */
export function useStartupNotices(): { notices: StartupNoticeId[]; dismiss: () => void } {
    const held = useSyncExternalStore(persisted.onPrefsUnavailableChange, persisted.prefsUnavailable);
    const signIn = useSignInRunOnly();
    const settingsRead = useAppSettings() !== null;
    const [setAside, setSetAside] = useState<StartupNoticeId[]>([]);
    const [dismissed, setDismissed] = useState<readonly StartupNoticeId[]>([]);

    useEffect(() => {
        if (!settingsRead) return;
        let unmounted = false;
        getSetAside()
            .then(({ kinds }) => {
                if (!unmounted) setSetAside(TOLD.filter((kind) => kinds.includes(kind)));
            })
            .catch((e) => {
                if (!unmounted) clientLog('poll_failed', { key: 'set_aside', error_type: breadcrumbCode(e) });
            });
        return () => { unmounted = true; };
    }, [settingsRead]);

    const all: StartupNoticeId[] = [
        ...(held ? ['held' as const] : []),
        ...setAside,
        ...(signIn ? ['sign_in_run_only' as const] : []),
    ];
    const notices = all.filter((id) => !dismissed.includes(id));
    const shown = notices.join();
    const signInShown = notices.includes('sign_in_run_only');
    useEffect(() => {
        if (signInShown) clientLog('startup_notice', { kind: 'sign_in_run_only', phase: 'shown' });
    }, [signInShown]);
    const dismiss = useCallback(() => {
        const read = shown.split(',') as StartupNoticeId[];
        setDismissed((prev) => [...prev, ...read]);
        const kinds = read.filter((id) => !FROM_PAGE.includes(id));
        if (kinds.length === 0) return;
        // Not remembered: the notice comes back at the next start, which does no harm.
        dismissSetAside(kinds).catch((e) => clientLog('poll_failed', { key: 'set_aside_dismiss', error_type: breadcrumbCode(e) }));
    }, [shown]);
    return { notices, dismiss };
}
