import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

vi.mock('../../../../utils/clientLog', () => ({ clientLog: vi.fn() }));
import { clientLog } from '../../../../utils/clientLog';
import i18n from '../../../../i18n';
import type { MonthsData, RecapPayload } from '../api';
import { recapCase, slideOf, withSlide, type RecapCaseName } from '../__fixtures__/v8';
import { fakeRegistry } from '../__fixtures__/fakeSlides';
import { RecapPlayer } from '../RecapPlayer';
import { SLIDE_KEYS, SLIDE_REGISTRY, slideDurationMs } from '../slideRegistry';
import { MONTH_STEP_MS, MONTHS_GRID_MS, monthsDurationMs } from './kit/monthsClock';
import { Months } from './Months';

interface Opts { reducedMotion?: boolean; still?: boolean; paused?: boolean; nickname?: string }

const props = (recap: RecapPayload, opts: Opts = {}) => ({
    data: slideOf(recap, 'months'),
    recap,
    nickname: opts.nickname ?? 'ゆき🌙',
    serviceId: 'hinatazaka46',
    reducedMotion: opts.reducedMotion ?? false,
    paused: opts.paused ?? false,
    still: opts.still ?? false,
    onHoldForMedia: () => {},
    onMediaEnd: () => {},
});

const renderMonths = (recap: RecapPayload, opts: Opts = {}) => {
    const view = render(<Months {...props(recap, opts)} />);
    return { ...view, set: (next: Opts) => view.rerender(<Months {...props(recap, { ...opts, ...next })} />) };
};
const months = (name: RecapCaseName, opts?: Opts) => renderMonths(recapCase(name), opts);
const monthsWith = (patch: Partial<MonthsData>, opts?: Opts, name: RecapCaseName = 'full_final') =>
    renderMonths(withSlide(recapCase(name), 'months', patch), opts);

/** The first `n` months of the full year, as served (photos and lines kept). */
const firstMonths = (n: number) => slideOf(recapCase('full_final'), 'months').cells.slice(0, n);

const root = () => screen.getByTestId('months');
const phase = () => root().dataset.phase;
const playing = () => Number(root().dataset.month);
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const gridCells = () => within(screen.getByTestId('months-grid')).getAllByTestId('months-cell');
const thumbs = () => screen.getAllByTestId('months-thumb');

beforeEach(async () => {
    await i18n.changeLanguage('zh-TW');
    vi.mocked(clientLog).mockClear();
});
afterEach(() => { vi.useRealTimers(); });

describe('Months', () => {
    it('is registered as a light timed slide lasting 1.5 s a month and 2 s of grid', () => {
        const entry = SLIDE_REGISTRY.months!;
        expect(entry.component).toBe(Months);
        expect(entry.gate).toBeFalsy();
        expect(entry.dark).toBeFalsy();
        const duration = entry.durationMs as (d: MonthsData) => number;
        expect(duration(slideOf(recapCase('full_final'), 'months'))).toBe(1500 * 12 + 2000);
        expect(duration(slideOf(recapCase('shift_resubscribed'), 'months'))).toBe(1500 * 9 + 2000);
        expect(duration({ cells: firstMonths(7) })).toBe(monthsDurationMs(7));
    });

    describe('the grid', () => {
        it('stands on plain paper under its chapter line and title', () => {
            months('full_final', { still: true });
            expect(screen.getByTestId('slide-frame')).toHaveAttribute('data-variant', 'paper');
            expect(within(screen.getByTestId('months-grid')).getByText('第一章 ・ 十二個月')).toBeInTheDocument();
            expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('一個月一個月地，再走一次。');
        });

        it('counts the months in its chapter line when the year is not whole', () => {
            months('shift_resubscribed', { still: true });
            expect(within(screen.getByTestId('months-grid')).getByText('第一章 ・ 9 個月')).toBeInTheDocument();
        });

        it('shows every month at once when still, with no clock', () => {
            vi.useFakeTimers();
            months('full_final', { still: true });
            expect(phase()).toBe('grid');
            expect(gridCells()).toHaveLength(12);
            expect(screen.getByTestId('months-grid')).toHaveClass('opacity-100');
            expect(vi.getTimerCount()).toBe(0);
        });

        it('shows every month at once under reduced motion, with no clock', () => {
            vi.useFakeTimers();
            months('full_final', { reducedMotion: true });
            expect(phase()).toBe('grid');
            tick(30_000);
            expect(phase()).toBe('grid');
            expect(vi.getTimerCount()).toBe(0);
        });

        it.each([
            [12, 6], [7, 6], [6, 6], [5, 5], [4, 4], [1, 1],
        ])('lays %i months in %i columns of at most 180 px', (n, cols) => {
            monthsWith({ cells: firstMonths(n) }, { still: true });
            expect(screen.getByTestId('months-grid-list').style.gridTemplateColumns).toBe(`repeat(${cols}, minmax(0, 180px))`);
            expect(gridCells()).toHaveLength(n);
        });

        it('draws each month as its numeral and the small 月, over the photo', () => {
            months('full_final', { still: true });
            const march = gridCells()[2];
            expect(within(march).getByTestId('months-numeral').textContent).toBe('3月');
            expect(within(march).getByTestId('stage-photo')).toBeInTheDocument();
        });

        it('quotes her line as she wrote it, the nickname in place, clamped at two lines', () => {
            months('full_final', { still: true });
            const line = within(gridCells()[0]).getByTestId('memory-text');
            expect(line).toHaveAttribute('lang', 'ja');
            expect(line).toHaveTextContent('ゆき🌙は今日なに食べた？🍙');
            expect(line.querySelector('.underline')).toHaveTextContent('ゆき🌙');
            expect(line).toHaveClass('font-reading', 'line-clamp-2', 'phrase-break', 'text-pretty', '[&_.underline]:whitespace-nowrap');
        });

        it('gives a month without a photo the tinted tile, never the failure mark', () => {
            months('full_final', { still: true }); // January has no photo
            const january = gridCells()[0];
            expect(within(january).getByTestId('months-tile')).toHaveClass('bg-recap-tint');
            expect(within(january).queryByTestId('stage-photo')).toBeNull();
            expect(within(january).queryByTestId('stage-photo-placeholder')).toBeNull();
        });

        it('gives a month without a line its photo and month only, no sentence in its place', () => {
            months('two_forms', { still: true }); // October has a photo and no line
            const october = gridCells()[7];
            expect(within(october).getByTestId('months-numeral').textContent).toBe('10月');
            expect(within(october).queryByTestId('memory-text')).toBeNull();
            expect(within(october).queryByTestId('months-caption')).toBeNull();
        });

        it('reads as one list summed up by the months it shows, her lines readable in it', () => {
            months('two_forms', { still: true });
            const list = screen.getByRole('list', { name: '這一年的 8 個月：2月、3月、4月、5月、6月、7月、8月和10月' });
            expect(within(list).getAllByRole('listitem')).toHaveLength(8);
            expect(within(list).getAllByTestId('memory-text')[0]).toHaveTextContent('山登りはあなたも好き？');
        });

        it('has nothing focusable', () => {
            const { container } = months('full_final', { still: true });
            expect(container.querySelectorAll('button, a[href], input, select, textarea, [tabindex]')).toHaveLength(0);
        });
    });

    describe('playing', () => {
        it('plays one month at a time, 1.5 s each, from mount', () => {
            vi.useFakeTimers();
            months('full_final');
            expect(phase()).toBe('month');
            expect(playing()).toBe(0);
            tick(MONTH_STEP_MS - 1);
            expect(playing()).toBe(0);
            tick(1);
            expect(playing()).toBe(1);
            tick(MONTH_STEP_MS * 3);
            expect(playing()).toBe(4);
            expect(screen.getByTestId('months-grid')).toHaveClass('opacity-0');
        });

        it('shows the playing month large: its photo, its numeral and her line', () => {
            vi.useFakeTimers();
            months('full_final');
            tick(MONTH_STEP_MS); // February: a landscape photo
            const feb = screen.getAllByTestId('months-play-month')[1];
            expect(feb).toHaveAttribute('data-current', 'true');
            expect(within(feb).getByTestId('months-play-numeral').textContent).toBe('2月');
            expect(within(feb).getByTestId('memory-text')).toHaveTextContent('ゆき🌙は週末なにしてた？');
            expect(within(feb).getByTestId('memory-text')).toHaveClass(
                'text-stage-30', 'line-clamp-4', 'phrase-break', 'text-pretty', '[&_.underline]:whitespace-nowrap',
            );
            const photo = screen.getAllByTestId('months-play-photo')[1];
            expect(photo).toHaveAttribute('data-current', 'true');
            expect(within(photo).getByTestId('stage-photo')).toBeInTheDocument();
            expect(screen.getAllByTestId('months-play-photo')[0]).toHaveAttribute('data-current', 'false');
            expect(screen.getAllByTestId('months-play-photo')[0]).toHaveClass('opacity-0');
        });

        it('plays a month without a photo on the tinted panel, and one without a line with no sentence', () => {
            vi.useFakeTimers();
            months('two_forms');
            const march = screen.getAllByTestId('months-play-photo')[1];
            expect(within(march).getByTestId('months-play-panel')).toHaveClass('bg-recap-tint');
            expect(within(march).queryByTestId('stage-photo-placeholder')).toBeNull();
            const october = screen.getAllByTestId('months-play-month')[7];
            expect(within(october).queryByTestId('memory-text')).toBeNull();
        });

        it('marks the strip\'s past, current and future months by more than colour', () => {
            vi.useFakeTimers();
            months('full_final');
            tick(MONTH_STEP_MS * 2); // March
            expect(thumbs().map((t) => t.dataset.state)).toEqual(['past', 'past', 'current', ...Array(9).fill('future')]);
            const frame = (i: number) => within(thumbs()[i]).getByTestId('months-thumb-frame');
            expect(frame(2)).toHaveClass('-translate-y-2', 'ring-2', 'ring-accent');
            // Every frame is marked, so High Contrast redraws the current one's ring (its state is on the item).
            for (let i = 0; i < thumbs().length; i += 1) expect(frame(i)).toHaveAttribute('data-months-frame');
            expect(frame(2).parentElement).toBe(thumbs()[2]);
            expect(thumbs()[3]).toHaveClass('opacity-40');
            expect(thumbs()[0]).toHaveClass('opacity-100');
            expect(frame(0)).not.toHaveClass('-translate-y-2');
            // Only the frame rises: every caption stays on the strip's baseline.
            for (const thumb of thumbs()) expect(thumb.className).not.toMatch(/translate/);
        });

        it('keeps a month to come without a photo visible on the strip, one step stronger than the tint', () => {
            months('full_final'); // January has no photo
            expect(within(thumbs()[0]).getByTestId('months-thumb-tile')).toHaveClass('bg-recap-heat-1');
            expect(within(thumbs()[0]).getByTestId('months-thumb-tile')).not.toHaveClass('bg-recap-tint');
        });

        it('ends the strip at the text column\'s right edge, and centres the month block between eyebrow and strip', () => {
            months('full_final');
            expect(screen.getByTestId('months-strip')).toHaveClass('left-[600px]', 'right-[64px]');
            for (const block of screen.getAllByTestId('months-play-month')) {
                expect(block).toHaveClass('left-[600px]', 'right-[64px]', 'top-[130px]', 'bottom-[200px]', 'flex', 'flex-col', 'justify-center');
            }
        });

        it('keeps the playing view (strip included) away from assistive technology', () => {
            months('full_final');
            expect(screen.getByTestId('months-play')).toHaveAttribute('aria-hidden', 'true');
            expect(screen.getByRole('list', { name: /這一年的 12 個月/ })).toBeInTheDocument();
        });

        it('ends on the grid for its last 2 s', () => {
            vi.useFakeTimers();
            months('full_final');
            tick(MONTH_STEP_MS * 12 - 1);
            expect(playing()).toBe(11);
            tick(1);
            expect(phase()).toBe('grid');
            expect(screen.getByTestId('months-grid')).toHaveClass('opacity-100');
            expect(vi.getTimerCount()).toBe(0);
        });

        it('shows the grid while paused, holds the clock, and resumes with the same month', () => {
            vi.useFakeTimers();
            const view = months('full_final');
            tick(MONTH_STEP_MS * 4 + 700); // May, 700 ms in
            view.set({ paused: true });
            expect(phase()).toBe('grid');
            expect(screen.getByTestId('months-grid')).toHaveClass('opacity-100', 'transition-opacity', 'duration-glide');
            tick(60_000);
            expect(phase()).toBe('grid');
            view.set({ paused: false });
            expect(phase()).toBe('month');
            expect(playing()).toBe(4);
            tick(799);
            expect(playing()).toBe(4);
            tick(1);
            expect(playing()).toBe(5);
        });

        it('starts again from the first month when the player restarts it', () => {
            vi.useFakeTimers();
            const first = months('full_final');
            tick(MONTH_STEP_MS * 5);
            first.unmount();
            months('full_final');
            expect(playing()).toBe(0);
        });
    });

    describe('the two clocks agree', () => {
        it.each([1, 6, 7, 12])('with %i months, the grid begins 2 s before the registry\'s duration, paused or not', (n) => {
            vi.useFakeTimers();
            const recap = withSlide(recapCase('full_final'), 'months', { cells: firstMonths(n) });
            const total = slideDurationMs(recap.slides.find((s) => s.key === 'months')!, SLIDE_REGISTRY)!;
            const gridAt = total - MONTHS_GRID_MS;

            const plain = renderMonths(recap);
            tick(gridAt - 1);
            expect(playing()).toBe(n - 1);
            tick(1);
            expect(phase()).toBe('grid');
            plain.unmount();

            const held = renderMonths(recap);
            const before = Math.floor(gridAt / 2) + 333;
            tick(before);
            held.set({ paused: true });
            tick(45_000);
            held.set({ paused: false });
            tick(gridAt - before - 1);
            expect(playing()).toBe(n - 1);
            tick(1);
            expect(phase()).toBe('grid');
        });

        it('in the player, the grid shows for the last 2 s before the step, through a pause', () => {
            vi.useFakeTimers();
            const recap = recapCase('full_final');
            recap.slides = recap.slides.filter((s) => s.key === 'months' || s.key === 'you');
            const registry = { ...fakeRegistry(SLIDE_KEYS), months: SLIDE_REGISTRY.months };
            render(<RecapPlayer registry={registry} recap={recap} nickname="ゆき" serviceId="hinatazaka46" onClose={() => {}} />);
            const stage = () => screen.getByTestId('recap-stage').getAttribute('data-slide');
            expect(stage()).toBe('months');
            tick(5100);
            fireEvent.keyDown(window, { key: ' ' });
            expect(phase()).toBe('grid');
            tick(30_000);
            fireEvent.keyDown(window, { key: ' ' });
            expect(playing()).toBe(3);
            tick(18_000 - 5100 - 1);
            expect(playing()).toBe(11);
            tick(1);
            expect(phase()).toBe('grid');
            tick(MONTHS_GRID_MS - 1);
            expect(stage()).toBe('months');
            tick(1);
            expect(stage()).toBe('you');
        });
    });

    it('speaks the UI language while her words stay as written', async () => {
        await i18n.changeLanguage('en');
        months('two_forms', { still: true });
        expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Month by month, once more.');
        expect(within(screen.getByTestId('months-grid')).getByText('CHAPTER ONE · 8 MONTHS')).toBeInTheDocument();
        expect(within(gridCells()[0]).getByTestId('months-numeral').textContent).toBe('Feb');
        expect(within(gridCells()[0]).getByTestId('memory-text')).toHaveTextContent('山登りはあなたも好き？');
        expect(screen.getByRole('list', { name: /^8 months of the year: February, March/ })).toBeInTheDocument();
    });

    it.each([
        ['en', 'Apr', 'Apr', 'Apr'],
        ['ja', '4月', '4月', '4月'],
        ['zh-TW', '4月', '4月', '4月'],
    ])('%s: names a month the same way in all three places, never a number beside a name', async (lng, play, grid, strip) => {
        await i18n.changeLanguage(lng);
        vi.useFakeTimers();
        const view = months('full_final');
        tick(MONTH_STEP_MS * 3); // April
        const april = screen.getAllByTestId('months-play-month')[3];
        expect(within(april).getByTestId('months-play-numeral').textContent).toBe(play);
        expect(within(thumbs()[3]).getByTestId('months-thumb-label').textContent).toBe(strip);
        view.set({ still: true });
        expect(within(gridCells()[3]).getByTestId('months-numeral').textContent).toBe(grid);
        if (lng === 'en') expect(screen.getByTestId('months').textContent).not.toMatch(/\d+\s*(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)/);
    });

    it('draws at most twelve months, and leaves a breadcrumb for more', () => {
        const cells = [...firstMonths(12), ...firstMonths(3)];
        monthsWith({ cells }, { still: true });
        expect(gridCells()).toHaveLength(12);
        expect(screen.getAllByTestId('months-thumb')).toHaveLength(12);
        // The eyebrow counts the months drawn (twelve: the full year's line), never the cells served.
        expect(screen.getByTestId('months')).toHaveTextContent(i18n.t('recap.months.eyebrow'));
        expect(screen.getByTestId('months')).not.toHaveTextContent(i18n.t('recap.months.eyebrowCount', { count: 15 }));
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('recap_play', { phase: 'data_fallback', key: 'months', reason: 'bad_cells' });
        expect((SLIDE_REGISTRY.months!.durationMs as (d: MonthsData) => number)({ cells })).toBe(monthsDurationMs(12));
    });

    it('logs nothing for served data', () => {
        months('full_final');
        expect(vi.mocked(clientLog)).not.toHaveBeenCalled();
    });

    it('draws a month it cannot name as its bare number, and leaves a breadcrumb', () => {
        const cells = firstMonths(4);
        cells[3] = { ...cells[3], month: 13 };
        monthsWith({ cells }, { still: true });
        expect(within(gridCells()[3]).getByTestId('months-numeral').textContent).toBe('13');
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('recap_play', { phase: 'data_fallback', key: 'months', reason: 'bad_month' });
    });
});
