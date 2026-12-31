import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { clientLog } from '../../utils/clientLog';

/**
 * Full screen for a player container.
 *
 * The browser's own full screen is tried first. In the desktop window (WebView2) it only fills the
 * window, when it is granted at all (often it is refused, "not granted"), so either way the host is
 * asked to put the window itself in full screen (`POST /api/window/fullscreen`). When the browser
 * refused, the player also fills the window itself: the container becomes a manual popover, which
 * lifts it into the top layer in place (the video keeps playing, and no scrolling or transformed
 * ancestor can clip it). In a plain browser (development) no window takes the request and the
 * browser's own full screen is all there is.
 *
 * Escape leaves window full screen before anything else sees the key, as it does in a browser.
 * Breadcrumbs: `media_playback` with `phase: 'fullscreen'` and `outcome` (`window` / `browser` /
 * `refused` / `exit`).
 */

/** Classes that make the container fill the window while it is a popover (they undo the popover defaults). */
export const WINDOW_FULLSCREEN_CLASS = 'fixed inset-0 m-0 h-full w-full max-h-none max-w-none border-0 p-0 overflow-hidden text-inherit';

type Mode = 'none' | 'window' | 'browser';

async function askWindow(on: boolean): Promise<boolean> {
    try {
        const res = await fetch('/api/window/fullscreen', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ on }),
        });
        if (!res.ok) return false;
        const body: unknown = await res.json();
        return typeof body === 'object' && body !== null && (body as { applied?: unknown }).applied === true;
    } catch {
        return false;
    }
}

const log = (outcome: 'window' | 'browser' | 'refused' | 'exit') =>
    clientLog('media_playback', { surface: 'video', phase: 'fullscreen', outcome });

export interface WindowFullscreen {
    isFullscreen: boolean;
    /** True while the container fills the window as a popover; add `WINDOW_FULLSCREEN_CLASS` then. */
    fillsWindow: boolean;
    toggle: () => void;
}

/** `onExit` runs after full screen is left (the player returns focus to its dialog there). */
export function useWindowFullscreen(containerRef: RefObject<HTMLElement | null>, onExit?: () => void): WindowFullscreen {
    const [mode, setMode] = useState<Mode>('none');
    const modeRef = useRef<Mode>('none');
    const busyRef = useRef(false);
    const onExitRef = useRef(onExit);
    useEffect(() => { onExitRef.current = onExit; }, [onExit]);

    const change = useCallback((next: Mode) => {
        modeRef.current = next;
        setMode(next);
    }, []);

    const exit = useCallback(() => {
        if (modeRef.current === 'window') {
            change('none');
            void askWindow(false);
            log('exit');
            onExitRef.current?.();
        } else if (document.fullscreenElement) {
            // `fullscreenchange` below does the rest.
            document.exitFullscreen().catch(() => undefined);
        }
    }, [change]);

    const enter = useCallback(async () => {
        const container = containerRef.current;
        if (!container || busyRef.current) return;
        busyRef.current = true;
        try {
            try {
                // `fullscreenchange` below does the rest.
                await container.requestFullscreen();
                return;
            } catch {
                // Refused (the desktop window always does): ask the window itself.
            }
            if (!(await askWindow(true))) {
                log('refused');
            } else if (containerRef.current) {
                change('window');
                log('window');
            } else {
                // The player went away while the window was asked.
                void askWindow(false);
            }
        } finally {
            busyRef.current = false;
        }
    }, [containerRef, change]);

    const toggle = useCallback(() => {
        if (modeRef.current !== 'none' || document.fullscreenElement) exit();
        else void enter();
    }, [enter, exit]);

    // The browser's own full screen (a browser during development, or a host that grants it).
    useEffect(() => {
        const onChange = () => {
            if (modeRef.current === 'window') return;
            const now = document.fullscreenElement ? 'browser' : 'none';
            if (now === modeRef.current) return;
            change(now);
            // The desktop window only lets the element fill the window: the window follows it.
            void askWindow(now === 'browser');
            log(now === 'browser' ? 'browser' : 'exit');
            if (now === 'none') onExitRef.current?.();
        };
        document.addEventListener('fullscreenchange', onChange);
        return () => document.removeEventListener('fullscreenchange', onChange);
    }, [change]);

    // Window full screen: lift the container into the top layer, and give the window back on unmount.
    useLayoutEffect(() => {
        if (mode !== 'window') return;
        const container = containerRef.current;
        if (!container) return;
        const lifted = typeof container.showPopover === 'function';
        if (lifted) {
            container.setAttribute('popover', 'manual');
            try { container.showPopover(); } catch { /* already open */ }
        }
        return () => {
            if (lifted) {
                try { container.hidePopover(); } catch { /* already closed */ }
                container.removeAttribute('popover');
            }
        };
    }, [mode, containerRef]);

    useEffect(() => {
        if (mode !== 'window') return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key !== 'Escape') return;
            e.preventDefault();
            e.stopImmediatePropagation();
            exit();
        };
        window.addEventListener('keydown', onKeyDown, true);
        return () => window.removeEventListener('keydown', onKeyDown, true);
    }, [mode, exit]);

    useEffect(() => () => {
        if (modeRef.current !== 'none') void askWindow(false);
    }, []);

    return { isFullscreen: mode !== 'none', fillsWindow: mode === 'window', toggle };
}
