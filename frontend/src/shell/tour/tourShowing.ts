import { useSyncExternalStore } from 'react';

/**
 * Whether the feature tour is running (`useTour` says so, from its start to any end). What it opens
 * on the way is not the user opening it: no chat is marked read or rings, and nothing counts as used.
 */
let showing = false;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
};

export const isTourShowing = () => showing;

export function setTourShowing(next: boolean): void {
    if (showing === next) return;
    showing = next;
    for (const listener of Array.from(listeners)) listener();
}

export function useTourShowing(): boolean {
    return useSyncExternalStore(subscribe, isTourShowing);
}
