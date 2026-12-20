import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import i18n from '../../../i18n';
import { DEFAULT_SLIDE_MS, slideDurationMs } from './slideRegistry';
import { Opening } from './Opening';
import { OPENING_REGISTRY, openingPayload, openingSlides } from './openingSlides';
import { overviewFixture } from './__fixtures__/v8';
import { STAR_LABEL_MAX_PX, STAR_LABEL_SHARE, STAR_LINE_HEIGHT, STAR_MAX_PX, STAR_SHARE, TITLE_ROWS_ONE_COLUMN, starGrid } from './openingMembers';
import type { RecapOverview, RecapTitleKey } from './api';

vi.mock('../../../utils/clientLog', () => ({ clientLog: vi.fn() }));
import { clientLog } from '../../../utils/clientLog';

const openingLogs = () => vi.mocked(clientLog).mock.calls.filter(([e]) => e === 'recap_opening');

const P = (gid: string, mid: string, name: string) => `日向坂46/messages/${gid} ${name}/${mid} ${name}`;

/** Four members: three with a recap (two titled), one tier none; the oshi is not first in the list. */
const multi = (over: Partial<RecapOverview> = {}): RecapOverview => ({
    ...overviewFixture(),
    members: [
        { member_path: P('40', '64', '海辺 しずく'), member_id: '64', name: '海辺 しずく', tier: 'standard', oshi: false, title_key: 'recap.titles.morning' },
        { member_path: P('34', '58', '空野 ひかり'), member_id: '58', name: '空野 ひかり', tier: 'full', oshi: true, title_key: 'recap.titles.first' },
        { member_path: P('50', '70', '月丘 みのり'), member_id: '70', name: '月丘 みのり', tier: 'none', oshi: false, title_key: null },
        { member_path: P('60', '80', '雲井 つばさ'), member_id: '80', name: '雲井 つばさ', tier: 'standard', oshi: false, title_key: null },
    ],
    opening: { star_order: ['58', '80', '64', '70'], first_message: { member_id: '64', ts: '2025-12-31T15:00:07Z' }, oyasumi_total: 812 },
    ...over,
});

beforeAll(async () => { await i18n.changeLanguage('ja'); });
beforeEach(() => {
    vi.mocked(clientLog).mockClear();
    window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }) as unknown as typeof window.matchMedia;
});
afterEach(() => { vi.useRealTimers(); });

describe('openingSlides', () => {
    it('plays the stars, then the role titles', () => {
        expect(openingSlides(multi()).map((s) => s.key)).toEqual(['o1_stars', 'o2_titles']);
    });

    it('leaves the titles slide out when no member has a title', () => {
        const o = multi();
        o.members = o.members.map((m) => ({ ...m, title_key: null }));
        expect(openingSlides(o).map((s) => s.key)).toEqual(['o1_stars']);
    });

    it('builds a player payload with no member id, so no breadcrumb names a member', () => {
        const p = openingPayload(multi());
        expect(p.member.id).toBe('');
        expect(p.year).toBe(2026);
        expect(p.version).toBe(8);
        expect(p.period).toBeNull();
        expect(p.slides).toEqual([]);
        expect(p.poster).toBeNull();
    });
});

describe('Opening', () => {
    it('draws every member as an equal-size star in star_order, with no numbers', () => {
        render(<Opening overview={multi()} serviceId="hinatazaka46" onDone={() => {}} />);
        expect(screen.getByTestId('recap-stage')).toHaveAttribute('data-slide', 'o1_stars');
        expect(screen.getAllByText('わたしの2026')).toHaveLength(2);
        // the story's one h1 names it (visually hidden); the slide's own title stays an h2
        expect(screen.getAllByRole('heading', { level: 1 }).map((h) => h.textContent)).toEqual(['わたしの2026']);
        const stars = screen.getAllByTestId('opening-star');
        expect(stars.map((s) => s.getAttribute('data-member'))).toEqual(['58', '80', '64', '70']);
        const sizes = new Set(stars.map((s) => s.querySelector('svg')?.getAttribute('class')));
        expect(sizes.size).toBe(1);
        // The year in the title is the only digit on the slide: no counts, no oyasumi total, no ranks.
        const text = screen.getByTestId('slide-o1_stars').textContent ?? '';
        expect(text.replace('2026', '')).not.toMatch(/\d/);
        expect(text).not.toContain('812');
        // Member names are her identity: marked Japanese.
        expect(screen.getByText('空野 ひかり')).toHaveAttribute('lang', 'ja');
        // The first message of the year is a label on her star, not a rank.
        expect(stars[2]).toHaveTextContent('一年の最初の一通');
        // Every star keeps that label's line, so the stars of a row stay on one line.
        expect(new Set(stars.map((s) => s.children.length))).toEqual(new Set([3]));
        expect(openingLogs()).toContainEqual(['recap_opening', { phase: 'show', count: 4 }]);
    });

    it('never cuts the first-message chip: one whole line centred on her star, free to pass its cell sideways', () => {
        render(<Opening overview={multi()} serviceId="hinatazaka46" onDone={() => {}} />);
        const star = screen.getAllByTestId('opening-star')[2];
        const chip = screen.getByText('一年の最初の一通');
        expect(star).toContainElement(chip);
        // One line, never an ellipsis, never held to the cell's width. jsdom cannot measure this. In
        // headless Chromium, rosters of 2 to 200 stars in all five locales measured the chip whole on
        // one line, covering no other caption and at least 108 stage px inside the stage at the edge
        // columns (DESIGN_SYSTEM.md, the multi-member opening).
        expect(chip).toHaveClass('recap-star-label', 'whitespace-nowrap', 'text-muted');
        expect(chip).not.toHaveClass('truncate');
        expect(chip).not.toHaveClass('max-w-full');
        // The cell clips its height as before but lets the chip pass its sides; the chip line of
        // every other star is empty, so it covers no neighbour's own label.
        expect(star).toHaveClass('items-center', 'overflow-y-clip', 'overflow-x-visible');
        expect(star).not.toHaveClass('overflow-hidden');
        // Her name still truncates inside the cell.
        expect(star.querySelector('[lang="ja"]')).toHaveClass('truncate');
    });

    it('fits every star of a 60-member roster on the stage, all the same size', () => {
        const big = multi();
        big.members = Array.from({ length: 60 }, (_, i) => ({
            member_path: P(String(100 + i), String(200 + i), `メンバー${i}`), member_id: String(200 + i),
            name: `とても長い名前のメンバー${i}`, tier: 'short' as const, oshi: i === 0, title_key: null,
        }));
        big.opening = { star_order: big.members.map((m) => m.member_id), first_message: null, oyasumi_total: null };
        render(<Opening overview={big} serviceId="hinatazaka46" onDone={() => {}} />);
        const stars = screen.getAllByTestId('opening-star');
        expect(stars).toHaveLength(60);
        // No first message in this roster: no star reserves the label line (only the star and its name).
        expect(stars[0].children).toHaveLength(2);
        const grid = screen.getByRole('list', { name: 'この一年の星々' });
        const cols = Number(grid.getAttribute('data-cols'));
        const rows = Number(grid.getAttribute('data-rows'));
        expect(cols * rows).toBeGreaterThanOrEqual(60);
        // The grid is a size container split into cols x rows cells; the star is sized in
        // container units from the row count, so every row fits the stage.
        // (`recap-star-grid` / `recap-star-size` are design-system utilities in tailwind.config.js.)
        expect(grid).toHaveClass('recap-star-grid');
        expect(grid.style.getPropertyValue('--star-rows')).toBe(String(rows));
        expect(grid.style.getPropertyValue('--star-size')).toContain(`${(STAR_SHARE * 100) / rows}cqh`);
        expect(grid.style.getPropertyValue('--star-size')).toContain(`${STAR_MAX_PX}px`);
        expect(grid.style.getPropertyValue('--star-label')).toContain(`${STAR_LABEL_MAX_PX}px`);
        expect({ cols, rows }).toEqual({ cols: 10, rows: 6 });
        for (const star of stars) {
            expect(star.querySelector('svg')).toHaveClass('recap-star-size');
        }
        // No arbitrary Tailwind values on the opening (DESIGN_SYSTEM.md): every class is a named utility.
        for (const el of [grid, ...Array.from(grid.querySelectorAll('*'))]) {
            expect(el.getAttribute('class') ?? '', el.tagName).not.toContain('[');
        }
        expect(new Set(stars.map((s) => s.querySelector('svg')?.getAttribute('class'))).size).toBe(1);
    });

    it('shows one role-title chip per titled member in star order, without ranks or numbers', () => {
        render(<Opening overview={multi()} serviceId="hinatazaka46" onDone={() => {}} />);
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(screen.getByTestId('recap-stage')).toHaveAttribute('data-slide', 'o2_titles');
        const rows = screen.getAllByTestId('opening-title');
        expect(rows.map((r) => r.textContent)).toEqual([
            '空野 ひかりいちばん長く、そばにいてくれた人',
            '海辺 しずくいちばん“おはよう”をくれた朝の光',
        ]);
        expect(screen.getByTestId('slide-o2_titles').textContent).not.toMatch(/\d/);
    });

    it('a short-tier member with a title gets no chip', () => {
        const overview = multi();
        overview.members[3] = { ...overview.members[3], tier: 'short', title_key: 'recap.titles.night' };
        render(<Opening overview={overview} serviceId="hinatazaka46" onDone={() => {}} />);
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(screen.getAllByTestId('opening-title')).toHaveLength(2);
        expect(screen.getByTestId('slide-o2_titles')).not.toHaveTextContent('雲井 つばさ');
    });

    it('lists up to four titles in one column and more in two', () => {
        const keys = ['morning', 'nickname', 'longest', 'voice', 'night', 'photos', 'first'].map((k) => `recap.titles.${k}` as RecapTitleKey);
        const roster = (titled: number): RecapOverview => {
            const members = Array.from({ length: 8 }, (_, i) => ({
                member_path: P(String(100 + i), String(200 + i), `メンバー${i}`), member_id: String(200 + i),
                name: `メンバー${i}`, tier: 'full' as const, oshi: false, title_key: i < titled ? keys[i] : null,
            }));
            return multi({ members, opening: { star_order: members.map((m) => m.member_id), first_message: null, oyasumi_total: null } });
        };
        const few = render(<Opening overview={roster(TITLE_ROWS_ONE_COLUMN)} serviceId="hinatazaka46" onDone={() => {}} />);
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(screen.getByTestId('opening-titles')).toHaveAttribute('data-columns', '1');
        few.unmount();
        render(<Opening overview={roster(7)} serviceId="hinatazaka46" onDone={() => {}} />);
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(screen.getAllByTestId('opening-title')).toHaveLength(7);
        expect(screen.getByTestId('opening-titles')).toHaveAttribute('data-columns', '2');
        expect(screen.getByTestId('opening-titles')).toHaveClass('grid-cols-2');
    });

    it('both slides sit on the warm stage ground in the stage\'s type: a 46 title and an 18 sub, both serif', () => {
        render(<Opening overview={multi()} serviceId="hinatazaka46" onDone={() => {}} />);
        for (const key of ['o1_stars', 'o2_titles']) {
            const slide = screen.getByTestId(`slide-${key}`);
            const frame = slide.querySelector('[data-testid="slide-frame"]')!;
            expect(frame).toHaveAttribute('data-variant', 'warm');
            expect(frame).toHaveAttribute('data-slide-key', key);
            const title = slide.querySelector('[data-voice="title"]')!;
            expect(title.tagName).toBe('H2');
            expect(title.className).toMatch(/\bfont-display\b/);
            expect(title.className).toMatch(/\btext-stage-46\b/);
            expect(title.hasAttribute('lang')).toBe(false);
            const narration = slide.querySelector('[data-voice="narration"]')!;
            expect(narration.className).toMatch(/\bfont-display\b/);
            expect(narration.className).toMatch(/\btext-stage-18\b/);
            expect(slide.querySelector('.text-heading, .text-small, .text-body')).toBeNull();
            if (key === 'o1_stars') fireEvent.keyDown(window, { key: 'ArrowRight' });
        }
    });

    it('ends after the last slide (→ past the end) and logs it', () => {
        const onDone = vi.fn();
        render(<Opening overview={multi()} serviceId="hinatazaka46" onDone={onDone} />);
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(onDone).toHaveBeenCalledWith('end');
        expect(openingLogs()).toContainEqual(['recap_opening', { phase: 'end', count: 2 }]);
    });

    it('← steps back and Esc closes to the list', () => {
        const onDone = vi.fn();
        render(<Opening overview={multi()} serviceId="hinatazaka46" onDone={onDone} />);
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        fireEvent.keyDown(window, { key: 'ArrowLeft' });
        expect(screen.getByTestId('recap-stage')).toHaveAttribute('data-slide', 'o1_stars');
        fireEvent.keyDown(window, { key: 'Escape' });
        expect(onDone).toHaveBeenCalledWith('close');
        expect(openingLogs()).toContainEqual(['recap_opening', { phase: 'close' }]);
    });

    it('✕ closes to the list too, and the opening is done only once', () => {
        const onDone = vi.fn();
        render(<Opening overview={multi()} serviceId="hinatazaka46" onDone={onDone} />);
        fireEvent.click(screen.getByRole('button', { name: '閉じる' }));
        // The entry has not swapped the opening out yet: a second way out changes nothing.
        fireEvent.keyDown(window, { key: 'Escape' });
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(onDone.mock.calls).toEqual([['close']]);
        expect(openingLogs().filter(([, f]) => (f as { phase: string }).phase !== 'show')).toEqual([['recap_opening', { phase: 'close' }]]);
    });

    it('auto-advances, holds while paused and holds its reveals', () => {
        vi.useFakeTimers();
        render(<Opening overview={multi()} serviceId="hinatazaka46" onDone={() => {}} />);
        fireEvent.keyDown(window, { key: ' ' });
        expect(screen.getByTestId('recap-stage')).toHaveAttribute('data-paused', 'true');
        const star = screen.getAllByTestId('opening-star')[0];
        expect(star.style.animationPlayState).toBe('paused');
        act(() => { vi.advanceTimersByTime(DEFAULT_SLIDE_MS * 2); });
        expect(screen.getByTestId('recap-stage')).toHaveAttribute('data-slide', 'o1_stars');
        fireEvent.keyDown(window, { key: ' ' });
        act(() => { vi.advanceTimersByTime(DEFAULT_SLIDE_MS); });
        expect(screen.getByTestId('recap-stage')).toHaveAttribute('data-slide', 'o2_titles');
    });

    it('draws still with reduced motion', () => {
        window.matchMedia = vi.fn().mockReturnValue({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }) as unknown as typeof window.matchMedia;
        render(<Opening overview={multi()} serviceId="hinatazaka46" onDone={() => {}} />);
        for (const star of screen.getAllByTestId('opening-star')) expect(star.className).not.toMatch(/animate-/);
    });

    it('plays every opening slide for the 8 s default, with a segment each', () => {
        for (const slide of openingSlides(multi())) expect(slideDurationMs(slide, OPENING_REGISTRY)).toBe(DEFAULT_SLIDE_MS);
        vi.useFakeTimers();
        render(<Opening overview={multi()} serviceId="hinatazaka46" onDone={() => {}} />);
        expect(screen.getAllByTestId('recap-progress-segment')).toHaveLength(2);
        act(() => { vi.advanceTimersByTime(50); });
        const current = screen.getAllByTestId('recap-progress-segment').find((el) => el.getAttribute('data-state') === 'current');
        expect((current?.firstElementChild as HTMLElement).style.transitionDuration).toBe(`${DEFAULT_SLIDE_MS}ms`);
    });

    it('registers exactly the two opening slides', () => {
        expect(Object.keys(OPENING_REGISTRY).sort()).toEqual(['o1_stars', 'o2_titles']);
    });
});

describe('starGrid', () => {
    it('always has a cell for every member, no empty row, and is wider than tall for the 16:10 stage', () => {
        for (let n = 1; n <= 200; n += 1) {
            const { cols, rows } = starGrid(n);
            expect(cols * rows, String(n)).toBeGreaterThanOrEqual(n);
            expect(cols * (rows - 1), String(n)).toBeLessThan(n); // no empty row
            expect(cols, String(n)).toBeGreaterThanOrEqual(rows);
        }
        expect(starGrid(2)).toEqual({ cols: 2, rows: 1 });
        expect(starGrid(4)).toEqual({ cols: 2, rows: 2 });
        expect(starGrid(9)).toEqual({ cols: 3, rows: 3 });
        expect(starGrid(18)).toEqual({ cols: 6, rows: 3 });
        expect(starGrid(60)).toEqual({ cols: 10, rows: 6 });
    });

    it('a star and its two caption lines fit inside one cell', () => {
        expect(STAR_SHARE + 2 * STAR_LABEL_SHARE * STAR_LINE_HEIGHT).toBeLessThanOrEqual(1);
    });
});

describe('opening star utilities (tailwind.config.js)', () => {
    it('size the grid, the star and the caption from the slide\'s container-unit variables', async () => {
        // @ts-expect-error -- the Tailwind config is plain JS without type declarations
        const config = (await import('../../../../tailwind.config.js')).default as {
            plugins: ((api: { addUtilities: (u: Record<string, Record<string, string>>) => void }) => void)[];
        };
        const utilities: Record<string, Record<string, string>> = {};
        for (const plugin of config.plugins) plugin({ addUtilities: (u) => Object.assign(utilities, u) });
        expect(utilities['.recap-star-grid']).toEqual({
            containerType: 'size',
            gridTemplateColumns: 'repeat(var(--star-cols), minmax(0, 1fr))',
            gridTemplateRows: 'repeat(var(--star-rows), minmax(0, 1fr))',
            maxHeight: 'calc(var(--star-rows) * 9rem)',
            maxWidth: 'calc(var(--star-cols) * 10rem)',
        });
        expect(utilities['.recap-star-size']).toEqual({ width: 'var(--star-size)', height: 'var(--star-size)' });
        expect(utilities['.recap-star-label']).toEqual({ fontSize: 'var(--star-label)', lineHeight: String(STAR_LINE_HEIGHT) });
        expect(utilities['.size-em']).toEqual({ width: '1em', height: '1em' });
    });
});
