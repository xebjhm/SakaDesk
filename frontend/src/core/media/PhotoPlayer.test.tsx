import { describe, it, expect, vi } from 'vitest';
import { render, fireEvent } from '@testing-library/react';
import { PhotoPlayer } from './PhotoPlayer';

describe('PhotoPlayer', () => {
    it('resets the broken-image state when src changes (fullscreen navigation)', () => {
        const { queryByAltText, rerender } = render(
            <PhotoPlayer variant="fullscreen" src="/photo-a.jpg" alt="photo A" />
        );

        // A broken/missing photo trips the error fallback.
        const img = queryByAltText('photo A') as HTMLImageElement;
        expect(img).toBeTruthy();
        fireEvent.error(img);
        expect(queryByAltText('photo A')).toBeNull(); // fallback shown, img gone

        // Navigating to another photo (same instance, new src) must recover —
        // previously hasError latched and every later photo stayed broken.
        rerender(<PhotoPlayer variant="fullscreen" src="/photo-b.jpg" alt="photo B" />);
        expect(queryByAltText('photo B')).toBeTruthy();
    });

    it('switches to fallbackSrc when src fails, and only then shows the broken look', () => {
        const onError = vi.fn();
        const { getByAltText, queryByAltText } = render(
            <PhotoPlayer variant="bubble" src="/thumb.webp" fallbackSrc="/full.jpg" alt="photo" onError={onError} />
        );
        fireEvent.error(getByAltText('photo'));
        expect(getByAltText('photo')).toHaveAttribute('src', '/full.jpg');
        expect(onError).not.toHaveBeenCalled();
        fireEvent.error(getByAltText('photo'));
        expect(queryByAltText('photo')).toBeNull();
        expect(onError).toHaveBeenCalledTimes(1);
    });

    describe('bubble load state (L5)', () => {
        it('starts transparent, fades in on load and reports it once', () => {
            const onLoad = vi.fn();
            const { getByAltText } = render(<PhotoPlayer variant="bubble" src="/写真🌸.jpg" alt="photo" onLoad={onLoad} />);
            const img = getByAltText('photo');
            expect(img.className).toContain('opacity-0');
            expect(img.className).toContain('transition-opacity');
            expect(img.className).toContain('motion-reduce:transition-none');
            fireEvent.load(img);
            expect(img.className).toContain('opacity-100');
            expect(onLoad).toHaveBeenCalledTimes(1);
        });

        it('shows an already complete (cached) image at once and reports it', () => {
            const complete = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'complete');
            const natural = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'naturalWidth');
            Object.defineProperty(HTMLImageElement.prototype, 'complete', { configurable: true, get: () => true });
            Object.defineProperty(HTMLImageElement.prototype, 'naturalWidth', { configurable: true, get: () => 640 });
            try {
                const onLoad = vi.fn();
                const { getByAltText } = render(<PhotoPlayer variant="bubble" src="/cached.jpg" alt="photo" onLoad={onLoad} />);
                expect(getByAltText('photo').className).toContain('opacity-100');
                expect(onLoad).toHaveBeenCalledTimes(1);
            } finally {
                if (complete) Object.defineProperty(HTMLImageElement.prototype, 'complete', complete);
                if (natural) Object.defineProperty(HTMLImageElement.prototype, 'naturalWidth', natural);
                else delete (HTMLImageElement.prototype as { naturalWidth?: number }).naturalWidth;
            }
        });

        it('a complete but broken image (naturalWidth 0) is not treated as loaded', () => {
            const onLoad = vi.fn();
            const { getByAltText } = render(<PhotoPlayer variant="bubble" src="/broken.jpg" alt="photo" onLoad={onLoad} />);
            expect(getByAltText('photo').className).toContain('opacity-0');
            expect(onLoad).not.toHaveBeenCalled();
        });

        it('a bubble without onLoad (the letter viewer) paints at once, with no fade', () => {
            const { getByAltText } = render(<PhotoPlayer variant="bubble" src="/letter.jpg" alt="photo" />);
            expect(getByAltText('photo').className).not.toContain('opacity-0');
        });

        it('the fullscreen variant has no fade', () => {
            const { getByAltText } = render(<PhotoPlayer variant="fullscreen" src="/full.jpg" alt="photo" />);
            expect(getByAltText('photo').className).not.toContain('opacity-0');
        });
    });

    describe('fullscreen fit (viewer fills the window)', () => {
        function sized(el: HTMLElement, width: number, height: number) {
            Object.defineProperty(el, 'naturalWidth', { configurable: true, value: width });
            Object.defineProperty(el, 'naturalHeight', { configurable: true, value: height });
        }

        it('enlarges a loaded photo to the viewer box, keeping its shape', () => {
            const { getByAltText } = render(<PhotoPlayer variant="fullscreen" src="/a.jpg" alt="photo" />);
            const img = getByAltText('photo');
            expect(img.style.getPropertyValue('--media-fit-width')).toBe('');
            sized(img, 768, 1024);
            fireEvent.load(img);
            expect(img).toHaveClass('w-[var(--media-fit-width,auto)]');
            expect(img.style.getPropertyValue('--media-fit-width')).toBe('min(90vw, calc(90vh * 768 / 1024))');
        });

        it('fits to the box it is given', () => {
            const { getByAltText } = render(
                <PhotoPlayer variant="fullscreen" src="/a.jpg" alt="photo" fitBox={{ width: 'calc(90vw - 2rem)', height: '80vh' }} />,
            );
            const img = getByAltText('photo');
            sized(img, 540, 720);
            fireEvent.load(img);
            expect(img.style.getPropertyValue('--media-fit-width')).toBe('min(calc(90vw - 2rem), calc(80vh * 540 / 720))');
        });

        it('drops the fit when the viewer moves to another photo, until that one loads', () => {
            const { getByAltText, rerender } = render(<PhotoPlayer variant="fullscreen" src="/a.jpg" alt="photo" />);
            const img = getByAltText('photo');
            sized(img, 768, 1024);
            fireEvent.load(img);
            rerender(<PhotoPlayer variant="fullscreen" src="/b.jpg" alt="photo" />);
            expect(getByAltText('photo').style.getPropertyValue('--media-fit-width')).toBe('');
        });

        it('keeps the zoom transform alongside the fit', () => {
            const { getByAltText } = render(<PhotoPlayer variant="fullscreen" src="/a.jpg" alt="photo" zoom={2} pan={{ x: 5, y: 6 }} />);
            const img = getByAltText('photo');
            sized(img, 768, 1024);
            fireEvent.load(img);
            expect(img.style.transform).toBe('translate(5px, 6px) scale(2)');
        });
    });
});
