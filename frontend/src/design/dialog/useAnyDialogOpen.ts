import { useSyncExternalStore } from 'react';
import { openDialogCount, subscribeDialogStack } from './dialogStack';

const anyOpen = () => openDialogCount() > 0;

/** Whether any dialog is open, read from the dialog stack itself (not a copy). */
export function useAnyDialogOpen(): boolean {
    return useSyncExternalStore(subscribeDialogStack, anyOpen, () => false);
}

/** How many dialogs are open, read the same way. */
export function useOpenDialogCount(): number {
    return useSyncExternalStore(subscribeDialogStack, openDialogCount, () => 0);
}
