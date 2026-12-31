import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useTargetRect } from './useTargetRect';

/** A ResizeObserver the test fires by hand. */
class StubResizeObserver {
    static live = new Set<StubResizeObserver>();
    targets: Element[] = [];
    constructor(private cb: () => void) { StubResizeObserver.live.add(this); }
    observe(target: Element) { this.targets.push(target); }
    unobserve() {}
    disconnect() { StubResizeObserver.live.delete(this); }
    fire() { this.cb(); }
}

function element(rect: { top: number; left: number; width: number; height: number }) {
    const el = document.createElement('div');
    const box = { ...rect };
    vi.spyOn(el, 'getBoundingClientRect').mockImplementation(() => new DOMRect(box.left, box.top, box.width, box.height));
    document.body.append(el);
    return { el, box };
}

beforeEach(() => {
    vi.stubGlobal('DOMRect', class {
        constructor(public left: number, public top: number, public width: number, public height: number) {}
    });
    vi.stubGlobal('ResizeObserver', StubResizeObserver);
});
afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    StubResizeObserver.live.clear();
    document.body.replaceChildren();
});

describe('useTargetRect', () => {
    it('is null without an element', () => {
        expect(renderHook(() => useTargetRect(null)).result.current).toBeNull();
    });

    it('follows window resize, scroll in any scroller, and the element resizing', () => {
        const { el, box } = element({ top: 1, left: 2, width: 3, height: 4 });
        const scroller = document.createElement('div');
        document.body.append(scroller);
        const { result } = renderHook(() => useTargetRect(el));
        expect(result.current).toEqual({ top: 1, left: 2, width: 3, height: 4 });

        box.left = 20;
        act(() => { window.dispatchEvent(new Event('resize')); });
        expect(result.current?.left).toBe(20);

        box.top = 10;
        act(() => { scroller.dispatchEvent(new Event('scroll')); }); // does not bubble
        expect(result.current?.top).toBe(10);

        box.width = 30;
        const [observer] = StubResizeObserver.live;
        expect(observer.targets).toEqual([el]);
        act(() => observer.fire());
        expect(result.current?.width).toBe(30);
    });

    it('moves to another element, to none, and stops listening on unmount', () => {
        const a = element({ top: 1, left: 1, width: 1, height: 1 });
        const b = element({ top: 2, left: 2, width: 2, height: 2 });
        const { result, rerender, unmount } = renderHook(({ el }: { el: HTMLElement | null }) => useTargetRect(el), {
            initialProps: { el: a.el as HTMLElement | null },
        });
        rerender({ el: b.el });
        expect(result.current).toEqual({ top: 2, left: 2, width: 2, height: 2 });
        expect(StubResizeObserver.live.size).toBe(1);
        rerender({ el: null });
        expect(result.current).toBeNull();
        rerender({ el: b.el });
        unmount();
        expect(StubResizeObserver.live.size).toBe(0);
        const calls = vi.mocked(b.el.getBoundingClientRect).mock.calls.length;
        window.dispatchEvent(new Event('resize'));
        window.dispatchEvent(new Event('scroll'));
        expect(b.el.getBoundingClientRect).toHaveBeenCalledTimes(calls);
    });

    it('follows a move that no event reports, on the next frame, and stops with the target', () => {
        vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
        const { el, box } = element({ top: 9, left: 2, width: 3, height: 4 });
        let renders = 0;
        const { result, rerender } = renderHook(({ target }: { target: HTMLElement | null }) => { renders += 1; return useTargetRect(target); }, {
            initialProps: { target: el as HTMLElement | null },
        });
        box.top = 1; // an ancestor's reveal animation ends
        act(() => { vi.advanceTimersToNextFrame(); });
        expect(result.current?.top).toBe(1);
        const settled = renders;
        act(() => { for (let i = 0; i < 5; i += 1) vi.advanceTimersToNextFrame(); });
        expect(renders).toBe(settled); // an unchanged box renders nothing
        rerender({ target: null });
        expect(vi.getTimerCount()).toBe(0);
    });

    it('works without ResizeObserver', () => {
        vi.stubGlobal('ResizeObserver', undefined);
        const { el } = element({ top: 1, left: 2, width: 3, height: 4 });
        expect(renderHook(() => useTargetRect(el)).result.current).toEqual({ top: 1, left: 2, width: 3, height: 4 });
    });
});
