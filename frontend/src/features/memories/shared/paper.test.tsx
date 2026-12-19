import React from 'react';
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '../../../i18n';
import { MonthHeading } from './MonthHeading';
import { PaperGround } from './PaperGround';
import { PaperTile } from './PaperTile';
import { PHOTO_TILTS, PhotoCard } from './PhotoCard';
import { SectionHeading } from './SectionHeading';
import { TextTabs } from './TextTabs';

beforeAll(async () => { await i18n.changeLanguage('zh-TW'); });

describe('PaperGround', () => {
    it('lays the paper with an aria-hidden wash; the night tone has no wash', () => {
        const { rerender } = render(<PaperGround data-testid="page"><p>x</p></PaperGround>);
        const page = screen.getByTestId('page');
        expect(page).toHaveAttribute('data-memories-paper');
        expect(page).toHaveClass('bg-memories-paper');
        const wash = page.querySelector('[data-memories-wash]')!;
        expect(wash).toHaveAttribute('aria-hidden', 'true');
        expect(wash).toHaveClass('bg-memories-wash', 'pointer-events-none');
        rerender(<PaperGround data-testid="page" tone="night"><p>x</p></PaperGround>);
        expect(screen.getByTestId('page').querySelector('[data-memories-wash]')).toBeNull();
        expect(screen.getByTestId('page')).toHaveClass('bg-memories-night');
    });

    it('forwards its ref and div props (a page root with a key handler)', () => {
        const ref = React.createRef<HTMLDivElement>();
        const onKeyDown = vi.fn();
        render(<PaperGround ref={ref} data-testid="page" onKeyDown={onKeyDown}><p>x</p></PaperGround>);
        expect(ref.current).toBe(screen.getByTestId('page'));
        fireEvent.keyDown(screen.getByTestId('page'), { key: 'Escape' });
        expect(onKeyDown).toHaveBeenCalled();
    });
});

describe('SectionHeading', () => {
    it('is a serif heading at the given level with a small caption and a hairline rule', () => {
        render(<SectionHeading title="初めて" caption="第一次收到的" level={3} lang="ja" />);
        const h = screen.getByRole('heading', { level: 3, name: '初めて' });
        expect(h).toHaveClass('font-display', 'font-semibold');
        expect(h).toHaveAttribute('lang', 'ja');
        expect(screen.getByText('第一次收到的')).toHaveClass('text-small', 'text-secondary');
        expect(screen.getByTestId('section-rule')).toHaveClass('border-memories-paper');
    });

    it('carries the heading id and the caption test id it is given', () => {
        render(<SectionHeading title="初めて" caption="第一次收到的" level={3} id="binder-shelf-first" captionTestId="binder-shelf-subtitle" />);
        expect(screen.getByRole('heading', { level: 3 })).toHaveAttribute('id', 'binder-shelf-first');
        expect(screen.getByTestId('binder-shelf-subtitle')).toHaveTextContent('第一次收到的');
    });

    it('defaults to h2', () => {
        render(<SectionHeading title="記念日" />);
        expect(screen.getByRole('heading', { level: 2, name: '記念日' })).toBeInTheDocument();
    });
});

describe('MonthHeading', () => {
    it('is an h2 named by the month phrase, the month a figure, the count beside it (not in the name)', () => {
        render(<MonthHeading month="2026-11" count={412} />);
        const h = screen.getByRole('heading', { level: 2, name: '11 月 2026' });
        expect(h.querySelector('[data-figure-numeral]')).toHaveTextContent('11');
        expect(screen.getByTestId('month-heading-count')).toHaveTextContent('412 張');
        expect(h).not.toContainElement(screen.getByTestId('month-heading-count'));
    });

    it('draws an English month name as the figure with the year small beside it', async () => {
        await act(async () => { await i18n.changeLanguage('en'); });
        render(<MonthHeading month="2026-10" />);
        expect(screen.getByRole('heading', { level: 2, name: 'October 2026' })).toBeInTheDocument();
        // The month name is the figure; the year is small beside it, and the name is read once.
        const h = screen.getByRole('heading', { level: 2 });
        expect(h.querySelector('[data-figure-numeral]')).toHaveTextContent('October');
        expect(h.querySelector('[aria-hidden="true"]')!.textContent).toBe('October 2026');
        const rest = h.querySelector('[data-figure-rest]')!;
        expect(rest).toHaveTextContent('2026');
        // The words are part of the title (display serif), not a small caption.
        expect(rest).toHaveClass('font-display', 'text-heading');
        expect(screen.queryByTestId('month-heading-count')).toBeNull();
        await act(async () => { await i18n.changeLanguage('zh-TW'); });
    });

    it('never shows a zero count', () => {
        render(<MonthHeading month="2026-11" count={0} />);
        expect(screen.queryByTestId('month-heading-count')).toBeNull();
    });

    it('as="span" draws the same face without a heading (inside the calendar title button)', () => {
        render(<MonthHeading month="2026-11" as="span" />);
        expect(screen.queryByRole('heading')).toBeNull();
        expect(screen.getByTestId('figure')).toHaveTextContent('11 月 2026');
    });
});

describe('PaperTile and PhotoCard', () => {
    it('a tile is white with a hairline and no shadow; a locked tile is dashed and transparent', () => {
        const { rerender } = render(<PaperTile data-testid="t">x</PaperTile>);
        expect(screen.getByTestId('t')).toHaveClass('bg-card', 'border', 'border-memories-paper', 'rounded-card');
        expect(screen.getByTestId('t').className).not.toMatch(/shadow-/);
        rerender(<PaperTile data-testid="t" locked>x</PaperTile>);
        expect(screen.getByTestId('t')).toHaveClass('border-dashed', 'border-memories-silhouette', 'bg-transparent');
        expect(screen.getByTestId('t')).not.toHaveClass('bg-card');
    });

    it('a photo card has a paper border, the polaroid shadow and a fixed tilt by index', () => {
        render(<><PhotoCard index={0}>a</PhotoCard><PhotoCard index={6}>b</PhotoCard></>);
        const [a, b] = screen.getAllByTestId('photo-card');
        expect(a).toHaveClass('bg-memories-paper', 'shadow-memories-polaroid', PHOTO_TILTS[0]);
        expect(b).toHaveClass(PHOTO_TILTS[6 % PHOTO_TILTS.length]);
    });
});

describe('TextTabs', () => {
    it('is a labelled group of serif text buttons; the selected one is pressed and underlined in the accent', async () => {
        const onSelect = vi.fn();
        render(<TextTabs label="切換" tabs={[{ id: 'binder', label: '卡冊' }, { id: 'timeline', label: '時光軸' }]} selected="binder" onSelect={onSelect} />);
        expect(screen.getByRole('group', { name: '切換' })).toBeInTheDocument();
        const binder = screen.getByRole('button', { name: '卡冊' });
        expect(binder).toHaveAttribute('aria-pressed', 'true');
        expect(binder).toHaveClass('font-display', 'border-accent', 'font-semibold');
        expect(screen.getByRole('button', { name: '時光軸' })).toHaveAttribute('aria-pressed', 'false');
        expect(screen.getByRole('button', { name: '時光軸' })).not.toHaveClass('font-semibold');
        await userEvent.click(screen.getByRole('button', { name: '時光軸' }));
        expect(onSelect).toHaveBeenCalledWith('timeline');
    });

    it('selected null presses none (the names and day24 views)', () => {
        render(<TextTabs label="切換" tabs={[{ id: 'binder', label: '卡冊' }]} selected={null} onSelect={vi.fn()} />);
        expect(screen.getByRole('button', { name: '卡冊' })).toHaveAttribute('aria-pressed', 'false');
    });
});
