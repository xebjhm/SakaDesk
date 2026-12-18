/**
 * The frosted copy of the poster's photo while blur is on (spec §8.3): the picture is loaded off
 * the page (`new Image()`), never into the poster node, and handed to `frostImage`, whose 32 px
 * blurred square is returned as a PNG data URL. Until it is ready, while off, and when frosting is
 * unsupported (no 2D context, an empty or failed picture) the result is null: the poster then
 * draws no photo at all, never the original in its place.
 */
import { useEffect, useState } from 'react';
import { frostImage } from '../share/sharePhotos';

/** `frostImage(src)` as a PNG data URL while `on`; null while loading, off, or when frosting is unsupported. */
export function useFrosted(src: string, on: boolean): string | null {
    const [frosted, setFrosted] = useState<{ src: string; url: string | null } | null>(null);

    useEffect(() => {
        if (!on || !src) return undefined;
        let live = true;
        const img = new Image();
        img.decoding = 'async';
        img.onload = () => {
            if (!live) return;
            const canvas = frostImage(img);
            setFrosted({ src, url: canvas ? canvas.toDataURL('image/png') : null });
        };
        img.onerror = () => {
            if (live) setFrosted({ src, url: null });
        };
        img.src = src;
        return () => {
            live = false;
            img.onload = null;
            img.onerror = null;
        };
    }, [src, on]);

    return on && frosted !== null && frosted.src === src ? frosted.url : null;
}
