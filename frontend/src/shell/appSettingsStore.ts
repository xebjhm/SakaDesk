import { useEffect, useState } from 'react';
import { createStore } from 'zustand';
import type { AppSettings } from '../features/messages/MessagesFeature';

/**
 * The one copy of the app settings the page holds. `useSettings` loads and saves it, and empties
 * it on unmount, so only one component (App) may mount that hook. Components read it with
 * `useAppSettings`.
 */
export const appSettingsStore = createStore<{ appSettings: AppSettings | null }>()(() => ({ appSettings: null }));

/**
 * The current app settings, for a component they are not passed to (the rail's UpgradeIcon).
 *
 * Follows the store through ordinary React state, not `useSyncExternalStore` (zustand's `useStore`):
 * React renders an external store change before the code that awaits `saveSettings` goes on. The
 * first-launch setup closes its wizard there, in the same render as the saved settings.
 */
export function useAppSettings(): AppSettings | null {
    const [appSettings, setSnapshot] = useState(() => appSettingsStore.getState().appSettings);
    useEffect(() => {
        const follow = () => setSnapshot(appSettingsStore.getState().appSettings);
        follow(); // a change between the first render and this effect
        return appSettingsStore.subscribe(follow);
    }, []);
    return appSettings;
}

/**
 * Whether closing the window leaves SakaDesk running in the tray (`close_to_tray`). True only when
 * the settings say so: while they are not known, nobody is told that closing is fine.
 */
export function useClosesToTray(): boolean {
    return useAppSettings()?.close_to_tray === true;
}
