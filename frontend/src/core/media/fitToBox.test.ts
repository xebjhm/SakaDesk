import { describe, it, expect } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { fitToBoxStyle, naturalSizeOf, useFitToBox, VIEWER_FIT_BOX } from './fitToBox';

function img(width: number, height: number): HTMLImageElement {
    const el = document.createElement('img');
    Object.defineProperty(el, 'naturalWidth', { value: width });
    Object.defineProperty(el, 'naturalHeight', { value: height });
    return el;
}

function video(width: number, height: number): HTMLVideoElement {
    const el = document.createElement('video');
    Object.defineProperty(el, 'videoWidth', { value: width });
    Object.defineProperty(el, 'videoHeight', { value: height });
    return el;
}

describe('fitToBoxStyle', () => {
    it('sizes the media to the box, whichever side limits it, keeping its shape', () => {
        expect(fitToBoxStyle({ width: 768, height: 1024 }, VIEWER_FIT_BOX)).toEqual({
            '--media-fit-width': 'min(90vw, calc(90vh * 768 / 1024))',
        });
    });

    it('takes any CSS lengths for the box', () => {
        expect(fitToBoxStyle({ width: 540, height: 720 }, { width: 'calc(90vw - 2rem)', height: '80vh' })).toEqual({
            '--media-fit-width': 'min(calc(90vw - 2rem), calc(80vh * 540 / 720))',
        });
    });

    it('leaves the media alone while its size is unknown', () => {
        expect(fitToBoxStyle(null, VIEWER_FIT_BOX)).toBeUndefined();
    });
});

describe('naturalSizeOf', () => {
    it('reads an image', () => {
        expect(naturalSizeOf(img(768, 1024))).toEqual({ width: 768, height: 1024 });
    });

    it('reads a video', () => {
        expect(naturalSizeOf(video(540, 720))).toEqual({ width: 540, height: 720 });
    });

    it('is null before anything has loaded', () => {
        expect(naturalSizeOf(img(0, 0))).toBeNull();
        expect(naturalSizeOf(video(0, 0))).toBeNull();
    });
});

describe('useFitToBox', () => {
    it('fits once the media is measured', () => {
        const { result } = renderHook(() => useFitToBox(VIEWER_FIT_BOX, 'a.jpg'));
        expect(result.current.style).toBeUndefined();
        act(() => result.current.measure(img(768, 1024)));
        expect(result.current.style).toEqual({ '--media-fit-width': 'min(90vw, calc(90vh * 768 / 1024))' });
    });

    it('forgets the size when the source changes', () => {
        const { result, rerender } = renderHook(({ src }) => useFitToBox(VIEWER_FIT_BOX, src), {
            initialProps: { src: 'a.jpg' },
        });
        act(() => result.current.measure(img(768, 1024)));
        rerender({ src: 'b.jpg' });
        expect(result.current.style).toBeUndefined();
    });

    it('ignores a measurement taken before the media loaded', () => {
        const { result } = renderHook(() => useFitToBox(VIEWER_FIT_BOX, 'a.jpg'));
        act(() => result.current.measure(img(0, 0)));
        expect(result.current.style).toBeUndefined();
    });
});
