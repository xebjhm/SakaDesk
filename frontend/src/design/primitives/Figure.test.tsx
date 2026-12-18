import { describe, it, expect, beforeAll } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import i18n from '../../i18n';
import { Figure } from './Figure';

beforeAll(async () => { await i18n.changeLanguage('zh-TW'); });

describe('Figure', () => {
    it('draws the number large in the accent and the rest of the phrase small, read as one phrase', () => {
        render(<Figure value={1707} phrase="她叫了你 1,707 次" size="lg" />);
        const figure = screen.getByTestId('figure');
        expect(figure).toHaveTextContent('她叫了你 1,707 次');
        const visual = figure.querySelector('[aria-hidden="true"]')!;
        const numeral = visual.querySelector('[data-figure-numeral]')!;
        expect(numeral).toHaveTextContent('1,707');
        expect(numeral).toHaveClass('font-display', 'text-memories-figure-lg', 'text-accent-strong');
        expect(visual.textContent).toBe('她叫了你 1,707 次');
        // Screen readers get the phrase once.
        expect(figure.querySelector('.sr-only')).toHaveTextContent('她叫了你 1,707 次');
    });

    it('never matches the number inside a longer one', () => {
        render(<Figure value={2} phrase="February 2026" size="md" />);
        const figure = screen.getByTestId('figure');
        expect(figure.querySelector('[data-figure-numeral]')).toBeNull();
        // No split: the phrase is drawn once, visible, in the figure face.
        expect(figure).toHaveTextContent('February 2026');
        expect(figure.querySelector('.sr-only')).toBeNull();
        expect(figure.firstElementChild).toHaveClass('font-display', 'text-memories-figure-md');
    });

    it('drops the grouping for a year', () => {
        render(<Figure value={2026} phrase="2026" size="xl" grouping={false} />);
        expect(screen.getByTestId('figure').querySelector('[data-figure-numeral]')).toHaveTextContent('2026');
    });

    it('takes the night ink or plain ink instead of the accent', () => {
        render(<><Figure value={539} phrase="539 則語音" size="sm" tone="night" /><Figure value={79} phrase="79 則" size="sm" tone="ink" /></>);
        const [night, ink] = screen.getAllByTestId('figure').map((f) => f.querySelector('[data-figure-numeral]')!);
        expect(night).toHaveClass('text-memories-night-ink');
        expect(night).not.toHaveClass('text-accent-strong');
        expect(ink).toHaveClass('text-primary');
        // The rest of the phrase follows the surface: night ink on the night, quiet ink elsewhere.
        expect(screen.getByText('則語音')).toHaveClass('text-memories-night-ink');
        expect(screen.getByText('則')).toHaveClass('text-secondary');
    });

    it('formats with the language separators (ja: 1,204)', async () => {
        await act(async () => { await i18n.changeLanguage('ja'); });
        render(<Figure value={1204} phrase="あと 1,204 日" size="sm" />);
        expect(screen.getByTestId('figure').querySelector('[data-figure-numeral]')).toHaveTextContent('1,204');
        await act(async () => { await i18n.changeLanguage('zh-TW'); });
    });

    it('draws the mark as the figure when the number is not in the phrase, the rest small and quiet', () => {
        render(<Figure value={11} phrase="November 2026" mark="November" size="md" grouping={false} />);
        const figure = screen.getByTestId('figure');
        expect(figure.querySelector('.sr-only')).toHaveTextContent('November 2026');
        const visual = figure.querySelector('[aria-hidden="true"]')!;
        expect(visual.textContent).toBe('November 2026');
        const mark = visual.querySelector('[data-figure-numeral]')!;
        expect(mark).toHaveTextContent('November');
        expect(mark).toHaveClass('font-display', 'text-memories-figure-md', 'text-accent-strong');
        expect(mark).not.toHaveClass('tabular-nums');
        expect(visual.querySelector('.text-small')).toHaveTextContent('2026');
        expect(visual.querySelector('.text-small')).toHaveClass('text-secondary');
    });

    it('prefers the number to the mark, and falls back to the whole phrase when neither is found', () => {
        const { unmount } = render(<Figure value={11} phrase="11 月 2026" mark="十一月" size="md" grouping={false} />);
        expect(screen.getByTestId('figure').querySelector('[data-figure-numeral]')).toHaveTextContent('11');
        unmount();
        render(<Figure value={11} phrase="Autumn 2026" mark="November" size="md" grouping={false} />);
        const figure = screen.getByTestId('figure');
        expect(figure.querySelector('[data-figure-numeral]')).toBeNull();
        expect(figure).toHaveTextContent('Autumn 2026');
        expect(figure.querySelector('.sr-only')).toBeNull();
    });

    it('never breaks the numeral or the mark across rows', () => {
        render(<><Figure value={1707} phrase="1,707 次" size="lg" /><Figure value={11} phrase="November 2026" mark="November" size="lg" /></>);
        for (const n of document.querySelectorAll('[data-figure-numeral]')) expect(n).toHaveClass('whitespace-nowrap');
    });
});
