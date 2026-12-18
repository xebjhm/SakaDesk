import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { SOFT_CACHE_MAX, useSoftFocus, type SoftRequest } from './useSoftFocus';

const softImage = vi.hoisted(() => vi.fn());
vi.mock('./softFocus', async (importOriginal) => ({ ...(await importOriginal<typeof import('./softFocus')>()), softImage }));

/** A stand-in `Image` that loads when the test says so. */
class FakeImage {
    static made: FakeImage[] = [];
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    decoding = '';
    src = '';
    constructor() { FakeImage.made.push(this); }
}

const BOX = { w: 448, h: 560 };
const req = (src: string): SoftRequest => ({ src, box: BOX });
const jpeg = { toDataURL: (type: string, q: number) => `data:${type};q=${q};base64,SOFT` };

beforeEach(() => {
    FakeImage.made = [];
    vi.stubGlobal('Image', FakeImage);
});
afterEach(() => {
    vi.unstubAllGlobals();
    softImage.mockReset();
});

describe('useSoftFocus', () => {
    it('is off while the switch is off and loads nothing', () => {
        const { result } = renderHook(() => useSoftFocus([req('/a.jpg')], false));
        expect(result.current.status).toBe('off');
        expect(result.current.urlOf('/a.jpg')).toBeNull();
        expect(FakeImage.made).toEqual([]);
    });

    it('is pending while loading, then ready with a JPEG data URL for that photo', () => {
        softImage.mockReturnValue(jpeg);
        const requests = [req('/a.jpg')];
        const { result } = renderHook(() => useSoftFocus(requests, true));
        expect(result.current.status).toBe('pending');
        expect(result.current.urlOf('/a.jpg')).toBeNull();
        expect(FakeImage.made[0].src).toBe('/a.jpg');
        expect(FakeImage.made[0].decoding).toBe('async');
        act(() => FakeImage.made[0].onload?.());
        expect(result.current.status).toBe('ready');
        expect(result.current.urlOf('/a.jpg')).toBe('data:image/jpeg;q=0.92;base64,SOFT');
        expect(softImage).toHaveBeenCalledWith(FakeImage.made[0], BOX);
    });

    it('stays pending until every photo is made (twelve tiles)', () => {
        softImage.mockReturnValue(jpeg);
        const requests = [req('/a.jpg'), req('/b.jpg')];
        const { result } = renderHook(() => useSoftFocus(requests, true));
        act(() => FakeImage.made[0].onload?.());
        expect(result.current.status).toBe('pending');
        expect(result.current.urlOf('/a.jpg')).not.toBeNull();
        act(() => FakeImage.made[1].onload?.());
        expect(result.current.status).toBe('ready');
    });

    it('a photo that cannot be softened fails alone and is drawn as it is', () => {
        softImage.mockImplementation((image: FakeImage) => (image.src === '/b.jpg' ? null : jpeg));
        const requests = [req('/a.jpg'), req('/b.jpg'), req('/c.jpg')];
        const { result } = renderHook(() => useSoftFocus(requests, true));
        act(() => { FakeImage.made[0].onload?.(); FakeImage.made[1].onload?.(); FakeImage.made[2].onerror?.(); });
        expect(result.current.status).toBe('failed');
        expect(result.current.failed).toEqual(['/b.jpg', '/c.jpg']);
        expect(result.current.urlOf('/a.jpg')).not.toBeNull();
        expect(result.current.urlOf('/b.jpg')).toBeNull();
    });

    it('a canvas that throws is a failure, never an uncaught error', () => {
        softImage.mockReturnValue({ toDataURL: () => { throw new Error('tainted'); } });
        const requests = [req('/a.jpg')];
        const { result } = renderHook(() => useSoftFocus(requests, true));
        act(() => FakeImage.made[0].onload?.());
        expect(result.current.status).toBe('failed');
    });

    it('makes each bitmap once: switching off and on again reuses it', () => {
        softImage.mockReturnValue(jpeg);
        const requests = [req('/a.jpg')];
        const { result, rerender } = renderHook(({ on }) => useSoftFocus(requests, on), { initialProps: { on: true } });
        act(() => FakeImage.made[0].onload?.());
        rerender({ on: false });
        rerender({ on: true });
        expect(FakeImage.made).toHaveLength(1);
        expect(result.current.status).toBe('ready');
    });

    it('a load that ends after unmount changes nothing', () => {
        softImage.mockReturnValue(jpeg);
        const requests = [req('/a.jpg')];
        const { unmount } = renderHook(() => useSoftFocus(requests, true));
        const image = FakeImage.made[0];
        unmount();
        expect(image.onload).toBeNull();
        expect(image.onerror).toBeNull();
    });

    it('a request that changes during a load drops the old result and makes the new one', () => {
        softImage.mockReturnValue(jpeg);
        const { result, rerender } = renderHook(({ list }) => useSoftFocus(list, true), { initialProps: { list: [req('/a.jpg')] } });
        const first = FakeImage.made[0];
        rerender({ list: [req('/b.jpg')] });
        expect(first.onload).toBeNull();
        act(() => first.onload?.());
        expect(result.current.urlOf('/a.jpg')).toBeNull();
        expect(result.current.status).toBe('pending');
        act(() => FakeImage.made[1].onload?.());
        expect(result.current.status).toBe('ready');
        expect(result.current.urlOf('/b.jpg')).not.toBeNull();
        expect(softImage).toHaveBeenCalledTimes(1);
    });

    it('keeps at most four bitmaps: a fifth evicts the least recently used, and a re-used one is spared', () => {
        expect(SOFT_CACHE_MAX).toBe(4);
        softImage.mockReturnValue(jpeg);
        const show = (name: string) => [req(name)];
        const { rerender } = renderHook(({ list }) => useSoftFocus(list, true), { initialProps: { list: show('/1.jpg') } });
        const load = () => act(() => FakeImage.made[FakeImage.made.length - 1].onload?.());
        load();
        for (const name of ['/2.jpg', '/3.jpg', '/4.jpg']) {
            rerender({ list: show(name) });
            load();
        }
        expect(FakeImage.made).toHaveLength(4);
        // Use /1 again (served from the cache), so /2 is now the least recently used.
        rerender({ list: show('/1.jpg') });
        expect(FakeImage.made).toHaveLength(4);
        rerender({ list: show('/5.jpg') });
        load();
        expect(FakeImage.made).toHaveLength(5);
        // /1 survived: no new load. /2 was evicted: it loads again.
        rerender({ list: show('/1.jpg') });
        expect(FakeImage.made).toHaveLength(5);
        rerender({ list: show('/2.jpg') });
        expect(FakeImage.made).toHaveLength(6);
        expect(FakeImage.made[5].src).toBe('/2.jpg');
    });

    it('keeps every wanted bitmap of a request larger than the cap (twelve tiles), and nothing reloads', () => {
        softImage.mockReturnValue(jpeg);
        const names = Array.from({ length: 12 }, (_, i) => `/m${i + 1}.jpg`);
        const { result, rerender } = renderHook(({ list, on }) => useSoftFocus(list, on), { initialProps: { list: names.map(req), on: true } });
        expect(FakeImage.made).toHaveLength(12);
        act(() => { for (const image of FakeImage.made) image.onload?.(); });
        expect(result.current.status).toBe('ready');
        expect(names.every((n) => result.current.urlOf(n) !== null)).toBe(true);
        // The same request again (a new array, as a re-render may hand it), then off and on: all served from the cache.
        rerender({ list: names.map(req), on: true });
        rerender({ list: names.map(req), on: false });
        rerender({ list: names.map(req), on: true });
        expect(FakeImage.made).toHaveLength(12);
        expect(result.current.status).toBe('ready');
        expect(names.every((n) => result.current.urlOf(n) !== null)).toBe(true);
    });

    it('a failure is not remembered: switching off and on tries once more, and nothing retries in a loop', () => {
        softImage.mockReturnValue(jpeg);
        const requests = [req('/a.jpg')];
        const { result, rerender } = renderHook(({ on }) => useSoftFocus(requests, on), { initialProps: { on: true } });
        act(() => FakeImage.made[0].onerror?.());
        expect(result.current.status).toBe('failed');
        rerender({ on: true });
        rerender({ on: true });
        expect(FakeImage.made).toHaveLength(1);
        rerender({ on: false });
        rerender({ on: true });
        expect(FakeImage.made).toHaveLength(2);
        expect(result.current.status).toBe('pending');
        act(() => FakeImage.made[1].onload?.());
        expect(result.current.status).toBe('ready');
    });

    it('a failed photo is tried again when it comes back after another one', () => {
        softImage.mockReturnValue(jpeg);
        const { rerender } = renderHook(({ list }) => useSoftFocus(list, true), { initialProps: { list: [req('/a.jpg')] } });
        act(() => FakeImage.made[0].onerror?.());
        rerender({ list: [req('/b.jpg')] });
        rerender({ list: [req('/a.jpg')] });
        expect(FakeImage.made.map((i) => i.src)).toEqual(['/a.jpg', '/b.jpg', '/a.jpg']);
    });
});
