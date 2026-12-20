/**
 * The soft bitmaps of the photos a poster style draws (`softFocus.ts`), made once per photo and box
 * and handed to every copy of the poster it mounts (the preview and the export), so no copy can be
 * saved with a bitmap the other has not got yet.
 *
 * Cache: at most {@link SOFT_CACHE_MAX} bitmaps, the least recently used dropped first (never one
 * the current request wants, so the cache holds more while a request wants more). A bitmap is a
 * data-URL string and holds nothing else to release. A failure is not cached: it is remembered only
 * while the same request stays on, so it is not retried in a loop; switching off and on, or coming
 * back to the photo, tries once more.
 *
 * Status: `off` (the switch is off, or nothing to soften), `pending` (a bitmap is still being
 * made: the original is drawn meanwhile and Save waits), `ready`, `failed` (a photo did not load,
 * or the canvas could not make or encode its bitmap: that photo is drawn as it is; caught, never
 * reaching the console). `urlOf(src)` is the bitmap's data URL once made, else null (draw the
 * original); `failed` lists the photos that could not be softened.
 */
import { useEffect, useRef, useState } from 'react';
import { SOFT_JPEG_QUALITY, softImage, softKey, type SoftBox } from './softFocus';

/** The most bitmaps kept; each is a JPEG data URL at the size the export draws its photo (`softGeometry`). */
export const SOFT_CACHE_MAX = 4;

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
    // Bitmaps made so far, least recently used first.
    const made = useRef(new Map<string, string>());
    // Keys that failed while the current request stayed on.
    const failedKeys = useRef(new Set<string>());
    const [, setVersion] = useState(0);
    const wanted = on ? requests.filter((r) => r.src !== '') : [];
    const keys = wanted.map((r) => softKey(r.src, r.box));
    const latest = useRef(wanted);
    latest.current = wanted;
    const signature = keys.join('\n');

    useEffect(() => {
        if (!on) {
            failedKeys.current.clear();
            return undefined;
        }
        let live = true;
        const loading: HTMLImageElement[] = [];
        const wantedKeys = new Set(latest.current.map((r) => softKey(r.src, r.box)));
        // A failure is forgotten once its photo is no longer asked for.
        for (const k of Array.from(failedKeys.current)) if (!wantedKeys.has(k)) failedKeys.current.delete(k);
        const remember = (key: string, url: string) => {
            made.current.delete(key);
            made.current.set(key, url);
            for (const k of Array.from(made.current.keys())) {
                if (made.current.size <= SOFT_CACHE_MAX) break;
                if (!wantedKeys.has(k)) made.current.delete(k);
            }
        };
        for (const r of latest.current) {
            const key = softKey(r.src, r.box);
            const hit = made.current.get(key);
            if (hit !== undefined) {
                remember(key, hit);
                continue;
            }
            if (failedKeys.current.has(key)) continue;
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
                if (url === null) failedKeys.current.add(key);
                else remember(key, url);
                setVersion((v) => v + 1);
            };
            img.onerror = () => {
                if (!live) return;
                failedKeys.current.add(key);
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

    const urls = keys.map((k) => made.current.get(k) ?? null);
    const failedAt = keys.map((k, i) => urls[i] === null && failedKeys.current.has(k));
    const status: SoftStatus = keys.length === 0 ? 'off'
        : urls.some((u, i) => u === null && !failedAt[i]) ? 'pending'
            : failedAt.some(Boolean) ? 'failed' : 'ready';
    const bySrc = new Map(wanted.map((r, i) => [r.src, urls[i]]));
    return {
        status,
        urlOf: (src) => bySrc.get(src) ?? null,
        failed: wanted.filter((_, i) => failedAt[i]).map((r) => r.src),
    };
}
