import { useLayoutEffect, useState, type RefObject } from 'react';
import { POSTER } from './fitPoster';

/**
 * The scale of the poster preview (448 × 560 design px) in the box in `ref`, as `useStageScale`
 * does for the stage: `min(W / 448, H / 560, 1)` (never larger than the poster itself), kept
 * current by a `ResizeObserver`. When the box's parent lays its children out in a column (the
 * poster page below its breakpoint, where the page scrolls), only the width bounds it: the box is
 * then as tall as its content, so its height would only ever shrink the poster. It stays 1
 * without `ResizeObserver` (jsdom) and keeps its last value when the box reports no size.
 */
export function usePosterScale(ref: RefObject<HTMLElement>): number {
    const [scale, setScale] = useState(1);
    useLayoutEffect(() => {
        const el = ref.current;
        if (!el || typeof ResizeObserver !== 'function') return undefined;
        const fit = (width: number, height: number) => {
            if (width <= 0) return;
            const parent = el.parentElement;
            const column = parent ? getComputedStyle(parent).flexDirection.startsWith('column') : false;
            const byHeight = column ? 1 : height > 0 ? height / POSTER.H : 1;
            setScale(Math.min(width / POSTER.W, byHeight, 1));
        };
        const rect = el.getBoundingClientRect();
        fit(rect.width, rect.height);
        const observer = new ResizeObserver((entries) => {
            const last = entries[entries.length - 1];
            if (last) fit(last.contentRect.width, last.contentRect.height);
        });
        observer.observe(el);
        return () => observer.disconnect();
    }, [ref]);
    return scale;
}
