import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

vi.mock('../../../../../utils/clientLog', () => ({ clientLog: vi.fn() }));

import { clientLog } from '../../../../../utils/clientLog';
import { SlideFrame } from './SlideFrame';
import type { RecapPhoto } from '../../api';
import { recapCase, slideOf } from '../../__fixtures__/v7';
import { StagePhoto } from './StagePhoto';

const coverPhoto = (): RecapPhoto => {
    const photo = slideOf(recapCase('full_final'), 'cover').photo;
    if (!photo) throw new Error('fixture cover has no photo');
    return photo;
};

const logged = () => vi.mocked(clientLog).mock.calls;

describe('StagePhoto', () => {
    beforeEach(() => vi.mocked(clientLog).mockClear());

    it('crops the photo with object-fit cover at its focus, decorative', () => {
        const photo = coverPhoto();
        render(<StagePhoto photo={photo} boxW={560} boxH={800} className="absolute left-0 top-0 h-[800px] w-[560px]" />);
        const img = screen.getByTestId('stage-photo');
        expect(img.tagName).toBe('IMG');
        expect(img).toHaveAttribute('src', photo.media_url);
        expect(img).toHaveAttribute('alt', '');
        expect(img).toHaveClass('object-cover', 'w-[560px]');
        // R2 serves no face, so the fallback focus.
        expect(img.style.objectPosition).toBe('50% 25%');
    });

    it('decodes off the main thread, so a large photo never stalls a slide\'s first frame', () => {
        render(<StagePhoto photo={coverPhoto()} boxW={560} boxH={800} />);
        expect(screen.getByTestId('stage-photo')).toHaveAttribute('decoding', 'async');
    });

    it('uses the face focus when the photo has one', () => {
        const photo = { ...coverPhoto(), w: 2000, h: 1000, face: { x: 0.05, y: 0.2, w: 0.1, h: 0.2 } };
        render(<StagePhoto photo={photo} boxW={1280} boxH={800} fx={0.34} fy={0.42} />);
        expect(screen.getByTestId('stage-photo').style.objectPosition).toBe('0% 0%');
    });

    it('shows the paper placeholder for no photo and after a load error', () => {
        const { unmount } = render(<StagePhoto photo={null} boxW={190} boxH={200} className="h-[200px] w-[190px]" />);
        const empty = screen.getByTestId('stage-photo-placeholder');
        expect(empty).toHaveClass('bg-memories-paper', 'h-[200px]');
        expect(empty.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
        unmount();

        const photo = coverPhoto();
        const { rerender } = render(<StagePhoto photo={photo} boxW={560} boxH={800} />);
        fireEvent.error(screen.getByTestId('stage-photo'));
        expect(screen.getByTestId('stage-photo-placeholder')).toBeInTheDocument();
        expect(screen.queryByTestId('stage-photo')).toBeNull();
        // Another photo gets its own try.
        rerender(<StagePhoto photo={{ ...photo, media_url: `${photo.media_url}?next` }} boxW={560} boxH={800} />);
        expect(screen.getByTestId('stage-photo')).toBeInTheDocument();
    });

    it('fills its box by default, and a size in className wins', () => {
        const { unmount } = render(<StagePhoto photo={null} boxW={190} boxH={200} />);
        expect(screen.getByTestId('stage-photo-placeholder')).toHaveClass('h-full', 'w-full');
        unmount();
        render(<StagePhoto photo={coverPhoto()} boxW={190} boxH={200} />);
        expect(screen.getByTestId('stage-photo')).toHaveClass('h-full', 'w-full');
        const sized = render(<StagePhoto photo={null} boxW={190} boxH={200} className="h-[200px] w-[190px]" />);
        const box = sized.container.querySelector('[data-testid="stage-photo-placeholder"]');
        expect(box).toHaveClass('h-[200px]', 'w-[190px]');
        expect(box).not.toHaveClass('h-full');
        expect(box).not.toHaveClass('w-full');
    });

    it('keeps the paper card off a dark frame: the ground shows through, the mark in an on-dark ink', () => {
        const { unmount } = render(<SlideFrame variant="night" slideKey="sentence"><StagePhoto photo={null} boxW={190} boxH={200} /></SlideFrame>);
        const onDark = screen.getByTestId('stage-photo-placeholder');
        expect(onDark).toHaveClass('text-recap-on-dark-mid');
        expect(onDark).not.toHaveClass('bg-memories-paper');
        expect(onDark).not.toHaveClass('text-muted');
        unmount();
        // A light frame, and no frame at all, keep the paper card.
        for (const ui of [<SlideFrame key="l" variant="paper" slideKey="cover"><StagePhoto photo={null} boxW={190} boxH={200} /></SlideFrame>, <StagePhoto key="n" photo={null} boxW={190} boxH={200} />]) {
            const r = render(ui);
            expect(screen.getByTestId('stage-photo-placeholder')).toHaveClass('bg-memories-paper', 'text-muted');
            r.unmount();
        }
    });

    it('logs one photo_error per failed URL with the frame\'s slide key, and nothing else', () => {
        const photo = coverPhoto();
        const { rerender } = render(<SlideFrame variant="paper" slideKey="cover"><StagePhoto photo={photo} boxW={560} boxH={800} /></SlideFrame>);
        fireEvent.error(screen.getByTestId('stage-photo'));
        expect(logged()).toEqual([['recap_play', { phase: 'photo_error', key: 'cover' }]]);
        // Drawn again (and failing again) with the same URL: no second breadcrumb.
        rerender(<SlideFrame variant="paper" slideKey="cover"><StagePhoto photo={{ ...photo }} boxW={560} boxH={800} /></SlideFrame>);
        expect(logged()).toHaveLength(1);
        // Another URL fails: its own breadcrumb.
        rerender(<SlideFrame variant="paper" slideKey="cover"><StagePhoto photo={{ ...photo, media_url: `${photo.media_url}?b` }} boxW={560} boxH={800} /></SlideFrame>);
        fireEvent.error(screen.getByTestId('stage-photo'));
        expect(logged()).toHaveLength(2);
        expect(JSON.stringify(logged())).not.toContain(photo.media_url);
    });

    it('logs with no key outside a frame, and nothing for a slide with no photo', () => {
        const { unmount } = render(<StagePhoto photo={null} boxW={190} boxH={200} />);
        expect(logged()).toEqual([]);
        unmount();
        render(<StagePhoto photo={coverPhoto()} boxW={560} boxH={800} />);
        fireEvent.error(screen.getByTestId('stage-photo'));
        expect(logged()).toEqual([['recap_play', { phase: 'photo_error' }]]);
    });
});
