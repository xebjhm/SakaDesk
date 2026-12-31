import { useLayoutEffect, useState } from 'react';

/** A box in window (client) px. */
export interface Rect { top: number; left: number; width: number; height: number }

function measure(el: HTMLElement): Rect {
    const { top, left, width, height } = el.getBoundingClientRect();
    return { top, left, width, height };
}

const same = (a: Rect | null, b: Rect) => a !== null
    && a.top === b.top && a.left === b.left && a.width === b.width && a.height === b.height;

/**
 * Where `el` is in the window, or null without one. Measured before paint when `el` changes, then on
 * every frame, so it also follows a move that no event reports (an ancestor's animation, a sibling that
 * grows); the state changes only when the box did. A window resize, any scroll (captured, as `scroll`
 * does not bubble) and `el` changing size are measured at once, without waiting for the next frame.
 */
export function useTargetRect(el: HTMLElement | null): Rect | null {
    const [rect, setRect] = useState<Rect | null>(() => (el ? measure(el) : null));
    useLayoutEffect(() => {
        if (!el) {
            setRect(null);
            return;
        }
        const update = () => {
            const next = measure(el);
            setRect((prev) => (same(prev, next) ? prev : next));
        };
        update();
        let frame = requestAnimationFrame(function follow() {
            update();
            frame = requestAnimationFrame(follow);
        });
        window.addEventListener('resize', update);
        window.addEventListener('scroll', update, { capture: true, passive: true });
        const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
        observer?.observe(el);
        return () => {
            cancelAnimationFrame(frame);
            window.removeEventListener('resize', update);
            window.removeEventListener('scroll', update, { capture: true });
            observer?.disconnect();
        };
    }, [el]);
    return rect;
}
