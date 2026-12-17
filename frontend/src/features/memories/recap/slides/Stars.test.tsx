import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';

vi.mock('../../../../utils/clientLog', () => ({ clientLog: vi.fn() }));
import { clientLog } from '../../../../utils/clientLog';
import i18n from '../../../../i18n';
import type { RecapPayload, StarsData } from '../api';
import { recapCase, slideOf, withSlide, type RecapCaseName } from '../__fixtures__/v7';
import { GALLERY_VARIANTS } from '../__fixtures__/galleryVariants';
import { SLIDE_REGISTRY } from '../slideRegistry';
import { Stars } from './Stars';

interface Opts { reducedMotion?: boolean; still?: boolean; paused?: boolean; nickname?: string }

function renderStars(recap: RecapPayload, opts: Opts = {}) {
    return render(
        <Stars
            data={slideOf(recap, 'stars')}
            recap={recap}
            nickname={opts.nickname ?? 'ゆき'}
            serviceId="hinatazaka46"
            reducedMotion={opts.reducedMotion ?? false}
            paused={opts.paused ?? false}
            still={opts.still ?? false}
            onHoldForMedia={() => {}}
            onMediaEnd={() => {}}
        />,
    );
}

const stars = (name: RecapCaseName, opts?: Opts) => renderStars(recapCase(name), opts);
const withStars = (name: RecapCaseName, patch: Partial<StarsData>) => withSlide(recapCase(name), 'stars', patch);
const tiles = () => screen.getAllByTestId('star-tile');
const total = () => screen.getByTestId('stars-total');

beforeEach(async () => {
    await i18n.changeLanguage('zh-TW');
    vi.mocked(clientLog).mockClear();
});

describe('Stars', () => {
    it('is registered as a timed light slide on the default duration', () => {
        expect(SLIDE_REGISTRY.stars?.component).toBe(Stars);
        expect(SLIDE_REGISTRY.stars?.gate).toBeFalsy();
        expect(SLIDE_REGISTRY.stars?.durationMs).toBeUndefined();
        expect(SLIDE_REGISTRY.stars?.dark).toBeFalsy();
    });

    it('draws the served total large with a ★ in the star colour, and the title says what the reader kept', () => {
        stars('shift_resubscribed');
        expect(screen.getByTestId('slide-frame')).toHaveAttribute('data-variant', 'warm');
        expect(screen.getByTestId('stars-eyebrow').textContent).toBe('第三章 ・ 你的 ');
        expect(within(screen.getByTestId('stars-eyebrow')).getByTestId('star-mark')).toHaveClass('text-semantic-star');
        expect(total()).toHaveTextContent(/^6$/);
        expect(total()).toHaveClass('text-stage-170', 'text-accent-strong');
        expect(within(screen.getByTestId('stars-total-line')).getByTestId('star-mark')).toHaveClass('text-semantic-star', 'fill-current');
        expect(screen.getByRole('heading').textContent).toBe('這一年，你留下了\n6 個瞬間。');
    });

    it('groups a large total and steps it down so it stays in its column', () => {
        renderStars(GALLERY_VARIANTS['v-stars-many']());
        expect(total()).toHaveTextContent(/^1,240$/);
        expect(total()).toHaveClass('text-stage-132');
        expect(screen.getByRole('heading').textContent).toBe('這一年，你留下了\n1,240 個瞬間。');
    });

    it('lists only the kinds present, in the order picture, video, voice, text, each with its icon and count', () => {
        stars('shift_resubscribed');
        const kinds = screen.getAllByTestId('star-kind');
        expect(kinds.map((k) => k.dataset.kind)).toEqual(['picture', 'voice', 'text']);
        expect(kinds.map((k) => k.textContent)).toEqual(['照片 2', '語音 1', '文字 3']);
        for (const k of kinds) expect(k.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
        renderStars(GALLERY_VARIANTS['v-stars-all-types']());
        expect(screen.getAllByTestId('star-kind').slice(3).map((k) => k.dataset.kind)).toEqual(['picture', 'video', 'voice', 'text']);
    });

    it('leaves an unknown kind out and says so, never showing its key', () => {
        const odd = { picture: 2, sticker: 4, text: 3 } as unknown as StarsData['by_type'];
        renderStars(withStars('shift_resubscribed', { by_type: odd }));
        expect(screen.getAllByTestId('star-kind').map((k) => k.dataset.kind)).toEqual(['picture', 'text']);
        expect(screen.getByTestId('star-kinds').textContent).not.toMatch(/sticker/);
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('recap_play', { phase: 'data_fallback', key: 'stars', reason: 'unknown_type' });
    });

    it('draws the photos, then her texts, in the served order, each tile with its ★', () => {
        stars('shift_resubscribed');
        expect(tiles().map((t) => t.dataset.kind)).toEqual(['photo', 'photo', 'text', 'text', 'text']);
        const photo = within(tiles()[0]).getByTestId('stage-photo');
        expect(photo).toHaveAttribute('alt', '');
        expect(photo.style.objectPosition).toBe('50% 25%');
        const text = within(tiles()[2]).getByTestId('memory-text');
        expect(text).toHaveAttribute('lang', 'ja');
        expect(text).toHaveTextContent('新しいカフェで季節のケーキを食べたよ🍰');
        expect(text).toHaveClass('font-reading', 'phrase-break', 'line-clamp-[8]');
        for (const tile of tiles()) expect(within(tile).getByTestId('star-mark')).toHaveClass('text-semantic-star');
    });

    it('marks the nickname in a text tile and keeps it whole', () => {
        renderStars(GALLERY_VARIANTS['v-stars-nickname'](), { nickname: 'Alexandria Rose' });
        const text = screen.getAllByTestId('memory-text').find((el) => el.querySelector('.underline'));
        expect(text?.querySelector('.underline')).toHaveTextContent('Alexandria Rose');
        expect(text).toHaveClass('[&_.underline]:whitespace-nowrap');
    });

    it.each([
        ['v-stars-one', 1, 'row'], ['v-stars-two', 2, 'row'], ['v-stars-three', 3, 'row'],
        ['v-stars-four', 4, 'grid'], ['v-stars-five', 5, 'grid'], ['v-stars-six', 6, 'grid'],
    ] as const)('%s: %i tiles, laid out as one capped %s or two rows', (variant, n, layout) => {
        renderStars(GALLERY_VARIANTS[variant]());
        expect(tiles()).toHaveLength(n);
        expect(screen.getByTestId('star-tiles')).toHaveAttribute('data-layout', layout);
        // One row: every tile capped at 4 : 5 and the row centred, never one tall row.
        if (layout === 'row') for (const tile of tiles()) expect(tile).toHaveClass('h-[280px]', 'w-[224px]');
    });

    it('draws only photos, or only her texts', () => {
        renderStars(GALLERY_VARIANTS['v-stars-photos-only']());
        expect(tiles().every((t) => t.dataset.kind === 'photo')).toBe(true);
        renderStars(GALLERY_VARIANTS['v-stars-texts-only']());
        expect(screen.getAllByTestId('star-tile').slice(6).every((t) => t.dataset.kind === 'text')).toBe(true);
    });

    it('caps more than six served tiles at six and says so', () => {
        const data = slideOf(recapCase('shift_resubscribed'), 'stars');
        renderStars(withStars('shift_resubscribed', { photos: [...data.photos, ...data.photos] }));
        expect(tiles()).toHaveLength(6);
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('recap_play', { phase: 'data_fallback', key: 'stars', reason: 'bad_tiles' });
    });

    it('tilts the tiles on their outer box and lets them fall in on an inner one; none when still or reduced; held while paused', () => {
        const inner = (i: number) => tiles()[i].firstElementChild as HTMLElement;
        const { unmount } = stars('shift_resubscribed');
        expect(tiles()[0]).toHaveClass('-rotate-[1.4deg]');
        expect(tiles()[1]).toHaveClass('rotate-[1.2deg]');
        expect(inner(0)).toHaveClass('animate-fan-in');
        expect(inner(1).style.animationDelay).toBe('380ms');
        expect(tiles()[0]).not.toHaveClass('animate-fan-in');
        unmount();
        const still = stars('shift_resubscribed', { still: true });
        expect(inner(0)).not.toHaveClass('animate-fan-in');
        still.unmount();
        const reduced = stars('shift_resubscribed', { reducedMotion: true });
        expect(inner(0)).not.toHaveClass('animate-fan-in');
        reduced.unmount();
        stars('shift_resubscribed', { paused: true });
        expect(inner(0).style.animationPlayState).toBe('paused');
    });

    it('has nothing focusable and logs nothing for served data', () => {
        const { container } = stars('full_final');
        expect(container.querySelectorAll('button, a[href], input, select, textarea, [tabindex]')).toHaveLength(0);
        expect(vi.mocked(clientLog)).not.toHaveBeenCalled();
    });

    it('speaks the UI language while her words stay as written', async () => {
        await i18n.changeLanguage('en');
        const { unmount } = stars('shift_resubscribed');
        expect(screen.getByRole('heading').textContent).toBe('This year, you kept\n6 moments.');
        expect(screen.getAllByTestId('star-kind').map((k) => k.textContent)).toEqual(['2 photos', '1 voice message', '3 messages']);
        expect(within(tiles()[2]).getByTestId('memory-text')).toHaveTextContent('新しいカフェで季節のケーキを食べたよ🍰');
        unmount();
        await i18n.changeLanguage('ja');
        stars('shift_resubscribed');
        expect(screen.getByRole('heading').textContent).not.toMatch(/彼女/);
        expect(screen.getAllByTestId('star-kind').map((k) => k.textContent)).toEqual(['写真 2', 'ボイス 1', 'テキスト 3']);
    });
});
