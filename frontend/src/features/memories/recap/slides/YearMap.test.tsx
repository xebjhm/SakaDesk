import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';

vi.mock('../../../../utils/clientLog', () => ({ clientLog: vi.fn() }));
import { clientLog } from '../../../../utils/clientLog';
import i18n from '../../../../i18n';
import type { RecapPayload, YearMapData } from '../api';
import { recapCase, slideOf, withSlide, type RecapCaseName } from '../__fixtures__/v8';
import { SLIDE_REGISTRY } from '../slideRegistry';
import { YearMap } from './YearMap';

interface Opts { reducedMotion?: boolean; still?: boolean; paused?: boolean; nickname?: string }

function renderMap(recap: RecapPayload, opts: Opts = {}) {
    return render(
        <YearMap
            data={slideOf(recap, 'year_map')}
            recap={recap}
            nickname={opts.nickname ?? 'ゆき🌙'}
            serviceId="hinatazaka46"
            reducedMotion={opts.reducedMotion ?? false}
            paused={opts.paused ?? false}
            still={opts.still ?? false}
            onHoldForMedia={() => {}}
            onMediaEnd={() => {}}
        />,
    );
}

const map = (name: RecapCaseName, opts?: Opts) => renderMap(recapCase(name), opts);
const mapWith = (patch: Partial<YearMapData>, name: RecapCaseName = 'full_final', opts?: Opts) =>
    renderMap(withSlide(recapCase(name), 'year_map', patch), opts);
const cell = (date: string) => document.querySelector<HTMLElement>(`[data-testid="map-day"][data-date="${date}"]`)!;
const rows = () => screen.getAllByTestId('map-row');
const cards = () => screen.queryAllByTestId('map-pin');
const legendItems = () => screen.queryAllByTestId('map-legend-item').map((el) => el.dataset.item);

beforeEach(async () => {
    await i18n.changeLanguage('zh-TW');
    vi.mocked(clientLog).mockClear();
});

describe('YearMap', () => {
    it('is registered as a timed light slide on the default duration', () => {
        expect(SLIDE_REGISTRY.year_map?.component).toBe(YearMap);
        expect(SLIDE_REGISTRY.year_map?.gate).toBeFalsy();
        expect(SLIDE_REGISTRY.year_map?.durationMs).toBeUndefined();
        expect(SLIDE_REGISTRY.year_map?.dark).toBeFalsy();
    });

    it('stands on the warm paper under its chapter line and title', () => {
        map('full_final');
        expect(screen.getByTestId('slide-frame')).toHaveAttribute('data-variant', 'warm');
        expect(screen.getByText('第一章 ・ 這一年')).toBeInTheDocument();
        expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('這一年裡，有幾天特別不一樣。');
    });

    it('draws one row per month of the map, labelled, each with 31 slots', () => {
        map('shift_resubscribed');
        expect(rows().map((r) => within(r).getByTestId('map-month').textContent)).toEqual(
            ['2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月'],
        );
        for (const row of rows()) expect(within(row).getAllByTestId('map-day')).toHaveLength(31);
    });

    it('uses the small cells above eight rows and the large ones from eight down', () => {
        map('two_forms'); // 10 rows
        expect(cell('2026-01-02')).toHaveClass('h-[19px]', 'w-[19px]');
        const recap = withSlide(recapCase('full_final'), 'year_map', { month_from: 5 });
        renderMap(recap); // 8 rows
        const big = document.querySelectorAll<HTMLElement>('[data-testid="map-day"][data-date="2026-05-05"]')[1];
        expect(big).toHaveClass('h-[24px]', 'w-[24px]');
    });

    it('heats a day by the served cut points, a count at a cut on the lower step', () => {
        const days = ['2026-01-02', '2026-01-03', '2026-01-04', '2026-01-05', '2026-01-06'];
        mapWith({ counts: Object.fromEntries(days.map((d, i) => [d, i + 1])), quartiles: [2, 3, 4], pins: [], star_days: [] });
        expect(days.map((d) => cell(d).dataset.level)).toEqual(['1', '1', '2', '3', '4']);
        expect(cell('2026-01-02')).toHaveClass('bg-recap-heat-1');
        expect(cell('2026-01-06')).toHaveClass('bg-recap-heat-4');
    });

    it('draws every message day lightest when the cut points cannot be used, and leaves a breadcrumb', () => {
        mapWith({ counts: { '2026-01-02': 1, '2026-01-03': 40 }, quartiles: [2], pins: [], star_days: [] });
        expect(cell('2026-01-03').dataset.level).toBe('1');
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('recap_play', { phase: 'data_fallback', key: 'year_map', reason: 'bad_quartiles' });
    });

    it('draws each kind of day its own way', () => {
        map('pronoun_notes'); // ended 10-11; off 09-24 … 10-10
        expect(cell('2026-01-03')).toHaveAttribute('data-state', 'heat');
        expect(cell('2026-01-04')).toHaveAttribute('data-state', 'none');
        expect(cell('2026-01-04')).toHaveClass('border-recap-cell-line', 'bg-card');
        expect(cell('2026-09-30')).toHaveAttribute('data-state', 'off');
        expect(cell('2026-09-30')).toHaveClass('bg-recap-hatch');
        expect(cell('2026-02-30')).toHaveAttribute('data-state', 'missing');
        expect(cell('2026-02-30')).toHaveClass('invisible');
        expect(cell('2026-10-12')).toHaveAttribute('data-state', 'outside');
        expect(cell('2026-10-12').className).not.toMatch(/\bbg-|\bborder\b/);
        // A day outside the period carries a faint dot; a date that does not exist carries nothing.
        expect(within(cell('2026-10-12')).getByTestId('map-outside-dot')).toHaveClass('bg-recap-ink-faint', 'rounded-full');
        expect(within(cell('2026-02-30')).queryByTestId('map-outside-dot')).toBeNull();
        expect(within(cell('2026-01-04')).queryByTestId('map-outside-dot')).toBeNull();
    });

    it('marks its days, legend samples, faint dots and card numbers for the High Contrast rules', () => {
        map('shift_resubscribed');
        for (const day of screen.getAllByTestId('map-day')) expect(day).toHaveAttribute('data-year-map-day');
        for (const dot of screen.getAllByTestId('map-outside-dot')) expect(dot).toHaveAttribute('data-year-map-dot');
        for (const n of screen.getAllByTestId('map-pin-number')) expect(n).toHaveAttribute('data-year-map-pin-number');
        // A legend sample carries the state of the cells it stands for, so it is drawn the same way.
        const sample = (item: string) => screen.getAllByTestId('map-legend-item').find((el) => el.dataset.item === item)!;
        expect(sample('off').querySelector('[data-year-map-day]')).toHaveAttribute('data-state', 'off');
        expect(sample('outside').querySelector('[data-year-map-dot]')).toBeInTheDocument();
        expect(sample('star').querySelector('[data-year-map-day]')).toBeNull();
    });

    it('marks the legend samples of a quiet day and a day still to come the same way', () => {
        const sample = (item: string) => screen.getAllByTestId('map-legend-item').find((el) => el.dataset.item === item);
        // A partial year has days still to come; a finished one with quiet days has the hollow sample.
        const { unmount } = map('full_partial');
        expect(sample('future')?.querySelector('[data-year-map-day]')).toHaveAttribute('data-state', 'future');
        unmount();
        map('full_final');
        expect(sample('none')?.querySelector('[data-year-map-day]')).toHaveAttribute('data-state', 'none');
    });

    it('draws only the days after the served day as still to come, dotted', () => {
        map('full_partial'); // not ended, end 12-08, served day 12-10
        expect(cell('2026-12-11')).toHaveAttribute('data-state', 'future');
        expect(cell('2026-12-11')).toHaveClass('border-dotted', 'border-recap-cell-line');
        expect(cell('2026-12-09')).toHaveAttribute('data-state', 'none');
        expect(cell('2026-12-10')).toHaveAttribute('data-state', 'none');
    });

    it('never draws a passed day of a final year as still to come', () => {
        map('final_open'); // not ended, end 12-20, served day 12-31
        expect(cell('2026-12-21')).toHaveAttribute('data-state', 'none');
        expect(document.querySelectorAll('[data-testid="map-day"][data-state="future"]')).toHaveLength(0);
    });

    it('marks the days before the period with the faint dot', () => {
        const recap = recapCase('shift_resubscribed');
        recap.period = { ...recap.period!, start: '2026-02-03' };
        renderMap(recap);
        expect(cell('2026-02-02')).toHaveAttribute('data-state', 'outside');
        expect(within(cell('2026-02-02')).getByTestId('map-outside-dot')).toBeInTheDocument();
    });

    it('stars the days the fan starred', () => {
        map('full_final');
        const starred = cell('2026-02-06');
        expect(starred).toHaveAttribute('data-star', 'true');
        expect(within(starred).getByTestId('map-star')).toHaveClass('text-semantic-star');
        // On its own cell's top-right corner, not in the gap above it.
        expect(within(starred).getByTestId('map-star')).toHaveClass('-right-[5px]', '-top-[5px]');
        expect(cell('2026-02-07')).toHaveAttribute('data-star', 'false');
    });

    it('keeps the ★ of a pinned day, and the pin of a day not subscribed', () => {
        mapWith({ pins: [{ date: '2026-02-06', kind: 'birthday', quote: null, message_id: null, member_path: null }, { date: '2026-03-10', kind: 'first', quote: null, message_id: 1, member_path: 'svc/messages/1 room' }], off: ['2026-03-10'] });
        expect(cell('2026-02-06')).toHaveAttribute('data-pin', '1');
        expect(within(cell('2026-02-06')).getByTestId('map-star')).toBeInTheDocument();
        expect(cell('2026-03-10')).toHaveAttribute('data-state', 'off');
        expect(cell('2026-03-10')).toHaveClass('bg-recap-ink');
        expect(cell('2026-03-10')).not.toHaveClass('bg-recap-hatch');
    });

    it('drops a ★ day it cannot place, and leaves a breadcrumb', () => {
        mapWith({ star_days: ['2026-02-06', '2026-02-30'] });
        expect(screen.getAllByTestId('map-star')).toHaveLength(1);
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('recap_play', { phase: 'data_fallback', key: 'year_map', reason: 'bad_star' });
    });

    it('rings and numbers each pinned day, in card order', () => {
        map('full_final'); // first 01-01, top_day 05-05, letter 09-15
        for (const [date, n] of [['2026-01-01', '1'], ['2026-05-05', '2'], ['2026-09-15', '3']]) {
            expect(cell(date)).toHaveAttribute('data-pin', n);
            expect(cell(date)).toHaveClass('bg-recap-ink');
            expect(cell(date)).toHaveTextContent(n);
        }
        expect(cell('2026-01-02')).not.toHaveAttribute('data-pin');
    });

    it('foots the map with the period: days, days with her messages, her messages', () => {
        map('full_final');
        expect(screen.getByTestId('map-foot').textContent).toBe('342 天裡，有 195 天收到她的訊息\n一共 224 則');
    });

    it('says "subscribed" days when some were not', () => {
        map('shift_resubscribed');
        expect(screen.getByTestId('map-foot').textContent).toBe('訂閱的 290 天裡，有 289 天收到她的訊息\n一共 1,215 則');
    });

    it('reads the calendar as one picture labelled by the foot, its days not announced one by one', () => {
        map('full_final');
        const picture = screen.getByRole('img');
        expect(picture).toHaveAttribute('aria-label', '342 天裡，有 195 天收到她的訊息 一共 224 則');
        expect(within(picture).getAllByTestId('map-day')).toHaveLength(12 * 31);
    });

    it('lists only the legend items whose days are on the map', () => {
        map('full_final');
        expect(screen.getByTestId('map-legend').textContent).toContain('一格一天 ・ 顏色越深，那天她說得越多');
        expect(legendItems()).toEqual(['none', 'star', 'outside']);
        expect(screen.getByText('沒有收到訊息')).toBeInTheDocument();
        expect(screen.getByText('你收藏的日子')).toBeInTheDocument();
        expect(screen.getByText('不在回顧期間')).toBeInTheDocument();
    });

    it('lists only what is drawn: a quiet day drawn as a pin is no hollow cell', () => {
        map('shift_resubscribed'); // its one quiet day is pinned
        expect(document.querySelectorAll('[data-testid="map-day"][data-state="none"]:not([data-pin])')).toHaveLength(0);
        expect(legendItems()).not.toContain('none');
    });

    it('adds the not-subscribed and the still-to-come items when they occur', () => {
        map('shift_resubscribed');
        expect(legendItems()).toEqual(['off', 'star', 'outside']);
        expect(screen.getByText('沒有訂閱')).toBeInTheDocument();
        map('full_partial');
        expect(screen.getAllByTestId('map-legend')[1].textContent).toContain('還沒到');
    });

    it('shows a card per pinned date: its number, date and what it marks', () => {
        map('shift_resubscribed');
        expect(cards()).toHaveLength(4);
        const texts = cards().map((c) => [
            within(c).getByTestId('map-pin-number').textContent,
            within(c).getByTestId('map-pin-date').textContent,
            within(c).queryAllByTestId('map-pin-detail').map((d) => d.textContent).join('|') || null,
            within(c).getByTestId('map-pin-label').textContent,
        ]);
        expect(texts).toEqual([
            ['1', '7 月 28 日', null, '安靜的一天'],
            ['2', '8 月 8 日', '10 則', '話最多的一天'],
            ['3', '10 月 17 日', null, '第 1,000 則訊息'],
            ['4', '10 月 20 日', null, '她寫了一封 619 字的信'],
        ]);
    });

    it('draws a pin\'s count or time as a detail on the date line, never inside the label', () => {
        map('two_forms');
        const [top, birthday, latest] = cards();
        const date = within(top).getByTestId('map-pin-date');
        const detail = within(top).getByTestId('map-pin-detail');
        expect(detail.textContent).toBe('2 則');
        expect(detail).toHaveClass('whitespace-nowrap');
        // Date and detail share the date line, in reading order number, date, detail, label; the joiner
        // between them is decorative and trimmed, centred in the detail's leading slot.
        const line = date.closest('p')!;
        expect(detail.closest('p')).toBe(line);
        expect(line).toHaveClass('flex-wrap');
        const joiner = within(top).getByTestId('map-pin-joiner');
        expect(joiner).toHaveAttribute('aria-hidden', 'true');
        expect(joiner.textContent).toBe('・');
        expect(date.parentElement!.nextElementSibling).toBe(joiner.parentElement);
        expect(within(top).getByTestId('map-pin-label').textContent).toBe('話最多的一天');
        expect(within(latest).getByTestId('map-pin-detail').textContent).toBe('3:15');
        expect(within(latest).getByTestId('map-pin-label').textContent).toBe('最晚的一則');
        // A pin without a detail kind has no detail element.
        expect(within(birthday).queryByTestId('map-pin-detail')).toBeNull();
    });

    it('never starts a wrapped date line with a joiner: each joiner leads its detail in a slot the row edge clips', () => {
        mapWith({
            pins: [
                { date: '2026-05-05', kind: 'top_day', quote: null, n: 3, message_id: null, member_path: null },
                { date: '2026-05-05', kind: 'latest', quote: null, time: '03:15', message_id: 1, member_path: 'svc/messages/1 room' },
            ],
        });
        const card = cards()[0];
        const line = within(card).getByTestId('map-pin-date').closest('p')!;
        // The row reaches one slot past the clip's left edge: the first item of any row loses its slot.
        const clip = within(card).getByTestId('map-pin-line-clip');
        expect(line.parentElement).toBe(clip);
        expect(clip).toHaveClass('overflow-hidden', 'min-w-0');
        expect(line).toHaveClass('-ml-7');
        // Every item of the row leads with the same 28 px slot, so whichever item starts a row hides its slot.
        const items = [...line.children];
        expect(items).toHaveLength(3);
        items.forEach((item) => expect(item).toHaveClass('pl-7', 'whitespace-nowrap'));
        // The number and its date are one item (no joiner); each detail item holds its joiner in the slot.
        expect(within(items[0] as HTMLElement).queryByTestId('map-pin-joiner')).toBeNull();
        within(card).getAllByTestId('map-pin-unit').forEach((unit, i) => {
            expect(unit).toBe(items[i + 1]);
            const joiner = within(unit).getByTestId('map-pin-joiner');
            expect(joiner.parentElement).toBe(unit);
            expect(unit.firstElementChild).toBe(joiner);
            expect(joiner).toHaveClass('absolute', 'left-0', 'w-7');
        });
        // Nothing on the line takes focus, so the clip needs no room for a focus mark.
        expect(clip.querySelector('a, button, [tabindex]')).toBeNull();
    });

    it('shows both details, in label order, when the busiest day is also the latest', () => {
        mapWith({
            pins: [
                { date: '2026-05-05', kind: 'top_day', quote: null, n: 3, message_id: null, member_path: null },
                { date: '2026-05-05', kind: 'latest', quote: null, time: '03:15', message_id: 1, member_path: 'svc/messages/1 room' },
            ],
        });
        const card = cards()[0];
        const details = within(card).getAllByTestId('map-pin-detail');
        expect(details.map((d) => d.textContent)).toEqual(['3 則', '3:15']);
        // One nowrap per detail; the date line may wrap between them, never inside one.
        details.forEach((d) => expect(d).toHaveClass('whitespace-nowrap'));
        expect(within(card).getAllByTestId('map-pin-joiner').map((j) => j.textContent)).toEqual(['・', '・']);
        expect(within(card).getByTestId('map-pin-date').closest('p')).toHaveClass('flex-wrap');
        // Each label is a block of its own, no joiner between them: a line breaks between labels,
        // never inside a word of one (ja broke 「いちばん遅い」 across two lines when they shared one).
        const labels = within(card).getAllByTestId('map-pin-label');
        expect(labels.map((l) => l.textContent)).toEqual(['話最多的一天', '最晚的一則']);
        labels.forEach((l) => expect(l.tagName).toBe('P'));
        expect(labels[0].parentElement).toBe(labels[1].parentElement);
        expect(labels[0].parentElement!.textContent).toBe('話最多的一天最晚的一則');
    });

    it.each(['zh-TW', 'ja', 'zh-CN', 'yue', 'en'])('%s: the top-day and latest labels are phrases, without digits or parentheses', async (lng) => {
        await i18n.changeLanguage(lng);
        const t = i18n.getFixedT(lng);
        for (const key of ['recap.yearMap.pin.topDay', 'recap.yearMap.pin.latest']) {
            expect(t(key), `${lng} ${key}`).not.toMatch(/[（()）0-9０-９]|\{\{/);
        }
    });

    it('gives a quiet day the note instead of her words', () => {
        map('shift_resubscribed');
        const quiet = cards()[0];
        expect(within(quiet).getByTestId('map-pin-note').textContent).toBe('＊這一天的安靜，是一種默契。');
        // The only block without a served bound: clamped at four lines, broken by phrase.
        expect(within(quiet).getByTestId('map-pin-note')).toHaveClass('line-clamp-4', 'phrase-break', 'text-balance');
        expect(within(quiet).getByTestId('map-pin-note')).not.toHaveAttribute('lang');
        expect(within(quiet).queryByTestId('memory-text')).toBeNull();
    });

    it('quotes her line of a pinned day as she wrote it, the nickname in place', () => {
        map('two_forms');
        const [top, birthday, latest] = cards();
        expect(within(top).getByTestId('memory-text')).toHaveTextContent('街の灯りがあなたみたいに優しい');
        expect(within(top).getByTestId('memory-text')).toHaveAttribute('lang', 'ja');
        expect(within(top).getByTestId('memory-text')).toHaveClass('font-reading', 'line-clamp-3', 'phrase-break');
        expect(within(latest).getByTestId('map-pin-label').textContent).toBe('最晚的一則');
        // A pin without a quote shows its label only.
        expect(within(birthday).getByTestId('map-pin-label').textContent).toBe('她的生日');
        expect(within(birthday).queryByTestId('memory-text')).toBeNull();
        expect(within(birthday).queryByTestId('map-pin-note')).toBeNull();
        mapWith({ pins: [{ date: '2026-05-05', kind: 'top_day', quote: 'またね%%%', n: 3, message_id: null, member_path: null }] });
        expect(within(cards()[3]).getByTestId('memory-text')).toHaveTextContent('またねゆき🌙');
        expect(within(cards()[3]).getByTestId('memory-text').querySelector('.underline')).toHaveTextContent('ゆき🌙');
    });

    it('merges pins of one date into one card and one number', () => {
        mapWith({
            pins: [
                { date: '2026-01-01', kind: 'first', quote: null, message_id: 1, member_path: 'svc/messages/1 room' },
                { date: '2026-05-05', kind: 'top_day', quote: null, n: 3, message_id: null, member_path: null },
                { date: '2026-05-05', kind: 'birthday', quote: 'おめでとう🎂', message_id: null, member_path: null },
            ],
        });
        expect(cards()).toHaveLength(2);
        expect(within(cards()[1]).getAllByTestId('map-pin-label').map((l) => l.textContent)).toEqual(['話最多的一天', '她的生日']);
        expect(within(cards()[1]).getByTestId('map-pin-detail').textContent).toBe('3 則');
        expect(within(cards()[1]).getByTestId('memory-text')).toHaveTextContent('おめでとう🎂');
        expect(cell('2026-05-05')).toHaveAttribute('data-pin', '2');
    });

    it('lays the cards out in at least three columns, so one or two pins leave thirds empty', () => {
        map('phrase_fallback');
        expect(cards()).toHaveLength(1);
        expect(screen.getByTestId('map-pins').style.gridTemplateColumns).toBe('repeat(3, minmax(0, 1fr))');
        map('shift_resubscribed');
        expect(screen.getAllByTestId('map-pins')[1].style.gridTemplateColumns).toBe('repeat(4, minmax(0, 1fr))');
    });

    it('keeps up to three cards under the calendar card, and spans the content width from four', () => {
        map('two_forms'); // 3 pins
        expect(screen.getByTestId('map-pins')).toHaveClass('w-0', 'min-w-full');
        expect(screen.getByTestId('map-pins')).not.toHaveClass('w-full');
        map('shift_resubscribed'); // 4 pins
        const wide = screen.getAllByTestId('map-pins')[1];
        expect(wide).toHaveClass('w-full');
        expect(wide).not.toHaveClass('min-w-full');
        // The calendar card keeps its own width, centred over the row.
        expect(screen.getAllByTestId('map-card')[1]).toHaveClass('self-center');
    });

    it('leaves the card row out without pins', () => {
        mapWith({ pins: [] });
        expect(screen.queryByTestId('map-pins')).toBeNull();
        expect(document.querySelectorAll('[data-pin]')).toHaveLength(0);
    });

    it('fades the rows in one after another, then pops the pins and raises the cards', () => {
        map('full_final');
        expect(rows()[0]).toHaveClass('animate-reveal');
        expect(rows()[1].style.animationDelay).toBe('40ms');
        expect(cell('2026-05-05')).toHaveClass('animate-pop');
        expect(screen.getByTestId('map-pins')).toHaveClass('animate-reveal');
    });

    it('renders the final state at once when still or under reduced motion, and holds while paused', () => {
        const still = map('full_final', { still: true });
        expect(rows()[0]).not.toHaveClass('animate-reveal');
        expect(cell('2026-05-05')).not.toHaveClass('animate-pop');
        still.unmount();
        const reduced = map('full_final', { reducedMotion: true });
        expect(screen.getByTestId('map-pins')).not.toHaveClass('animate-reveal');
        reduced.unmount();
        map('full_final', { paused: true });
        expect(rows()[2].style.animationPlayState).toBe('paused');
        expect(cell('2026-05-05').style.animationPlayState).toBe('paused');
    });

    it('has nothing focusable', () => {
        const { container } = map('shift_resubscribed');
        expect(container.querySelectorAll('button, a[href], input, select, textarea, [tabindex]')).toHaveLength(0);
    });

    it('logs no fallback for served data', () => {
        map('shift_resubscribed');
        expect(vi.mocked(clientLog)).not.toHaveBeenCalled();
    });

    it('draws without a period and leaves a breadcrumb, never a value', () => {
        const recap = recapCase('full_final');
        recap.period = null;
        renderMap(recap);
        expect(screen.queryByTestId('map-foot')).toBeNull();
        expect(screen.getByRole('img')).toHaveAttribute('aria-label', '這一年裡，有幾天特別不一樣。');
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('recap_play', { phase: 'data_fallback', key: 'year_map', reason: 'no_period' });
    });

    it('keeps a pin it cannot place on the map as a card, and leaves a breadcrumb', () => {
        mapWith({ pins: [{ date: '2026-13-40', kind: 'birthday', quote: null, message_id: null, member_path: null }] });
        expect(cards()).toHaveLength(1);
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('recap_play', { phase: 'data_fallback', key: 'year_map', reason: 'bad_date' });
    });

    it.each([
        ['ja', '※この日は、そっと言葉を控えていました。'],
        ['zh-CN', '＊这一天的安静，是一种默契。'],
        ['yue', '＊呢一日嘅安靜，係一種默契。'],
        ['en', '* A day when words were quietly held back.'],
    ])('%s: the quiet note is the soft, cause-less line', async (lng, text) => {
        await i18n.changeLanguage(lng);
        map('shift_resubscribed');
        const note = within(cards()[0]).getByTestId('map-pin-note');
        expect(note.textContent).toBe(text);
    });

    it('speaks the UI language while her words stay as written', async () => {
        await i18n.changeLanguage('en');
        map('two_forms');
        expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('A few days of the year stood apart.');
        expect(within(rows()[0]).getByTestId('map-month').textContent).toBe('Jan');
        expect(screen.getByTestId('map-foot').textContent).toBe('Of 284 days, 57 brought a message from her\n59 messages in all');
        expect(within(cards()[0]).getByTestId('map-pin-label').textContent).toBe('Her busiest day');
        expect(within(cards()[0]).getByTestId('map-pin-detail').textContent).toBe('2 messages');
        expect(within(cards()[0]).getByTestId('map-pin-joiner').textContent).toBe('·');
        expect(within(cards()[0]).getByTestId('map-pin-date').textContent).toBe('March 18');
        expect(within(cards()[0]).getByTestId('memory-text')).toHaveTextContent('街の灯りがあなたみたいに優しい');
    });
});
