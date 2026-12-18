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
    it('is null while off and loads nothing', () => {
        const { result } = renderHook(() => useFrosted('/photo.jpg', false));
        expect(result.current).toBeNull();
        expect(FakeImage.last).toBeNull();
    });

    it('is null while loading, then the frosted copy as a PNG data URL', () => {
        frostImage.mockReturnValue({ toDataURL: (type: string) => `data:${type};base64,FROST` });
        const { result } = renderHook(() => useFrosted('/photo.jpg', true));
        expect(result.current).toBeNull();
        expect(FakeImage.last?.src).toBe('/photo.jpg');
        expect(FakeImage.last?.decoding).toBe('async');
        act(() => FakeImage.last?.onload?.());
        expect(frostImage).toHaveBeenCalledWith(FakeImage.last);
        expect(result.current).toBe('data:image/png;base64,FROST');
    });

    it('stays null when frosting is unsupported or the picture fails', () => {
        frostImage.mockReturnValue(null);
        const { result, rerender } = renderHook(({ src }) => useFrosted(src, true), { initialProps: { src: '/a.jpg' } });
        act(() => FakeImage.last?.onload?.());
        expect(result.current).toBeNull();
        rerender({ src: '/b.jpg' });
        act(() => FakeImage.last?.onerror?.());
        expect(result.current).toBeNull();
    });

    it('drops the copy when turned off or given another photo', () => {
        frostImage.mockReturnValue({ toDataURL: () => 'data:image/png;base64,A' });
        const { result, rerender } = renderHook(({ src, on }) => useFrosted(src, on), { initialProps: { src: '/a.jpg', on: true } });
        act(() => FakeImage.last?.onload?.());
        expect(result.current).toBe('data:image/png;base64,A');
        rerender({ src: '/a.jpg', on: false });
        expect(result.current).toBeNull();
        rerender({ src: '/b.jpg', on: true });
        expect(result.current).toBeNull();
    });
});
