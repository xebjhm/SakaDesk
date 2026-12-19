import { describe, it, expect, beforeEach, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';

vi.mock('../../../../utils/clientLog', () => ({ clientLog: vi.fn() }));
import { clientLog } from '../../../../utils/clientLog';
import i18n from '../../../../i18n';
import type { ForYouData, RecapPayload } from '../api';
import { recapCase, slideOf, withSlide } from '../__fixtures__/v8';
import { GALLERY_VARIANTS } from '../__fixtures__/galleryVariants';
import { SLIDE_REGISTRY } from '../slideRegistry';
import { ForYou } from './ForYou';

interface Opts { reducedMotion?: boolean; still?: boolean; paused?: boolean; nickname?: string }

function renderForYou(recap: RecapPayload, opts: Opts = {}) {
    return render(
        <ForYou
            data={slideOf(recap, 'for_you')}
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

const prints = () => screen.getAllByTestId('for-you-print');
const withForYou = (patch: Partial<ForYouData>) => withSlide(recapCase('full_final'), 'for_you', patch);

beforeEach(async () => {
    await i18n.changeLanguage('zh-TW');
    vi.mocked(clientLog).mockClear();
});

describe('ForYou', () => {
    it('is registered as a timed light slide on the default duration', () => {
        expect(SLIDE_REGISTRY.for_you?.component).toBe(ForYou);
        expect(SLIDE_REGISTRY.for_you?.gate).toBeFalsy();
        expect(SLIDE_REGISTRY.for_you?.durationMs).toBeUndefined();
        expect(SLIDE_REGISTRY.for_you?.dark).toBeFalsy();
    });

    it('says what the photos are, in the warm frame', () => {
        renderForYou(recapCase('full_final'));
        expect(screen.getByTestId('slide-frame')).toHaveAttribute('data-variant', 'warm');
        expect(screen.getByText('第二章 ・ 給你的照片')).toBeInTheDocument();
        expect(screen.getByRole('heading').textContent).toBe('有些照片，她說是給你的。');
    });

    it('draws each served gift as a print: her photo 304 × 380, her caption, its date', () => {
        renderForYou(recapCase('full_final'));
        expect(prints()).toHaveLength(2);
        const first = prints()[0];
        const photo = within(first).getByTestId('stage-photo');
        expect(photo).toHaveAttribute('alt', '');
        expect(photo).toHaveClass('h-[380px]', 'w-[304px]');
        // R2 serves no face: the default crop.
        expect(photo.style.objectPosition).toBe('50% 25%');
        const caption = within(first).getByTestId('memory-text');
        expect(caption).toHaveAttribute('lang', 'ja');
        expect(caption).toHaveTextContent('ゆきにだけ見せちゃう📸');
        expect(caption.querySelector('.underline')).toHaveTextContent('ゆき');
        expect(caption).toHaveClass('font-reading', 'line-clamp-3', 'phrase-break');
        expect(within(first).getByTestId('for-you-date')).toHaveTextContent('5 月 5 日');
        expect(within(prints()[1]).getByTestId('memory-text')).toHaveTextContent('ゆきに見せたかった夕焼け🌅');
        expect(within(prints()[1]).getByTestId('for-you-date')).toHaveTextContent('8 月 8 日');
    });

    it('tilts the prints on their outer box: two prints take the first two tilts, three all three', () => {
        const two = renderForYou(recapCase('full_final'));
        expect(prints()[0]).toHaveClass('-rotate-2');
        expect(prints()[1]).toHaveClass('translate-y-2.5', 'rotate-[0.8deg]');
        two.unmount();
        renderForYou(GALLERY_VARIANTS['v-for-you-three']());
        const three = prints();
        expect(three).toHaveLength(3);
        expect(three[2]).toHaveClass('rotate-2');
    });

    it('caps more than three served gifts at three and says so', () => {
        const items = slideOf(GALLERY_VARIANTS['v-for-you-three'](), 'for_you').items;
        renderForYou(withForYou({ items: [...items, items[0]] }));
        expect(prints()).toHaveLength(3);
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('recap_play', { phase: 'data_fallback', key: 'for_you', reason: 'bad_items' });
    });

    it('keeps the print when its photo does not load: the placeholder in the photo\'s place, logged once', () => {
        renderForYou(recapCase('full_final'));
        fireEvent.error(within(prints()[0]).getByTestId('stage-photo'));
        const placeholder = within(prints()[0]).getByTestId('stage-photo-placeholder');
        expect(placeholder).toHaveClass('h-[380px]', 'w-[304px]');
        expect(within(prints()[0]).getByTestId('memory-text')).toHaveTextContent('ゆきにだけ見せちゃう📸');
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('recap_play', { phase: 'photo_error', key: 'for_you' });
    });

    it('fans the prints in on an inner box when it plays; final at once when still or reduced; held while paused', () => {
        const inner = (i: number) => prints()[i].firstElementChild as HTMLElement;
        const { unmount } = renderForYou(recapCase('full_final'));
        expect(inner(0)).toHaveClass('animate-fan-in');
        expect(inner(1).style.animationDelay).toBe('120ms');
        expect(prints()[0]).not.toHaveClass('animate-fan-in');
        unmount();
        const still = renderForYou(recapCase('full_final'), { still: true });
        expect(inner(0)).not.toHaveClass('animate-fan-in');
        still.unmount();
        const reduced = renderForYou(recapCase('full_final'), { reducedMotion: true });
        expect(inner(0)).not.toHaveClass('animate-fan-in');
        reduced.unmount();
        renderForYou(recapCase('full_final'), { paused: true });
        expect(inner(0).style.animationPlayState).toBe('paused');
    });

    it('keeps a long nickname whole inside a clamped caption', () => {
        renderForYou(GALLERY_VARIANTS['v-for-you-nickname-clamped'](), { nickname: 'Alexandria Rose' });
        const caption = within(prints()[0]).getByTestId('memory-text');
        expect(caption.querySelector('.underline')).toHaveTextContent('Alexandria Rose');
        expect(caption).toHaveClass('line-clamp-3', '[&_.underline]:whitespace-nowrap');
    });

    it('has nothing focusable and logs nothing for served data', () => {
        const { container } = renderForYou(recapCase('full_final'));
        expect(container.querySelectorAll('button, a[href], input, select, textarea, [tabindex]')).toHaveLength(0);
        expect(vi.mocked(clientLog)).not.toHaveBeenCalled();
    });

    it('speaks the UI language while her captions stay as written', async () => {
        await i18n.changeLanguage('en');
        const { unmount } = renderForYou(recapCase('full_final'));
        expect(screen.getByRole('heading').textContent).toBe('Some photos, she said, were for you.');
        expect(within(prints()[0]).getByTestId('for-you-date')).toHaveTextContent('May 5');
        expect(within(prints()[0]).getByTestId('memory-text')).toHaveTextContent('ゆきにだけ見せちゃう📸');
        unmount();
        await i18n.changeLanguage('ja');
        renderForYou(recapCase('full_final'));
        expect(screen.getByRole('heading').textContent).not.toMatch(/彼女/);
        expect(within(prints()[0]).getByTestId('for-you-date')).toHaveTextContent('5月5日');
    });
});
