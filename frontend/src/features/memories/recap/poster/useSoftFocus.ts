/**
 * The soft bitmaps of the photos a poster style draws (`softFocus.ts`), made once per photo and box
 * for the page's life and handed to every copy of the poster it mounts (the preview and the export),
 * so no copy can be saved with a bitmap the other has not got yet.
 *
 * Status: `off` (the switch is off, or nothing to soften), `pending` (a bitmap is still being
 * made: the original is drawn meanwhile and Save waits), `ready`, `failed` (a photo did not load,
 * or the canvas could not make or encode its bitmap: that photo is drawn as it is; caught, never
 * reaching the console). `urlOf(src)` is the bitmap's data URL once made, else null (draw the
 * original); `failed` lists the photos that could not be softened.
 */
import { useEffect, useRef, useState } from 'react';
import { SOFT_JPEG_QUALITY, softImage, softKey, type SoftBox } from './softFocus';

export type SoftStatus = 'off' | 'pending' | 'ready' | 'failed';
export interface SoftRequest {
    src: string;
    box: SoftBox;
}
export interface SoftFocus {
    status: SoftStatus;
    urlOf(src: string): string | null;
    failed: readonly string[];
}

export function useSoftFocus(requests: readonly SoftRequest[], on: boolean): SoftFocus {
    // Bitmaps made so far (null: could not be made), kept for the page's life.
    const made = useRef(new Map<string, string | null>());
    const [, setVersion] = useState(0);
    const wanted = on ? requests.filter((r) => r.src !== '') : [];
    const keys = wanted.map((r) => softKey(r.src, r.box));
    const latest = useRef(wanted);
    latest.current = wanted;
    const signature = keys.join('\n');

    useEffect(() => {
        if (!on) return undefined;
        let live = true;
        const loading: HTMLImageElement[] = [];
        for (const r of latest.current) {
            const key = softKey(r.src, r.box);
            if (made.current.has(key)) continue;
            const img = new Image();
            img.decoding = 'async';
            img.onload = () => {
                if (!live) return;
                let url: string | null = null;
                try {
                    url = softImage(img, r.box)?.toDataURL('image/jpeg', SOFT_JPEG_QUALITY) ?? null;
                } catch {
                    url = null;
                }
                made.current.set(key, url);
                setVersion((v) => v + 1);
            };
            img.onerror = () => {
                if (!live) return;
                made.current.set(key, null);
                setVersion((v) => v + 1);
            };
            img.src = r.src;
            loading.push(img);
        }
        return () => {
            live = false;
            for (const img of loading) {
                img.onload = null;
                img.onerror = null;
            }
        };
    }, [signature, on]);

    const urls = keys.map((k) => made.current.get(k));
    const status: SoftStatus = keys.length === 0 ? 'off'
        : urls.some((u) => u === undefined) ? 'pending'
            : urls.some((u) => u === null) ? 'failed' : 'ready';
    const bySrc = new Map(wanted.map((r, i) => [r.src, urls[i] ?? null]));
    return {
        status,
        urlOf: (src) => bySrc.get(src) ?? null,
        failed: wanted.filter((_, i) => urls[i] === null).map((r) => r.src),
    };
}
