import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';

vi.mock('../../../../utils/clientLog', () => ({ clientLog: vi.fn() }));
import { clientLog } from '../../../../utils/clientLog';
import i18n from '../../../../i18n';
import type { RecapPayload, StarsData } from '../api';
import { recapCase, slideOf, withSlide, type RecapCaseName } from '../__fixtures__/v8';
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
        const mark = within(screen.getByTestId('stars-eyebrow')).getByTestId('star-mark');
        expect(mark).toHaveClass('text-semantic-star');
        // The eyebrow's ★ is a word ("your stars"), so a screen reader hears it.
        expect(mark).toHaveAttribute('role', 'img');
        expect(mark).toHaveAttribute('aria-label', '收藏');
        expect(within(screen.getByTestId('stars-total-line')).getByTestId('star-mark')).toHaveAttribute('aria-hidden', 'true');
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
        const served = stars('shift_resubscribed');
        const kinds = screen.getAllByTestId('star-kind');
        expect(kinds.map((k) => k.dataset.kind)).toEqual(['picture', 'voice', 'text']);
        expect(kinds.map((k) => k.textContent)).toEqual(['照片 2', '語音 1', '文字 3']);
        for (const k of kinds) expect(k.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
        served.unmount();
        renderStars(GALLERY_VARIANTS['v-stars-all-types']());
        expect(screen.getAllByTestId('star-kind').map((k) => k.dataset.kind)).toEqual(['picture', 'video', 'voice', 'text']);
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
        // 19 ems on one served line: no larger size holds it whole, so 15, clamped at nine lines.
        expect(text).toHaveClass('font-reading', 'phrase-break', 'text-pretty', 'line-clamp-9', 'text-stage-15');
        for (const tile of tiles()) expect(within(tile).getByTestId('star-mark')).toHaveClass('text-semantic-star');
    });

    it('marks the nickname in a text tile and keeps it whole', () => {
        renderStars(GALLERY_VARIANTS['v-stars-nickname'](), { nickname: 'Alexandria Rose' });
        const text = screen.getAllByTestId('memory-text').find((el) => el.querySelector('.underline'));
        expect(text?.querySelector('.underline')).toHaveTextContent('Alexandria Rose');
        expect(text).toHaveClass('[&_.underline]:whitespace-nowrap');
    });

    it.each([
        ['v-stars-one', 1, 'row', '1'], ['v-stars-two', 2, 'row', '2'], ['v-stars-three', 3, 'row', '3'],
        ['v-stars-four', 4, 'rows', '2+2'], ['v-stars-five', 5, 'rows', '3+2'], ['v-stars-six', 6, 'rows', '3+3'],
    ] as const)('%s: %i tiles in %s, centred (%s)', (variant, n, layout, rows) => {
        renderStars(GALLERY_VARIANTS[variant]());
        expect(tiles()).toHaveLength(n);
        const area = screen.getByTestId('star-tiles');
        expect(area).toHaveAttribute('data-layout', layout);
        expect(area).toHaveAttribute('data-rows', rows);
        expect(area).toHaveClass('flex-col', 'justify-center', 'items-center');
        // The rows drawn are the rows named: one centred list per row, in order.
        const drawn = within(area).getAllByTestId('star-row');
        expect(drawn.map((r) => within(r).getAllByTestId('star-tile').length).join('+')).toBe(rows);
        for (const r of drawn) expect(r).toHaveClass('flex', 'justify-center');
        // One row: every tile capped at 4 : 5, never one tall row; two rows: the full row height.
        for (const tile of tiles()) expect(tile).toHaveClass(layout === 'row' ? 'h-[280px]' : 'h-[329px]', 'w-[224px]');
    });

    it.each([
        ['v-stars-text-22', 'text-stage-22', 'line-clamp-6'], ['v-stars-text-18', 'text-stage-18', 'line-clamp-7'],
        ['v-stars-text-16', 'text-stage-16', 'line-clamp-8'], ['v-stars-text-15', 'text-stage-15', 'line-clamp-9'],
    ] as const)('%s: her line at %s, clamped at what the tile holds (%s), one wrap rule', (variant, size, clamp) => {
        renderStars(GALLERY_VARIANTS[variant]());
        const texts = tiles().filter((t) => t.dataset.kind === 'text').map((t) => within(t).getByTestId('memory-text'));
        expect(texts).toHaveLength(2);
        for (const text of texts) {
            expect(text).toHaveClass(size, clamp, 'leading-relaxed', 'phrase-break', 'text-pretty');
            expect(text).not.toHaveClass('text-balance');
        }
    });

    it('draws only photos, or only her texts', () => {
        const photos = renderStars(GALLERY_VARIANTS['v-stars-photos-only']());
        expect(tiles().every((t) => t.dataset.kind === 'photo')).toBe(true);
        photos.unmount();
        renderStars(GALLERY_VARIANTS['v-stars-texts-only']());
        expect(tiles()).toHaveLength(6);
        expect(tiles().every((t) => t.dataset.kind === 'text')).toBe(true);
    });

    it('draws a total at odds with the kinds or the tiles as served, and says so', () => {
        renderStars(withStars('shift_resubscribed', { total: 9 }));
        expect(total()).toHaveTextContent(/^9$/);
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('recap_play', { phase: 'data_fallback', key: 'stars', reason: 'kinds_mismatch' });
    });

    it('draws no kinds line for a missing by_type, without throwing, and says so', () => {
        renderStars(withStars('shift_resubscribed', { by_type: null as unknown as StarsData['by_type'] }));
        expect(screen.queryByTestId('star-kinds')).toBeNull();
        expect(tiles()).toHaveLength(5);
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('recap_play', { phase: 'data_fallback', key: 'stars', reason: 'no_kinds' });
    });

    it('skips an unknown kind served as zero without a breadcrumb', () => {
        const odd = { picture: 2, text: 3, voice: 1, sticker: 0 } as unknown as StarsData['by_type'];
        renderStars(withStars('shift_resubscribed', { by_type: odd }));
        expect(screen.getAllByTestId('star-kind')).toHaveLength(3);
        expect(vi.mocked(clientLog)).not.toHaveBeenCalled();
    });

    it.each([
        ['v-stars-total-999', '999', 'text-stage-170'], ['v-stars-total-9999', '9,999', 'text-stage-132'],
        ['v-stars-total-999999', '999,999', 'text-stage-84'], ['v-stars-total-9999999', '9,999,999', 'text-stage-72'],
    ] as const)('%s: the grouped total at the step that keeps it in its column', (variant, shown, size) => {
        renderStars(GALLERY_VARIANTS[variant]());
        expect(total()).toHaveTextContent(new RegExp(`^${shown}$`));
        expect(total()).toHaveClass(size);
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
        expect(screen.getByRole('heading').textContent).toBe('Over the year, you kept\n6 moments.');
        expect(screen.getAllByTestId('star-kind').map((k) => k.textContent)).toEqual(['2 photos', '1 voice message', '3 text messages']);
        expect(within(tiles()[2]).getByTestId('memory-text')).toHaveTextContent('新しいカフェで季節のケーキを食べたよ🍰');
        unmount();
        await i18n.changeLanguage('ja');
        stars('shift_resubscribed');
        expect(screen.getByRole('heading').textContent).not.toMatch(/彼女/);
        expect(screen.getAllByTestId('star-kind').map((k) => k.textContent)).toEqual(['写真 2', 'ボイス 1', 'テキスト 3']);
    });
});
