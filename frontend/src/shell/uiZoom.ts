import { useEffect, useRef } from 'react';

/**
 * The interface zoom (Settings → General → Interface size): the whole page is zoomed like a
 * browser zoom, applied by the desktop host as the window's WebView2 zoom factor. It is the
 * only zoom: the host turns off WebView2's own Ctrl + mouse wheel zoom, and
 * {@link useCtrlWheelZoom} turns that gesture into steps of this setting instead.
 */

/** The offered steps (%), as the backend's `settings_store.UI_ZOOM_STEPS`. */
export const UI_ZOOM_STEPS = [80, 90, 100, 110, 125, 150] as const;
export const UI_ZOOM_DEFAULT = 100;

/** The saved `ui_zoom` if it is a step, else 100. */
export function uiZoomOf(value: unknown): number {
    return (UI_ZOOM_STEPS as readonly unknown[]).includes(value) ? (value as number) : UI_ZOOM_DEFAULT;
}

/** The next step up (`1`) or down (`-1`) from `current`; `current` itself at either end. */
export function stepUiZoom(current: number, direction: 1 | -1): number {
    const steps = direction > 0 ? UI_ZOOM_STEPS : [...UI_ZOOM_STEPS].reverse();
    return steps.find((step) => (direction > 0 ? step > current : step < current)) ?? current;
}

/**
 * Wheel distance of one mouse-wheel notch at 100 % zoom; a touchpad pinch's small deltas add up
 * to it. The page sees wheel distance divided by the page zoom (WebView2 reports one notch as
 * 100 px at 100 %, 80 px at 125 %), so deltas are scaled back by the zoom in effect.
 */
const WHEEL_NOTCH_PX = 100;
/** Rounding slack, so a notch reported as 66.67 px at 150 % still counts as a whole notch. */
const WHEEL_NOTCH_SLACK_PX = 1;
/** `deltaMode` 1 counts lines; about this many px each. */
const WHEEL_LINE_PX = 40;

/**
 * Ctrl + mouse wheel (and a touchpad pinch, which arrives as one) steps the interface zoom:
 * up zooms in, down zooms out, one step per notch, through `setZoom` (which saves the setting).
 * The event is claimed so the browser does not zoom on its own. A wheel without Ctrl, or one a
 * part of the page already handled (the photo viewer zooms the photo), is left alone.
 * It listens on the document, which a wheel reaches after the page's own elements but before
 * the window, where the desktop host's script (pywebview's) claims every Ctrl + wheel.
 * `setZoom` may resolve to `false` (the save failed): the next step then starts from the saved zoom.
 */
export function useCtrlWheelZoom(
    zoom: number,
    setZoom: (zoom: number) => Promise<boolean> | void,
): void {
    // The zoom last asked for: a fast wheel steps on from it before the save comes back.
    const zoomRef = useRef(zoom);
    // The saved zoom.
    const appliedZoomRef = useRef(zoom);
    // Saves not back yet: while any is out, an earlier one coming back must not rewind zoomRef.
    const inFlightRef = useRef(0);
    const setZoomRef = useRef(setZoom);
    useEffect(() => {
        appliedZoomRef.current = zoom;
        if (inFlightRef.current === 0) zoomRef.current = zoom;
    }, [zoom]);
    useEffect(() => { setZoomRef.current = setZoom; }, [setZoom]);

    useEffect(() => {
        let pending = 0;
        const onWheel = (e: WheelEvent) => {
            if (!e.ctrlKey || e.defaultPrevented) return;
            e.preventDefault();
            const px = e.deltaMode === 1 ? e.deltaY * WHEEL_LINE_PX : e.deltaY;
            // The page's zoom is the saved one or, as the window zooms while a save is handled,
            // already the one asked for: scaling by the larger keeps every notch a whole step.
            pending += (px * Math.max(zoomRef.current, appliedZoomRef.current)) / 100;
            if (Math.abs(pending) < WHEEL_NOTCH_PX - WHEEL_NOTCH_SLACK_PX) return;
            const next = stepUiZoom(zoomRef.current, pending < 0 ? 1 : -1);
            pending = 0;
            if (next === zoomRef.current) return;
            zoomRef.current = next;
            const saved = setZoomRef.current(next);
            if (!saved) return;
            inFlightRef.current += 1;
            void saved.catch(() => false).then((ok) => {
                inFlightRef.current -= 1;
                if (!ok) zoomRef.current = appliedZoomRef.current;
            });
        };
        document.addEventListener('wheel', onWheel, { passive: false });
        return () => document.removeEventListener('wheel', onWheel);
    }, []);
}
