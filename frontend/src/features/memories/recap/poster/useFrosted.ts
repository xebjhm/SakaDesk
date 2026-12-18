/**
 * The frosted copy of the poster's photo while blur is on (spec §8.3): the picture is loaded off
 * the page (`new Image()`), never into a poster node, and handed to `frostImage`, whose 32 px
 * blurred square is returned as a PNG data URL. The page calls this once and hands the result to
 * every `PosterView` it mounts (the preview and the export copy), so no copy can be saved with a
 * frost the other one has not got yet.
 *
 * Status: `off` (blur off), `pending` (loading), `ready` (`url` set), `failed` (no picture, the
 * picture did not load, frosting is unsupported, or the canvas threw, e.g. a tainted canvas's
 * `toDataURL`; caught, never reaching the console). `url` is null in every status but `ready`:
 * the poster then draws no photo at all, never the original in its place.
 */
import { useEffect, useState } from 'react';
import { frostImage } from '../share/sharePhotos';

export type FrostStatus = 'off' | 'pending' | 'ready' | 'failed';
export interface Frosted { url: string | null; status: FrostStatus }

const OFF: Frosted = { url: null, status: 'off' };
const PENDING: Frosted = { url: null, status: 'pending' };
const FAILED: Frosted = { url: null, status: 'failed' };

/** The frosted copy of `src` while `on`, and how far it is. */
export function useFrosted(src: string, on: boolean): Frosted {
    const [done, setDone] = useState<{ src: string; frosted: Frosted } | null>(null);

    useEffect(() => {
        if (!on || !src) return undefined;
        let live = true;
        const img = new Image();
        img.decoding = 'async';
        img.onload = () => {
            if (!live) return;
            let url: string | null = null;
            try {
                url = frostImage(img)?.toDataURL('image/png') ?? null;
            } catch {
                url = null;
            }
            setDone({ src, frosted: url ? { url, status: 'ready' } : FAILED });
        };
        img.onerror = () => {
            if (live) setDone({ src, frosted: FAILED });
        };
        img.src = src;
        return () => {
            live = false;
            img.onload = null;
            img.onerror = null;
        };
    }, [src, on]);

    if (!on) return OFF;
    if (!src) return FAILED;
    return done !== null && done.src === src ? done.frosted : PENDING;
}
