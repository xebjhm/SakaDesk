import { useEffect } from 'react';
import type { UsageFeature } from './usageApi';
import { noteUse, useUsageStore } from './usageStore';

/**
 * Notes that `feature` is on screen (`noteUse`, which sends it at most once a week, and only while
 * app usage notes are on): when it opens, when the window is shown or focused again with it, and when
 * notes are turned on over it. In a window that is hidden (started in the tray) nothing is being used.
 */
export function useFeatureUse(feature: UsageFeature | null): void {
    const on = useUsageStore((s) => s.status !== null && s.status.available && s.status.on);
    useEffect(() => {
        if (!feature) return undefined;
        const onScreen = () => { if (document.visibilityState !== 'hidden') noteUse(feature); };
        onScreen();
        document.addEventListener('visibilitychange', onScreen);
        window.addEventListener('focus', onScreen);
        return () => {
            document.removeEventListener('visibilitychange', onScreen);
            window.removeEventListener('focus', onScreen);
        };
    }, [feature, on]);
}
