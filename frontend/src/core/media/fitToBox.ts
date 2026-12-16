import { useCallback, useState } from 'react';
import type React from 'react';

/**
 * Fit a viewer's photo or video to a box, enlarging small media.
 *
 * `max-width` / `max-height` only ever shrink: a 768 x 1024 photo or a 540 x 720 video (typical
 * message media) stayed at that size, so on a large or high-resolution screen the viewer showed
 * it small in the middle. Once the media's natural size is known, its width is set to the
 * largest that fits the box at its own shape (the height follows the natural aspect ratio), so
 * it fills the box whichever side limits it. Until then it shows at its natural size, capped by
 * the caller's max classes.
 */

/** The box to fit into, as CSS lengths. */
export interface FitBox {
    width: string;
    height: string;
}

/** The MediaViewerModal stage: 90 % of the window each way. */
export const VIEWER_FIT_BOX: FitBox = { width: '90vw', height: '90vh' };

/** MediaViewerModal video: shorter, leaving room for the transcript row below it. */
export const VIEWER_VIDEO_FIT_BOX: FitBox = { width: '90vw', height: '80vh' };

/** The gallery / favorites detail view: inside its 1rem padding, above the caption row. */
export const DETAIL_FIT_BOX: FitBox = { width: 'calc(90vw - 2rem)', height: '80vh' };

export interface NaturalSize {
    width: number;
    height: number;
}

/** The natural size of a loaded image or video, or `null` before it has one. */
export function naturalSizeOf(el: HTMLImageElement | HTMLVideoElement): NaturalSize | null {
    const [width, height] =
        el instanceof HTMLVideoElement ? [el.videoWidth, el.videoHeight] : [el.naturalWidth, el.naturalHeight];
    return width > 0 && height > 0 ? { width, height } : null;
}

/**
 * Put on the fitted media element: its width comes from {@link fitToBoxStyle}, and is `auto`
 * (the natural size) while that is unset.
 */
export const FIT_WIDTH_CLASS = 'w-[var(--media-fit-width,auto)]';

/**
 * The inline style fitting media of `size` to `box` (with {@link FIT_WIDTH_CLASS}); `undefined`
 * while the size is unknown.
 */
export function fitToBoxStyle(size: NaturalSize | null, box: FitBox): React.CSSProperties | undefined {
    if (!size) return undefined;
    return {
        '--media-fit-width': `min(${box.width}, calc(${box.height} * ${size.width} / ${size.height}))`,
    } as React.CSSProperties;
}

/**
 * Fit the media shown from `src` to `box`. Call `measure` with the element once it has loaded
 * (`onLoad` / `onLoadedMetadata`); a size measured for an earlier `src` is not used.
 */
export function useFitToBox(box: FitBox, src: string) {
    const [measured, setMeasured] = useState<{ src: string; size: NaturalSize } | null>(null);
    const measure = useCallback(
        (el: HTMLImageElement | HTMLVideoElement) => {
            const size = naturalSizeOf(el);
            if (size) setMeasured({ src, size });
        },
        [src],
    );
    const style = measured?.src === src ? fitToBoxStyle(measured.size, box) : undefined;
    return { style, measure };
}
