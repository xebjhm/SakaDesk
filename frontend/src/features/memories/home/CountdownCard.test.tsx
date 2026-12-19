import { describe, it, expect, vi, beforeAll } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '../../../i18n';
import { CountdownCard } from './CountdownCard';
import { hubCountdown } from './__fixtures__';
import { MEMBER_PATH } from '../__fixtures__/memories';

beforeAll(async () => { await i18n.changeLanguage('en'); });

describe('CountdownCard', () => {
    it('counts the days to her birthday', () => {
        render(<CountdownCard countdown={hubCountdown()} go={vi.fn()} />);
        expect(screen.getByTestId('memories-hub-countdown')).toHaveAccessibleName("12 days until 空野 ひかり's birthday");
    });

    it('uses the singular for one day', () => {
        render(<CountdownCard countdown={hubCountdown({ days_left: 1 })} go={vi.fn()} />);
        expect(screen.getByTestId('memories-hub-countdown')).toHaveAccessibleName("1 day until 空野 ひかり's birthday");
    });

    it('says "today" on her birthday, never 0', () => {
        render(<CountdownCard countdown={hubCountdown({ days_left: 0 })} go={vi.fn()} />);
        const card = screen.getByTestId('memories-hub-countdown');
        expect(card).toHaveTextContent("Today is 空野 ひかり's birthday");
        expect(card).not.toHaveTextContent(/\b0\b/);
    });

    it('shows only the days before a membership anniversary (one number)', () => {
        render(<CountdownCard countdown={hubCountdown({ kind: 'anniversary', days_left: 30, years: 3 })} go={vi.fn()} />);
        const card = screen.getByTestId('memories-hub-countdown');
        expect(card).toHaveAccessibleName('30 days until your membership anniversary with 空野 ひかり');
        // One number per line: the figure; the occasion line has none (the date line is a date).
        expect(card.querySelector('[data-figure-numeral]')).toHaveTextContent(/^30$/);
        expect(screen.getByTestId('memories-hub-countdown-occasion').textContent).not.toMatch(/\d/);
    });

    it('names the year only on the anniversary itself', () => {
        render(<CountdownCard countdown={hubCountdown({ kind: 'anniversary', days_left: 0, years: 3 })} go={vi.fn()} />);
        const card = screen.getByTestId('memories-hub-countdown');
        expect(card).toHaveTextContent('Today is your 3-year membership anniversary');
        expect(card).toHaveTextContent('空野 ひかり');
        expect(card.textContent?.match(/\d+/g)).toEqual(['3']);
    });

    it("opens that member's memoir", async () => {
        const go = vi.fn();
        render(<CountdownCard countdown={hubCountdown()} go={go} />);
        await userEvent.click(screen.getByTestId('memories-hub-countdown'));
        expect(go).toHaveBeenCalledWith({ page: 'memoir', memberPath: MEMBER_PATH });
    });

    it('renders nothing without a countdown', () => {
        const { container } = render(<CountdownCard countdown={null} go={vi.fn()} />);
        expect(container).toBeEmptyDOMElement();
    });

    it.each([
        ['birthday', 12, null],
        ['birthday', 0, null],
        ['anniversary', 30, 3],
    ] as const)('marks her name in the %s line (%s days) as Japanese, in the line\'s serif face', (kind, days, years) => {
        render(<CountdownCard countdown={hubCountdown({ kind, days_left: days, years })} go={vi.fn()} />);
        const names = screen.getAllByText('空野 ひかり');
        expect(names).toHaveLength(1);
        expect(names[0]).toHaveAttribute('lang', 'ja');
        // [lang="ja"] resets the family to sans; the name carries the display face itself.
        expect(names[0]).toHaveClass('font-display');
        expect(screen.getByTestId('memories-hub-countdown-occasion')).toContainElement(names[0]);
    });

    it('draws the days left as a figure, her occasion and the date under it, the whole sentence as its name', () => {
        render(<CountdownCard countdown={hubCountdown({ kind: 'birthday', days_left: 8, name: '月丘 みのり', date: '2026-12-26' })} go={vi.fn()} />);
        const button = screen.getByTestId('memories-hub-countdown');
        expect(button).toHaveAccessibleName("8 days until 月丘 みのり's birthday");
        expect(button.querySelector('[data-figure-numeral]')).toHaveTextContent('8');
        expect(button).toHaveTextContent("月丘 みのり's birthday");
        expect(screen.getByTestId('memories-hub-countdown-occasion')).toHaveClass('font-display', 'font-semibold');
        expect(screen.getByTestId('memories-hub-countdown-date')).toHaveTextContent('December 26');
    });

    it('today keeps the sentence without a figure', () => {
        render(<CountdownCard countdown={hubCountdown({ kind: 'birthday', days_left: 0, name: '月丘 みのり', date: '2026-12-18' })} go={vi.fn()} />);
        expect(screen.getByTestId('memories-hub-countdown').querySelector('[data-figure-numeral]')).toBeNull();
        expect(screen.getByTestId('memories-hub-countdown-occasion')).toHaveClass('font-display', 'font-semibold');
    });
});
