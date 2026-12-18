import { describe, it, expect, afterEach, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { estimateMeasure } from './fitPoster';
import { useMeasure } from './useMeasure';

const hidden = () => document.body.querySelector<HTMLElement>('[data-poster-measure]');

afterEach(() => { vi.restoreAllMocks(); });

describe('useMeasure', () => {
    it('falls back to the estimate when the node measures 0 (jsdom)', () => {
        const { result } = renderHook(() => useMeasure('ゆき'));
        const lines = ['%%%がいてくれたから、', '今日もがんばれたよ'];
        expect(result.current('vertical', lines, 24)).toEqual(estimateMeasure('ゆき')('vertical', lines, 24));
        expect(result.current('horizontal', lines, 17)).toEqual(estimateMeasure('ゆき')('horizontal', lines, 17));
    });

    it('measures one hidden node at 20 px with the poster text classes and scales linearly', () => {
        vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(72);
        vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(200);
        const { result, unmount } = renderHook(() => useMeasure('ゆき'));
        expect(result.current('vertical', ['あ<b>&', '%%%へ'], 30)).toEqual({ w: 108, h: 300 });
        const node = hidden();
        expect(node).not.toBeNull();
        expect(node!.getAttribute('aria-hidden')).toBe('true');
        expect(node!.className).toContain('text-recap-poster-fit');
        expect(node!.className).toContain('leading-recap-poster-column');
        expect(node!.style.getPropertyValue('--ds-recap-poster-fit-size')).toBe('20px');
        expect(node!.style.visibility).toBe('hidden');
        expect(node!.style.position).toBe('fixed');
        // Text only, escaped; the nickname as drawn; a line break between columns.
        expect(node!.innerHTML).toBe('あ&lt;b&gt;&amp;<br>ゆきへ');
        expect(result.current('horizontal', ['ひとつめ', 'ふたつめ'], 10)).toEqual({ w: 36, h: 100 });
        expect(node!.className).toContain('leading-recap-poster-row');
        expect(node!.querySelectorAll('div')).toHaveLength(2);
        // One node, however often it measures.
        expect(document.body.querySelectorAll('[data-poster-measure]')).toHaveLength(1);
        unmount();
        expect(hidden()).toBeNull();
    });

    it('measures a hidden nickname as the mask', () => {
        vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(10);
        vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(10);
        const { result, unmount } = renderHook(() => useMeasure(''));
        result.current('vertical', ['%%%へ'], 20);
        expect(hidden()!.textContent).toBe('『＊＊＊』へ');
        unmount();
    });
});
