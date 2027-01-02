import { useCallback, useEffect, useRef, useState } from 'react';
import { patchPrefs } from '../../core/persistence/appStateApi';
import { persisted } from '../../core/persistence/persisted';
import { useAppStore } from '../../store/appStore';
import { breadcrumbCode } from '../../utils/breadcrumbCode';
import { clientLog } from '../../utils/clientLog';
import type { AuthStatusSnapshot } from '../context/AuthContext';

/** The saved bundle that holds the selected groups (the store's `persist` name). */
const SELECTION_PREF = 'sakadesk-app-state';

/** Wait before each new try to save the selection. */
const SAVE_RETRY_DELAYS_MS = [500, 2000] as const;

/** The backend has no usable sign-in for this group. A token it is still renewing counts as signed in. */
export function needsSignIn(status: AuthStatusSnapshot[string] | undefined): boolean {
    if (status?.authenticated) return false;
    return !(status?.token_expired && !status.session_expired);
}

/** Save the current selection now, not at the end of the write queue's delay (which sends it again, harmlessly). False when it could not be saved; never rejects. */
async function saveSelection(): Promise<boolean> {
    for (let attempt = 0; ; attempt++) {
        const bundle = persisted.getPref<string | null>(SELECTION_PREF, null);
        if (bundle === null) return false;
        try {
            await patchPrefs({ [SELECTION_PREF]: bundle });
            return true;
        } catch (err) {
            clientLog('auth_recheck_failed', { phase: 'added', reason: 'not_saved', error_type: breadcrumbCode(err) });
            if (attempt >= SAVE_RETRY_DELAYS_MS.length) return false;
            await new Promise((resolve) => setTimeout(resolve, SAVE_RETRY_DELAYS_MS[attempt]));
        }
    }
}

interface AddedServicesOptions {
    /** The app shows its first screen: from here on, a new group in the selection was added by the user. */
    ready: boolean;
    /** The saved prefs were read. Until then nothing is saved: it would overwrite them. */
    prefsLoaded: boolean;
    checkAuth: () => Promise<AuthStatusSnapshot | null>;
}

/**
 * The sign-in state of groups added while the app runs, whichever way they were added.
 *
 * The backend's status reads a group that is not in the saved selection as not signed in. So after
 * a group is added the selection is saved and the status is read again: a group whose sign-in is
 * still stored then reads connected, and is never asked for a login that would replace it.
 */
export function useAddedServices({ ready, prefsLoaded, checkAuth }: AddedServicesOptions) {
    const selectedServices = useAppStore((s) => s.selectedServices);
    const knownRef = useRef<readonly string[] | null>(null);
    const prefsLoadedRef = useRef(prefsLoaded);
    prefsLoadedRef.current = prefsLoaded;
    const [connectPromptService, setConnectPromptService] = useState<string | null>(null);
    // The selected groups whose sign-in state the last status could tell; null before the first screen.
    const [checkedServices, setCheckedServices] = useState<readonly string[] | null>(null);

    // Whether the saved prefs were loaded when the effect below last ran (null: it has not run).
    const wasLoadedRef = useRef<boolean | null>(null);

    /**
     * Save the selection, then read the status: the answer covers every group on the rail. Null
     * (unknown) when the check failed or the selection is not saved, as a new group then reads as
     * not signed in whatever is stored.
     */
    const checkAfterSave = useCallback(async () => {
        if (!prefsLoadedRef.current) return null;
        const asked = useAppStore.getState().selectedServices;
        const saved = await saveSelection();
        const statuses = await checkAuth();
        if (!saved || !statuses) return null;
        // A group added or removed while this was out keeps its own state.
        const selected = useAppStore.getState().selectedServices;
        setCheckedServices((checked) => selected.filter((s) => asked.includes(s) || checked?.includes(s)));
        return statuses;
    }, [checkAuth]);

    useEffect(() => {
        if (!ready) return;
        const known = knownRef.current;
        knownRef.current = selectedServices;
        // A group that leaves the selection is a new one when it is added again.
        setCheckedServices((checked) => (known === null || checked === null ? selectedServices : checked.filter((s) => selectedServices.includes(s))));
        const added = known === null ? [] : selectedServices.filter((s) => !known.includes(s));
        // Groups added while the saved prefs were unread are checked once those are loaded.
        const recovered = wasLoadedRef.current === false && prefsLoaded;
        wasLoadedRef.current = prefsLoaded;
        if (added.length === 0 && !recovered) return;
        void checkAfterSave().then((statuses) => {
            const { freshlyAddedService, setFreshlyAddedService } = useAppStore.getState();
            if (!freshlyAddedService || !added.includes(freshlyAddedService)) return;
            // An unknown status asks for nothing: a login could replace a working one.
            if (statuses && needsSignIn(statuses[freshlyAddedService])) setConnectPromptService(freshlyAddedService);
            else setFreshlyAddedService(null);
        });
    }, [ready, prefsLoaded, selectedServices, checkAfterSave]);

    const closeConnectPrompt = useCallback(() => {
        setConnectPromptService(null);
        useAppStore.getState().setFreshlyAddedService(null);
    }, []);

    return {
        /** The group added with the picker that has no usable sign-in: ask to connect it. */
        connectPromptService,
        closeConnectPrompt,
        checkAfterSave,
        /** False for an added group until a status has told whether it has a sign-in: until then it reads as not signed in. */
        isSignInChecked: (service: string) => checkedServices === null || checkedServices.includes(service),
    };
}
