import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { StrictMode, type ComponentProps } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import i18n from '../../../i18n';
import { RecapPlayer, STILL_CLASS } from './RecapPlayer';
import { DEFAULT_SLIDE_MS, SLIDE_KEYS, SLIDE_REGISTRY, type SlideRegistry } from './slideRegistry';
import type { SlideProps } from './slides/common';
import type { LetterData, RecapPayload, RecapSlideKey } from './api';
import { recapCase } from './__fixtures__/v8';
import { fakeMediaSlide, fakeRegistry } from './__fixtures__/fakeSlides';

vi.mock('../../../utils/clientLog', () => ({ clientLog: vi.fn() }));
import { clientLog } from '../../../utils/clientLog';

/** Stand-in renderers for every slide key (`cover` is the gate): the player is tested apart from the real slides. */
const FAKE = fakeRegistry(SLIDE_KEYS);

/** A real v8 recap (the contract fixture) cut to the slides `keys`, in that order. */
function recapOf(keys: readonly RecapSlideKey[]): RecapPayload {
    const r = recapCase('full_final');
    r.slides = keys.map((k) => {
        const s = r.slides.find((x) => x.key === k);
        if (!s) throw new Error(`full_final has no ${k}`);
        return s;
    });
    return r;
}
/** Four slides: the cover gate, then first_words, her_day, year_map. */
const recap = () => recapOf(['cover', 'first_words', 'her_day', 'year_map']);
/** Three timed slides and no gate: the first slide's ← restarts it (as in the opening). */
const noGate = () => recapOf(['first_words', 'her_day', 'year_map']);

/** A registry whose voice slide holds for media on demand ("hold") and reports its end ("ended"). */
const mediaVoice = (): SlideRegistry => ({ ...FAKE, voice: { component: fakeMediaSlide('voice') } });

const playLogs = () => vi.mocked(clientLog).mock.calls.filter(([e]) => e === 'recap_play');

function setReducedMotion(reduce: boolean) {
    Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: vi.fn((query: string) => ({
            matches: reduce && query.includes('prefers-reduced-motion'),
            media: query,
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
            addListener: vi.fn(),
            removeListener: vi.fn(),
            onchange: null,
            dispatchEvent: vi.fn(),
        })),
    });
}

const current = () => screen.getByTestId('recap-stage').getAttribute('data-slide');
const right = () => fireEvent.keyDown(window, { key: 'ArrowRight' });
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
/** The fill of the current progress segment. */
const fill = () => {
    const seg = screen.getAllByTestId('recap-progress-segment').find((el) => el.getAttribute('data-state') === 'current');
    return (seg?.firstElementChild as HTMLElement).style;
};

beforeAll(async () => { await i18n.changeLanguage('ja'); });
beforeEach(() => { setReducedMotion(false); vi.mocked(clientLog).mockClear(); });
afterEach(() => { vi.useRealTimers(); });

const player = (over: Partial<ComponentProps<typeof RecapPlayer>> = {}) => (
    <RecapPlayer registry={FAKE} recap={recap()} nickname="ゆき" serviceId="hinatazaka46" onClose={() => {}} {...over} />
);

describe('RecapPlayer: one h1', () => {
    it('names the story once, visually hidden, with the cover\'s title for her', () => {
        render(player());
        const h1 = screen.getAllByRole('heading', { level: 1 });
        expect(h1).toHaveLength(1);
        expect(h1[0]).toHaveClass('sr-only');
        expect(h1[0]).toHaveTextContent(recap().member.name);
        expect(h1[0].querySelector('[lang="ja"]')).toHaveTextContent(recap().member.name);
    });

    it('takes the heading it is given (the opening\'s)', () => {
        render(player({ heading: 'わたしの2026' }));
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/^わたしの2026$/);
    });
});

describe('RecapPlayer: the cover gate', () => {
    it('opens on the cover with no progress bar, no step zones and no pause', () => {
        render(player());
        expect(current()).toBe('cover');
        expect(screen.getByTestId('slide-cover')).toBeInTheDocument();
        expect(screen.queryByRole('progressbar')).toBeNull();
        expect(screen.queryAllByTestId('recap-progress-segment')).toHaveLength(0);
        expect(screen.queryByRole('button', { name: '次へ' })).toBeNull();
        expect(screen.queryByRole('button', { name: '前へ' })).toBeNull();
        expect(screen.queryByRole('button', { name: '一時停止' })).toBeNull();
        expect(screen.getByRole('button', { name: '閉じる' })).toBeInTheDocument();
    });

    it('never moves on by itself', () => {
        vi.useFakeTimers();
        render(player());
        tick(10 * 60 * 1000);
        expect(current()).toBe('cover');
    });

    it('starts with the slide\'s own ▶ and logs the start', () => {
        render(player());
        fireEvent.click(screen.getByRole('button', { name: 'start' }));
        expect(current()).toBe('first_words');
        expect(playLogs()).toContainEqual(['recap_play', expect.objectContaining({ phase: 'step', index: 1, key: 'first_words', reason: 'start' })]);
    });

    it('starts with Space or →, and never pauses there', () => {
        render(player());
        fireEvent.keyDown(window, { key: ' ' });
        expect(current()).toBe('first_words');
        expect(screen.getByTestId('recap-stage')).toHaveAttribute('data-paused', 'false');
        fireEvent.keyDown(window, { key: 'ArrowLeft' });
        expect(current()).toBe('cover');
        right();
        expect(current()).toBe('first_words');
    });

    it('← does nothing on the cover, but the key is still the player\'s', () => {
        vi.useFakeTimers();
        render(player());
        expect(fireEvent.keyDown(window, { key: 'ArrowLeft' })).toBe(false);
        expect(current()).toBe('cover');
        expect(playLogs().filter(([, f]) => f?.phase === 'step')).toHaveLength(0);
        tick(60_000);
        expect(current()).toBe('cover');
    });

    it('stepping back onto the cover hides the bar and Pause again and clears pause', () => {
        render(player());
        right();
        fireEvent.keyDown(window, { key: ' ' });
        expect(screen.getByTestId('recap-stage')).toHaveAttribute('data-paused', 'true');
        fireEvent.keyDown(window, { key: 'ArrowLeft' });
        expect(current()).toBe('cover');
        expect(screen.getByTestId('recap-stage')).toHaveAttribute('data-paused', 'false');
        expect(screen.getByTestId('fake-cover')).toHaveAttribute('data-paused', 'false');
        expect(screen.queryByRole('progressbar')).toBeNull();
        expect(screen.queryByRole('button', { name: '一時停止' })).toBeNull();
        expect(screen.queryByRole('button', { name: '再生' })).toBeNull();
        expect(playLogs()).toContainEqual(['recap_play', expect.objectContaining({ phase: 'resume', index: 0, reason: 'gate' })]);
    });

    it('hands the gate the show\'s time from the registry (the sum of the slides it plays), and no timed slide', () => {
        const handed: SlideProps<unknown>[] = [];
        const Keeper = (props: SlideProps<unknown>) => { handed.push(props); return null; };
        const registry: SlideRegistry = {
            ...FAKE, cover: { component: Keeper, gate: true }, her_day: { component: Keeper, durationMs: 14000 },
        };
        // year_map has no renderer here: it will not play, so it counts nothing.
        delete registry.year_map;
        render(player({ registry }));
        expect(handed[handed.length - 1].showMs).toBe(DEFAULT_SLIDE_MS + 14000);
        right();
        right();
        expect(current()).toBe('her_day');
        expect(handed[handed.length - 1].showMs).toBeUndefined();
    });

    it('hands the cover only onStart, and a timed slide never onStart', () => {
        render(player());
        expect(screen.getByTestId('fake-cover')).toHaveAttribute('data-callbacks', 'start');
        right();
        expect(screen.getByTestId('fake-first_words')).toHaveAttribute('data-callbacks', 'hold end');
    });

    it('hands onPoster to the gate only, and only when given', () => {
        const onPoster = vi.fn();
        render(player({ onPoster }));
        expect(screen.getByTestId('fake-cover')).toHaveAttribute('data-callbacks', 'start poster');
        fireEvent.click(screen.getByRole('button', { name: 'poster' }));
        expect(onPoster).toHaveBeenCalledTimes(1);
        right();
        expect(screen.getByTestId('fake-first_words')).toHaveAttribute('data-callbacks', 'hold end');
    });

    it('Esc closes from the cover', () => {
        const onClose = vi.fn();
        render(player({ onClose }));
        fireEvent.keyDown(window, { key: 'Escape' });
        expect(onClose).toHaveBeenCalledTimes(1);
    });
});

describe('RecapPlayer: progress', () => {
    it('draws one segment per slide after the gate, off the scaled layer', () => {
        render(player());
        right();
        const bar = screen.getByRole('progressbar');
        expect(screen.getAllByTestId('recap-progress-segment')).toHaveLength(3);
        expect(bar).toHaveAttribute('aria-valuemin', '1');
        expect(bar).toHaveAttribute('aria-valuemax', '3');
        expect(bar).toHaveAttribute('aria-valuenow', '1');
        expect(bar).toHaveAccessibleName(i18n.t('recap.player.progress', { current: 1, total: 3 }));
        right();
        expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '2');
        // App chrome like Pause and Close: in the stage box, not on the layer, so it never thins
        // below 2 px; it reads the scale to keep the grid's place and proportions.
        const layer = screen.getByTestId('recap-layer');
        const stage = screen.getByTestId('recap-stage');
        expect(stage).toContainElement(screen.getByRole('progressbar'));
        expect(layer).not.toContainElement(screen.getByRole('progressbar'));
        expect(layer).not.toContainElement(screen.getByRole('button', { name: '一時停止' }));
        expect(layer).not.toContainElement(screen.getByRole('button', { name: '閉じる' }));
        expect(within(layer).queryByRole('button', { name: '次へ' })).toBeNull();
        const placed = screen.getByRole('progressbar');
        expect(placed).toHaveClass(
            'top-[calc(22px*var(--recap-scale))]',
            'left-[calc(40px*var(--recap-scale))]',
            'right-[calc(40px*var(--recap-scale))]',
            'pointer-events-none',
            'z-30',
        );
        expect(placed.style.columnGap).toBe('max(3px, calc(6px * var(--recap-scale)))');
        for (const seg of screen.getAllByTestId('recap-progress-segment')) {
            expect(seg).toHaveClass('h-[max(2px,calc(3px*var(--recap-scale)))]');
        }
    });

    it('colours the track and the fill by state and tone', () => {
        const registry = fakeRegistry(SLIDE_KEYS, { her_day: { dark: true } });
        render(player({ registry }));
        right();
        right();
        const tones = (tone: 'light' | 'dark') => {
            const segs = screen.getAllByTestId('recap-progress-segment');
            const [done, cur, todo] = segs;
            expect(screen.getByRole('progressbar')).toHaveAttribute('data-tone', tone);
            return { done, cur, todo };
        };
        // her_day is dark: white at .28 / .75 / full.
        const s = tones('dark');
        // Each segment of a dark slide has a thin navy edge, so a white one reads on a white photo.
        for (const seg of [s.done, s.cur, s.todo]) expect(seg).toHaveClass('bg-recap-on-dark-soft', 'shadow-recap-segment-edge');
        expect(s.done.firstElementChild).toHaveClass('bg-recap-on-dark-strong');
        expect(s.cur.firstElementChild).toHaveClass('bg-recap-on-dark');
        fireEvent.keyDown(window, { key: 'ArrowLeft' });
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        right();
        // year_map is light: the ink at .14 / .5 and the group colour for the current one.
        tones('light');
        const [done1, done2, cur] = screen.getAllByTestId('recap-progress-segment');
        for (const seg of [done1, done2, cur]) expect(seg).toHaveClass('bg-recap-ink-faint');
        // On paper the ink needs no edge.
        for (const seg of [done1, done2, cur]) expect(seg).not.toHaveClass('shadow-recap-segment-edge');
        expect(done1.firstElementChild).toHaveClass('bg-recap-ink-mid');
        expect(done2.firstElementChild).toHaveClass('bg-recap-ink-mid');
        expect(cur.firstElementChild).toHaveClass('bg-recap-heat-3');
        expect(screen.getByTestId('recap-stage').innerHTML).not.toMatch(/bg-(scrim|skeleton-veil|sheet)\b/);
    });

    it('a recap with no gate draws a segment for every slide', () => {
        render(player({ recap: noGate() }));
        expect(screen.getAllByTestId('recap-progress-segment')).toHaveLength(3);
    });

    it('backs the pause and close with the badge pill on a dark slide only (the photo may be white there)', () => {
        const registry = fakeRegistry(SLIDE_KEYS, { year_map: { dark: true } });
        render(player({ registry, recap: recapOf(['cover', 'first_words', 'year_map', 'you']) }));
        right();
        // first_words is paper: the ghost buttons need no backing.
        const controls = () => screen.getByTestId('recap-controls');
        expect(controls()).not.toHaveClass('bg-recap-badge');
        expect(controls()).not.toHaveClass('rounded-pill');
        right();
        // year_map is dark here: one pill behind both buttons, the buttons' own fill untouched.
        expect(current()).toBe('year_map');
        expect(controls()).toHaveClass('rounded-pill', 'bg-recap-badge');
        for (const b of within(controls()).getAllByRole('button')) expect(b).not.toHaveClass('bg-recap-badge');
        right();
        expect(controls()).not.toHaveClass('bg-recap-badge');
    });

    it('takes the light-on-dark look only over the dark span of a paper slide (her_day\'s night side)', () => {
        const registry = fakeRegistry(SLIDE_KEYS, { her_day: { darkSpan: [0.66, 1] } });
        render(player({ registry, recap: recapCase('full_final') }));
        right();
        right();
        expect(current()).toBe('her_day');
        const segs = screen.getAllByTestId('recap-progress-segment');
        expect(segs).toHaveLength(11);
        // A segment's centre: (40 + (k + .5) × 1200 / 11) / 1280; the eighth (.67) is the first past .66.
        for (const seg of segs.slice(0, 7)) {
            expect(seg).toHaveClass('bg-recap-ink-faint');
            expect(seg).not.toHaveClass('shadow-recap-segment-edge');
        }
        for (const seg of segs.slice(7)) expect(seg).toHaveClass('bg-recap-on-dark-soft', 'shadow-recap-segment-edge');
        const controls = screen.getByTestId('recap-controls');
        expect(controls).toHaveClass('rounded-pill', 'bg-recap-badge');
        for (const b of within(controls).getAllByRole('button')) expect(b.className).toMatch(/viewer-control/);
        expect(screen.getByRole('progressbar')).toHaveAttribute('data-tone', 'mixed');
        // The stage's own flag is the slide's: her_day stays a paper slide.
        expect(screen.getByTestId('recap-stage')).toHaveAttribute('data-dark', 'false');
        right();
        expect(screen.getByRole('progressbar')).toHaveAttribute('data-tone', 'light');
        expect(screen.getByTestId('recap-controls')).not.toHaveClass('bg-recap-badge');
    });

    it('follows the slide\'s dark flag (a value or a function of the data)', () => {
        const registry = fakeRegistry(SLIDE_KEYS, { her_day: { dark: true }, year_map: { dark: (d) => d !== null } });
        render(player({ registry }));
        right();
        expect(screen.getByRole('progressbar')).toHaveAttribute('data-tone', 'light');
        expect(screen.getByTestId('recap-stage')).toHaveAttribute('data-dark', 'false');
        right();
        expect(screen.getByRole('progressbar')).toHaveAttribute('data-tone', 'dark');
        expect(screen.getByTestId('recap-stage')).toHaveAttribute('data-dark', 'true');
        right();
        expect(screen.getByRole('progressbar')).toHaveAttribute('data-tone', 'dark');
    });

    it('marks the progress bar and its segments for the High Contrast rules', () => {
        render(player({ recap: noGate() }));
        const bar = screen.getByRole('progressbar');
        expect(bar).toHaveAttribute('data-recap-progress');
        const segments = screen.getAllByTestId('recap-progress-segment');
        expect(segments.map((s) => s.getAttribute('data-state'))).toEqual(['current', 'todo', 'todo']);
        for (const s of segments) expect(s.parentElement).toBe(bar);
        // The fill is the current segment's only child (the rules colour `> [data-state] > *`).
        expect(segments[0].childElementCount).toBe(1);
    });
});

describe('RecapPlayer: timing', () => {
    it(`auto-advances after the default ${DEFAULT_SLIDE_MS} ms`, () => {
        vi.useFakeTimers();
        render(player());
        right();
        expect(DEFAULT_SLIDE_MS).toBe(8000);
        tick(7900);
        expect(current()).toBe('first_words');
        tick(200);
        expect(current()).toBe('her_day');
    });

    it('gives each slide its own duration, and the bar fills over it', () => {
        vi.useFakeTimers();
        const registry = fakeRegistry(SLIDE_KEYS, { first_words: { durationMs: 3000 }, her_day: { durationMs: () => 14_000 } });
        render(player({ registry }));
        right();
        tick(50);
        expect(fill().transitionDuration).toBe('3000ms');
        tick(2900);
        expect(current()).toBe('first_words');
        tick(100);
        expect(current()).toBe('her_day');
        tick(50);
        expect(fill().transitionDuration).toBe('14000ms');
        tick(13_850);
        expect(current()).toBe('her_day');
        tick(200);
        expect(current()).toBe('year_map');
    });

    it('Space pauses and resumes with the remaining time of the slide', () => {
        vi.useFakeTimers();
        const registry = fakeRegistry(SLIDE_KEYS, { first_words: { durationMs: 14_000 } });
        render(player({ registry }));
        right();
        tick(3000);
        fireEvent.keyDown(window, { key: ' ' });
        expect(screen.getByTestId('recap-stage')).toHaveAttribute('data-paused', 'true');
        tick(60_000);
        expect(current()).toBe('first_words');
        // The bar holds at what was shown of this slide's own duration.
        expect(fill().width).toBe(`${(3000 / 14_000) * 100}%`);
        fireEvent.keyDown(window, { key: ' ' });
        tick(10_900);
        expect(current()).toBe('first_words');
        tick(200);
        expect(current()).toBe('her_day');
    });

    it('stops on the last slide', () => {
        vi.useFakeTimers();
        const onEnd = vi.fn();
        render(player({ onEnd }));
        right();
        for (let i = 0; i < 10; i += 1) tick(DEFAULT_SLIDE_MS);
        expect(current()).toBe('year_map');
        expect(onEnd).toHaveBeenCalledTimes(1);
    });

    it('← on the first slide restarts the countdown while playing', () => {
        vi.useFakeTimers();
        render(player({ recap: noGate() }));
        tick(5000);
        act(() => { fireEvent.keyDown(window, { key: 'ArrowLeft' }); });
        tick(7900);
        expect(current()).toBe('first_words');
        tick(200);
        expect(current()).toBe('her_day');
    });

    it('← on the first slide restarts the progress bar while playing', () => {
        vi.useFakeTimers();
        render(player({ recap: noGate() }));
        tick(5000);
        expect(fill().width).toBe('100%');
        act(() => { fireEvent.keyDown(window, { key: 'ArrowLeft' }); });
        expect(fill().width).toBe('0%');
        tick(50);
        expect(fill().width).toBe('100%');
        expect(fill().transitionDuration).toBe(`${DEFAULT_SLIDE_MS}ms`);
    });

    it('← on the first slide restarts the countdown and the bar while paused', () => {
        vi.useFakeTimers();
        render(player({ recap: noGate() }));
        tick(3000);
        act(() => { fireEvent.keyDown(window, { key: ' ' }); });
        expect(fill().width).not.toBe('0%');
        act(() => { fireEvent.keyDown(window, { key: 'ArrowLeft' }); });
        expect(fill().width).toBe('0%');
        act(() => { fireEvent.keyDown(window, { key: ' ' }); });
        tick(7900);
        expect(current()).toBe('first_words');
        tick(200);
        expect(current()).toBe('her_day');
    });

    it('a manual step gives the new slide its full time', () => {
        vi.useFakeTimers();
        render(player());
        act(() => { right(); });
        act(() => { right(); });
        tick(5000);
        act(() => { fireEvent.keyDown(window, { key: 'ArrowLeft' }); });
        act(() => { right(); });
        tick(7900);
        expect(current()).toBe('her_day');
        tick(200);
        expect(current()).toBe('year_map');
    });
});

describe('RecapPlayer: stepping', () => {
    it('steps with → and ←', () => {
        render(player());
        right();
        expect(current()).toBe('first_words');
        right();
        expect(current()).toBe('her_day');
        fireEvent.keyDown(window, { key: 'ArrowLeft' });
        expect(current()).toBe('first_words');
    });

    it('steps with clicks on the right and left of the stage', () => {
        render(player());
        right();
        fireEvent.click(screen.getByRole('button', { name: '次へ' }));
        expect(current()).toBe('her_day');
        fireEvent.click(screen.getByRole('button', { name: '前へ' }));
        expect(current()).toBe('first_words');
    });

    it('a step while paused shows the target slide fully revealed and tells it so (`still`)', () => {
        render(player());
        right();
        // Paused mid-animation: the slide holds where it is (no still frame).
        fireEvent.keyDown(window, { key: ' ' });
        expect(screen.getByTestId('slide-first_words')).not.toHaveAttribute('data-still');
        expect(screen.getByTestId('fake-first_words')).toHaveAttribute('data-still', 'false');
        right();
        const stepped = screen.getByTestId('slide-her_day');
        expect(stepped).toHaveAttribute('data-still', 'true');
        expect(stepped).toHaveClass(STILL_CLASS);
        expect(stepped).not.toHaveClass('animate-reveal');
        expect(screen.getByTestId('fake-her_day')).toHaveAttribute('data-still', 'true');
        fireEvent.click(screen.getByRole('button', { name: '前へ' }));
        expect(screen.getByTestId('slide-first_words')).toHaveAttribute('data-still', 'true');
        // Resumed, the next step animates normally again.
        fireEvent.keyDown(window, { key: ' ' });
        expect(screen.getByTestId('slide-first_words')).toHaveAttribute('data-still', 'true');
        right();
        expect(screen.getByTestId('slide-her_day')).not.toHaveAttribute('data-still');
        expect(screen.getByTestId('slide-her_day')).toHaveClass('animate-reveal');
        expect(screen.getByTestId('fake-her_day')).toHaveAttribute('data-still', 'false');
    });

    it('centres the stage in the pane (D2)', () => {
        render(player());
        expect(screen.getByTestId('recap-root')).toHaveClass('w-full', 'flex-1', 'justify-center');
        // D2 (round 2): the Atmosphere's own wrapper must fill the pane too, or the root
        // centres within a 695 px sliver of a 2077 px pane.
        expect(screen.getByTestId('recap-root').parentElement).toHaveClass('w-full', 'min-w-0');
    });

    it('Esc closes', () => {
        const onClose = vi.fn();
        render(player({ onClose }));
        right();
        fireEvent.keyDown(window, { key: 'Escape' });
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('ignores held (repeating) keys', () => {
        render(player());
        fireEvent.keyDown(window, { key: 'ArrowRight', repeat: true });
        expect(current()).toBe('cover');
        right();
        right();
        fireEvent.keyDown(window, { key: 'ArrowLeft', repeat: true });
        expect(current()).toBe('her_day');
        fireEvent.keyDown(window, { key: ' ', repeat: true });
        expect(screen.getByTestId('recap-stage')).toHaveAttribute('data-paused', 'false');
    });

    it('Space on a focused button is left to the button and does not also toggle pause', () => {
        render(player());
        right();
        const next = screen.getByRole('button', { name: '次へ' });
        next.focus();
        expect(fireEvent.keyDown(next, { key: ' ' })).toBe(true);
        expect(screen.getByTestId('recap-stage')).toHaveAttribute('data-paused', 'false');
        const pause = screen.getByRole('button', { name: '一時停止' });
        pause.focus();
        expect(fireEvent.keyDown(pause, { key: ' ' })).toBe(true);
        expect(screen.getByTestId('recap-stage')).toHaveAttribute('data-paused', 'false');
    });

    it('a click on a step zone does not take focus, so Space then pauses instead of stepping again', () => {
        render(player());
        right();
        const at = current();
        const next = screen.getByRole('button', { name: '次へ' });
        const prev = screen.getByRole('button', { name: '前へ' });
        // The mouse-down's default (moving focus to the zone) is prevented; Tab can still focus it.
        expect(fireEvent.mouseDown(next)).toBe(false);
        expect(fireEvent.mouseDown(prev)).toBe(false);
        fireEvent.click(next);
        const stepped = current();
        expect(stepped).not.toBe(at);
        fireEvent.keyDown(document.activeElement ?? window, { key: ' ' });
        expect(screen.getByTestId('recap-stage')).toHaveAttribute('data-paused', 'true');
        expect(current()).toBe(stepped);
    });

    it('a click on one step zone after Tab focused the other drops that focus, so Space pauses', () => {
        render(player());
        right();
        const next = screen.getByRole('button', { name: '次へ' });
        const prev = screen.getByRole('button', { name: '前へ' });
        prev.focus();
        expect(document.activeElement).toBe(prev);
        fireEvent.mouseDown(next);
        expect(document.activeElement).not.toBe(prev);
        fireEvent.click(next);
        const stepped = current();
        fireEvent.keyDown(document.activeElement ?? window, { key: ' ' });
        expect(screen.getByTestId('recap-stage')).toHaveAttribute('data-paused', 'true');
        expect(current()).toBe(stepped);
    });

    it('a mouse-down on a step zone leaves focus elsewhere alone', () => {
        render(player());
        right();
        const pause = screen.getByRole('button', { name: '一時停止' });
        pause.focus();
        fireEvent.mouseDown(screen.getByRole('button', { name: '次へ' }));
        expect(document.activeElement).toBe(pause);
    });

    it('draws each step zone\'s focus ring above the slide layer, by its own zone only', () => {
        render(player());
        right();
        const layer = screen.getByTestId('recap-layer');
        expect(layer).toHaveClass('z-20');
        for (const [name, zone] of [['前へ', 'prev'], ['次へ', 'next']] as const) {
            const button = screen.getByRole('button', { name });
            expect(button).toHaveClass(`peer/${zone}`);
            const ring = screen.getByTestId(`recap-zone-ring-${zone}`);
            expect(ring).toHaveAttribute('aria-hidden', 'true');
            expect(ring).toHaveClass('pointer-events-none', 'z-30', `peer-focus-visible/${zone}:ring-2`, 'ring-inset', 'ring-accent');
            // The ring follows its zone in the DOM, so the peer selector (~) can reach it.
            expect(button.compareDocumentPosition(ring) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        }
    });

    it('a slide\'s scrolling letter keeps its scroll keys and wheel: no step, no pause; ← / → still step', () => {
        // The real letter slide with a letter too long for two columns: one scrolling column.
        const r = recapOf(['first_words', 'letter', 'her_day']);
        const letter = r.slides[1].data as Extract<LetterData, { mode: 'letter' }>;
        r.slides[1].data = { ...letter, text: 'あ'.repeat(1400), highlights: [] };
        render(player({ recap: r, registry: { ...FAKE, letter: SLIDE_REGISTRY.letter } }));
        right();
        expect(current()).toBe('letter');
        const scroller = screen.getByRole('region', { name: '手紙（スクロールできます）' });
        expect(scroller).toHaveAttribute('tabindex', '0');
        expect(scroller).toHaveClass('pointer-events-auto', 'overflow-y-auto');
        scroller.focus();
        for (const key of [' ', 'ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End']) {
            // Not claimed: the browser scrolls the focused region.
            expect(fireEvent.keyDown(scroller, { key }), key).toBe(true);
            expect(screen.getByTestId('recap-stage')).toHaveAttribute('data-paused', 'false');
            expect(current()).toBe('letter');
        }
        fireEvent.wheel(scroller, { deltaY: 120 });
        expect(current()).toBe('letter');
        // A click on the letter lands on it, not on the step zone under the layer.
        fireEvent.click(scroller);
        expect(current()).toBe('letter');
        fireEvent.keyDown(scroller, { key: 'ArrowRight' });
        expect(current()).toBe('her_day');
    });

    describe('a reader who scrolls the letter is not interrupted', () => {
        const longLetter = () => {
            const r = recapOf(['first_words', 'letter', 'her_day']);
            const letter = r.slides[1].data as Extract<LetterData, { mode: 'letter' }>;
            r.slides[1].data = { ...letter, text: 'あ'.repeat(1400), highlights: [] };
            return r;
        };
        const region = () => screen.getByRole('region', { name: '手紙（スクロールできます）' });

        it('nothing holds without a scroll: focus and hover alone leave the 14 s', () => {
            vi.useFakeTimers();
            render(player({ recap: longLetter(), registry: { ...FAKE, letter: SLIDE_REGISTRY.letter } }));
            right();
            act(() => { region().focus(); });
            fireEvent.mouseEnter(region());
            tick(14000);
            expect(current()).toBe('her_day');
            expect(playLogs()).not.toContainEqual(['recap_play', expect.objectContaining({ phase: 'media_hold' })]);
        });

        it('a scroll holds the slide past its 14 s until the reader steps on (→, ←, the step zones)', () => {
            vi.useFakeTimers();
            render(player({ recap: longLetter(), registry: { ...FAKE, letter: SLIDE_REGISTRY.letter } }));
            right();
            tick(5000);
            fireEvent.scroll(region());
            expect(playLogs()).toContainEqual(['recap_play', expect.objectContaining({ phase: 'media_hold', key: 'letter', reason: 'scroll' })]);
            tick(60000);
            expect(current()).toBe('letter');
            right();
            expect(current()).toBe('her_day');
            // Back to it: a new visit, which counts again until the next scroll.
            fireEvent.keyDown(window, { key: 'ArrowLeft' });
            expect(current()).toBe('letter');
            fireEvent.scroll(region());
            tick(60000);
            expect(current()).toBe('letter');
            fireEvent.click(screen.getByRole('button', { name: '前へ' }));
            expect(current()).toBe('first_words');
            right();
            fireEvent.scroll(region());
            fireEvent.click(screen.getByRole('button', { name: '次へ' }));
            expect(current()).toBe('her_day');
        });

        it('a visit begun by a paused step (`still`) holds on a scroll like any other once resumed', () => {
            vi.useFakeTimers();
            render(player({ recap: longLetter(), registry: { ...FAKE, letter: SLIDE_REGISTRY.letter } }));
            // Paused on the first slide, then a manual step: the letter is reached `still`.
            fireEvent.keyDown(window, { key: ' ' });
            right();
            expect(current()).toBe('letter');
            expect(screen.getByTestId('slide-letter')).toHaveAttribute('data-still', 'true');
            fireEvent.keyDown(window, { key: ' ' });
            expect(screen.getByTestId('recap-stage')).toHaveAttribute('data-paused', 'false');
            fireEvent.scroll(region());
            tick(60000);
            expect(current()).toBe('letter');
        });
    });

    it('Space on the cover\'s focused ▶ is left to the button (it starts once, natively)', () => {
        render(player());
        const start = screen.getByRole('button', { name: 'start' });
        start.focus();
        expect(fireEvent.keyDown(start, { key: ' ' })).toBe(true);
        expect(current()).toBe('cover');
    });

    it('logs pause and resume once each, even under StrictMode', () => {
        render(<StrictMode>{player()}</StrictMode>);
        right();
        // Two presses in one batch: the second update is computed while rendering, where
        // StrictMode runs updaters twice, so a log inside an updater would be doubled.
        act(() => {
            fireEvent.keyDown(window, { key: ' ' });
            fireEvent.keyDown(window, { key: ' ' });
        });
        expect(screen.getByTestId('recap-stage')).toHaveAttribute('data-paused', 'false');
        const phases = playLogs().map(([, f]) => (f as { phase: string }).phase);
        expect(phases.filter((p) => p === 'pause')).toHaveLength(1);
        expect(phases.filter((p) => p === 'resume')).toHaveLength(1);
    });

    it('Esc closes only the player: other app-level Esc handlers do not fire', () => {
        const onClose = vi.fn();
        const onDocument = vi.fn();
        const onWindow = vi.fn();
        document.addEventListener('keydown', onDocument);
        render(player({ onClose }));
        window.addEventListener('keydown', onWindow);
        try {
            fireEvent.keyDown(document.body, { key: 'Escape' });
            expect(onClose).toHaveBeenCalledTimes(1);
            expect(onDocument).not.toHaveBeenCalled();
            expect(onWindow).not.toHaveBeenCalled();
        } finally {
            document.removeEventListener('keydown', onDocument);
            window.removeEventListener('keydown', onWindow);
        }
    });

    it('leaves Arrow, Space and Esc to a focusable widget outside the player', () => {
        const onClose = vi.fn();
        const onWidgetKey = vi.fn();
        render(
            <>
                {player({ onClose })}
                <div role="slider" aria-valuenow={1} tabIndex={0} onKeyDown={(e) => onWidgetKey(e.key)}>widget</div>
            </>,
        );
        const widget = screen.getByRole('slider');
        widget.focus();
        for (const key of ['ArrowRight', 'ArrowLeft', ' ', 'Escape']) {
            expect(fireEvent.keyDown(widget, { key })).toBe(true);
        }
        expect(onWidgetKey.mock.calls.map(([k]) => k)).toEqual(['ArrowRight', 'ArrowLeft', ' ', 'Escape']);
        expect(current()).toBe('cover');
        expect(screen.getByTestId('recap-stage')).toHaveAttribute('data-paused', 'false');
        expect(onClose).not.toHaveBeenCalled();
    });

    it('still claims keys whose target is the document body or inside the player', () => {
        render(player());
        fireEvent.keyDown(document.body, { key: 'ArrowRight' });
        expect(current()).toBe('first_words');
        fireEvent.keyDown(screen.getByTestId('recap-stage'), { key: 'ArrowRight' });
        expect(current()).toBe('her_day');
    });

    it('leaves Esc to an open menu', () => {
        const onClose = vi.fn();
        render(
            <>
                {player({ onClose })}
                <div role="menu" tabIndex={-1} />
            </>,
        );
        fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
        expect(onClose).not.toHaveBeenCalled();
    });

    it('ignores keys while a dialog is open', () => {
        render(
            <>
                {player()}
                <div role="dialog" aria-modal="true" />
            </>,
        );
        right();
        expect(current()).toBe('cover');
    });

    it('takes focus when it opens, so its keys work after a click elsewhere in the app', () => {
        render(
            <>
                <button type="button">sidebar</button>
                {player()}
            </>,
        );
        const root = screen.getByTestId('recap-root');
        expect(document.activeElement).toBe(root);
        expect(root).toHaveAttribute('tabindex', '-1');
        fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
        expect(current()).toBe('first_words');
    });

    it('the slide layer lets clicks through to the step zones', () => {
        render(player());
        expect(screen.getByTestId('recap-layer').className).toMatch(/pointer-events-none/);
        expect(screen.getByTestId('slide-cover').className).toMatch(/pointer-events-none/);
    });
});

describe('RecapPlayer: media on demand', () => {
    it('a media slide runs on its timer until it asks to hold', () => {
        vi.useFakeTimers();
        render(player({ recap: recapOf(['voice', 'sentence']), registry: mediaVoice() }));
        tick(DEFAULT_SLIDE_MS + 100);
        expect(current()).toBe('sentence');
    });

    it('after a hold it waits for the media end, however long', () => {
        vi.useFakeTimers();
        render(player({ recap: recapOf(['voice', 'sentence']), registry: mediaVoice() }));
        tick(2000);
        fireEvent.click(screen.getByRole('button', { name: 'hold' }));
        // The fake names no reason: the default code is logged.
        expect(playLogs()).toContainEqual(['recap_play', expect.objectContaining({ phase: 'media_hold', index: 0, key: 'voice', reason: 'media' })]);
        tick(DEFAULT_SLIDE_MS * 5);
        expect(current()).toBe('voice');
        fireEvent.click(screen.getByRole('button', { name: 'ended' }));
        expect(current()).toBe('sentence');
        expect(playLogs()).toContainEqual(['recap_play', expect.objectContaining({ phase: 'step', index: 1, reason: 'media' })]);
    });

    it('a hold is per visit: back on the slide, its timer runs again', () => {
        vi.useFakeTimers();
        render(player({ recap: recapOf(['voice', 'sentence', 'stars']), registry: mediaVoice() }));
        fireEvent.click(screen.getByRole('button', { name: 'hold' }));
        right();
        fireEvent.keyDown(window, { key: 'ArrowLeft' });
        expect(current()).toBe('voice');
        tick(DEFAULT_SLIDE_MS + 100);
        expect(current()).toBe('sentence');
    });

    it('a media hold freezes the bar at the fraction shown', () => {
        vi.useFakeTimers();
        render(player({ recap: recapOf(['voice', 'sentence']), registry: mediaVoice() }));
        tick(2000);
        fireEvent.click(screen.getByRole('button', { name: 'hold' }));
        const at = fill().width;
        expect(at).toBe(`${(2000 / DEFAULT_SLIDE_MS) * 100}%`);
        expect(fill().transitionProperty).toBe('none');
        tick(DEFAULT_SLIDE_MS * 3);
        expect(fill().width).toBe(at);
    });

    it('a callback from a slide that was left changes nothing and logs nothing', () => {
        vi.useFakeTimers();
        const handed: SlideProps<unknown>[] = [];
        const Keeper = (props: SlideProps<unknown>) => { handed.push(props); return null; };
        const registry: SlideRegistry = { ...FAKE, voice: { component: Keeper }, cover: { component: Keeper, gate: true } };
        render(player({ recap: recapOf(['cover', 'voice', 'sentence', 'stars']), registry }));
        const cover = handed[handed.length - 1];
        right();
        const voice = handed[handed.length - 1];
        right();
        expect(current()).toBe('sentence');
        vi.mocked(clientLog).mockClear();
        act(() => {
            voice.onHoldForMedia?.();
            voice.onMediaEnd?.();
            cover.onStart?.();
        });
        expect(current()).toBe('sentence');
        expect(playLogs()).toEqual([]);
        // sentence still runs on its own timer: the stale hold did not stop it.
        tick(DEFAULT_SLIDE_MS + 100);
        expect(current()).toBe('stars');
        // Back on the voice slide, a fresh visit: the old callbacks are still dead, the new ones work.
        fireEvent.keyDown(window, { key: 'ArrowLeft' });
        fireEvent.keyDown(window, { key: 'ArrowLeft' });
        expect(current()).toBe('voice');
        act(() => { voice.onMediaEnd?.(); });
        expect(current()).toBe('voice');
        act(() => { handed[handed.length - 1].onMediaEnd?.(); });
        expect(current()).toBe('sentence');
    });

    it.each([
        ['scroll', 'scroll'], ['media', 'media'], [undefined, 'media'], ['bogus', 'media'],
    ] as const)('a hold names its reason in the log: %s → %s, and holds the same way', (given, logged) => {
        vi.useFakeTimers();
        const handed: SlideProps<unknown>[] = [];
        const Keeper = (props: SlideProps<unknown>) => { handed.push(props); return null; };
        render(player({ recap: recapOf(['voice', 'sentence']), registry: { ...FAKE, voice: { component: Keeper } } }));
        act(() => { handed[handed.length - 1].onHoldForMedia?.(given as never); });
        expect(playLogs().filter(([, f]) => (f as { phase: string }).phase === 'media_hold')).toEqual([
            ['recap_play', { phase: 'media_hold', index: 0, key: 'voice', reason: logged, member_id: expect.any(String) }],
        ]);
        tick(DEFAULT_SLIDE_MS * 3);
        expect(current()).toBe('voice');
    });

    it('a callback from an earlier visit does nothing after a StrictMode double mount', () => {
        vi.useFakeTimers();
        const handed: SlideProps<unknown>[] = [];
        const Keeper = (props: SlideProps<unknown>) => { handed.push(props); return null; };
        const registry: SlideRegistry = { ...FAKE, voice: { component: Keeper } };
        render(<StrictMode>{player({ recap: recapOf(['voice', 'sentence', 'stars']), registry })}</StrictMode>);
        // StrictMode renders twice and runs effects twice: every props object of this first visit is stale after a step.
        const firstVisit = [...handed];
        expect(firstVisit.length).toBeGreaterThanOrEqual(2);
        right();
        fireEvent.keyDown(window, { key: 'ArrowLeft' });
        expect(current()).toBe('voice');
        vi.mocked(clientLog).mockClear();
        act(() => {
            for (const props of firstVisit) {
                props.onHoldForMedia?.('media');
                props.onMediaEnd?.();
            }
        });
        expect(current()).toBe('voice');
        expect(playLogs()).toEqual([]);
        // This visit's own timer still runs: no stale hold stopped it.
        tick(DEFAULT_SLIDE_MS + 100);
        expect(current()).toBe('sentence');
    });

    it('passes its pause to the slide', () => {
        render(player());
        expect(screen.getByTestId('fake-cover')).toHaveAttribute('data-paused', 'false');
        right();
        fireEvent.keyDown(window, { key: ' ' });
        expect(screen.getByTestId('fake-first_words')).toHaveAttribute('data-paused', 'true');
    });

    it('media that ends while paused does not advance; the step waits for resume', () => {
        vi.useFakeTimers();
        render(player({ recap: recapOf(['voice', 'sentence']), registry: mediaVoice() }));
        fireEvent.click(screen.getByRole('button', { name: 'hold' }));
        fireEvent.keyDown(window, { key: ' ' });
        fireEvent.click(screen.getByRole('button', { name: 'ended' }));
        tick(DEFAULT_SLIDE_MS * 3);
        expect(current()).toBe('voice');
        expect(playLogs()).toContainEqual(['recap_play', expect.objectContaining({ phase: 'media_held', index: 0, key: 'voice' })]);
        fireEvent.keyDown(window, { key: ' ' });
        expect(current()).toBe('sentence');
        const mediaSteps = playLogs().filter(([, f]) => f?.phase === 'step' && f?.reason === 'media');
        expect(mediaSteps).toHaveLength(1);
        expect(mediaSteps[0]).toEqual(['recap_play', expect.objectContaining({ phase: 'step', index: 1, reason: 'media' })]);
    });

    it('a held media end is dropped by a manual step', () => {
        render(player({ recap: recapOf(['cover', 'voice', 'sentence', 'stars']), registry: mediaVoice() }));
        right();
        fireEvent.click(screen.getByRole('button', { name: 'hold' }));
        fireEvent.keyDown(window, { key: ' ' });
        fireEvent.click(screen.getByRole('button', { name: 'ended' }));
        fireEvent.keyDown(window, { key: 'ArrowLeft' });
        right();
        fireEvent.keyDown(window, { key: ' ' });
        expect(current()).toBe('voice');
    });
});

describe('RecapPlayer: slides and logs', () => {
    it('skips slides that have no renderer yet and logs it', () => {
        // A registry without the months slide stands in for an unbuilt one.
        const registry: SlideRegistry = { ...FAKE };
        delete registry.months;
        render(player({ recap: recapOf(['cover', 'months', 'you']), registry }));
        right();
        expect(screen.getAllByTestId('recap-progress-segment')).toHaveLength(1);
        expect(playLogs()).toContainEqual(['recap_play', expect.objectContaining({ phase: 'skip', key: 'months', reason: 'not_built' })]);
    });

    it('logs ids and codes only', () => {
        render(player());
        right();
        fireEvent.click(screen.getByRole('button', { name: '次へ' }));
        for (const [, fields] of playLogs()) {
            for (const v of Object.values(fields ?? {})) {
                if (typeof v === 'string') expect(v).toMatch(/^[a-z0-9_]{1,40}$/);
            }
        }
        expect(playLogs()).toContainEqual(['recap_play', expect.objectContaining({ phase: 'step', index: 1, key: 'first_words', reason: 'key' })]);
        expect(playLogs()).toContainEqual(['recap_play', expect.objectContaining({ phase: 'step', index: 2, key: 'her_day', reason: 'click' })]);
    });

    it('uses static transitions with prefers-reduced-motion', () => {
        setReducedMotion(true);
        render(player());
        const stage = screen.getByTestId('recap-stage');
        expect(stage).toHaveAttribute('data-reduced-motion', 'true');
        for (let i = 0; i < 4; i += 1) {
            expect(stage.innerHTML).not.toMatch(/\banimate-/);
            expect(screen.getByTestId(`fake-${current()}`)).toHaveAttribute('data-reduced-motion', 'true');
            right();
        }
    });

    it('animates without reduced motion', () => {
        render(player());
        const stage = screen.getByTestId('recap-stage');
        expect(stage).toHaveAttribute('data-reduced-motion', 'false');
        expect(stage.innerHTML).toMatch(/\banimate-reveal/);
    });

    it('hands every slide the resolved nickname and the service', () => {
        render(player({ nickname: 'ゆき🌙' }));
        for (const key of ['cover', 'first_words', 'her_day', 'year_map']) {
            expect(screen.getByTestId(`fake-${key}`)).toHaveTextContent('ゆき🌙');
            expect(screen.getByTestId(`fake-${key}`)).toHaveAttribute('data-service', 'hinatazaka46');
            right();
        }
    });

    it('plays nothing when no slide has a renderer', () => {
        const { container } = render(player({ registry: {} }));
        expect(container).toBeEmptyDOMElement();
        expect(playLogs()).toContainEqual(['recap_play', expect.objectContaining({ phase: 'open', count: 0 })]);
    });
});

describe('RecapPlayer: robustness', () => {
    /** A slide that throws while rendering; its message stands in for text that must never be logged. */
    const Broken = (): never => { throw new Error('a line of hers'); };
    const broken = (key: RecapSlideKey): SlideRegistry => ({ ...FAKE, [key]: { component: Broken } });

    it('skips a slide that throws, logs it by key and index, and plays on', () => {
        const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            render(player({ recap: noGate(), registry: broken('her_day') }));
            expect(current()).toBe('first_words');
            right();
            expect(current()).toBe('year_map');
            const logs = playLogs();
            expect(logs).toContainEqual(['recap_play', { phase: 'slide_error', index: 1, key: 'her_day', member_id: expect.any(String) }]);
            expect(logs).toContainEqual(['recap_play', { phase: 'step', index: 2, key: 'year_map', reason: 'error', member_id: expect.any(String) }]);
            expect(JSON.stringify(logs)).not.toContain('a line of hers');
        } finally {
            errors.mockRestore();
        }
    });

    it('ends the story when the last slide throws', () => {
        const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            const onEnd = vi.fn();
            render(player({ recap: noGate(), registry: broken('year_map'), onEnd }));
            right();
            right();
            expect(onEnd).toHaveBeenCalledTimes(1);
            expect(playLogs()).toContainEqual(['recap_play', expect.objectContaining({ phase: 'slide_error', index: 2, key: 'year_map' })]);
        } finally {
            errors.mockRestore();
        }
    });

    const left = () => fireEvent.keyDown(window, { key: 'ArrowLeft' });
    const brokenAll = (...keys: RecapSlideKey[]): SlideRegistry => ({ ...FAKE, ...Object.fromEntries(keys.map((k) => [k, { component: Broken }])) });
    const quiet = (run: () => void) => {
        const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            run();
        } finally {
            errors.mockRestore();
        }
    };
    const errorSteps = () => playLogs()
        .map(([, f]) => f as Record<string, unknown>)
        .filter((f) => f.phase === 'step' && f.reason === 'error')
        .map((f) => f.key);

    it('skips a broken slide reached with ← on back, so the slides before it can be reached', () => {
        quiet(() => {
            render(player({ recap: recapOf(['first_words', 'her_day', 'year_map', 'months']), registry: broken('her_day') }));
            right();
            expect(current()).toBe('year_map');
            left();
            expect(current()).toBe('first_words');
            expect(errorSteps()).toEqual(['year_map', 'first_words']);
        });
    });

    it('skips a broken first slide reached with ← forward, where the skip on the way in put it', () => {
        quiet(() => {
            render(player({ recap: noGate(), registry: broken('first_words') }));
            expect(current()).toBe('her_day');
            left();
            expect(current()).toBe('her_day');
            right();
            expect(current()).toBe('year_map');
            expect(errorSteps()).toEqual(['her_day', 'her_day']);
        });
    });

    it('skips two broken slides in a row the way the step went, either way', () => {
        quiet(() => {
            render(player({ recap: recapOf(['first_words', 'her_day', 'year_map', 'months']), registry: brokenAll('her_day', 'year_map') }));
            right();
            expect(current()).toBe('months');
            left();
            expect(current()).toBe('first_words');
            expect(errorSteps()).toEqual(['year_map', 'months', 'her_day', 'first_words']);
        });
    });

    it('two broken slides at the start, stepped into with ←: bounces off the start once and settles on the first good slide', () => {
        quiet(() => {
            render(player({ recap: recapOf(['first_words', 'her_day', 'year_map', 'months']), registry: brokenAll('first_words', 'her_day') }));
            // On the way in both are skipped forward.
            expect(current()).toBe('year_map');
            expect(errorSteps()).toEqual(['her_day', 'year_map']);
            // ← walks back over both, meets the start, turns forward once and stops on the first good slide.
            left();
            expect(current()).toBe('year_map');
            expect(errorSteps()).toEqual(['her_day', 'year_map', 'first_words', 'her_day', 'year_map']);
            // Every step stayed in range, and a second ← does the same bounded walk.
            const indexes = playLogs().map(([, f]) => (f as { index?: number }).index).filter((i): i is number => i !== undefined);
            indexes.forEach((i) => expect(i).toBeGreaterThanOrEqual(0));
            indexes.forEach((i) => expect(i).toBeLessThan(4));
            left();
            expect(current()).toBe('year_map');
            expect(errorSteps()).toHaveLength(8);
        });
    });

    it('announces from one live region that outlives the slides', () => {
        const { container } = render(player({ recap: noGate() }));
        const live = screen.getByTestId('recap-live');
        expect(live).toHaveAttribute('aria-live', 'polite');
        expect(live).toContainElement(screen.getByTestId('slide-first_words'));
        expect(screen.getByTestId('slide-first_words')).not.toHaveAttribute('aria-live');
        // Exactly one: no second region inside or beside it.
        expect(Array.from(container.querySelectorAll('[aria-live]'))).toEqual([live]);
        right();
        expect(screen.getByTestId('recap-live')).toBe(live);
        expect(live).toContainElement(screen.getByTestId('slide-her_day'));
        expect(Array.from(container.querySelectorAll('[aria-live]'))).toEqual([live]);
    });

    it('takes focus back when the control that held it leaves with its slide', () => {
        render(player());
        const start = screen.getByRole('button', { name: 'start' });
        start.focus();
        expect(document.activeElement).toBe(start);
        fireEvent.click(start);
        expect(current()).toBe('first_words');
        expect(document.activeElement).toBe(screen.getByTestId('recap-root'));
    });

    it('leaves focus where the fan put it', () => {
        render(player({ recap: noGate() }));
        const close = screen.getByRole('button', { name: '閉じる' });
        close.focus();
        right();
        expect(current()).toBe('her_day');
        expect(document.activeElement).toBe(close);
    });
});
