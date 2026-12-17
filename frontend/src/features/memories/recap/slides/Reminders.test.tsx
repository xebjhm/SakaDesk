import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';

vi.mock('../../../../utils/clientLog', () => ({ clientLog: vi.fn() }));
import { clientLog } from '../../../../utils/clientLog';
import i18n from '../../../../i18n';
import type { RecapPayload, RemindersData } from '../api';
import { recapCase, slideOf, withSlide } from '../__fixtures__/v7';
import { GALLERY_VARIANTS } from '../__fixtures__/galleryVariants';
import { SLIDE_REGISTRY } from '../slideRegistry';
import { Reminders } from './Reminders';

interface Opts { reducedMotion?: boolean; still?: boolean; paused?: boolean; nickname?: string }

function renderReminders(recap: RecapPayload, opts: Opts = {}) {
    return render(
        <Reminders
            data={slideOf(recap, 'reminders')}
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

type Card = RemindersData['cards'][number];
const withCards = (cards: Card[]) => withSlide(recapCase('full_final'), 'reminders', { cards });
const cards = () => screen.getAllByTestId('reminder-card');
const lineOf = (card: HTMLElement) => within(card).getByTestId('memory-text');
/** Four cards (each one column wide), the first carrying `text`. */
const fourWith = (text: string) => {
    const four = slideOf(GALLERY_VARIANTS['v-reminders-four'](), 'reminders').cards;
    return withCards([{ ...four[0], text }, ...four.slice(1)]);
};

beforeEach(async () => {
    await i18n.changeLanguage('zh-TW');
    vi.mocked(clientLog).mockClear();
});

describe('Reminders', () => {
    it('is registered as a timed light slide on the default duration', () => {
        expect(SLIDE_REGISTRY.reminders?.component).toBe(Reminders);
        expect(SLIDE_REGISTRY.reminders?.gate).toBeFalsy();
        expect(SLIDE_REGISTRY.reminders?.durationMs).toBeUndefined();
        expect(SLIDE_REGISTRY.reminders?.dark).toBeFalsy();
    });

    it('titles the slide and draws one card per served topic, in served order', () => {
        renderReminders(recapCase('full_final'));
        expect(screen.getByTestId('slide-frame')).toHaveAttribute('data-variant', 'warm');
        expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('她提醒過你的事。');
        expect(screen.getByText(/不是什麼大事。/).textContent).toBe('不是什麼大事。\n但她說了一次又一次。');
        expect(cards().map((c) => c.dataset.topic)).toEqual(['umbrella', 'water', 'warm']);
        expect(cards().map((c) => within(c).getByTestId('reminder-label').textContent)).toEqual(['記得帶傘', '多喝水', '穿暖一點，別感冒']);
    });

    it('counts each topic as served, with its small word', () => {
        renderReminders(GALLERY_VARIANTS['v-reminders-four']());
        const counts = screen.getAllByTestId('reminder-count');
        expect(counts.map((c) => c.textContent)).toEqual(['12次', '10次', '8次', '6次']);
        expect(counts[0].querySelector('small')).toHaveTextContent('次');
    });

    it('quotes her line, lang="ja", the nickname in place and marked, with its date', () => {
        renderReminders(recapCase('full_final'));
        const line = lineOf(cards()[0]);
        expect(line).toHaveAttribute('lang', 'ja');
        expect(line).toHaveTextContent('ゆき、明日は雨だから傘を持って行ってね☔');
        expect(line.querySelector('.underline')).toHaveTextContent('ゆき');
        expect(line).toHaveClass('phrase-break', 'text-pretty', '[&_.underline]:whitespace-nowrap', 'line-clamp-4');
        expect(screen.getAllByTestId('reminder-date').map((d) => d.textContent)).toEqual(['3 月 13 日', '9 月 19 日', '5 月 16 日']);
    });

    it.each([
        ['seventeen wide', 'あ'.repeat(17), 25],
        ['eighteen wide', 'あ'.repeat(18), 22],
        ['thirty wide', 'あ'.repeat(30), 22],
        ['thirty-one wide', 'あ'.repeat(31), 18],
    ])('sizes her line in a one-column card by its drawn length: %s → %i', (_label, text, size) => {
        renderReminders(fourWith(text));
        expect(cards()[0]).toHaveAttribute('data-wide', 'false');
        expect(lineOf(cards()[0])).toHaveClass(`text-stage-${size}`);
    });

    it.each([
        ['thirty-four wide', 'あ'.repeat(34), 25],
        ['thirty-five wide', 'あ'.repeat(35), 22],
        ['sixty wide', 'あ'.repeat(60), 22],
        ['sixty-one wide', 'あ'.repeat(61), 18],
    ])('sizes her line in a card spanning both columns at doubled thresholds: %s → %i', (_label, text, size) => {
        const three = slideOf(recapCase('full_final'), 'reminders').cards;
        renderReminders(withCards([three[0], three[1], { ...three[2], text }]));
        expect(cards()[2]).toHaveAttribute('data-wide', 'true');
        expect(lineOf(cards()[2])).toHaveClass(`text-stage-${size}`);
    });

    it('sets her line in the middle between the head and the date', () => {
        renderReminders(recapCase('full_final'));
        const body = within(cards()[0]).getByTestId('reminder-body');
        expect(body).toHaveClass('flex-1', 'flex-col', 'justify-center');
        expect(body).toContainElement(lineOf(cards()[0]));
        expect(lineOf(cards()[0])).not.toHaveClass('mt-auto');
        // The date closes the card, after the body.
        expect(body.nextElementSibling).toContainElement(within(cards()[0]).getByTestId('reminder-date'));
    });

    it('balances a label\'s lines', () => {
        renderReminders(recapCase('full_final'));
        expect(within(cards()[0]).getByTestId('reminder-label')).toHaveClass('text-balance');
    });

    it('measures the nickname as drawn: 15 + a two-wide name is 17 (25), + the five-wide mask is 20 (22)', () => {
        const recap = fourWith('%%%' + 'あ'.repeat(15));
        const { unmount } = renderReminders(recap, { nickname: 'ゆき' });
        expect(lineOf(cards()[0])).toHaveClass('text-stage-25');
        unmount();
        renderReminders(recap, { nickname: '' });
        expect(lineOf(cards()[0])).toHaveClass('text-stage-22');
        expect(lineOf(cards()[0])).toHaveTextContent('『＊＊＊』');
    });

    it('lays the cards out in two columns: with three the third spans both; four fill two rows', () => {
        renderReminders(recapCase('full_final'));
        expect(screen.getByTestId('reminder-cards')).toHaveClass('grid-cols-2', 'auto-rows-fr');
        expect(cards()[2]).toHaveClass('col-span-2');
        expect(cards()[0]).not.toHaveClass('col-span-2');
        renderReminders(GALLERY_VARIANTS['v-reminders-four']());
        const four = screen.getAllByTestId('reminder-cards')[1];
        expect(within(four).getAllByTestId('reminder-card').filter((c) => c.classList.contains('col-span-2'))).toHaveLength(0);
    });

    it('sets one or two cards in one centred row at the two-row layout\'s row height', () => {
        renderReminders(GALLERY_VARIANTS['v-reminders-one']());
        expect(screen.getByTestId('reminder-cards')).toHaveClass('content-center');
        expect(cards()[0]).toHaveClass('col-span-2', 'h-[320px]');
        renderReminders(GALLERY_VARIANTS['v-reminders-two']());
        const two = within(screen.getAllByTestId('reminder-cards')[1]).getAllByTestId('reminder-card');
        two.forEach((c) => expect(c).toHaveClass('h-[320px]'));
        two.forEach((c) => expect(c).not.toHaveClass('col-span-2'));
    });

    it('leaves out a topic it cannot name and cards past four, and says so by code', () => {
        const served = GALLERY_VARIANTS['v-reminders-four']();
        const four = slideOf(served, 'reminders').cards;
        renderReminders(withCards([four[0], { ...four[1], topic: 'weather' as never }, ...four.slice(2), { ...four[0], topic: 'easy' }, { ...four[0], topic: 'health' }]));
        expect(cards().map((c) => c.dataset.topic)).toEqual(['umbrella', 'sleep', 'side', 'easy']);
        expect(screen.getByTestId('reminder-cards').textContent).not.toMatch(/weather|recap\./);
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('recap_play', { phase: 'data_fallback', key: 'reminders', reason: 'unknown_topic' });
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('recap_play', { phase: 'data_fallback', key: 'reminders', reason: 'bad_cards' });
    });

    it('draws a repeated topic once (the first), and says so by code', () => {
        const three = slideOf(recapCase('full_final'), 'reminders').cards;
        renderReminders(withCards([...three, { ...three[1], n: 99 }]));
        expect(cards().map((c) => c.dataset.topic)).toEqual(['umbrella', 'water', 'warm']);
        expect(screen.getAllByTestId('reminder-count').map((c) => c.textContent)).not.toContain('99次');
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('recap_play', { phase: 'data_fallback', key: 'reminders', reason: 'dup_topic' });
    });

    it('logs nothing for served data and has nothing focusable; the icons are decoration', () => {
        const { container } = renderReminders(recapCase('full_final'));
        expect(vi.mocked(clientLog)).not.toHaveBeenCalled();
        expect(container.querySelectorAll('button, a[href], input, select, textarea, [tabindex]')).toHaveLength(0);
        container.querySelectorAll('svg').forEach((svg) => expect(svg).toHaveAttribute('aria-hidden', 'true'));
    });

    it('deals the cards in one after another; final at once when still or reduced; held while paused', () => {
        const { unmount } = renderReminders(recapCase('full_final'));
        expect(cards()[0]).toHaveClass('animate-reveal');
        expect(cards()[2].style.animationDelay).toBe('200ms');
        unmount();
        const still = renderReminders(recapCase('full_final'), { still: true });
        expect(cards()[0]).not.toHaveClass('animate-reveal');
        still.unmount();
        const reduced = renderReminders(recapCase('full_final'), { reducedMotion: true });
        expect(cards()[0]).not.toHaveClass('animate-reveal');
        reduced.unmount();
        renderReminders(recapCase('full_final'), { paused: true });
        expect(cards()[0].style.animationPlayState).toBe('paused');
    });

    it('speaks the UI language while her words stay as written', async () => {
        await i18n.changeLanguage('en');
        const { unmount } = renderReminders(GALLERY_VARIANTS['v-reminders-four']());
        expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Things she reminded you of.');
        expect(screen.getAllByTestId('reminder-count').map((c) => c.textContent)).toEqual(['12 times', '10 times', '8 times', '6 times']);
        expect(screen.getAllByTestId('reminder-label')[0]).toHaveTextContent('Take an umbrella');
        expect(screen.getAllByTestId('reminder-date')[0]).toHaveTextContent('February 10');
        expect(lineOf(cards()[0])).toHaveTextContent('ゆき、傘もってね☔');
        unmount();
        await i18n.changeLanguage('ja');
        renderReminders(recapCase('full_final'));
        expect(screen.getAllByTestId('reminder-count')[0].textContent).toBe('3回');
    });
});
