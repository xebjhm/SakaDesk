import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';

vi.mock('../../../../utils/clientLog', () => ({ clientLog: vi.fn() }));

import i18n from '../../../../i18n';
import { clientLog } from '../../../../utils/clientLog';
import type { HerDayData, RecapPayload } from '../api';
import { recapCase, slideOf, withSlide, type RecapCaseName } from '../__fixtures__/v8';
import { DAY_NIGHT_FROM, recap } from '../../../../design/tokens/recap';
import { SLIDE_KEYS, SLIDE_REGISTRY } from '../slideRegistry';
import { HerDay } from './HerDay';

interface Opts { reducedMotion?: boolean; still?: boolean; paused?: boolean; nickname?: string }

function renderDay(recap: RecapPayload, opts: Opts = {}) {
    return render(
        <HerDay
            data={slideOf(recap, 'her_day')}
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

const day = (name: RecapCaseName, opts?: Opts) => renderDay(recapCase(name), opts);
const dayWith = (patch: Partial<HerDayData>, opts?: Opts) => renderDay(withSlide(recapCase('full_final'), 'her_day', patch), opts);
const bars = () => screen.getAllByTestId('day-bar');
const title = () => screen.getByRole('heading', { level: 2 }).textContent;

beforeEach(async () => {
    vi.mocked(clientLog).mockClear();
    await i18n.changeLanguage('zh-TW');
});

describe('HerDay', () => {
    it('is registered as a timed light slide on the default duration', () => {
        expect(SLIDE_REGISTRY.her_day?.component).toBe(HerDay);
        expect(SLIDE_REGISTRY.her_day?.gate).toBeFalsy();
        expect(SLIDE_REGISTRY.her_day?.durationMs).toBeUndefined();
        expect(SLIDE_REGISTRY.her_day?.dark).toBeFalsy();
    });

    it('declares its night side as the dark span, the only paper slide with one', () => {
        expect(SLIDE_REGISTRY.her_day?.darkSpan).toEqual([DAY_NIGHT_FROM, 1]);
        expect(DAY_NIGHT_FROM).toBe(0.66);
        expect(recap.background.day).toContain(`#8d8fd0 ${DAY_NIGHT_FROM * 100}%`);
        const others = SLIDE_KEYS.filter((k) => k !== 'her_day' && SLIDE_REGISTRY[k]?.darkSpan !== undefined);
        expect(others).toEqual([]);
    });

    it('stands on the day sky under its chapter line', () => {
        day('full_final');
        expect(screen.getByTestId('slide-frame')).toHaveAttribute('data-variant', 'day');
        expect(screen.getByText('第一章 ・ 她的一天')).toBeInTheDocument();
    });

    it('titles the slide with her peak hour', () => {
        day('full_final');
        expect(title()).toBe('晚上 9 點，\n是她最常出現的時間。');
        day('shift_resubscribed');
        expect(screen.getAllByRole('heading', { level: 2 })[1].textContent).toBe('晚上 11 點，\n是她最常出現的時間。');
    });

    it.each([
        [0, '深夜 12 點，\n是她最常出現的時間。'],
        [12, '中午 12 點，\n是她最常出現的時間。'],
        [4, '深夜 4 點，\n是她最常出現的時間。'],
        [5, '早上 5 點，\n是她最常出現的時間。'],
    ])('names a peak at %i by its part of the day', (peak, want) => {
        const hours = new Array(24).fill(1);
        hours[peak] = 40;
        dayWith({ peak_hour: peak, hours });
        expect(title()).toBe(want);
    });

    it('draws 24 columns from 5:00 to 4:00, midnight labelled 24', () => {
        day('full_final');
        expect(bars().map((b) => b.dataset.hour)).toEqual(
            ['5', '6', '7', '8', '9', '10', '11', '12', '13', '14', '15', '16', '17', '18', '19', '20', '21', '22', '23', '0', '1', '2', '3', '4'],
        );
        expect(screen.getAllByTestId('day-tick').map((t) => t.textContent)).toEqual(
            ['5', '6', '7', '8', '9', '10', '11', '12', '13', '14', '15', '16', '17', '18', '19', '20', '21', '22', '23', '24', '1', '2', '3', '4'],
        );
    });

    it('sizes each bar against the peak: 250 at the peak, 3 for an hour she never wrote in', () => {
        day('full_final'); // peak 21 = 174; hour 12 = 10; hour 5 = 0
        const at = (h: string) => bars().find((b) => b.dataset.hour === h)!;
        expect(at('21').style.height).toBe('250px');
        expect(at('12').style.height).toBe(`${Math.round((10 / 174) * 250)}px`);
        expect(at('5').style.height).toBe('3px');
    });

    it('keeps every bar inside the chart when the served peak is not her busiest hour', () => {
        const hours = new Array(24).fill(0);
        hours[21] = 50;
        hours[23] = 100;
        dayWith({ peak_hour: 21, hours, phrases: [] });
        const at = (h: string) => bars().find((b) => b.dataset.hour === h)!;
        expect(at('23').style.height).toBe('250px');
        expect(at('21').style.height).toBe('125px');
        // The marked peak stays the served one.
        expect(at('21')).toHaveAttribute('data-marked', 'true');
    });

    it('marks the peak and each phrase hour white, and only where she wrote', () => {
        day('shift_resubscribed'); // peak 23, phrases at 13, 19, 23
        expect(bars().filter((b) => b.dataset.marked === 'true').map((b) => b.dataset.hour)).toEqual(['13', '19', '23']);
        expect(bars().find((b) => b.dataset.hour === '13')).toHaveClass('bg-recap-on-dark', 'shadow-recap-print');
        expect(bars().find((b) => b.dataset.hour === '14')).toHaveClass('bg-recap-on-dark-mid');
    });

    it('marks every bar for the High Contrast rules, which fill the marked ones with the highlight', () => {
        day('shift_resubscribed');
        for (const b of bars()) expect(b).toHaveAttribute('data-day-bar');
    });

    it('reads the chart as one picture, its bars and ticks not announced one by one', () => {
        day('shift_resubscribed');
        const chart = screen.getByRole('img');
        expect(chart).toHaveAttribute('aria-label', '晚上 11 點， 是她最常出現的時間。 她的一天，通常從 7:10 的第一則開始，到 23:40 的最後一則結束。');
        expect(within(chart).getAllByTestId('day-bar')).toHaveLength(24);
    });

    it('tells her day as a range when her first and last messages are 90 minutes apart or more', () => {
        day('shift_resubscribed');
        expect(screen.getByTestId('day-time').textContent).toBe('她的一天，通常從 7:10 的第一則開始，到 23:40 的最後一則結束。');
        dayWith({ first_median_min: 1200, last_median_min: 1290 });
        expect(screen.getAllByTestId('day-time')[1].textContent).toBe('她的一天，通常從 20:00 的第一則開始，到 21:30 的最後一則結束。');
    });

    it('tells only when she usually appears below 90 minutes', () => {
        day('full_final'); // 1282 / 1287
        expect(screen.getByTestId('day-time').textContent).toBe('她通常在 21:22 左右出現。');
        dayWith({ first_median_min: 1200, last_median_min: 1289 });
        expect(screen.getAllByTestId('day-time')[1].textContent).toBe('她通常在 20:00 左右出現。');
    });

    it('leaves the hours sentence out without medians', () => {
        dayWith({ first_median_min: null, last_median_min: null });
        expect(screen.queryByTestId('day-time')).toBeNull();
        expect(screen.getByRole('img')).toHaveAttribute('aria-label', '晚上 9 點， 是她最常出現的時間。');
    });

    it('says both greetings in one sentence, her words in Japanese', () => {
        day('shift_resubscribed');
        const greet = screen.getByTestId('day-greet');
        expect(greet.textContent).toBe('這一年，她對你說了 289 天「おはよう」、289 天「おやすみ」。');
        const words = greet.querySelectorAll('[lang="ja"]');
        expect([...words].map((w) => w.textContent)).toEqual(['おはよう', 'おやすみ']);
        for (const w of words) expect(w).toHaveClass('font-reading');
        expect(greet).not.toHaveAttribute('lang');
    });

    it('says only the greeting that is served', () => {
        dayWith({ ohayo_days: 42 });
        expect(screen.getByTestId('day-greet').textContent).toBe('這一年，她對你說了 42 天「おはよう」。');
        dayWith({ oyasumi_days: 120 });
        expect(screen.getAllByTestId('day-greet')[1].textContent).toBe('這一年，她對你說了 120 天「おやすみ」。');
    });

    it('has no greeting sentence when neither count is served', () => {
        day('full_final');
        expect(screen.queryByTestId('day-greet')).toBeNull();
    });

    it('counts the evenings of また明日 when served, her phrase marked Japanese', () => {
        day('shift_resubscribed');
        const mata = screen.getByTestId('day-mata');
        expect(mata.textContent).toBe('有 289 個晚上，她說了「また明日」。');
        expect(mata.querySelector('[lang="ja"]')).toHaveTextContent(/^また明日$/);
        day('full_final');
        expect(screen.getAllByTestId('day-mata')).toHaveLength(1);
    });

    it('shows up to three phrase cards with their hour and count, her words as she wrote them', () => {
        day('shift_resubscribed');
        const cards = screen.getAllByTestId('day-phrase');
        expect(cards).toHaveLength(3);
        expect(cards.map((c) => within(c).getByTestId('day-phrase-hour').textContent)).toEqual(['13:00', '19:00', '23:00']);
        const her = within(cards[2]).getByTestId('memory-text');
        expect(her).toHaveAttribute('lang', 'ja');
        expect(her).toHaveClass('font-reading', 'phrase-break', '[&_.underline]:whitespace-nowrap');
        expect(her).toHaveTextContent('おやすみ🌙またあした');
        expect(within(cards[2]).getByTestId('day-phrase-count').textContent).toBe('× 289 次');
        expect(screen.queryByTestId('day-no-phrase')).toBeNull();
    });

    it('puts the nickname in a phrase and marks it', () => {
        dayWith({ phrases: [{ text: 'おはよう%%%☀️', count: 40, hour: 7 }] });
        const her = screen.getByTestId('memory-text');
        expect(her).toHaveTextContent('おはようゆき🌙☀️');
        expect(her.querySelector('.underline')).toHaveTextContent('ゆき🌙');
    });

    it('says she has no set catchphrase when no phrase and no greeting line is served', () => {
        day('pronoun_notes');
        expect(screen.queryAllByTestId('day-phrase')).toHaveLength(0);
        expect(screen.getByTestId('day-no-phrase').textContent).toBe('這一年，她沒有掛在嘴邊的口頭禪。');
    });

    it('draws no catchphrase line under a greeting or また明日 line', () => {
        dayWith({ phrases: [], ohayo_days: 40, oyasumi_days: null, mata_ashita_days: null });
        expect(screen.getByTestId('day-greet')).toBeInTheDocument();
        expect(screen.queryByTestId('day-no-phrase')).toBeNull();
        dayWith({ phrases: [], ohayo_days: null, oyasumi_days: null, mata_ashita_days: 31 });
        expect(screen.queryByTestId('day-no-phrase')).toBeNull();
    });

    it('never prints NaN for malformed hours, peak or phrase hours, and says so by code once', () => {
        dayWith({
            hours: [...new Array(20).fill(1), Number.NaN, 40, 2, 1],
            peak_hour: Number.NaN,
            first_median_min: Number.NaN,
            phrases: [{ text: 'またね🌙', count: 9, hour: Number.NaN }],
        });
        expect(document.body.textContent).not.toMatch(/NaN/);
        expect(title()).toBe('晚上 9 點，\n是她最常出現的時間。'); // 21:00, the busiest drawable hour
        expect(screen.getByTestId('day-phrase')).toBeInTheDocument();
        expect(screen.queryByTestId('day-phrase-hour')).toBeNull();
        expect(bars()).toHaveLength(24);
        expect(screen.queryByTestId('day-time')).toBeNull();
        const logs = vi.mocked(clientLog).mock.calls.filter(([e]) => e === 'recap_play').map(([, f]) => f);
        expect(logs).toEqual(['bad_hours', 'bad_peak_hour', 'bad_phrase_hour', 'bad_median'].map((reason) => ({
            phase: 'data_fallback', key: 'her_day', reason,
        })));
    });

    it('draws no title when no hour can stand for the peak', () => {
        dayWith({ hours: new Array(24).fill(0), peak_hour: 99, phrases: [] });
        expect(screen.queryByRole('heading', { level: 2 })).toBeNull();
        expect(document.body.textContent).not.toMatch(/NaN|undefined/);
    });

    it('logs nothing for well-formed data', () => {
        day('full_final');
        expect(vi.mocked(clientLog)).not.toHaveBeenCalled();
    });

    it('draws a sparse day in full: 24 columns, the floor where she never wrote', () => {
        dayWith({ hours: [...new Array(21).fill(0), 3, 0, 0], peak_hour: 21, phrases: [] });
        expect(bars()).toHaveLength(24);
        expect(bars().filter((b) => b.style.height === '3px')).toHaveLength(23);
    });

    it('grows the bars in column order, then drops the cards in', () => {
        day('full_final');
        expect(bars()[0]).toHaveClass('animate-recap-grow', 'origin-bottom');
        expect(bars()[0].style.animationDelay).toBe('0ms');
        expect(bars()[23].style.animationDelay).toBe('690ms');
        expect(screen.getByTestId('day-phrases')).toHaveClass('animate-reveal');
    });

    it('renders the final state at once when still or under reduced motion', () => {
        const still = day('full_final', { still: true });
        expect(bars()[0]).not.toHaveClass('animate-recap-grow');
        expect(screen.getByTestId('day-phrases')).not.toHaveClass('animate-reveal');
        still.unmount();
        day('full_final', { reducedMotion: true });
        expect(bars()[0]).not.toHaveClass('animate-recap-grow');
    });

    it('holds its motion while paused', () => {
        day('full_final', { paused: true });
        expect(bars()[5].style.animationPlayState).toBe('paused');
        expect(screen.getByTestId('day-phrases').style.animationPlayState).toBe('paused');
    });

    it('has nothing focusable', () => {
        const { container } = day('shift_resubscribed');
        expect(container.querySelectorAll('button, a[href], input, select, textarea, [tabindex]')).toHaveLength(0);
    });

    it('speaks the UI language while her words stay as written', async () => {
        await i18n.changeLanguage('en');
        day('shift_resubscribed');
        expect(title()).toBe('11 p.m.,\nwhen she wrote most often.');
        // The chart's summary reads as sentences: spaces where the title breaks and between them.
        expect(screen.getByRole('img')).toHaveAttribute('aria-label',
            '11 p.m., when she wrote most often. Her day usually began with a message at 7:10 and ended with one at 23:40.');
        expect(screen.getByTestId('day-greet').textContent).toBe('Over the year she said “おはよう” to you on 289 days and “おやすみ” on 289 days.');
        expect(screen.getByTestId('day-mata').textContent).toBe('On 289 evenings, she said “また明日”.');
        expect(screen.getAllByTestId('day-phrase-count')[2].textContent).toBe('× 289 times');
        expect(screen.getAllByTestId('memory-text')[2]).toHaveTextContent('おやすみ🌙またあした');
    });
});
