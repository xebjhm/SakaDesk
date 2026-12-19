import { describe, it, expect, afterEach, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { estimateMeasure } from './fitPoster';
import { posterTextHtml } from './posterTextStyle';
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

    it('measures the drawn markup in one hidden lang="ja" node at 20 px and scales linearly', () => {
        vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(72);
        vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(200);
        const { result, unmount } = renderHook(() => useMeasure('ゆき'));
        const columns = ['あ<b>&', '%%%へ24日'];
        expect(result.current('vertical', columns, 30)).toEqual({ w: 108, h: 300 });
        const node = hidden();
        expect(node).not.toBeNull();
        expect(node!.getAttribute('aria-hidden')).toBe('true');
        expect(node!.getAttribute('lang')).toBe('ja');
        expect(node!.className).toContain('text-recap-poster-fit');
        expect(node!.className).toContain('leading-recap-poster-column');
        expect(node!.style.getPropertyValue('--ds-recap-poster-fit-size')).toBe('20px');
        expect(node!.style.visibility).toBe('hidden');
        expect(node!.style.position).toBe('fixed');
        // The drawn markup: escaped text, the marked nickname span, the upright number, a break between columns.
        expect(node!.innerHTML).toBe(posterTextHtml('vertical', columns, 'ゆき', false));
        expect(node!.innerHTML).toContain('あ&lt;b&gt;&amp;<br>');
        expect(node!.querySelector('[data-testid="poster-nickname"]')?.className).toContain('py-1');
        expect(node!.querySelector('[class*="text-combine-upright"]')?.textContent).toBe('24');
        expect(result.current('horizontal', ['ひとつめ', 'ふたつめ'], 10)).toEqual({ w: 36, h: 100 });
        expect(node!.className).toContain('leading-recap-poster-row');
        // The measuring node breaks a run with no break point as the drawn block does.
        expect(node!.className.split(' ')).toContain('break-words');
        // Rows wrap where the drawn block does: the 396 px inner width at 10 px is 792 px at 20 px.
        expect(node!.style.width).toBe('792px');
        expect(node!.querySelectorAll('span.block')).toHaveLength(2);
        // One node, however often it measures.
        expect(document.body.querySelectorAll('[data-poster-measure]')).toHaveLength(1);
        unmount();
        expect(hidden()).toBeNull();
    });

    it('measures rows in a box as many ems wide as the drawn 396 px box at each size', () => {
        const widths: string[] = [];
        vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
            widths.push(this.style.width);
            return 396;
        });
        vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(70);
        const { result, unmount } = renderHook(() => useMeasure('ゆき'));
        const rows = ['ひとつめのながいぎょう', 'ふたつめ'];
        // The same rows at three sizes are three measurements (the size is in the cache key).
        expect(result.current('horizontal', rows, 19)).toEqual({ w: (396 * 19) / 20, h: (70 * 19) / 20 });
        result.current('horizontal', rows, 17);
        result.current('horizontal', rows, 15);
        result.current('horizontal', rows, 17);
        expect(widths).toEqual([`${(396 * 20) / 19}px`, `${(396 * 20) / 17}px`, '528px']);
        // Columns never wrap (`whitespace-nowrap`): one measurement serves every size.
        widths.length = 0;
        result.current('vertical', rows, 30);
        result.current('vertical', rows, 16);
        expect(widths).toEqual(['']);
        unmount();
    });

    it('measures a hidden nickname as the mask', () => {
        vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(10);
        vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(10);
        const { result, unmount } = renderHook(() => useMeasure(''));
        result.current('vertical', ['%%%へ'], 20);
        expect(hidden()!.textContent).toBe('『＊＊＊』へ');
        expect(hidden()!.querySelector('[data-testid="poster-nickname"]')).toBeNull();
        unmount();
    });

    it('measures again, with a new measurer, when a web font finishes loading', () => {
        const fonts = new EventTarget();
        Object.defineProperty(document, 'fonts', { value: fonts, configurable: true });
        try {
            let width = 40;
            vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(() => width);
            vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(100);
            const { result, unmount } = renderHook(() => useMeasure('ゆき'));
            const first = result.current;
            expect(first('vertical', ['あいう'], 20)).toEqual({ w: 40, h: 100 });
            width = 50;
            // Cached until the fonts change.
            expect(first('vertical', ['あいう'], 20)).toEqual({ w: 40, h: 100 });
            act(() => { fonts.dispatchEvent(new Event('loadingdone')); });
            expect(result.current).not.toBe(first);
            expect(result.current('vertical', ['あいう'], 20)).toEqual({ w: 50, h: 100 });
            // The old generation's measurement was dropped: the old measurer measures afresh too.
            width = 60;
            expect(first('vertical', ['あいう'], 20)).toEqual({ w: 60, h: 100 });
            unmount();
        } finally {
            delete (document as { fonts?: unknown }).fonts;
        }
    });
});
