import { useLayoutEffect, useState, type RefObject } from 'react';
import { POSTER } from './fitPoster';

/** The largest the preview grows beside its controls: 1.25 × the 448 × 560 poster (560 × 700). */
export const POSTER_PREVIEW_MAX_SCALE = 1.25;

/**
 * The preview's scale in a box `width` × `height`: beside its controls (a row), as large as both
 * sides of the box allow, up to {@link POSTER_PREVIEW_MAX_SCALE}; in a column (below the page's
 * breakpoint, where the page scrolls) only the width bounds it, and never past the poster's own
 * size (the box is then as tall as its content, so its height would only ever shrink the poster).
 * The scale only draws the preview: the fits and the measurer work in poster units.
 */
export function posterScale(width: number, height: number, column: boolean): number {
    if (column) return Math.min(width / POSTER.W, 1);
    const byHeight = height > 0 ? height / POSTER.H : 1;
    return Math.min(width / POSTER.W, byHeight, POSTER_PREVIEW_MAX_SCALE);
}

/**
 * The scale of the poster preview (448 × 560 design px) in the box in `ref` ({@link posterScale}),
 * kept current by a `ResizeObserver`; whether the box's parent lays its children out in a column
 * is read from its computed `flex-direction`. It stays 1 without `ResizeObserver` (jsdom) and
 * keeps its last value when the box reports no size.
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
            setScale(posterScale(width, height, column));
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
