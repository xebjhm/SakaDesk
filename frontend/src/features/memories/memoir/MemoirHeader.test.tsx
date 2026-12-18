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
        expect(photo).toHaveClass('hidden', 'md:inline-block');
        // her current avatar, decorative next to her visible name
        const img = container.querySelector('img');
        expect(img).toHaveAttribute('src', expect.stringContaining('icon.jpg'));
        expect(img).toHaveAttribute('alt', '');
        const together = screen.getByTestId('memoir-together');
        expect(together).toHaveTextContent('一起走了 376 天');
        expect(together.querySelector('[data-figure-numeral]')).toHaveTextContent('376');
        expect(together.querySelector('[data-figure-numeral]')).toHaveClass('text-memories-figure-sm');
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

    it('draws no progress block without a binder total', () => {
        render(<MemoirHeader header={{ ...headerPayload(), name: '空野 ひかり' }} progress={{ earned: 0, total: 0 }} onNames={vi.fn()} />);
        expect(screen.queryByTestId('memoir-progress')).toBeNull();
    });

    it('hides each fact whose value is null and the together figure when the days are null', () => {
        render(<MemoirHeader header={{ ...headerPayload({ subscription_days: null, nickname_count: null, voice_seconds: null }), name: '空野 ひかり' }} onNames={vi.fn()} />);
        expect(screen.queryByTestId('memoir-together')).toBeNull();
        expect(screen.getByTestId('memoir-facts')).toBeEmptyDOMElement();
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
    it('draws paper skeletons (a circle and three lines) at the header height, labelled for screen readers', () => {
        render(<MemoirHeaderPlaceholder />);
        const box = screen.getByTestId('memoir-header-loading');
        expect(box).toHaveAttribute('role', 'status');
        expect(box).toHaveClass('flex', 'shrink-0', 'items-center', 'gap-6', 'px-4', 'py-4');
        expect(screen.getByRole('status', { name: '読み込み中…' })).toBe(box);
        const label = box.querySelector('.sr-only');
        expect(label).toHaveTextContent('読み込み中…');
        const skeletons = [...box.querySelectorAll('[data-skeleton]')];
        expect(skeletons).toHaveLength(4);
        // the photo's place (112 px, as wide as the photo), dropped below md like the photo
        expect(skeletons[0]).toHaveClass('rounded-pill', 'h-28', 'w-28', 'hidden', 'md:block', 'bg-skeleton');
        expect(skeletons.slice(1).every((s) => s.classList.contains('bg-skeleton'))).toBe(true);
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
