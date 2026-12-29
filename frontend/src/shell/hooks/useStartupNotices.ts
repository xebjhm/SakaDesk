import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { dismissSetAside, getSetAside } from '../../core/persistence/appStateApi';
import { persisted } from '../../core/persistence/persisted';
import { breadcrumbCode } from '../../utils/breadcrumbCode';
import { clientLog } from '../../utils/clientLog';
import { useAppSettings } from './useSettings';

/**
 * `held`: the saved preferences cannot be read yet. The others are the backend's kinds: the file was
 * set aside (`_partial`: what could be read was carried over; `_copy_missing`: the file set aside
 * was gone before that), or, with `_run_only`, it could not
 * even be moved and what changes in this run may not be kept.
 */
export type StartupNoticeId =
    | 'held' | 'settings' | 'settings_run_only'
    | 'app_state' | 'app_state_partial' | 'app_state_copy_missing' | 'app_state_run_only';

/** The set-aside kinds the user is told about; the other files need no word. */
const TOLD: readonly StartupNoticeId[] = [
    'settings', 'settings_run_only',
    'app_state', 'app_state_partial', 'app_state_copy_missing', 'app_state_run_only',
];

/**
 * What the user should know about this start, and a function that dismisses what is shown now.
 * The set-aside kinds are asked for once, after the first settings answer: reading the settings
 * is what sets a damaged settings file aside. No polling. The backend remembers `settings` across
 * restarts until it is dismissed, so a dismissal is sent there.
 */
export function useStartupNotices(): { notices: StartupNoticeId[]; dismiss: () => void } {
    const held = useSyncExternalStore(persisted.onPrefsUnavailableChange, persisted.prefsUnavailable);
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

    const all: StartupNoticeId[] = held ? ['held', ...setAside] : setAside;
    const notices = all.filter((id) => !dismissed.includes(id));
    const shown = notices.join();
    const dismiss = useCallback(() => {
        const read = shown.split(',') as StartupNoticeId[];
        setDismissed((prev) => [...prev, ...read]);
        const kinds = read.filter((id) => id !== 'held');
        if (kinds.length === 0) return;
        // Not remembered: the notice comes back at the next start, which does no harm.
        dismissSetAside(kinds).catch((e) => clientLog('poll_failed', { key: 'set_aside_dismiss', error_type: breadcrumbCode(e) }));
    }, [shown]);
    return { notices, dismiss };
}
