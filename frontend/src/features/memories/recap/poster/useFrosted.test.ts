import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useFrosted } from './useFrosted';

const frostImage = vi.hoisted(() => vi.fn());
vi.mock('../share/sharePhotos', () => ({ frostImage }));

/** A stand-in `Image` that loads when the test says so. */
class FakeImage {
    static last: FakeImage | null = null;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    decoding = '';
    src = '';
    constructor() { FakeImage.last = this; }
}

beforeEach(() => {
    FakeImage.last = null;
    vi.stubGlobal('Image', FakeImage);
});
afterEach(() => {
    vi.unstubAllGlobals();
    frostImage.mockReset();
});

describe('useFrosted', () => {
    it('is off while blur is off and loads nothing', () => {
        const { result } = renderHook(() => useFrosted('/photo.jpg', false));
        expect(result.current).toEqual({ url: null, status: 'off' });
        expect(FakeImage.last).toBeNull();
    });

    it('is pending while loading, then ready with the frosted copy as a PNG data URL', () => {
        frostImage.mockReturnValue({ toDataURL: (type: string) => `data:${type};base64,FROST` });
        const { result } = renderHook(() => useFrosted('/photo.jpg', true));
        expect(result.current).toEqual({ url: null, status: 'pending' });
        expect(FakeImage.last?.src).toBe('/photo.jpg');
        expect(FakeImage.last?.decoding).toBe('async');
        act(() => FakeImage.last?.onload?.());
        expect(frostImage).toHaveBeenCalledWith(FakeImage.last);
        expect(result.current).toEqual({ url: 'data:image/png;base64,FROST', status: 'ready' });
    });

    it('fails when frosting is unsupported', () => {
        frostImage.mockReturnValue(null);
        const { result } = renderHook(() => useFrosted('/a.jpg', true));
        act(() => FakeImage.last?.onload?.());
        expect(result.current).toEqual({ url: null, status: 'failed' });
    });

    it('fails when the picture does not load', () => {
        const { result } = renderHook(() => useFrosted('/a.jpg', true));
        act(() => FakeImage.last?.onerror?.());
        expect(result.current).toEqual({ url: null, status: 'failed' });
        expect(frostImage).not.toHaveBeenCalled();
    });

    it('fails, without throwing, when the canvas refuses (a tainted canvas)', () => {
        frostImage.mockReturnValue({ toDataURL: () => { throw new DOMException('tainted', 'SecurityError'); } });
        const { result } = renderHook(() => useFrosted('/a.jpg', true));
        expect(() => act(() => FakeImage.last?.onload?.())).not.toThrow();
        expect(result.current).toEqual({ url: null, status: 'failed' });
    });

    it('fails at once without a picture', () => {
        const { result } = renderHook(() => useFrosted('', true));
        expect(result.current).toEqual({ url: null, status: 'failed' });
        expect(FakeImage.last).toBeNull();
    });

    it('drops the copy when turned off or given another photo', () => {
        frostImage.mockReturnValue({ toDataURL: () => 'data:image/png;base64,A' });
        const { result, rerender } = renderHook(({ src, on }) => useFrosted(src, on), { initialProps: { src: '/a.jpg', on: true } });
        act(() => FakeImage.last?.onload?.());
        expect(result.current.status).toBe('ready');
        rerender({ src: '/a.jpg', on: false });
        expect(result.current).toEqual({ url: null, status: 'off' });
        rerender({ src: '/b.jpg', on: true });
        expect(result.current).toEqual({ url: null, status: 'pending' });
    });
});
