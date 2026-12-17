import { describe, it, expect } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { RecapPhoto } from '../../api';
import { recapCase, slideOf } from '../../__fixtures__/v7';
import { StagePhoto } from './StagePhoto';

const coverPhoto = (): RecapPhoto => {
    const photo = slideOf(recapCase('full_final'), 'cover').photo;
    if (!photo) throw new Error('fixture cover has no photo');
    return photo;
};

describe('StagePhoto', () => {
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
});
