import { describe, it, expect, afterEach, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useChatMediaBox } from './useChatMediaBox';

/** A ResizeObserver the test drives: `resize(width)` reports a new content width. */
let resize: (width: number) => void = () => {};
const disconnect = vi.fn();
class StubResizeObserver {
    constructor(cb: ResizeObserverCallback) {
        resize = (width) => cb([{ contentRect: { width } } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver);
    }
    observe() {}
    disconnect = disconnect;
}

function column(width: number): HTMLElement {
    const el = document.createElement('div');
    Object.defineProperty(el, 'clientWidth', { configurable: true, value: width });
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

    it('stops observing when the column goes away', () => {
        vi.stubGlobal('ResizeObserver', StubResizeObserver);
        const el = column(1440);
        const { unmount } = renderHook(() => useChatMediaBox(el));
        unmount();
        expect(disconnect).toHaveBeenCalled();
    });
});
