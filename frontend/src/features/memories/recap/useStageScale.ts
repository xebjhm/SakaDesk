import { useLayoutEffect, useState, type RefObject } from 'react';

/** The recap stage's design grid: slides are laid out in these px and scaled as a whole. */
export const STAGE_W = 1280;
export const STAGE_H = 800;

/**
 * The scale that fits the 1280 × 800 grid into the box in `ref`: `min(W / 1280, H / 800)`,
 * kept current by a `ResizeObserver`. It stays 1 without `ResizeObserver` (jsdom) and keeps
 * its last value when the box reports no size (a collapsed pane), so the layer never
 * scales to 0.
 */
export function useStageScale(ref: RefObject<HTMLElement>): number {
    const [scale, setScale] = useState(1);
    useLayoutEffect(() => {
        const el = ref.current;
        if (!el || typeof ResizeObserver !== 'function') return undefined;
        const fit = (width: number, height: number) => {
            if (width > 0 && height > 0) setScale(Math.min(width / STAGE_W, height / STAGE_H));
        };
        // Measure once before the first report, so the stage never paints a frame at scale 1.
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
