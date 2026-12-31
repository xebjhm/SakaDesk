import { useSyncExternalStore } from 'react';

/** Whether an in-app call is on screen (`CallOverlay` says so), for what must not lie over one. */
let showing = false;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
};
const get = () => showing;

export function setCallShowing(next: boolean): void {
    if (showing === next) return;
    showing = next;
    for (const listener of Array.from(listeners)) listener();
}

export function useCallShowing(): boolean {
    return useSyncExternalStore(subscribe, get);
}
