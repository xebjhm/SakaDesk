import { describe, it, expect, beforeAll, vi } from 'vitest';
import React from 'react';
import { act, render, screen } from '@testing-library/react';
import i18n from '../../../i18n';
import type { CoverData, MonthsData, VoiceData } from './api';
import type { SlideProps } from './slides/common';
import type { SlideRegistry } from './slideRegistry';
import { RECAP_CASES, recapCase } from './__fixtures__/v8';
import { GALLERY_VARIANT_NAMES, POSTER_STYLE_VARIANTS, POSTER_VARIANTS } from './__fixtures__/galleryVariants';
import { fakeSlide } from './__fixtures__/fakeSlides';
import { OpeningShot, PosterGalleryPage, PosterStyleGalleryPage, RecapEntryShot, SlideGallery, SlideGalleryPage } from './SlideGallery';
import { openingRoster } from './__fixtures__/openingRoster';
import { useSlideClock } from './slides/kit/useSlideClock';
import { useCallShot } from './slides/kit/callShot';

beforeAll(async () => { await i18n.changeLanguage('en'); });

/** A stand-in cover that shows the photo it was handed and the callbacks it got. */
const PhotoCover: React.FC<SlideProps<CoverData>> = ({ data, nickname, still, paused, onStart, onHoldForMedia }) => (
    <div data-testid="photo-cover" data-still={String(still)} data-paused={String(paused)} data-start={String(!!onStart)} data-hold={String(!!onHoldForMedia)}>
        <img alt="" src={data.photo?.media_url ?? ''} />
        <span>{nickname}</span>
    </div>
);

/** A stand-in slide with its own clock: shows the time the clock reads and whether it was drawn still. */
const ClockSlide: React.FC<SlideProps<MonthsData>> = ({ still, paused }) => {
    const at = useSlideClock(!still && !paused, () => null);
    return <p data-testid="clock-slide" data-still={String(still)} data-paused={String(paused)} data-clock-at={String(at)} />;
};

/** A stand-in voice slide: shows the call state the gallery holds it at. */
const CallSlide: React.FC<SlideProps<VoiceData>> = () => <p data-testid="call-slide" data-call={String(useCallShot())} />;

const REGISTRY: SlideRegistry = {
    cover: { component: PhotoCover, gate: true },
    months: { component: fakeSlide('months'), dark: true },
};

const casesWith = (key: string) => RECAP_CASES.filter((c) => recapCase(c).slides.some((s) => s.key === key));

describe('SlideGallery (the design page index)', () => {
    it('says plainly that no slide is registered', () => {
        render(<SlideGallery registry={{}} />);
        expect(screen.getByTestId('recap-gallery')).toHaveAttribute('id', 'recap-gallery');
        expect(screen.getByText('No recap slide is registered yet.')).toBeInTheDocument();
        expect(document.querySelectorAll('[data-recap-shot]')).toHaveLength(0);
    });

    it('lists a row per case with slides and a link per registered slide, drawing no stage', () => {
        render(<SlideGallery registry={REGISTRY} />);
        // The fixture cases' rows (the variants follow; see below).
        const rows = [...document.querySelectorAll('[data-gallery-case]:not([data-variant])')].map((r) => r.getAttribute('data-gallery-case'));
        expect(rows).toEqual(casesWith('cover'));
        const links = [...document.querySelectorAll<HTMLAnchorElement>('a[data-recap-shot]')].filter((a) => !a.getAttribute('data-case')?.startsWith('v-'));
        const want = [
            ...casesWith('cover').map((c) => `${c}-cover`),
            ...casesWith('months').map((c) => `${c}-months`),
        ].sort();
        expect(links.map((a) => a.getAttribute('data-recap-shot')).sort()).toEqual(want);
        const months = links.find((a) => a.getAttribute('data-recap-shot') === 'standard-months');
        expect(months).toHaveAttribute('href', '?view=design&recap=standard&slide=months');
        expect(months).toHaveAttribute('data-case', 'standard');
        expect(months).toHaveAttribute('data-slide', 'months');
        expect(screen.getByRole('link', { name: 'standard' })).toHaveAttribute('href', '?view=design&recap=standard');
        expect(document.querySelector('[data-gallery-case="standard"]')).toHaveTextContent('2 slides');
        expect(screen.queryByTestId('recap-gallery-layer')).toBeNull();
        expect(screen.queryByTestId('photo-cover')).toBeNull();
    });
});

describe('SlideGallery variants', () => {
    it('lists the named variants after every fixture case, marked as variants', () => {
        render(<SlideGallery registry={REGISTRY} />);
        const rows = [...document.querySelectorAll('[data-gallery-case]')];
        const names = rows.map((r) => r.getAttribute('data-gallery-case'));
        const firstVariant = rows.findIndex((r) => r.getAttribute('data-variant') === 'true');
        expect(firstVariant).toBeGreaterThan(0);
        expect(names.slice(0, firstVariant).every((n) => (RECAP_CASES as string[]).includes(n ?? ''))).toBe(true);
        // Only the variants about a slide this registry has (here the cover's and the months').
        expect(names.slice(firstVariant)).toEqual(GALLERY_VARIANT_NAMES.filter((n) => n.startsWith('v-cover-') || n.startsWith('v-months-')));
        expect(rows[firstVariant]).toHaveTextContent('variant');
        expect(document.querySelector('a[data-recap-shot="v-cover-no-photo-cover"]')).toHaveAttribute('href', '?view=design&recap=v-cover-no-photo&slide=cover');
    });

    it('draws a variant like a fixture case, with the stand-in pictures', () => {
        render(<SlideGalleryPage query={{ recapCase: 'v-cover-film-one', slide: 'cover', fit: false }} registry={REGISTRY} serviceId="hinatazaka46" />);
        expect(screen.getByTestId('recap-gallery-single')).toHaveAttribute('data-recap-shot', 'v-cover-film-one-cover');
        expect(screen.getByTestId('photo-cover').querySelector('img')?.getAttribute('src')).toMatch(/^data:image\/svg\+xml,/);
    });

    it('links a variant\'s row only to the slide it is about', () => {
        render(<SlideGallery registry={REGISTRY} />);
        const row = document.querySelector('[data-gallery-case="v-cover-no-photo"]')!;
        expect([...row.querySelectorAll('a[data-slide]')].map((a) => a.getAttribute('data-slide'))).toEqual(['cover']);
        // A fixture case still links every registered slide.
        const full = document.querySelector('[data-gallery-case="full_final"]')!;
        expect([...full.querySelectorAll('a[data-slide]')].map((a) => a.getAttribute('data-slide'))).toEqual(['cover', 'months']);
    });

    it('draws only a variant\'s own slide, and nothing for another slide of it', () => {
        render(<SlideGalleryPage query={{ recapCase: 'v-cover-film-one', slide: null, fit: false }} registry={REGISTRY} serviceId="hinatazaka46" />);
        expect([...document.querySelectorAll('figure')].map((f) => f.getAttribute('data-key'))).toEqual(['cover']);
    });

    it('shows the missing state for another slide of a variant', () => {
        render(<SlideGalleryPage query={{ recapCase: 'v-cover-film-one', slide: 'months', fit: false }} registry={REGISTRY} serviceId="hinatazaka46" />);
        expect(screen.getByTestId('recap-gallery-missing')).toHaveTextContent('v-cover-film-one / months');
    });

    it('resolves a variant\'s slide from the slide keys, never from a registered key that only starts it', () => {
        // `year` is no slide key; `v-year-map-off` is about year_map, which this registry lacks.
        const prefix = { year: { component: fakeSlide('year') } } as unknown as SlideRegistry;
        render(<SlideGallery registry={prefix} />);
        expect(document.querySelector('[data-gallery-case="v-year-map-off"]')).toBeNull();
    });

    it('shows the missing state for an unknown variant', () => {
        render(<SlideGalleryPage query={{ recapCase: 'v-nope', slide: 'cover', fit: false }} registry={REGISTRY} serviceId="hinatazaka46" />);
        expect(screen.getByTestId('recap-gallery-missing')).toHaveTextContent('v-nope / cover');
    });
});

describe('SlideGalleryPage', () => {
    it('draws every registered slide of one case in play order, labelled, still, with generated pictures', () => {
        render(<SlideGalleryPage query={{ recapCase: 'full_final', slide: null, fit: false }} registry={REGISTRY} serviceId="hinatazaka46" />);
        const figures = [...document.querySelectorAll('figure')];
        expect(figures.map((f) => f.querySelector('figcaption')?.textContent)).toEqual(['full_final · cover', 'full_final · months']);
        expect(screen.getAllByTestId('recap-gallery-layer')[0]).toHaveClass('h-[800px]', 'w-[1280px]');
        const cover = screen.getByTestId('photo-cover');
        expect(cover).toHaveAttribute('data-still', 'true');
        expect(cover).toHaveAttribute('data-paused', 'false');
        expect(cover).toHaveAttribute('data-start', 'true');
        expect(cover).toHaveAttribute('data-hold', 'false');
        expect(cover.querySelector('img')?.getAttribute('src')).toMatch(/^data:image\/svg\+xml,/);
        const months = screen.getByTestId('fake-months');
        expect(months).toHaveAttribute('data-callbacks', 'hold end');
        expect(months).toHaveAttribute('data-service', 'hinatazaka46');
    });

    it('renders one slide alone on the bare 1280 × 800 layer', () => {
        render(<SlideGalleryPage query={{ recapCase: 'standard', slide: 'months', fit: false }} registry={REGISTRY} serviceId="hinatazaka46" />);
        const root = screen.getByTestId('recap-gallery-single');
        expect(root).toHaveClass('h-[800px]', 'w-[1280px]');
        expect(root).toHaveAttribute('data-recap-shot', 'standard-months');
        expect(screen.getByTestId('fake-months')).toBeInTheDocument();
        expect(screen.queryByTestId('recap-stage')).toBeNull();
    });

    it('with at=<ms> draws the slide playing, its own clock held at that time', () => {
        const registry: SlideRegistry = { ...REGISTRY, months: { component: ClockSlide } };
        render(<SlideGalleryPage query={{ recapCase: 'standard', slide: 'months', fit: false, atMs: 4500 }} registry={registry} serviceId="hinatazaka46" />);
        const months = screen.getByTestId('clock-slide');
        expect(months).toHaveAttribute('data-still', 'false');
        expect(months).toHaveAttribute('data-paused', 'false');
        expect(months).toHaveAttribute('data-clock-at', '4500');
    });

    it('with call=<state> holds the voice slide\'s call at that state; without it the slide starts its own', () => {
        const registry: SlideRegistry = { ...REGISTRY, voice: { component: CallSlide } };
        const page = render(<SlideGalleryPage query={{ recapCase: 'full_final', slide: 'voice', fit: false, call: 'failed' }} registry={registry} serviceId="hinatazaka46" />);
        expect(screen.getByTestId('call-slide')).toHaveAttribute('data-call', 'failed');
        page.unmount();
        render(<SlideGalleryPage query={{ recapCase: 'full_final', slide: 'voice', fit: false }} registry={registry} serviceId="hinatazaka46" />);
        expect(screen.getByTestId('call-slide')).toHaveAttribute('data-call', 'null');
    });

    it('with stage=fit renders it through RecapStage filling the window, with the entry\'s dark flag', () => {
        render(<SlideGalleryPage query={{ recapCase: 'standard', slide: 'months', fit: true }} registry={REGISTRY} serviceId="hinatazaka46" />);
        const stage = screen.getByTestId('recap-stage');
        expect(stage).toHaveAttribute('data-slide', 'months');
        expect(stage).toHaveAttribute('data-dark', 'true');
        expect(screen.getByTestId('recap-gallery-single')).toHaveClass('h-screen', 'w-screen');
    });

    it.each(['first_words', 'her_day', 'year_map'] as const)(
        'with player=%s plays the real player on the case, paused at that slide, drawn complete',
        (key) => {
            vi.useFakeTimers();
            try {
                const registry: SlideRegistry = Object.fromEntries(
                    recapCase('full_final').slides.map((s) => [s.key, s.key === 'cover' ? { component: PhotoCover, gate: true } : { component: fakeSlide(s.key) }]),
                );
                render(<SlideGalleryPage query={{ recapCase: 'full_final', slide: null, fit: false, player: key }} registry={registry} serviceId="hinatazaka46" />);
                const page = screen.getByTestId('recap-gallery-player');
                expect(page).toHaveAttribute('data-ready', 'false');
                // One press at a time, each rendered before the next (as in the browser).
                for (let i = 0; i < 8; i += 1) act(() => { vi.advanceTimersByTime(120); });
                expect(page).toHaveAttribute('data-ready', 'true');
                const stage = screen.getByTestId('recap-stage');
                expect(stage).toHaveAttribute('data-slide', key);
                expect(stage).toHaveAttribute('data-paused', 'true');
                // Reached by a step while paused: drawn at its final frame.
                expect(screen.getByTestId(`slide-${key}`)).toHaveAttribute('data-still', 'true');
            } finally {
                vi.useRealTimers();
            }
        },
    );

    it('with player= on the cover draws the player at once, and says so for a slide the case lacks', () => {
        const page = render(<SlideGalleryPage query={{ recapCase: 'full_final', slide: null, fit: false, player: 'cover' }} registry={REGISTRY} serviceId="hinatazaka46" />);
        expect(screen.getByTestId('recap-gallery-player')).toHaveAttribute('data-ready', 'true');
        expect(screen.getByTestId('recap-stage')).toHaveAttribute('data-slide', 'cover');
        page.unmount();
        render(<SlideGalleryPage query={{ recapCase: 'full_final', slide: null, fit: false, player: 'nope' }} registry={REGISTRY} serviceId="hinatazaka46" />);
        expect(screen.getByTestId('recap-gallery-missing')).toHaveTextContent('full_final / nope');
        expect(screen.queryByTestId('recap-gallery-player')).toBeNull();
    });

    it('says so for an unknown case, a slide the case lacks, an unregistered slide or a case with none', () => {
        for (const [recapCase, slide, shown] of [
            ['nope', 'months', 'nope / months'], ['phrase_fallback', 'months', 'phrase_fallback / months'],
            ['standard', 'you', 'standard / you'], ['tier_none', null, 'tier_none'], ['nope', null, 'nope'],
        ] as const) {
            const { unmount } = render(<SlideGalleryPage query={{ recapCase, slide, fit: false }} registry={REGISTRY} serviceId="hinatazaka46" />);
            expect(screen.getByTestId('recap-gallery-missing')).toHaveTextContent(shown);
            unmount();
        }
    });
});

describe('RecapEntryShot', () => {
    it('draws the member load\'s timeout card with Retry on the entry\'s paper page, Back in its header', () => {
        render(<RecapEntryShot stage="failed" />);
        expect(screen.getByRole('alert')).toHaveAttribute('data-kind', 'timeout');
        expect(screen.getByRole('button', { name: i18n.t('common.retry') })).toBeInTheDocument();
        expect(screen.getByTestId('memories-page-header')).toContainElement(screen.getByRole('button', { name: i18n.t('recap.poster.backToList') }));
        expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    });

    it('draws the wait for a wait stage, on the same page', () => {
        render(<RecapEntryShot stage="slow" />);
        expect(screen.getByRole('status')).toHaveAttribute('data-stage', 'slow');
        expect(screen.getByTestId('memories-page-header')).toBeInTheDocument();
    });
});

describe('PosterGalleryPage', () => {
    it('indexes every poster variant in the layout, each drawn under a link to its own page', () => {
        const { container } = render(<PosterGalleryPage layout="paper" variant={null} serviceId="hinatazaka46" />);
        const links = Array.from(container.querySelectorAll('a[data-poster-shot]'));
        expect(links.map((a) => a.getAttribute('data-variant'))).toEqual(Object.keys(POSTER_VARIANTS));
        expect(links[0].getAttribute('href')).toBe(`?view=design&poster=paper&variant=${Object.keys(POSTER_VARIANTS)[0]}`);
        expect(screen.getAllByTestId('poster-view')).toHaveLength(Object.keys(POSTER_VARIANTS).length);
        // Each is drawn in the layout asked for, except the two whose sentence paper cannot hold (`shownLayout`).
        const views = screen.getAllByTestId('poster-view');
        expect(Object.keys(POSTER_VARIANTS).filter((_, i) => views[i].getAttribute('data-layout') !== 'paper')).toEqual(['text-run', 'text-prolonged']);
        expect(views.every((v) => v.getAttribute('data-fits') === 'true')).toBe(true);
    });

    it('draws one variant alone, ready for the shot, and says so for an unknown one', () => {
        const { rerender } = render(<PosterGalleryPage layout="full" variant="face-right" serviceId="hinatazaka46" />);
        const shot = screen.getByTestId('recap-gallery-poster');
        expect(shot).toHaveAttribute('data-ready', 'true');
        expect(screen.getAllByTestId('poster-view')).toHaveLength(1);
        expect(screen.getByTestId('poster-view')).toHaveAttribute('data-side', 'left');
        rerender(<PosterGalleryPage layout="full" variant="soft" serviceId="hinatazaka46" />);
        // The soft bitmap is still being made (jsdom loads no picture): not ready for a shot; the original is drawn meanwhile.
        expect(screen.getByTestId('recap-gallery-poster')).toHaveAttribute('data-ready', 'false');
        expect(screen.getByTestId('recap-gallery-poster')).toHaveAttribute('data-soft', 'pending');
        expect(screen.getByTestId('poster-photo')).toBeInTheDocument();
        rerender(<PosterGalleryPage layout="full" variant="nope" serviceId="hinatazaka46" />);
        expect(screen.getByTestId('recap-gallery-missing')).toBeInTheDocument();
    });
});

describe('PosterStyleGalleryPage', () => {
    it('draws every style variant under its link, and one alone in the shot frame', () => {
        const { unmount } = render(<PosterStyleGalleryPage style="year_map" variant={null} serviceId="hinatazaka46" />);
        const links = screen.getAllByRole('link');
        expect(links.map((a) => a.getAttribute('data-variant'))).toEqual(Object.keys(POSTER_STYLE_VARIANTS.year_map));
        expect(screen.getAllByTestId('poster-view').every((v) => v.getAttribute('data-style') === 'year_map')).toBe(true);
        unmount();
        render(<PosterStyleGalleryPage style="twelve_months" variant="twelve" serviceId="hinatazaka46" />);
        expect(screen.getByTestId('recap-gallery-poster-style')).toHaveAttribute('data-ready', 'true');
        expect(screen.getAllByTestId('poster-month')).toHaveLength(12);
    });

    it('draws the other-group variant for a group that is not a 坂 group', () => {
        render(<PosterStyleGalleryPage style="year_map" variant="other-group" serviceId="hinatazaka46" />);
        expect(screen.getByTestId('poster-foot')).toHaveTextContent(i18n.t('recap.poster.taglineTogether'));
    });

    it('says so for an unknown variant', () => {
        render(<PosterStyleGalleryPage style="title_page" variant="nope" serviceId="hinatazaka46" />);
        expect(screen.getByTestId('recap-gallery-missing')).toBeInTheDocument();
    });
});

describe('OpeningShot', () => {
    it('draws the stars slide still on the bare layer, one star per member of the roster', () => {
        render(<OpeningShot shot="o1_stars" roster={18} fit={false} />);
        const page = screen.getByTestId('recap-gallery-single');
        expect(page).toHaveAttribute('data-recap-shot', 'opening-o1_stars');
        expect(screen.getAllByTestId('opening-star')).toHaveLength(18);
        for (const star of screen.getAllByTestId('opening-star')) expect(star.className).not.toMatch(/animate-/);
    });

    it('draws the titles slide through the stage with stage=fit', () => {
        render(<OpeningShot shot="o2_titles" roster={null} fit />);
        expect(screen.getByTestId('recap-stage')).toHaveAttribute('data-slide', 'o2_titles');
        expect(screen.getAllByTestId('opening-title').length).toBeGreaterThan(0);
    });
});

describe('openingRoster', () => {
    it('builds a roster of the asked size with seven titles on members that have a recap', () => {
        const big = openingRoster(60);
        expect(big.members).toHaveLength(60);
        expect(big.opening.star_order).toEqual(big.members.map((m) => m.member_id));
        const titled = big.members.filter((m) => m.title_key);
        expect(titled).toHaveLength(7);
        expect(titled.every((m) => m.tier === 'full')).toBe(true);
        expect(new Set(titled.map((m) => m.title_key)).size).toBe(7);
        expect(big.members.filter((m) => m.oshi)).toHaveLength(1);
        expect(big.opening.first_message?.member_id).toBe(big.members[2].member_id);
    });

    it('with no size is the contract fixture\'s overview', () => {
        expect(openingRoster(null).members.length).toBeGreaterThanOrEqual(2);
    });
});
