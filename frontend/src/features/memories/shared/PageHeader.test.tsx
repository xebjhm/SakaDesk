import { describe, it, expect, vi, beforeAll } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '../../../i18n';
import { PageHeader } from './PageHeader';

beforeAll(async () => { await i18n.changeLanguage('zh-TW'); });

describe('PageHeader', () => {
    it('is the page’s one h1 (focusable for route changes) under the group eyebrow, which is not a heading', () => {
        render(<PageHeader service="hinatazaka46" title="相簿" onBack={vi.fn()} />);
        const h1 = screen.getByRole('heading', { level: 1, name: '相簿' });
        expect(h1).toHaveAttribute('tabindex', '-1');
        expect(h1).toHaveClass('font-display', 'font-semibold', 'text-memories-page-title');
        expect(screen.getAllByRole('heading')).toHaveLength(1);
        const eyebrow = screen.getByTestId('memories-eyebrow');
        expect(eyebrow.tagName).toBe('P');
        expect(eyebrow).toHaveTextContent('日向坂46 ・ MEMORIES');
        expect(eyebrow).toHaveClass('tracking-memories-eyebrow', 'text-accent-strong');
    });

    it('has a round Back button that calls onBack, and none when onBack is left out', async () => {
        const onBack = vi.fn();
        const { rerender } = render(<PageHeader service="hinatazaka46" title="相簿" onBack={onBack} />);
        const back = screen.getByRole('button', { name: '返回' });
        expect(back).toHaveClass('rounded-full');
        await userEvent.click(back);
        expect(onBack).toHaveBeenCalledOnce();
        rerender(<PageHeader service="hinatazaka46" title="回憶" />);
        expect(screen.queryByRole('button', { name: '返回' })).toBeNull();
    });

    it('puts the subtitle beside the title, the right slot at the end and children under the title row', () => {
        render(
            <PageHeader service="hinatazaka46" title="月曆" subtitle="打開任何一天" right={<button type="button">全員</button>}>
                <p data-testid="extra">line</p>
            </PageHeader>,
        );
        expect(screen.getByText('打開任何一天')).toHaveClass('text-secondary');
        expect(screen.getByRole('button', { name: '全員' })).toBeInTheDocument();
        expect(screen.getByTestId('extra')).toBeInTheDocument();
    });

    it('the night tone draws on the radio night with its ink', () => {
        render(<PageHeader service="hinatazaka46" title="語音電台" tone="night" onBack={vi.fn()} />);
        // The band is the night's top colour, the colour the station below it begins with.
        expect(screen.getByTestId('memories-page-header')).toHaveClass('bg-memories-night-top', 'text-memories-night-ink');
        expect(screen.getByRole('heading', { level: 1 })).toHaveClass('text-memories-night-ink');
        expect(screen.getByTestId('memories-eyebrow')).toHaveClass('text-memories-night-ink');
    });

    it('on the night tone Back is a night control: translucent, a light icon, never the white disc', () => {
        render(<PageHeader service="hinatazaka46" title="語音電台" tone="night" onBack={vi.fn()} />);
        const back = screen.getByRole('button', { name: '返回' });
        expect(back).toHaveClass('bg-viewer-control', 'text-memories-night-ink', 'rounded-full');
        expect(back).not.toHaveClass('bg-pill');
        // Its fill is its only edge: High Contrast outlines it (the tonal-button hook).
        expect(back).toHaveAttribute('data-tonal-button');
    });

    it('keeps Back and the right slot on the title row, whatever sits under the title', () => {
        render(
            <PageHeader service="hinatazaka46" title="走在同一條坡道上的一年" subtitle="2026年，到目前為止" wrapSubtitle onBack={vi.fn()} right={<button type="button">2026</button>}>
                <p>line</p>
            </PageHeader>,
        );
        // Both sit in a box as tall as the eyebrow and the title, at its top, so a wrapped subtitle or
        // a line under the title never moves them down.
        const lead = screen.getByRole('button', { name: '返回' }).parentElement!;
        const right = screen.getByRole('button', { name: '2026' }).parentElement!;
        expect(lead).toHaveClass('h-16', 'self-start', 'items-center');
        expect(right).toHaveClass('h-16', 'self-start', 'items-center');
        // A wrapping subtitle goes under the title instead of being cut.
        const subtitle = screen.getByText('2026年，到目前為止');
        expect(subtitle).not.toHaveClass('truncate');
        expect(subtitle.parentElement).toHaveClass('flex-wrap');
    });

    it('never shrinks the title: the subtitle beside it absorbs the shrink and is cut first', () => {
        render(<PageHeader service="hinatazaka46" title="Album" subtitle="Every photo she sent, month by month, all in one place" onBack={vi.fn()} right={<button type="button">filters</button>} />);
        const h1 = screen.getByRole('heading', { level: 1, name: 'Album' });
        // the title keeps its width (cut only when it alone is wider than the row)
        expect(h1).toHaveClass('shrink-0', 'max-w-full', 'truncate');
        expect(h1).not.toHaveClass('min-w-0');
        const subtitle = screen.getByText(/Every photo she sent/);
        expect(subtitle).toHaveClass('min-w-0', 'truncate');
        expect(subtitle).not.toHaveClass('shrink-0');
    });

    it('names Back with backLabel when one is given', () => {
        render(<PageHeader service="hinatazaka46" title="相簿" onBack={vi.fn()} backLabel="回到列表" />);
        expect(screen.getByRole('button', { name: '回到列表' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: '返回' })).toBeNull();
    });

    it('the group name in the eyebrow is her language; the word MEMORIES and the dot are not', () => {
        render(<PageHeader service="hinatazaka46" title="相簿" />);
        const name = screen.getByTestId('memories-eyebrow').querySelector('[lang="ja"]')!;
        expect(name).toHaveTextContent('日向坂46');
        expect(name.textContent).toBe('日向坂46');
        expect(screen.getByTestId('memories-eyebrow')).toHaveTextContent('日向坂46 ・ MEMORIES');
    });

    it('the home title is the larger home size', () => {
        render(<PageHeader service="hinatazaka46" title="回憶" titleSize="home" />);
        const h1 = screen.getByRole('heading', { level: 1, name: '回憶' });
        expect(h1).toHaveClass('text-memories-home-title');
        expect(h1).not.toHaveClass('text-memories-page-title');
    });
});
