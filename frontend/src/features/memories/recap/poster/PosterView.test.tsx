import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import i18n from '../../../../i18n';
import { PosterView } from './PosterView';
import { estimateMeasure, fitPaper, fitPoster, packRows } from './fitPoster';
import { vsplit } from '../slides/kit/vsplit';
import { POSTER_VARIANTS } from '../__fixtures__/galleryVariants';

/** What the mocked frosting gives while blur is on: a frosted copy, or null (loading / unsupported). */
const frost = vi.hoisted(() => ({ url: 'data:image/png;base64,FROST' as string | null }));
vi.mock('./useFrosted', () => ({ useFrosted: (_src: string, on: boolean) => (on ? frost.url : null) }));

beforeAll(async () => { await i18n.changeLanguage('zh-TW'); });
beforeEach(() => { frost.url = 'data:image/png;base64,FROST'; });

function props(name: keyof typeof POSTER_VARIANTS, layout: 'full' | 'paper' = 'full', text?: string) {
    const v = { ...POSTER_VARIANTS[name](), ...(text === undefined ? {} : { text }) };
    const nick = v.showNickname ? v.nickname : '';
    const measure = estimateMeasure(nick);
    const columns = vsplit(v.text, nick).lines;
    return {
        layout, photo: v.photo, text: v.text, date: v.date, phraseCount: v.phraseCount ?? null,
        year: 2026, serviceId: 'hinatazaka46', memberName: '空野 ひかり', nickname: v.nickname,
        showNickname: v.showNickname, blur: v.blur, weekly: v.weekly,
        fit: fitPoster(v.photo, columns, (s) => packRows(columns, s, nick), measure),
        paper: fitPaper(v.photo, columns, measure),
    } as const;
}

describe('PosterView', () => {
    it('draws 448 × 560 with no radius or shadow of its own', () => {
        render(<PosterView {...props('face-left')} />);
        const root = screen.getByTestId('poster-view');
        expect(root.className).toMatch(/w-\[448px\]/);
        expect(root.className).toMatch(/h-\[560px\]/);
        expect(root.className).not.toMatch(/rounded|shadow/);
        expect(root).toHaveAttribute('data-layout', 'full');
        expect(root).toHaveAttribute('data-blur', 'false');
    });

    it('puts the text away from her face with the side scrim', () => {
        render(<PosterView {...props('face-right')} />);
        expect(screen.getByTestId('poster-view')).toHaveAttribute('data-side', 'left');
        expect(screen.getByTestId('poster-scrim').className).toContain('bg-recap-poster-scrim-left');
    });

    it('sets horizontal rows below her with the bottom scrim when no side has room', () => {
        const p = props('face-wide');
        expect(p.fit.mode).toBe('horizontal');
        render(<PosterView {...p} />);
        expect(screen.getByTestId('poster-view')).toHaveAttribute('data-mode', 'horizontal');
        expect(screen.getByTestId('poster-view')).toHaveAttribute('data-side', 'bottom');
        expect(screen.getByTestId('poster-scrim').className).toContain('bg-recap-poster-scrim-bottom');
        expect(screen.getByTestId('poster-text').className).toContain('leading-recap-poster-row');
    });

    it('sets the fitted size through the one variable', () => {
        render(<PosterView {...props('face-left')} />);
        const text = screen.getByTestId('poster-text');
        expect(text.className).toContain('text-recap-poster-fit');
        expect(text.style.getPropertyValue('--ds-recap-poster-fit-size')).toMatch(/^\d+px$/);
        expect(text.style.fontSize).toBe('');
    });

    it('marks the nickname, and draws the mask without a mark when it is hidden', () => {
        const { rerender } = render(<PosterView {...props('face-left')} />);
        expect(screen.getByTestId('poster-nickname')).toHaveTextContent('ゆき');
        expect(screen.getByTestId('poster-foot')).toHaveTextContent('和 ゆき');
        rerender(<PosterView {...props('nickname-hidden')} />);
        expect(screen.queryByTestId('poster-nickname')).toBeNull();
        expect(screen.getByTestId('poster-text')).toHaveTextContent('『＊＊＊』');
        expect(screen.getByTestId('poster-foot')).not.toHaveTextContent('和');
    });

    it('never puts the original photo in the node while blurred', () => {
        render(<PosterView {...props('blur')} />);
        const img = screen.getByTestId('poster-photo');
        expect(img.getAttribute('src')).toBe('data:image/png;base64,FROST');
        expect(screen.getByTestId('poster-view').innerHTML).not.toContain(POSTER_VARIANTS.blur().photo.media_url);
    });

    it('draws no photo at all while the frosted copy is not ready, in either layout', () => {
        frost.url = null;
        const original = POSTER_VARIANTS.blur().photo.media_url;
        const { rerender } = render(<PosterView {...props('blur')} />);
        expect(screen.queryByTestId('poster-photo')).toBeNull();
        expect(screen.getByTestId('poster-view').innerHTML).not.toContain(original);
        expect(screen.getByTestId('poster-text')).toBeInTheDocument();
        rerender(<PosterView {...props('blur', 'paper')} />);
        expect(screen.queryByTestId('poster-photo')).toBeNull();
        expect(screen.getByTestId('poster-view').innerHTML).not.toContain(original);
    });

    it('draws the original photo when not blurred', () => {
        render(<PosterView {...props('face-left')} />);
        expect(screen.getByTestId('poster-photo').getAttribute('src')).toBe(POSTER_VARIANTS['face-left']().photo.media_url);
    });

    it('shows the count instead of a date in phrase mode', () => {
        render(<PosterView {...props('phrase')} />);
        expect(screen.getByTestId('poster-date')).toHaveTextContent(/128/);
    });

    it('shows her date in sentence mode, and none for a date that does not parse', () => {
        const { rerender } = render(<PosterView {...props('face-left')} />);
        expect(screen.getByTestId('poster-date')).toHaveTextContent(/2026/);
        rerender(<PosterView {...props('face-left')} date="someday" />);
        expect(screen.queryByTestId('poster-date')).toBeNull();
    });

    it('draws 53 bars scaled to the largest week, an empty week at 2 px', () => {
        render(<PosterView {...props('face-left')} />);
        const bars = within(screen.getByTestId('poster-bars')).getAllByTestId('poster-bar');
        expect(bars).toHaveLength(53);
        expect(bars.map((b) => b.style.height)).toContain('22px');
        expect(bars.map((b) => b.style.height)).toContain('2px');
        expect(bars.filter((b) => b.style.height === '22px')).toHaveLength(1);
    });

    it('ends with the Japanese tagline and the product name', () => {
        render(<PosterView {...props('face-left')} />);
        const foot = screen.getByTestId('poster-foot');
        expect(foot).toHaveTextContent('同じ坂道を歩いた一年');
        expect(foot).toHaveTextContent('SakaDesk');
        expect(foot).toHaveTextContent('2026');
    });

    it('paper: photo box with the print shadow, text on the right in ink', () => {
        render(<PosterView {...props('face-left', 'paper')} />);
        expect(screen.getByTestId('poster-photo-box').className).toMatch(/rounded-recap-poster-photo.*shadow-recap-print|shadow-recap-print.*rounded-recap-poster-photo/);
        expect(screen.getByTestId('poster-text').className).toContain('text-primary');
        expect(screen.queryByTestId('poster-scrim')).toBeNull();
        expect(screen.getByTestId('poster-view')).toHaveAttribute('data-mode', 'vertical');
        expect(screen.getByTestId('poster-view')).toHaveAttribute('data-side', 'right');
    });

    it('sets 1–2 digit numbers upright only in vertical text', () => {
        const v = props('text-short');
        expect(v.text).toContain('24');
        expect(v.fit.mode).toBe('vertical');
        const { container, rerender } = render(<PosterView {...v} />);
        const upright = container.querySelectorAll('[class*="text-combine-upright"]');
        expect(Array.from(upright).map((n) => n.textContent)).toEqual(['24']);
        const rows = props('face-wide', 'full', v.text);
        expect(rows.fit.mode).toBe('horizontal');
        rerender(<PosterView {...rows} />);
        expect(screen.getByTestId('poster-text')).toHaveTextContent('24');
        expect(container.querySelectorAll('[class*="text-combine-upright"]')).toHaveLength(0);
    });
});
