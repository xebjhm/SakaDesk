import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { UI_ZOOM_STEPS, uiZoomOf, stepUiZoom, useCtrlWheelZoom } from './uiZoom';

describe('interface zoom steps', () => {
    it('match the backend steps', () => {
        expect(UI_ZOOM_STEPS).toEqual([80, 90, 100, 110, 125, 150]);
    });

    it('a saved value that is not a step counts as 100', () => {
        expect(uiZoomOf(125)).toBe(125);
        expect(uiZoomOf(undefined)).toBe(100);
        expect(uiZoomOf(95)).toBe(100);
        expect(uiZoomOf('125')).toBe(100);
    });

    it('steps up and down, and stays at either end', () => {
        expect(stepUiZoom(100, 1)).toBe(110);
        expect(stepUiZoom(110, 1)).toBe(125);
        expect(stepUiZoom(100, -1)).toBe(90);
        expect(stepUiZoom(150, 1)).toBe(150);
        expect(stepUiZoom(80, -1)).toBe(80);
    });
});

describe('useCtrlWheelZoom (Ctrl + mouse wheel changes the interface zoom)', () => {
    afterEach(() => vi.restoreAllMocks());

    // A real wheel event targets the element under the pointer and bubbles up to the window.
    function wheel(init: WheelEventInit): WheelEvent {
        const e = new WheelEvent('wheel', { bubbles: true, cancelable: true, ...init });
        document.body.dispatchEvent(e);
        return e;
    }

    it('one notch up with Ctrl zooms in one step, instead of the browser zoom', () => {
        const setZoom = vi.fn();
        renderHook(() => useCtrlWheelZoom(100, setZoom));
        const e = wheel({ ctrlKey: true, deltaY: -100 });
        expect(e.defaultPrevented).toBe(true);
        expect(setZoom).toHaveBeenCalledWith(110);
    });

    it('one notch down zooms out', () => {
        const setZoom = vi.fn();
        renderHook(() => useCtrlWheelZoom(100, setZoom));
        wheel({ ctrlKey: true, deltaY: 100 });
        expect(setZoom).toHaveBeenCalledWith(90);
    });

    it('one notch steps at any zoom, though the page sees a notch as 100 px divided by the zoom', () => {
        // Measured on WebView2: one notch is 100 px at 100 %, 80 px at 125 %, 66.67 px at 150 %.
        const up = vi.fn();
        const at125 = renderHook(() => useCtrlWheelZoom(125, up));
        wheel({ ctrlKey: true, deltaY: -80 });
        expect(up).toHaveBeenCalledWith(150);
        at125.unmount();

        const down = vi.fn();
        renderHook(() => useCtrlWheelZoom(150, down));
        wheel({ ctrlKey: true, deltaY: 100 / 1.5 });
        expect(down).toHaveBeenCalledWith(125);
    });

    it('small touchpad pinch deltas add up to a step', () => {
        const setZoom = vi.fn();
        renderHook(() => useCtrlWheelZoom(100, setZoom));
        wheel({ ctrlKey: true, deltaY: -40 });
        wheel({ ctrlKey: true, deltaY: -40 });
        expect(setZoom).not.toHaveBeenCalled();
        wheel({ ctrlKey: true, deltaY: -40 });
        expect(setZoom).toHaveBeenCalledWith(110);
    });

    it('steps on from the zoom it just asked for, before the save comes back', () => {
        const setZoom = vi.fn();
        renderHook(() => useCtrlWheelZoom(100, setZoom));
        wheel({ ctrlKey: true, deltaY: -100 });
        wheel({ ctrlKey: true, deltaY: -100 });
        expect(setZoom.mock.calls).toEqual([[110], [125]]);
    });

    it('a failed save does not make the next notch skip a step', async () => {
        const setZoom = vi.fn().mockResolvedValue(false);
        renderHook(() => useCtrlWheelZoom(100, setZoom));
        wheel({ ctrlKey: true, deltaY: -100 });
        await Promise.resolve();
        await Promise.resolve();
        wheel({ ctrlKey: true, deltaY: -100 });
        expect(setZoom.mock.calls).toEqual([[110], [110]]);
    });

    it('an earlier save coming back does not rewind a later request', async () => {
        const saves: ((ok: boolean) => void)[] = [];
        const setZoom = vi.fn(() => new Promise<boolean>((resolve) => { saves.push(resolve); }));
        const { rerender } = renderHook(({ zoom }) => useCtrlWheelZoom(zoom, setZoom), { initialProps: { zoom: 100 } });
        wheel({ ctrlKey: true, deltaY: -100 });
        wheel({ ctrlKey: true, deltaY: -100 });
        saves[0](true);
        await Promise.resolve();
        rerender({ zoom: 110 });
        wheel({ ctrlKey: true, deltaY: -80 });
        expect(setZoom.mock.calls).toEqual([[110], [125], [150]]);
    });

    it('a notch while the last step is still saving still counts', () => {
        // The window zooms as the save is handled, before the saved value comes back here.
        const setZoom = vi.fn(() => new Promise<boolean>(() => {}));
        renderHook(() => useCtrlWheelZoom(100, setZoom));
        wheel({ ctrlKey: true, deltaY: -100 });
        wheel({ ctrlKey: true, deltaY: -100 / 1.1 });
        expect(setZoom.mock.calls).toEqual([[110], [125]]);
    });

    it('asks for nothing at an end', () => {
        const setZoom = vi.fn();
        renderHook(() => useCtrlWheelZoom(150, setZoom));
        const e = wheel({ ctrlKey: true, deltaY: -100 });
        expect(e.defaultPrevented).toBe(true);
        expect(setZoom).not.toHaveBeenCalled();
    });

    it('leaves a plain wheel (scrolling) alone', () => {
        const setZoom = vi.fn();
        renderHook(() => useCtrlWheelZoom(100, setZoom));
        const e = wheel({ deltaY: -100 });
        expect(e.defaultPrevented).toBe(false);
        expect(setZoom).not.toHaveBeenCalled();
    });

    it('leaves a Ctrl + wheel something else already handled (the photo viewer zooms the photo)', () => {
        const setZoom = vi.fn();
        renderHook(() => useCtrlWheelZoom(100, setZoom));
        const target = document.createElement('div');
        document.body.appendChild(target);
        target.addEventListener('wheel', (ev) => ev.preventDefault(), { passive: false });
        target.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -100 }));
        expect(setZoom).not.toHaveBeenCalled();
        target.remove();
    });

    it('still steps when the desktop host blocks Ctrl + wheel on the window first', () => {
        // pywebview's injected script (zoomable=False) claims every Ctrl + wheel on the window,
        // and it is in place before the app mounts.
        const hostBlock = (ev: WheelEvent) => { if (ev.ctrlKey) ev.preventDefault(); };
        window.addEventListener('wheel', hostBlock, { passive: false });
        try {
            const setZoom = vi.fn();
            renderHook(() => useCtrlWheelZoom(100, setZoom));
            wheel({ ctrlKey: true, deltaY: -100 });
            expect(setZoom).toHaveBeenCalledWith(110);
        } finally {
            window.removeEventListener('wheel', hostBlock);
        }
    });

    it('stops listening when unmounted', () => {
        const setZoom = vi.fn();
        const { unmount } = renderHook(() => useCtrlWheelZoom(100, setZoom));
        unmount();
        wheel({ ctrlKey: true, deltaY: -100 });
        expect(setZoom).not.toHaveBeenCalled();
    });
});
