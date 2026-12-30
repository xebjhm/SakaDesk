import { describe, it, expect, beforeAll } from 'vitest';
import { render, screen } from '@testing-library/react';
import i18n from '../../../../i18n';
import { PersonalPoster } from './PersonalPoster';
import { fitInput, fitPersonal } from './fitPersonal';
import { personalCopy } from './personalCopy';
import { entryPoint } from './slope';
import { PERSONAL_VARIANTS, PERSONAL_VARIANT_SERVICE } from './personalVariants';

beforeAll(async () => { await i18n.changeLanguage('zh-TW'); });

function props(name: keyof typeof PERSONAL_VARIANTS, nickname: string | null = 'ゆき') {
    const data = PERSONAL_VARIANTS[name]();
    const serviceId = PERSONAL_VARIANT_SERVICE[name] ?? 'hinatazaka46';
    const copy = personalCopy(data, i18n.t, serviceId);
    return { data, copy, fit: fitPersonal(fitInput(copy)), serviceId, nickname };
}

describe('PersonalPoster', () => {
    it('draws 448 × 560 with its fit step on the root', () => {
        render(<PersonalPoster {...props('nine')} />);
        const root = screen.getByTestId('personal-poster');
        expect(root.style.width).toBe('448px');
        expect(root.style.height).toBe('560px');
        expect(root).toHaveAttribute('data-step');
        // Exact glyph widths: lines wrap alike at every display scaling and in the saved image.
        expect(root).toHaveClass('[text-rendering:geometricPrecision]');
        expect(root).toHaveAttribute('data-fits', 'true');
        expect(screen.getByTestId('personal-title').tagName).toBe('H2');
    });

    it('draws one entry per moment, each one higher than the last', () => {
        render(<PersonalPoster {...props('nine')} />);
        const tops = screen.getAllByTestId('personal-entry').map((el) => parseFloat(el.style.top));
        expect(tops).toHaveLength(9);
        expect([...tops].sort((a, b) => b - a)).toEqual(tops);
    });

    it('draws every name in Japanese, apart from the copy', () => {
        render(<PersonalPoster {...props('two-four')} />);
        const names = screen.getAllByTestId('personal-name');
        expect(names.length).toBeGreaterThan(0);
        for (const n of names) expect(n).toHaveAttribute('lang', 'ja');
    });

    it('draws the title of its group', () => {
        const { unmount } = render(<PersonalPoster {...props('two-four')} />);
        expect(screen.getByTestId('personal-title')).toHaveTextContent('走在同一條坡道上的一年');
        unmount();
        render(<PersonalPoster {...props('together')} />);
        expect(screen.getByTestId('personal-title')).toHaveTextContent('一起走過的一年');
    });

    it('continues a partial year with a dotted stretch, and ends a final year at the last dot', () => {
        const { unmount } = render(<PersonalPoster {...props('nine')} />);
        expect(screen.getAllByTestId('personal-tail-dot').length).toBeGreaterThan(0);
        unmount();
        render(<PersonalPoster {...props('two-four')} />);
        expect(screen.queryAllByTestId('personal-tail-dot')).toHaveLength(0);
    });

    it('keeps the heading on one line, whatever width the display scaling measured for it', () => {
        render(<PersonalPoster {...props('nine')} />);
        expect(screen.getByText('日向坂46 ・ MEMORIES').closest('p')).toHaveClass('whitespace-nowrap');
    });

    it('draws the line and dots as vectors over the whole poster, so the saved image keeps them round', () => {
        // A box a few px wide is snapped to whole px in the image before it is enlarged.
        const { container } = render(<PersonalPoster {...props('nine')} />);
        const colours = { 'personal-slope': 'fill-recap-heat-2', 'personal-rings': 'fill-memories-paper', 'personal-dots': 'fill-accent-strong' };
        for (const [id, fill] of Object.entries(colours)) {
            const svg = screen.getByTestId(id);
            expect(svg.tagName.toLowerCase()).toBe('svg');
            expect(svg).toHaveAttribute('width', '448');
            expect(svg).toHaveAttribute('height', '560');
            expect(svg).toHaveAttribute('viewBox', '0 0 1080 1350');
            // The export copies the style of an SVG's root only: a class on a shape inside is lost.
            expect(svg).toHaveClass(fill);
            expect(svg.querySelectorAll('[class]')).toHaveLength(0);
        }
        const dots = [...screen.getByTestId('personal-dots').querySelectorAll('circle')];
        expect(dots).toHaveLength(9);
        dots.forEach((dot, i) => {
            const at = entryPoint(i, 9);
            expect(Number(dot.getAttribute('cx'))).toBeCloseTo(at.x);
            expect(Number(dot.getAttribute('cy'))).toBeCloseTo(at.y);
            expect(dot).toHaveAttribute('r', '7');
        });
        expect(container.querySelectorAll('.rounded-full')).toHaveLength(0);
    });

    it('draws dates in secondary text; only the identity marks are group-coloured', () => {
        render(<PersonalPoster {...props('nine')} />);
        for (const d of screen.getAllByTestId('personal-date')) {
            expect(d).toHaveClass('text-secondary');
            expect(d).not.toHaveClass('text-accent-strong');
        }
    });

    it('signs with the nickname, or leaves it out', () => {
        const { rerender } = render(<PersonalPoster {...props('two-four')} />);
        expect(screen.getByTestId('personal-signature')).toHaveTextContent('2026 ・ 日向坂46 ・ ゆき');
        rerender(<PersonalPoster {...props('two-four', null)} />);
        expect(screen.getByTestId('personal-signature')).not.toHaveTextContent('ゆき');
    });

    it('drops the note of a wrapped line', () => {
        const p = props('nine');
        render(<PersonalPoster {...p} fit={{ ...p.fit, wrapped: p.fit.wrapped.map(() => true) }} />);
        expect(screen.queryAllByTestId('personal-note')).toHaveLength(0);
    });

    it('balances a wrapped line and breaks it between phrases; a one-row line stays on one row', () => {
        const p = props('nine');
        const { unmount } = render(<PersonalPoster {...p} fit={{ ...p.fit, wrapped: p.fit.wrapped.map((_, i) => i === 0) }} />);
        const lines = screen.getAllByTestId('personal-line');
        expect(lines[0].className).toContain('text-balance');
        expect(lines[0].className).toContain('phrase-break');
        expect(lines[0].className).not.toContain('whitespace-nowrap');
        expect(lines[1].className).toContain('whitespace-nowrap');
        expect(lines[1].className).not.toContain('text-balance');
        unmount();
    });

    it('ends with the wordmark only: no tagline, no slope, for any group', () => {
        const { unmount } = render(<PersonalPoster {...props('together')} />);
        const foot = screen.getByTestId('personal-foot');
        expect(foot).toHaveTextContent('SakaDesk');
        expect(foot.textContent).not.toMatch(/坂|坡|斜路|slope/i);
        expect(foot).not.toHaveTextContent(i18n.t('recap.poster.tagline'));
        unmount();
        render(<PersonalPoster {...props('two-four')} />);
        expect(screen.getByTestId('personal-foot')).not.toHaveTextContent(i18n.t('recap.poster.tagline'));
    });

    it('sets type through the fit variable, never an inline font size', () => {
        const { container } = render(<PersonalPoster {...props('nine')} />);
        for (const el of container.querySelectorAll<HTMLElement>('[style]')) expect(el.style.fontSize).toBe('');
        expect(screen.getByTestId('personal-year')).toHaveTextContent('2026');
    });
});
