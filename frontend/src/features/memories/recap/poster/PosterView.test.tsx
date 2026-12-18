import { describe, it, expect, beforeAll } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import i18n from '../../../../i18n';
import { PosterView } from './PosterView';
import { estimateMeasure } from './fitPoster';
import { posterFits, posterNickname } from './posterFits';
import { POSTER_VARIANTS } from '../__fixtures__/galleryVariants';

/** The soft copy a page would hand the poster (`useSoftFocus(...).urlOf`). */
const SOFT = 'data:image/png;base64,soft';

beforeAll(async () => { await i18n.changeLanguage('zh-TW'); });

function props(name: keyof typeof POSTER_VARIANTS, layout: 'full' | 'paper' = 'full', text?: string) {
    const v = { ...POSTER_VARIANTS[name](), ...(text === undefined ? {} : { text }) };
    const { fit, paper } = posterFits(v, estimateMeasure(posterNickname(v)));
    return {
        layout, photo: v.photo, date: v.date, phraseCount: v.phraseCount ?? null,
        year: 2026, serviceId: 'hinatazaka46', memberName: '空野 ひかり', nickname: v.nickname,
        showNickname: v.showNickname, soft: false, weekly: v.weekly, fit, paper,
    };
}

describe('PosterView', () => {
    it('says on its root whether the fit of the layout drawn holds her words', () => {
        const p = props('face-left');
        const { rerender } = render(<PosterView {...p} />);
        expect(screen.getByTestId('poster-view')).toHaveAttribute('data-fits', 'true');
        rerender(<PosterView {...p} fit={{ ...p.fit, fits: false }} />);
        expect(screen.getByTestId('poster-view')).toHaveAttribute('data-fits', 'false');
        // The paper layout reads the paper fit's word, not the full-bleed one's.
        rerender(<PosterView {...p} layout="paper" fit={{ ...p.fit, fits: false }} />);
        expect(screen.getByTestId('poster-view')).toHaveAttribute('data-fits', 'true');
        rerender(<PosterView {...p} layout="paper" paper={{ ...p.paper, fits: false }} />);
        expect(screen.getByTestId('poster-view')).toHaveAttribute('data-fits', 'false');
    });

    it('draws 448 × 560 with no radius or shadow of its own', () => {
        render(<PosterView {...props('face-left')} />);
        const root = screen.getByTestId('poster-view');
        expect(root.className).toMatch(/w-\[448px\]/);
        expect(root.className).toMatch(/h-\[560px\]/);
        expect(root.className).not.toMatch(/rounded|shadow/);
        expect(root).toHaveAttribute('data-layout', 'full');
        expect(root).toHaveAttribute('data-soft', 'false');
    });

    it('puts the text away from her face with the side scrim', () => {
        render(<PosterView {...props('face-right')} />);
        expect(screen.getByTestId('poster-view')).toHaveAttribute('data-side', 'left');
        expect(screen.getByTestId('poster-scrim').className).toContain('bg-recap-poster-scrim-left');
    });

    it('is never restyled by forced colours: the poster is artwork, in both layouts', () => {
        for (const layout of ['full', 'paper'] as const) {
            const { unmount } = render(<PosterView {...props('face-left', layout)} />);
            expect(screen.getByTestId('poster-view').className).toContain('[forced-color-adjust:none]');
            // Marked, so the High Contrast hairline of the print shadow stays off her photo.
            expect(screen.getByTestId('poster-view')).toHaveAttribute('data-recap-poster');
            unmount();
        }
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
        expect(screen.getByTestId('poster-foot')).toHaveTextContent('和 ゆき 一起');
        rerender(<PosterView {...props('nickname-hidden')} />);
        expect(screen.queryByTestId('poster-nickname')).toBeNull();
        expect(screen.getByTestId('poster-text')).toHaveTextContent('『＊＊＊』');
        expect(screen.getByTestId('poster-foot')).not.toHaveTextContent('和');
    });

    it('draws the soft-focus copy in place of her photo when soft focus is on, with the same crop', () => {
        const p = props('face-left');
        const { container } = render(<PosterView {...p} soft photoSrc={SOFT} />);
        const img = within(container).getByTestId('poster-photo');
        expect(img.getAttribute('src')).toBe(SOFT);
        expect(container.querySelector('[data-soft="true"]')).not.toBeNull();
        const plain = render(<PosterView {...p} />).container;
        expect(within(plain).getByTestId('poster-photo').getAttribute('style')).toBe(img.getAttribute('style'));
    });

    it('falls back to her photo while the soft copy is not ready', () => {
        const p = props('face-left');
        const { container } = render(<PosterView {...p} soft photoSrc={null} />);
        expect(within(container).getByTestId('poster-photo').getAttribute('src')).toBe(p.photo.media_url);
    });

    it('keeps the text where it is when soft focus toggles', () => {
        const p = props('face-left');
        const { rerender } = render(<PosterView {...p} />);
        const before = screen.getByTestId('poster-text').getAttribute('style');
        rerender(<PosterView {...p} soft photoSrc={SOFT} />);
        expect(screen.getByTestId('poster-text').getAttribute('style')).toBe(before);
    });

    it('a fan with no nickname: the fallback word is drawn (hidden or not) and the foot has no "with" line', () => {
        const base = { ...POSTER_VARIANTS['face-left'](), nickname: '你', nicknameFallback: true };
        for (const showNickname of [true, false]) {
            const v = { ...base, showNickname };
            const { fit, paper } = posterFits(v, estimateMeasure(posterNickname(v)));
            const { unmount } = render(
                <PosterView
                    {...props('face-left')} nickname="你" nicknameFallback showNickname={showNickname} fit={fit} paper={paper}
                />,
            );
            expect(screen.getByTestId('poster-text')).toHaveTextContent('你');
            expect(screen.getByTestId('poster-text')).not.toHaveTextContent('＊＊＊');
            expect(screen.getByTestId('poster-foot')).not.toHaveTextContent('和');
            expect(screen.getByTestId('poster-foot')).not.toHaveTextContent('你');
            unmount();
        }
    });

    it('marks the group and the nickname as Japanese, with the locale\'s one separator', async () => {
        await i18n.changeLanguage('en');
        try {
            const { unmount } = render(<PosterView {...props('face-left')} />);
            const line = screen.getByTestId('poster-foot').querySelector('p')!;
            expect(line.textContent).toBe('2026 · 日向坂46 · with ゆき');
            expect(Array.from(line.querySelectorAll('span[lang="ja"]')).map((s) => s.textContent)).toEqual(['日向坂46', 'ゆき']);
            unmount();
        } finally {
            await i18n.changeLanguage('zh-TW');
        }
    });

    it('keeps the foot\'s first line on one line, ending in an ellipsis, however long the nickname', () => {
        for (const layout of ['full', 'paper'] as const) {
            const { unmount } = render(<PosterView {...props('text-longest-nickname', layout)} />);
            const line = screen.getByTestId('poster-foot').querySelector('p')!;
            // One line whatever its length: the foot's height, which the fits assume, holds.
            expect(line).toHaveClass('truncate');
            expect(line.textContent).toContain('ゆき'.repeat(10));
            unmount();
        }
    });

    it('draws the columns and rows the fits carry', () => {
        const paper = props('nickname-hidden', 'paper');
        render(<PosterView {...paper} />);
        expect(screen.getByTestId('poster-text').innerHTML.split('<br>')).toHaveLength(paper.paper.lines.length);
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

    it('sets her name on a tight line with the date on its baseline, in a flex row rather than placed', () => {
        render(<PosterView {...props('face-left')} />);
        const row = screen.getByTestId('poster-name-row');
        expect(row).toHaveClass('flex', 'items-baseline', 'justify-between');
        expect(within(row).getByText('空野 ひかり')).toHaveClass('leading-tight');
        const date = within(row).getByTestId('poster-date');
        expect(date.className).not.toMatch(/absolute|bottom-/);
    });

    it('scales the bars to the 53 weeks drawn, cutting a longer list and padding a shorter one', () => {
        const long = { ...props('face-left'), weekly: [...props('face-left').weekly, 500] };
        const { rerender } = render(<PosterView {...long} />);
        let bars = screen.getAllByTestId('poster-bar');
        expect(bars).toHaveLength(53);
        expect(bars.map((b) => b.style.height)).toContain('22px');
        rerender(<PosterView {...props('face-left')} weekly={[4, 0, 2]} />);
        bars = screen.getAllByTestId('poster-bar');
        expect(bars).toHaveLength(53);
        expect(bars.slice(0, 3).map((b) => b.style.height)).toEqual(['22px', '2px', '11px']);
        expect(bars.slice(3).every((b) => b.style.height === '2px')).toBe(true);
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
        const text = POSTER_VARIANTS['text-short']().text;
        expect(text).toContain('24');
        expect(v.fit.mode).toBe('vertical');
        const { container, rerender } = render(<PosterView {...v} />);
        const upright = container.querySelectorAll('[class*="text-combine-upright"]');
        expect(Array.from(upright).map((n) => n.textContent)).toEqual(['24']);
        const rows = props('face-wide', 'full', text);
        expect(rows.fit.mode).toBe('horizontal');
        rerender(<PosterView {...rows} />);
        expect(screen.getByTestId('poster-text')).toHaveTextContent('24');
        expect(container.querySelectorAll('[class*="text-combine-upright"]')).toHaveLength(0);
    });
});
