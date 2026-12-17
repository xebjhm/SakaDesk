import { describe, it, expect, beforeAll } from 'vitest';
import React from 'react';
import { render, screen } from '@testing-library/react';
import i18n from '../../../i18n';
import type { CoverData } from './api';
import type { SlideProps } from './slides/common';
import type { SlideRegistry } from './slideRegistry';
import { RECAP_CASES, recapCase } from './__fixtures__/v7';
import { fakeSlide } from './__fixtures__/fakeSlides';
import { SlideGallery, SlideGallerySingle } from './SlideGallery';

beforeAll(async () => { await i18n.changeLanguage('en'); });

/** A stand-in cover that shows the photo it was handed and the callbacks it got. */
const PhotoCover: React.FC<SlideProps<CoverData>> = ({ data, nickname, still, paused, onStart, onHoldForMedia }) => (
    <div data-testid="photo-cover" data-still={String(still)} data-paused={String(paused)} data-start={String(!!onStart)} data-hold={String(!!onHoldForMedia)}>
        <img alt="" src={data.photo?.media_url ?? ''} />
        <span>{nickname}</span>
    </div>
);

const REGISTRY: SlideRegistry = {
    cover: { component: PhotoCover, gate: true },
    months: { component: fakeSlide('months'), dark: true },
};

const casesWith = (key: string) => RECAP_CASES.filter((c) => recapCase(c).slides.some((s) => s.key === key));

describe('SlideGallery', () => {
    it('says plainly that no slide is registered', () => {
        render(<SlideGallery registry={{}} serviceId="hinatazaka46" />);
        expect(screen.getByTestId('recap-gallery')).toHaveAttribute('id', 'recap-gallery');
        expect(screen.getByText('No recap slide is registered yet.')).toBeInTheDocument();
        expect(document.querySelectorAll('[data-recap-shot]')).toHaveLength(0);
    });

    it('shows every registered slide of every fixture case on a labelled 1280 × 800 stage', () => {
        render(<SlideGallery registry={REGISTRY} serviceId="hinatazaka46" />);
        const shots = [...document.querySelectorAll('[data-recap-shot]')];
        const want = [
            ...casesWith('cover').map((c) => `${c}-cover`),
            ...casesWith('months').map((c) => `${c}-months`),
        ].sort();
        expect(shots.map((s) => s.getAttribute('data-recap-shot')).sort()).toEqual(want);
        const first = shots[0];
        expect(first.querySelector('figcaption')).toHaveTextContent(`${first.getAttribute('data-case')} · ${first.getAttribute('data-key')}`);
        expect(first.querySelector('[data-testid="recap-gallery-layer"]')).toHaveClass('h-[800px]', 'w-[1280px]');
        expect(screen.queryByText('No recap slide is registered yet.')).toBeNull();
    });

    it('renders each slide still, not paused, with the gate\'s or a timed slide\'s callbacks', () => {
        render(<SlideGallery registry={REGISTRY} serviceId="hinatazaka46" />);
        const cover = screen.getAllByTestId('photo-cover')[0];
        expect(cover).toHaveAttribute('data-still', 'true');
        expect(cover).toHaveAttribute('data-paused', 'false');
        expect(cover).toHaveAttribute('data-start', 'true');
        expect(cover).toHaveAttribute('data-hold', 'false');
        const months = screen.getAllByTestId('fake-months')[0];
        expect(months).toHaveAttribute('data-callbacks', 'hold end');
        expect(months).toHaveAttribute('data-service', 'hinatazaka46');
    });

    it('hands the slides generated pictures instead of the fixture\'s media URLs', () => {
        render(<SlideGallery registry={REGISTRY} serviceId="hinatazaka46" />);
        const srcs = screen.getAllByTestId('photo-cover').map((c) => c.querySelector('img')?.getAttribute('src') ?? '');
        expect(srcs.some((s) => s.startsWith('data:image/svg+xml,'))).toBe(true);
        for (const src of srcs) expect(src === '' || src.startsWith('data:image/svg+xml,')).toBe(true);
    });
});

describe('SlideGallerySingle', () => {
    it('renders one slide alone on the bare 1280 × 800 layer', () => {
        render(<SlideGallerySingle query={{ recapCase: 'standard', slide: 'months', fit: false }} registry={REGISTRY} serviceId="hinatazaka46" />);
        const root = screen.getByTestId('recap-gallery-single');
        expect(root).toHaveClass('h-[800px]', 'w-[1280px]');
        expect(root).toHaveAttribute('data-recap-shot', 'standard-months');
        expect(screen.getByTestId('fake-months')).toBeInTheDocument();
        expect(screen.queryByTestId('recap-stage')).toBeNull();
    });

    it('with stage=fit renders it through RecapStage filling the window, with the entry\'s dark flag', () => {
        render(<SlideGallerySingle query={{ recapCase: 'standard', slide: 'months', fit: true }} registry={REGISTRY} serviceId="hinatazaka46" />);
        const stage = screen.getByTestId('recap-stage');
        expect(stage).toHaveAttribute('data-slide', 'months');
        expect(stage).toHaveAttribute('data-dark', 'true');
        expect(screen.getByTestId('recap-gallery-single')).toHaveClass('h-screen', 'w-screen');
        expect(screen.getByTestId('fake-months')).toBeInTheDocument();
    });

    it('says so for an unknown case, a slide the case lacks, or an unregistered slide', () => {
        for (const [recapCase, slide] of [['nope', 'months'], ['phrase_fallback', 'months'], ['standard', 'you']]) {
            const { unmount } = render(<SlideGallerySingle query={{ recapCase, slide, fit: false }} registry={REGISTRY} serviceId="hinatazaka46" />);
            expect(screen.getByTestId('recap-gallery-missing')).toHaveTextContent(`${recapCase} / ${slide}`);
            unmount();
        }
    });
});
