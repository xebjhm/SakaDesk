import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '../../../i18n';
import { MemoirHeader, MemoirHeaderPlaceholder } from './MemoirHeader';
import { voiceChip } from './binderModel';
import { headerPayload } from './__fixtures__';

vi.mock('../../../utils/clientLog', () => ({ clientLog: vi.fn() }));

// Each test starts in ja; a test that reads the zh-TW reference copy switches itself.
beforeEach(async () => { await i18n.changeLanguage('ja'); });

describe('MemoirHeader', () => {
    it('shows her avatar in a photo card, her name as an h2 and together-for as a figure', async () => {
        await i18n.changeLanguage('zh-TW');
        const { container } = render(<MemoirHeader header={{ ...headerPayload({ subscription_days: 376, nickname_count: 1707, voice_seconds: 3180 }), name: '空野 ひかり' }} onNames={vi.fn()} />);
        const name = screen.getByRole('heading', { level: 2, name: '空野 ひかり' });
        expect(name).toHaveAttribute('lang', 'ja');
        expect(name).toHaveClass('font-display');
        const photo = screen.getByTestId('photo-card');
        // below lg the photo drops (the compact hero), as the home drops its fan
        expect(photo).toHaveClass('hidden', 'lg:inline-block');
        // her current avatar, decorative next to her visible name
        const img = container.querySelector('img');
        expect(img).toHaveAttribute('src', expect.stringContaining('icon.jpg'));
        expect(img).toHaveAttribute('alt', '');
        const together = screen.getByTestId('memoir-together');
        expect(together).toHaveTextContent('一起走了 376 天');
        expect(together.querySelector('[data-figure-numeral]')).toHaveTextContent('376');
        expect(together.querySelector('[data-figure-numeral]')).toHaveClass('text-memories-figure-sm');
    });

    it('explains how the together days are counted in a small info tip beside the figure', async () => {
        await i18n.changeLanguage('zh-TW');
        render(<MemoirHeader header={{ ...headerPayload({ subscription_days: 79 }), name: '空野 ひかり' }} onNames={vi.fn()} />);
        const together = screen.getByTestId('memoir-together');
        const info = screen.getByTestId('memoir-together-info');
        // beside the figure, in the same flex item, so the name and the figure wrap as before
        expect(together).toContainElement(info);
        expect(together).toHaveClass('inline-flex', 'items-end');
        // bottom-aligned: level with the phrase's small words, so the note opens below the line, not over it
        expect(together).not.toHaveClass('items-center');
        expect(info).toHaveAccessibleName('天數怎麼算');
        expect(info).toHaveAccessibleDescription('這裡只數有訂閱的日子，中間停下來的時間不算在內。紀念卡的「第 100 天」和週年，則是從第一天起，照日曆計算。');
        // the drawn phrase is unchanged by the button (it has no text of its own)
        expect(together).toHaveTextContent('一起走了 79 天');
    });

    it('reads her name, the together phrase, then the info button', () => {
        render(<MemoirHeader header={{ ...headerPayload({ subscription_days: 79 }), name: '空野 ひかり' }} onNames={vi.fn()} />);
        const title = screen.getByTestId('memoir-hero-title');
        const name = screen.getByRole('heading', { level: 2 });
        const figure = screen.getByTestId('memoir-together').querySelector('[data-testid="figure"]')!;
        const info = screen.getByTestId('memoir-together-info');
        const order = Array.from(title.querySelectorAll('*'));
        expect(order.indexOf(name)).toBeLessThan(order.indexOf(figure));
        expect(order.indexOf(figure)).toBeLessThan(order.indexOf(info));
    });

    it('lists the facts on one line: the names (a button), the voice and the 24 hours link', async () => {
        await i18n.changeLanguage('zh-TW');
        const onNames = vi.fn();
        const onDay24 = vi.fn();
        render(<MemoirHeader header={{ ...headerPayload({ subscription_days: 376, nickname_count: 1707, voice_seconds: 3180 }), name: '空野 ひかり' }} onNames={onNames} onDay24={onDay24} />);
        const facts = screen.getByTestId('memoir-facts');
        await userEvent.click(within(facts).getByRole('button', { name: '她叫了你 1,707 次' }));
        expect(onNames).toHaveBeenCalled();
        expect(facts).toHaveTextContent('語音共 53 分');
        await userEvent.click(within(facts).getByRole('button', { name: '她的24小時' }));
        expect(onDay24).toHaveBeenCalled();
        // the dots sit only between present items
        expect(facts.querySelectorAll('[data-fact-dot]')).toHaveLength(2);
        // both facts that open something carry the same chevron
        for (const name of ['她叫了你 1,707 次', '她的24小時']) {
            expect(within(facts).getByRole('button', { name }).querySelector('svg[aria-hidden="true"]')).not.toBeNull();
        }
    });

    it('never lets a row of the facts begin or end with a dot: each dot leads its fact, in a slot a row start clips', () => {
        render(<MemoirHeader header={{ ...headerPayload({ subscription_days: 376, nickname_count: 1707, voice_seconds: 3180 }), name: '空野 ひかり' }} onNames={vi.fn()} onDay24={vi.fn()} />);
        const facts = screen.getByTestId('memoir-facts');
        // one flex item per fact: no dot stands alone, so a wrap can never leave one at a row's edge
        const items = Array.from(facts.children);
        expect(items).toHaveLength(3);
        for (const item of items) expect(item).toHaveClass('relative', 'pl-5');
        const dots = Array.from(facts.querySelectorAll('[data-fact-dot]'));
        expect(dots).toHaveLength(2);
        dots.forEach((dot, i) => {
            expect(dot.parentElement).toBe(items[i + 1]);
            expect(dot).toHaveAttribute('aria-hidden', 'true');
            expect(dot).toHaveClass('absolute', 'left-0', 'w-5');
        });
        // the row reaches one slot past the clip on the left, so the first fact of every row has its slot cut off
        expect(facts).toHaveClass('-ml-5', 'flex-wrap');
        expect(facts.parentElement).toHaveClass('overflow-hidden');
    });

    it('leaves room in the clip for the facts\' whole focus outline, without moving the line', () => {
        render(<MemoirHeader header={{ ...headerPayload(), name: '空野 ひかり' }} onNames={vi.fn()} onDay24={vi.fn()} />);
        // focus-visible:outline-none is a 2 px outline at a 2 px offset (drawn in forced colours): 4 px
        // past the button. The clip pads 4 px and cancels it with the same margin; the 20 px dot slot
        // still falls outside it.
        const clip = screen.getByTestId('memoir-facts').parentElement!;
        expect(clip).toHaveClass('-m-1', 'p-1');
        expect(clip).not.toHaveClass('-m-0.5', 'p-0.5');
    });

    it('formats the numbers with the locale separators', () => {
        render(<MemoirHeader header={{ ...headerPayload({ subscription_days: 1204, nickname_count: 1500 }), name: '空野 ひかり' }} onNames={vi.fn()} />);
        expect(screen.getByTestId('memoir-together')).toHaveTextContent('一緒に歩いて 1,204 日');
        expect(screen.getByTestId('memoir-together').querySelector('[data-figure-numeral]')).toHaveTextContent('1,204');
        expect(screen.getByTestId('memoir-facts')).toHaveTextContent('名前を呼んでくれた 1,500 回');
    });

    it('shows the binder progress as a figure in a right block that drops below lg', async () => {
        await i18n.changeLanguage('zh-TW');
        render(<MemoirHeader header={{ ...headerPayload(), name: '空野 ひかり' }} progress={{ earned: 35, total: 43 }} onNames={vi.fn()} />);
        const block = screen.getByTestId('memoir-progress');
        expect(block).toHaveClass('hidden', 'lg:flex');
        expect(block.querySelector('[data-figure-numeral]')).toHaveTextContent('35');
        expect(block.querySelector('[data-figure-numeral]')).toHaveClass('text-memories-figure-sm');
        expect(within(block).getByText('卡冊')).toHaveClass('text-small', 'text-secondary');
        expect(within(block).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '35');
    });

    it('reads the right block once: the bar carries the label and the phrase, the drawn parts are hidden', async () => {
        await i18n.changeLanguage('zh-TW');
        render(<MemoirHeader header={{ ...headerPayload(), name: '空野 ひかり' }} progress={{ earned: 35, total: 43 }} onNames={vi.fn()} />);
        const block = screen.getByTestId('memoir-progress');
        const bar = within(block).getByRole('progressbar', { name: '卡冊' });
        expect(bar).toHaveAttribute('aria-valuetext', '35 / 43 張');
        // the visible label and the figure are drawn only (one read, through the bar)
        expect(within(block).getByText('卡冊')).toHaveAttribute('aria-hidden', 'true');
        expect(block.querySelector('[data-testid="figure"]')!.closest('[aria-hidden="true"]')).not.toBeNull();
        expect(within(block).getAllByRole('progressbar')).toHaveLength(1);
    });

    it('clamps the hero bar at 100 %', () => {
        render(<MemoirHeader header={{ ...headerPayload(), name: '空野 ひかり' }} progress={{ earned: 50, total: 43 }} onNames={vi.fn()} />);
        const fill = screen.getByTestId('memoir-progress-fill');
        expect(fill).toHaveStyle({ width: '100%' });
        // the value said to assistive technology never passes the maximum either
        expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '43');
        expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuemax', '43');
        // forced colours redraw the track and the fill with system colours (they key on these marks)
        expect(screen.getByRole('progressbar')).toHaveAttribute('data-memoir-progress');
    });

    it('is compact below lg: no photo and tighter padding, the full hero from lg on', () => {
        render(<MemoirHeader header={{ ...headerPayload(), name: '空野 ひかり' }} onNames={vi.fn()} />);
        expect(screen.getByTestId('photo-card')).toHaveClass('hidden', 'lg:inline-block');
        expect(screen.getByTestId('memoir-hero')).toHaveClass('py-2', 'lg:py-4');
        // below lg her name and the together figure share one row; from lg they stack
        const title = screen.getByTestId('memoir-hero-title');
        expect(title).toHaveClass('flex-wrap', 'items-baseline', 'lg:flex-col', 'lg:items-start');
        expect(title).toContainElement(screen.getByRole('heading', { level: 2 }));
        expect(title).toContainElement(screen.getByTestId('memoir-together'));
    });

    it('draws no progress block without a binder total', () => {
        render(<MemoirHeader header={{ ...headerPayload(), name: '空野 ひかり' }} progress={{ earned: 0, total: 0 }} onNames={vi.fn()} />);
        expect(screen.queryByTestId('memoir-progress')).toBeNull();
    });

    it('hides each fact whose value is null and the together figure when the days are null', () => {
        render(<MemoirHeader header={{ ...headerPayload({ subscription_days: null, nickname_count: null, voice_seconds: null }), name: '空野 ひかり' }} onNames={vi.fn()} />);
        expect(screen.queryByTestId('memoir-together')).toBeNull();
        // no day count: no hint on how it is counted
        expect(screen.queryByTestId('memoir-together-info')).toBeNull();
        expect(screen.queryByRole('tooltip', { hidden: true })).toBeNull();
        // no facts: no empty line at all
        expect(screen.queryByTestId('memoir-facts')).toBeNull();
        expect(screen.getByTestId('memoir-hero').querySelectorAll('p:empty')).toHaveLength(0);
        expect(screen.queryByRole('button')).toBeNull();
    });

    it('shows minutes only under an hour and hours only on the hour', () => {
        expect(voiceChip(25 * 60 + 40)).toEqual({ key: 'memories.memoir.chipVoiceMinutes', params: { m: 25 } });
        expect(voiceChip(2 * 3600 + 10)).toEqual({ key: 'memories.memoir.chipVoiceHours', params: { h: 2 } });
        expect(voiceChip(3600 + 60)).toEqual({ key: 'memories.memoir.chipVoice', params: { h: 1, m: 1 } });
        // never "0分": under a minute the chip hides
        expect(voiceChip(42)).toBeNull();
        expect(voiceChip(null)).toBeNull();
    });

    it('offers とある一日 as a text button in the facts line when the host routes to it', async () => {
        const onDay24 = vi.fn();
        render(<MemoirHeader header={{ ...headerPayload(), name: '空野 ひかり' }} onNames={vi.fn()} onDay24={onDay24} />);
        await userEvent.click(within(screen.getByTestId('memoir-facts')).getByRole('button', { name: 'とある一日' }));
        expect(onDay24).toHaveBeenCalled();
    });
});

describe('MemoirHeaderPlaceholder', () => {
    it('draws paper skeletons (the photo box and three lines) at the header height, labelled for screen readers', () => {
        render(<MemoirHeaderPlaceholder />);
        const box = screen.getByTestId('memoir-header-loading');
        expect(box).toHaveAttribute('role', 'status');
        // the hero's own box classes, so the tabs do not jump when it arrives
        expect(box).toHaveClass('flex', 'shrink-0', 'items-center', 'gap-6', 'px-4', 'py-2', 'lg:py-4');
        expect(screen.getByRole('status', { name: '読み込み中…' })).toBe(box);
        const label = box.querySelector('.sr-only');
        expect(label).toHaveTextContent('読み込み中…');
        const skeletons = [...box.querySelectorAll('[data-skeleton]')];
        expect(skeletons).toHaveLength(4);
        // the photo card's box (112 × 144 and its paper border), dropped below lg like the photo
        expect(skeletons[0]).toHaveClass('h-40', 'w-32', 'hidden', 'lg:block', 'bg-skeleton');
        expect(skeletons.slice(1).every((s) => s.classList.contains('bg-skeleton'))).toBe(true);
        // the name and together lines share the hero's title row arrangement
        expect(skeletons[1].parentElement).toHaveClass('flex-wrap', 'items-baseline', 'lg:flex-col');
        expect(skeletons[2].parentElement).toBe(skeletons[1].parentElement);
        expect(box.textContent).not.toContain('読み込み中...');
    });

    it('holds the skeletons still until the reveal delay (a fast header never flashes a pulse)', () => {
        vi.useFakeTimers();
        try {
            render(<MemoirHeaderPlaceholder />);
            const skeletons = () => [...screen.getByTestId('memoir-header-loading').querySelectorAll('[data-skeleton]')];
            act(() => { vi.advanceTimersByTime(199); });
            expect(skeletons().every((s) => s.classList.contains('animate-none') && !s.classList.contains('animate-pulse'))).toBe(true);
            act(() => { vi.advanceTimersByTime(1); });
            expect(skeletons().every((s) => s.classList.contains('animate-pulse'))).toBe(true);
        } finally {
            vi.useRealTimers();
        }
    });
});
