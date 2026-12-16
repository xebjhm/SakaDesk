import { describe, it, expect, afterEach, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useChatMediaBox } from './useChatMediaBox';

/** A ResizeObserver the test drives: `resize(width)` reports a new border-box width. */
let resize: (width: number) => void = () => {};
let observedWith: ResizeObserverOptions | undefined;
const disconnect = vi.fn();
class StubResizeObserver {
    constructor(cb: ResizeObserverCallback) {
        resize = (width) => cb(
            [{ borderBoxSize: [{ inlineSize: width, blockSize: 0 }], contentRect: { width: width - 10 } } as unknown as ResizeObserverEntry],
            this as unknown as ResizeObserver,
        );
    }
    observe(_target: Element, options?: ResizeObserverOptions) { observedWith = options; }
    disconnect = disconnect;
}

/** A chat scroller `width` wide, of which a 10 px scrollbar takes part (clientWidth excludes it). */
function column(width: number): HTMLElement {
    const el = document.createElement('div');
    Object.defineProperty(el, 'offsetWidth', { configurable: true, value: width });
    Object.defineProperty(el, 'clientWidth', { configurable: true, value: width - 10 });
    return el;
}

afterEach(() => {
    vi.unstubAllGlobals();
    disconnect.mockClear();
});

describe('useChatMediaBox', () => {
    it('is the narrow box until there is a column', () => {
        const { result } = renderHook(() => useChatMediaBox(null));
        expect(result.current).toEqual({ width: 320, height: 500 });
    });

    it('sizes the box from the column at once and follows it as it resizes', () => {
        vi.stubGlobal('ResizeObserver', StubResizeObserver);
        const el = column(1440);
        const { result } = renderHook(() => useChatMediaBox(el));
        expect(result.current).toEqual({ width: 432, height: 675 });
        act(() => resize(3288));
        expect(result.current).toEqual({ width: 480, height: 750 });
        act(() => resize(800));
        expect(result.current).toEqual({ width: 320, height: 500 });
    });

    it('keeps the same box while a resize stays within one step, so memoised bubbles do not re-render', () => {
        vi.stubGlobal('ResizeObserver', StubResizeObserver);
        const el = column(1440);
        const { result } = renderHook(() => useChatMediaBox(el));
        const first = result.current;
        act(() => resize(1445));
        act(() => resize(1450));
        expect(result.current).toBe(first);
    });

    it('measures the whole column, scrollbar included, so a scrollbar coming and going does not resize the photos', () => {
        // Otherwise a photo growing past the chat's height adds a scrollbar, the narrower column
        // shrinks the photo, the scrollbar goes, and it repeats.
        vi.stubGlobal('ResizeObserver', StubResizeObserver);
        const el = column(1440);
        const { result } = renderHook(() => useChatMediaBox(el));
        expect(observedWith).toEqual({ box: 'border-box' });
        expect(result.current.width).toBe(432);
        act(() => resize(1440));
        expect(result.current.width).toBe(432);
    });

    it('stops observing when the column goes away', () => {
        vi.stubGlobal('ResizeObserver', StubResizeObserver);
        const el = column(1440);
        const { unmount } = renderHook(() => useChatMediaBox(el));
        unmount();
        expect(disconnect).toHaveBeenCalled();
    });
});
