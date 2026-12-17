import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { StrictMode } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import i18n from '../../../i18n';
import { RecapPlayer, AUTO_ADVANCE_MS, STILL_CLASS } from './RecapPlayer';
import { SLIDE_KEYS, type SlideRegistry } from './slideRegistry';
import type { RecapPayload, RecapSlideKey } from './api';
import { recapCase } from './__fixtures__/v7';
import { fakeRegistry } from './__fixtures__/fakeSlides';

vi.mock('../../../utils/clientLog', () => ({ clientLog: vi.fn() }));
import { clientLog } from '../../../utils/clientLog';

/** Stand-in renderers for every slide key: the player is tested apart from the real slides. */
const FAKE = fakeRegistry(SLIDE_KEYS);

/** A real v7 recap (the contract fixture) cut to the slides `keys`, in that order. */
function recapOf(keys: readonly RecapSlideKey[]): RecapPayload {
    const r = recapCase('full_final');
    r.slides = keys.map((k) => {
        const s = r.slides.find((x) => x.key === k);
        if (!s) throw new Error(`full_final has no ${k}`);
        return s;
    });
    return r;
}
/** Four slides: cover, first_words, her_day, year_map. */
const recap = () => recapOf(['cover', 'first_words', 'her_day', 'year_map']);

/** A registry whose voice slide waits for media and offers an "ended" button to end it. */
const waitingVoice = (): SlideRegistry => ({
    ...FAKE,
    voice: {
        waitsForMedia: true,
        component: ({ onMediaEnd }) => <button type="button" onClick={onMediaEnd}>ended</button>,
    },
});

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
/** The fill of the current progress segment. */
const fill = () => {
    const seg = screen.getAllByTestId('recap-progress-segment').find((el) => el.getAttribute('data-state') === 'current');
    return (seg?.firstElementChild as HTMLElement).style;
};

beforeAll(async () => { await i18n.changeLanguage('ja'); });
beforeEach(() => { setReducedMotion(false); vi.mocked(clientLog).mockClear(); });
afterEach(() => { vi.useRealTimers(); });

describe('RecapPlayer', () => {
    it('renders slide 1 from the payload', () => {
        render(<RecapPlayer registry={FAKE} recap={recap()} nickname="ゆき" onClose={() => {}} />);
        expect(current()).toBe('cover');
        expect(screen.getByTestId('slide-cover')).toBeInTheDocument();
        expect(screen.getAllByTestId('recap-progress-segment')).toHaveLength(4);
    });

    it('steps with → and ←', () => {
        render(<RecapPlayer registry={FAKE} recap={recap()} nickname="ゆき" onClose={() => {}} />);
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(current()).toBe('first_words');
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(current()).toBe('her_day');
        fireEvent.keyDown(window, { key: 'ArrowLeft' });
        expect(current()).toBe('first_words');
    });

    it('steps with clicks on the right and left of the stage', () => {
        render(<RecapPlayer registry={FAKE} recap={recap()} nickname="ゆき" onClose={() => {}} />);
        fireEvent.click(screen.getByRole('button', { name: '次へ' }));
        expect(current()).toBe('first_words');
        fireEvent.click(screen.getByRole('button', { name: '前へ' }));
        expect(current()).toBe('cover');
    });

    it('auto-advances after 7 s', () => {
        vi.useFakeTimers();
        render(<RecapPlayer registry={FAKE} recap={recap()} nickname="ゆき" onClose={() => {}} />);
        expect(AUTO_ADVANCE_MS).toBe(7000);
        act(() => { vi.advanceTimersByTime(6900); });
        expect(current()).toBe('cover');
        act(() => { vi.advanceTimersByTime(200); });
        expect(current()).toBe('first_words');
    });

    it('Space pauses and resumes with the remaining time', () => {
        vi.useFakeTimers();
        render(<RecapPlayer registry={FAKE} recap={recap()} nickname="ゆき" onClose={() => {}} />);
        act(() => { vi.advanceTimersByTime(3000); });
        fireEvent.keyDown(window, { key: ' ' });
        expect(screen.getByTestId('recap-stage')).toHaveAttribute('data-paused', 'true');
        act(() => { vi.advanceTimersByTime(20000); });
        expect(current()).toBe('cover');
        fireEvent.keyDown(window, { key: ' ' });
        act(() => { vi.advanceTimersByTime(3900); });
        expect(current()).toBe('cover');
        act(() => { vi.advanceTimersByTime(200); });
        expect(current()).toBe('first_words');
    });

    it('a step while paused shows the target slide fully revealed, not frozen at frame 0 (D3)', () => {
        render(<RecapPlayer registry={FAKE} recap={recap()} nickname="ゆき" onClose={() => {}} />);
        // Paused mid-animation: the slide holds where it is (no still frame).
        fireEvent.keyDown(window, { key: ' ' });
        expect(screen.getByTestId('slide-cover')).not.toHaveAttribute('data-still');
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        const stepped = screen.getByTestId('slide-first_words');
        expect(stepped).toHaveAttribute('data-still', 'true');
        expect(stepped).toHaveClass(STILL_CLASS);
        expect(stepped).not.toHaveClass('animate-reveal');
        fireEvent.click(screen.getByRole('button', { name: '前へ' }));
        expect(screen.getByTestId('slide-cover')).toHaveAttribute('data-still', 'true');
        // Resumed, the next step animates normally again.
        fireEvent.keyDown(window, { key: ' ' });
        expect(screen.getByTestId('slide-cover')).toHaveAttribute('data-still', 'true');
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(screen.getByTestId('slide-first_words')).not.toHaveAttribute('data-still');
        expect(screen.getByTestId('slide-first_words')).toHaveClass('animate-reveal');
    });

    it('centres the stage in the pane (D2)', () => {
        render(<RecapPlayer registry={FAKE} recap={recap()} nickname="ゆき" onClose={() => {}} />);
        expect(screen.getByTestId('recap-root')).toHaveClass('w-full', 'flex-1', 'justify-center');
        // D2 (round 2): the Atmosphere's own wrapper must fill the pane too, or the root
        // centres within a 695 px sliver of a 2077 px pane.
        expect(screen.getByTestId('recap-root').parentElement).toHaveClass('w-full', 'min-w-0');
    });

    it('stops on the last slide', () => {
        vi.useFakeTimers();
        const onEnd = vi.fn();
        render(<RecapPlayer registry={FAKE} recap={recap()} nickname="ゆき" onClose={() => {}} onEnd={onEnd} />);
        for (let i = 0; i < 10; i += 1) act(() => { vi.advanceTimersByTime(AUTO_ADVANCE_MS); });
        expect(current()).toBe('year_map');
        expect(onEnd).toHaveBeenCalledTimes(1);
    });

    it('Esc closes', () => {
        const onClose = vi.fn();
        render(<RecapPlayer registry={FAKE} recap={recap()} nickname="ゆき" onClose={onClose} />);
        fireEvent.keyDown(window, { key: 'Escape' });
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('← on slide 1 restarts the countdown while playing', () => {
        vi.useFakeTimers();
        render(<RecapPlayer registry={FAKE} recap={recap()} nickname="ゆき" onClose={() => {}} />);
        act(() => { vi.advanceTimersByTime(5000); });
        act(() => { fireEvent.keyDown(window, { key: 'ArrowLeft' }); });
        act(() => { vi.advanceTimersByTime(6900); });
        expect(current()).toBe('cover');
        act(() => { vi.advanceTimersByTime(200); });
        expect(current()).toBe('first_words');
    });

    it('← on slide 1 restarts the progress bar while playing', () => {
        vi.useFakeTimers();
        render(<RecapPlayer registry={FAKE} recap={recap()} nickname="ゆき" onClose={() => {}} />);
        act(() => { vi.advanceTimersByTime(5000); });
        expect(fill().width).toBe('100%');
        act(() => { fireEvent.keyDown(window, { key: 'ArrowLeft' }); });
        expect(fill().width).toBe('0%');
        act(() => { vi.advanceTimersByTime(50); });
        expect(fill().width).toBe('100%');
        expect(fill().transitionDuration).toBe(`${AUTO_ADVANCE_MS}ms`);
    });

    it('← on slide 1 restarts the countdown and the bar while paused', () => {
        vi.useFakeTimers();
        render(<RecapPlayer registry={FAKE} recap={recap()} nickname="ゆき" onClose={() => {}} />);
        act(() => { vi.advanceTimersByTime(3000); });
        act(() => { fireEvent.keyDown(window, { key: ' ' }); });
        expect(fill().width).not.toBe('0%');
        act(() => { fireEvent.keyDown(window, { key: 'ArrowLeft' }); });
        expect(fill().width).toBe('0%');
        act(() => { fireEvent.keyDown(window, { key: ' ' }); });
        act(() => { vi.advanceTimersByTime(6900); });
        expect(current()).toBe('cover');
        act(() => { vi.advanceTimersByTime(200); });
        expect(current()).toBe('first_words');
    });

    it('a manual step gives the new slide its full time', () => {
        vi.useFakeTimers();
        render(<RecapPlayer registry={FAKE} recap={recap()} nickname="ゆき" onClose={() => {}} />);
        act(() => { fireEvent.keyDown(window, { key: 'ArrowRight' }); });
        act(() => { vi.advanceTimersByTime(5000); });
        act(() => { fireEvent.keyDown(window, { key: 'ArrowLeft' }); });
        act(() => { fireEvent.keyDown(window, { key: 'ArrowRight' }); });
        act(() => { vi.advanceTimersByTime(6900); });
        expect(current()).toBe('first_words');
        act(() => { vi.advanceTimersByTime(200); });
        expect(current()).toBe('her_day');
    });

    it('ignores held (repeating) keys', () => {
        render(<RecapPlayer registry={FAKE} recap={recap()} nickname="ゆき" onClose={() => {}} />);
        fireEvent.keyDown(window, { key: 'ArrowRight', repeat: true });
        expect(current()).toBe('cover');
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        fireEvent.keyDown(window, { key: 'ArrowLeft', repeat: true });
        expect(current()).toBe('first_words');
        fireEvent.keyDown(window, { key: ' ', repeat: true });
        expect(screen.getByTestId('recap-stage')).toHaveAttribute('data-paused', 'false');
    });

    it('Space on a focused button is left to the button and does not also toggle pause', () => {
        render(<RecapPlayer registry={FAKE} recap={recap()} nickname="ゆき" onClose={() => {}} />);
        const next = screen.getByRole('button', { name: '次へ' });
        next.focus();
        expect(fireEvent.keyDown(next, { key: ' ' })).toBe(true);
        expect(screen.getByTestId('recap-stage')).toHaveAttribute('data-paused', 'false');
        const pause = screen.getByRole('button', { name: '一時停止' });
        pause.focus();
        expect(fireEvent.keyDown(pause, { key: ' ' })).toBe(true);
        expect(screen.getByTestId('recap-stage')).toHaveAttribute('data-paused', 'false');
    });

    it('logs pause and resume once each, even under StrictMode', () => {
        render(<StrictMode><RecapPlayer registry={FAKE} recap={recap()} nickname="ゆき" onClose={() => {}} /></StrictMode>);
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
        render(<RecapPlayer registry={FAKE} recap={recap()} nickname="ゆき" onClose={onClose} />);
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
                <RecapPlayer registry={FAKE} recap={recap()} nickname="ゆき" onClose={onClose} />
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
        const onClose = vi.fn();
        render(<RecapPlayer registry={FAKE} recap={recap()} nickname="ゆき" onClose={onClose} />);
        fireEvent.keyDown(document.body, { key: 'ArrowRight' });
        expect(current()).toBe('first_words');
        fireEvent.keyDown(screen.getByTestId('recap-stage'), { key: 'ArrowRight' });
        expect(current()).toBe('her_day');
    });

    it('leaves Esc to an open menu', () => {
        const onClose = vi.fn();
        render(
            <>
                <RecapPlayer registry={FAKE} recap={recap()} nickname="ゆき" onClose={onClose} />
                <div role="menu" tabIndex={-1} />
            </>,
        );
        fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
        expect(onClose).not.toHaveBeenCalled();
    });

    it('a slide that waits for media does not auto-advance until its playback ends', () => {
        vi.useFakeTimers();
        render(<RecapPlayer recap={recapOf(['voice', 'sentence'])} nickname="ゆき" onClose={() => {}} registry={waitingVoice()} />);
        act(() => { vi.advanceTimersByTime(AUTO_ADVANCE_MS * 3); });
        expect(current()).toBe('voice');
        fireEvent.click(screen.getByRole('button', { name: 'ended' }));
        expect(current()).toBe('sentence');
    });

    it('passes its pause to the slide', () => {
        render(<RecapPlayer recap={recap()} nickname="ゆき" onClose={() => {}} registry={FAKE} />);
        expect(screen.getByTestId('fake-cover')).toHaveAttribute('data-paused', 'false');
        fireEvent.keyDown(window, { key: ' ' });
        expect(screen.getByTestId('fake-cover')).toHaveAttribute('data-paused', 'true');
    });

    it('media that ends while paused does not advance; the step waits for resume', () => {
        vi.useFakeTimers();
        render(<RecapPlayer recap={recapOf(['voice', 'sentence'])} nickname="ゆき" onClose={() => {}} registry={waitingVoice()} />);
        fireEvent.keyDown(window, { key: ' ' });
        fireEvent.click(screen.getByRole('button', { name: 'ended' }));
        act(() => { vi.advanceTimersByTime(AUTO_ADVANCE_MS * 3); });
        expect(current()).toBe('voice');
        expect(playLogs()).toContainEqual(['recap_play', expect.objectContaining({ phase: 'media_held', index: 0, key: 'voice' })]);
        fireEvent.keyDown(window, { key: ' ' });
        expect(current()).toBe('sentence');
        const mediaSteps = playLogs().filter(([, f]) => f?.phase === 'step' && f?.reason === 'media');
        expect(mediaSteps).toHaveLength(1);
        expect(mediaSteps[0]).toEqual(['recap_play', expect.objectContaining({ phase: 'step', index: 1, reason: 'media' })]);
    });

    it('a held media end is dropped by a manual step', () => {
        render(
            <RecapPlayer
                recap={recapOf(['cover', 'voice', 'sentence', 'stars'])}
                nickname="ゆき"
                onClose={() => {}}
                registry={waitingVoice()}
            />,
        );
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        fireEvent.keyDown(window, { key: ' ' });
        fireEvent.click(screen.getByRole('button', { name: 'ended' }));
        fireEvent.keyDown(window, { key: 'ArrowLeft' });
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        fireEvent.keyDown(window, { key: ' ' });
        expect(current()).toBe('voice');
    });

    it('skips slides that have no renderer yet and logs it', () => {
        // A registry without the months slide stands in for an unbuilt one.
        const registry: SlideRegistry = { ...FAKE };
        delete registry.months;
        render(<RecapPlayer recap={recapOf(['cover', 'months', 'you'])} nickname="ゆき" onClose={() => {}} registry={registry} />);
        expect(screen.getAllByTestId('recap-progress-segment')).toHaveLength(2);
        expect(playLogs()).toContainEqual(['recap_play', expect.objectContaining({ phase: 'skip', key: 'months', reason: 'not_built' })]);
    });

    it('logs ids and codes only', () => {
        render(<RecapPlayer registry={FAKE} recap={recap()} nickname="ゆき" onClose={() => {}} />);
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        for (const [, fields] of playLogs()) {
            for (const v of Object.values(fields ?? {})) {
                if (typeof v === 'string') expect(v).toMatch(/^[a-z0-9_]{1,40}$/);
            }
        }
        expect(playLogs()).toContainEqual(['recap_play', expect.objectContaining({ phase: 'step', index: 1, key: 'first_words', reason: 'key' })]);
    });

    it('uses static transitions with prefers-reduced-motion', () => {
        setReducedMotion(true);
        render(<RecapPlayer registry={FAKE} recap={recap()} nickname="ゆき" onClose={() => {}} />);
        const stage = screen.getByTestId('recap-stage');
        expect(stage).toHaveAttribute('data-reduced-motion', 'true');
        for (let i = 0; i < 4; i += 1) {
            expect(stage.innerHTML).not.toMatch(/\banimate-/);
            fireEvent.keyDown(window, { key: 'ArrowRight' });
        }
    });

    it('animates without reduced motion', () => {
        render(<RecapPlayer registry={FAKE} recap={recap()} nickname="ゆき" onClose={() => {}} />);
        const stage = screen.getByTestId('recap-stage');
        expect(stage).toHaveAttribute('data-reduced-motion', 'false');
        expect(stage.innerHTML).toMatch(/\banimate-reveal/);
    });

    it('ignores keys while a dialog is open', () => {
        render(
            <>
                <RecapPlayer registry={FAKE} recap={recap()} nickname="ゆき" onClose={() => {}} />
                <div role="dialog" aria-modal="true" />
            </>,
        );
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(current()).toBe('cover');
    });

    it('hands every slide the resolved nickname', () => {
        render(<RecapPlayer registry={FAKE} recap={recap()} nickname="ゆき🌙" onClose={() => {}} />);
        for (const key of ['cover', 'first_words', 'her_day', 'year_map']) {
            expect(screen.getByTestId(`fake-${key}`)).toHaveTextContent('ゆき🌙');
            fireEvent.keyDown(window, { key: 'ArrowRight' });
        }
    });

    it('plays nothing when no slide has a renderer', () => {
        const { container } = render(<RecapPlayer registry={{}} recap={recap()} nickname="ゆき" onClose={() => {}} />);
        expect(container).toBeEmptyDOMElement();
        expect(playLogs()).toContainEqual(['recap_play', expect.objectContaining({ phase: 'open', count: 0 })]);
    });

    it('takes focus when it opens, so its keys work after a click elsewhere in the app', () => {
        render(
            <>
                <button type="button">sidebar</button>
                <RecapPlayer registry={FAKE} recap={recap()} nickname="ゆき" onClose={() => {}} />
            </>,
        );
        const root = screen.getByTestId('recap-root');
        expect(document.activeElement).toBe(root);
        expect(root).toHaveAttribute('tabindex', '-1');
        fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
        expect(current()).toBe('first_words');
    });

    it('the slide layer lets clicks through to the step zones', () => {
        render(<RecapPlayer registry={FAKE} recap={recap()} nickname="ゆき" onClose={() => {}} />);
        expect(screen.getByTestId('slide-cover').className).toMatch(/pointer-events-none/);
    });
});
