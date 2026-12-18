import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useSoftFocus, type SoftRequest } from './useSoftFocus';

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
});
