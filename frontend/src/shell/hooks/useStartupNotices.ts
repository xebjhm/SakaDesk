import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { dismissSetAside, getSetAside } from '../../core/persistence/appStateApi';
import { persisted } from '../../core/persistence/persisted';
import { breadcrumbCode } from '../../utils/breadcrumbCode';
import { clientLog } from '../../utils/clientLog';
import { useAppSettings } from './useSettings';

/**
 * `held`: the saved preferences cannot be read yet. `sign_in_run_only`: some service's sign-in
 * of this run works now and, as far as the page knows, is not stored (`noteSignInRunOnly`, until
 * `noteSignInStored` or `noteSignedOut` for the same service). The others are the backend's
 * kinds: the file was set aside (`_partial`: what could be read was carried over;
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

/**
 * The page's one record of the sign-ins of this run that are not stored: the services whose last
 * sign-in of this run worked and, as far as the page knows, was not stored. It lasts as long as
 * the page: nothing is saved. A service leaves it in two ways: a later sign-in of it is stored
 * (`noteSignInStored`, from the sign-in dialog), or the page learns that it is no longer signed
 * in (`noteSignedOut`): from the group rail after the service was removed, and from the auth
 * provider when a status answer calls it signed out (its session expired, or no sign-in of it is
 * left), when a renewal finds no sign-in of it, and when sync reports that its session ended. A
 * status read that fails, or whose answer leaves the question open (the token is being renewed,
 * the stored sign-in cannot be read), takes nothing out. The page is told of an ended session at
 * those moments only: until one of them comes, the service stays in the record. A service that
 * left it comes back only with a later sign-in that is not stored.
 *
 * It is for the start-up notice's line, which says of the services in it that they are signed in
 * for now and may be asked again. The sign-in dialog reads it too (`useSignInRunOnly`).
 */
const unstoredSignIns = new Set<string>();
/**
 * Run-wide, for the sign-in dialog only: the last sign-in of this run that worked was, as far as
 * the page knows, not stored. It answers another question than the record: not "who is signed in
 * without a stored sign-in", but "has anything told the page that the store takes sign-ins
 * again". The page goes by what `noteSignInStored` is called for, which is not always proof (see
 * there). The store is one for the machine, so `noteSignInRunOnly` sets it for whichever service, and only
 * `noteSignInStored`, for whichever service, sets it back. A service that leaves the record
 * another way (`noteSignedOut`: its session ended, or it was removed) and a dismissed line leave
 * it set, so the dialog does not go back to saying that sign-ins are stored. Neither of the two
 * follows from the other: after a stored sign-in of another service the flag is not set while the
 * record still holds a service, so the dialog reads both. The notice does not read the flag.
 */
let lastSignInNotStored = false;
/** The notice's line about them was dismissed. Never set back in a run (only by the test reset). */
let signInLineDismissed = false;
const signInListeners = new Set<() => void>();
const subscribeSignIn = (listener: () => void) => {
    signInListeners.add(listener);
    return () => { signInListeners.delete(listener); };
};
const getSignInRunOnly = () => unstoredSignIns.size > 0;
const getSignInLine = () => unstoredSignIns.size > 0 && !signInLineDismissed;
const getLastSignInNotStored = () => lastSignInNotStored;

function signInRecordChanged(): void {
    for (const listener of Array.from(signInListeners)) listener();
}

/** Takes `service` out of the record; one that is not in it changes nothing. */
function leaveRecord(service: string): void {
    if (unstoredSignIns.delete(service)) signInRecordChanged();
}

/**
 * A sign-in of `service` worked and, as far as the page knows, was not stored: it is held for
 * this run only. The service is in the record until `noteSignInStored` or `noteSignedOut` is
 * called for it, and the run-wide flag is set until `noteSignInStored` is called for any service.
 */
export function noteSignInRunOnly(service: string): void {
    if (unstoredSignIns.has(service) && lastSignInNotStored) return;
    unstoredSignIns.add(service);
    lastSignInNotStored = true;
    signInRecordChanged();
}

/**
 * A sign-in of `service` worked and, as far as the page knows, was stored: the service is no
 * longer in the record, and the run-wide flag is set back, whichever service set it. The dialog
 * also calls this for a sign-in that has no answer to read (cancelled, and completed anyway)
 * unless the store read as unavailable when it began, so "stored" is then an inference.
 */
export function noteSignInStored(service: string): void {
    const left = unstoredSignIns.delete(service);
    if (!left && !lastSignInNotStored) return;
    lastSignInNotStored = false;
    signInRecordChanged();
}

/**
 * `service` is no longer signed in: it was removed and its sign-in deleted (the group rail), or
 * the page learned that its session ended (the auth provider: a status answer, a renewal that
 * found no sign-in of it, or sync's report). No sign-in of it is held for this run any more, so
 * it is no longer in the record. The run-wide flag stays as it is: nothing was stored.
 */
export function noteSignedOut(service: string): void {
    leaveRecord(service);
}

/** Whether the record holds a service: some sign-in of this run is, as far as the page knows, not stored. */
export function useSignInRunOnly(): boolean {
    return useSyncExternalStore(subscribeSignIn, getSignInRunOnly);
}

/**
 * The run-wide flag: whether the last sign-in of this run that worked was, as far as the page
 * knows, not stored. For the sign-in dialog, which does not say that sign-ins are stored while it
 * holds. Unlike `useSignInRunOnly` it stays true when that service is no longer signed in, and it
 * is false again after a stored sign-in of any service.
 */
export function useLastSignInNotStored(): boolean {
    return useSyncExternalStore(subscribeSignIn, getLastSignInNotStored);
}

/** The notice's line was dismissed: it is out of the notice for the rest of the run. */
function dismissSignInLine(): void {
    if (signInLineDismissed) return;
    signInLineDismissed = true;
    signInRecordChanged();
}

/**
 * Test-only: the next test starts as a run with an empty record, no dismissed line and the
 * run-wide flag not set.
 */
export function resetSignInRunOnly(): void {
    unstoredSignIns.clear();
    signInLineDismissed = false;
    lastSignInNotStored = false;
    signInRecordChanged();
}

/**
 * What the user should know about this start, and a function that dismisses what is shown now.
 * The set-aside kinds are asked for once, after the first settings answer: reading the settings
 * is what sets a damaged settings file aside. No polling. The backend remembers `settings` across
 * restarts until it is dismissed, so a dismissal is sent there. A dismissed `held` or set-aside
 * line stays out of the list for as long as the component using this hook stays mounted.
 *
 * `sign_in_run_only` comes after them, while the record of sign-ins that are not stored holds a
 * service. The sign-in dialog puts a service in (`noteSignInRunOnly`); the dialog takes it out
 * after a stored sign-in of it (`noteSignInStored`), and `noteSignedOut` once it is no longer
 * signed in: called by the group rail after the service was removed, and by the auth provider
 * when its session ended (a status answer that calls it signed out, a renewal that finds no
 * sign-in of it, sync's report). Once the line was dismissed it stays out for the rest of the run:
 * not for a later sign-in of another service that is not stored, and not when the component is
 * mounted anew. When the record empties while the line is listed, the line goes; not
 * dismissed, it is listed again when a later sign-in is not stored. One
 * `startup_notice` breadcrumb (kind and phase codes only; the other lines log none) is logged
 * each time it starts to be in the returned list (`shown`) and each time it leaves the list
 * because the record emptied (`withdrawn`); a dismissal logs none. The run-wide flag beside the
 * record (`useLastSignInNotStored`, for the sign-in dialog) is not read here: it changes nothing
 * about when the line shows or goes.
 */
export function useStartupNotices(): { notices: StartupNoticeId[]; dismiss: () => void } {
    const held = useSyncExternalStore(persisted.onPrefsUnavailableChange, persisted.prefsUnavailable);
    const signInLine = useSyncExternalStore(subscribeSignIn, getSignInLine);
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

    const unread: StartupNoticeId[] = [...(held ? ['held' as const] : []), ...setAside];
    const notices: StartupNoticeId[] = [
        ...unread.filter((id) => !dismissed.includes(id)),
        ...(signInLine ? ['sign_in_run_only' as const] : []),
    ];
    const shown = notices.join();
    const signInWasListed = useRef(false);
    useEffect(() => {
        if (signInLine) clientLog('startup_notice', { kind: 'sign_in_run_only', phase: 'shown' });
        // Left the list without a dismissal: the record emptied.
        else if (signInWasListed.current && !signInLineDismissed) clientLog('startup_notice', { kind: 'sign_in_run_only', phase: 'withdrawn' });
        signInWasListed.current = signInLine;
    }, [signInLine]);
    const dismiss = useCallback(() => {
        const read = shown.split(',') as StartupNoticeId[];
        // The sign-in line's dismissal is kept with its record, for the run.
        setDismissed((prev) => [...prev, ...read.filter((id) => id !== 'sign_in_run_only')]);
        if (read.includes('sign_in_run_only')) dismissSignInLine();
        const kinds = read.filter((id) => !FROM_PAGE.includes(id));
        if (kinds.length === 0) return;
        // Not remembered: the notice comes back at the next start, which does no harm.
        dismissSetAside(kinds).catch((e) => clientLog('poll_failed', { key: 'set_aside_dismiss', error_type: breadcrumbCode(e) }));
    }, [shown]);
    return { notices, dismiss };
}
