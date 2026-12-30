import React, { StrictMode, useLayoutEffect, useRef, useState } from 'react';
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import i18n from '../../i18n';
import { clientLog } from '../../utils/clientLog';
import { persisted } from '../persistence/persisted';
import { VoicePlayer } from './VoicePlayer';
import { createVoiceKeeper, VoiceKeeperContext } from './voiceKeeper';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));

const SRC = '/api/content/media/hinatazaka46/声.m4a';

const contexts: FakeContext[] = [];
class FakeContext {
    destination = {};
    state = 'running';
    gains: { value: number }[] = [];
    createMediaElementSource = vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() }));
    createGain = vi.fn(() => {
        const gain = { value: 1 };
        this.gains.push(gain);
        return { gain, connect: vi.fn(), disconnect: vi.fn() };
    });
    resume = vi.fn(() => Promise.resolve());
    close = vi.fn(() => { this.state = 'closed'; return Promise.resolve(); });
    constructor() { contexts.push(this); }
}

/** A list with one voice row, mounted while `shown`; another `rowId` rebuilds the row in one commit. */
const List: React.FC<{ shown: boolean; keeps?: boolean; rowId?: string; onTimeUpdate?: (time: number) => void }> = ({ shown, keeps = true, rowId = 'a', onTimeUpdate }) => {
    const holder = useRef<HTMLDivElement>(null);
    const [keeper] = useState(() => createVoiceKeeper({
        holder: () => holder.current,
        shownRoom: () => 'room',
        hasRow: () => true,
        isRowMounted: () => false,
        distance: () => 0,
        reachPx: 800,
    }));
    useLayoutEffect(() => {
        keeper.open('room');
        return () => keeper.close();
    }, [keeper]);
    return (
        <VoiceKeeperContext.Provider value={keeps ? keeper : null}>
            <div data-testid="list">{shown && <div key={rowId} id="msg-1"><VoicePlayer src={SRC} onTimeUpdate={onTimeUpdate} /></div>}</div>
            <div ref={holder} data-testid="holder" />
        </VoiceKeeperContext.Provider>
    );
};

const set = (el: HTMLMediaElement, props: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(props)) Object.defineProperty(el, key, { configurable: true, writable: true, value });
};
/** The row's voice, playing at 12 s of 60 s. */
function playRow() {
    const el = screen.getByTestId('list').querySelector('audio')!;
    set(el, { paused: false, readyState: 4, duration: 60, currentTime: 12, pause: vi.fn(() => set(el, { paused: true })), load: vi.fn() });
    act(() => { el.dispatchEvent(new Event('play')); });
    return el;
}
const sounding = () => screen.getByTestId('list').querySelector<HTMLAudioElement>('audio[src]');
const inHolder = () => screen.getByTestId('holder').querySelector('audio');
const button = (name: RegExp) => screen.getByRole('button', { name });
const reasons = () => vi.mocked(clientLog).mock.calls.map(([, fields]) => fields?.reason ?? fields?.phase);

const realAudioContext = globalThis.AudioContext;
beforeAll(async () => { await i18n.changeLanguage('en'); });
beforeEach(() => {
    contexts.length = 0;
    vi.mocked(clientLog).mockClear();
    globalThis.AudioContext = FakeContext as unknown as typeof AudioContext;
    vi.spyOn(persisted, 'setPref').mockImplementation(() => {});
    vi.spyOn(persisted, 'getPref').mockImplementation(<T,>(key: string, fallback: T) => (key.endsWith('_amp') ? ('0.8' as T) : fallback));
});
afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    globalThis.AudioContext = realAudioContext;
});

describe('VoicePlayer in a list with a voice keeper', () => {
    it('hands its playing element over on unmount: same element, neither paused nor unloaded, graph open', () => {
        const { rerender } = render(<List shown />);
        const el = playRow();
        rerender(<List shown={false} />);
        expect(inHolder()).toBe(el);
        expect(el.getAttribute('src')).toBe(SRC);
        expect(el.pause).not.toHaveBeenCalled();
        expect(el.load).not.toHaveBeenCalled();
        expect(contexts).toHaveLength(1);
        expect(contexts[0].close).not.toHaveBeenCalled();
    });

    it('takes it back: the same element, its source not set again, its graph used on', () => {
        const { rerender } = render(<List shown />);
        const el = playRow();
        rerender(<List shown={false} />);
        const setAttribute = vi.spyOn(el, 'setAttribute');
        rerender(<List shown />);
        expect(sounding()).toBe(el);
        expect(inHolder()).toBeNull();
        expect(setAttribute).not.toHaveBeenCalledWith('src', expect.anything());
        expect(el.pause).not.toHaveBeenCalled();
        act(() => { el.dispatchEvent(new Event('play')); });
        expect(contexts).toHaveLength(1);
        expect(contexts[0].close).not.toHaveBeenCalled();
        expect(contexts[0].createMediaElementSource).toHaveBeenCalledTimes(1);
        expect(reasons()).toEqual(['row_left', 'row_back']);
    });

    it('shows position, length and playing again, and tells the bubble the time at once', () => {
        const { rerender } = render(<List shown />);
        const el = playRow();
        rerender(<List shown={false} />);
        el.currentTime = 30;
        const onTimeUpdate = vi.fn();
        rerender(<List shown onTimeUpdate={onTimeUpdate} />);
        expect(onTimeUpdate.mock.calls).toEqual([[30]]);
        expect(button(/^Pause/)).toBeInTheDocument();
        expect(button(/^Pause/)).not.toHaveAttribute('aria-busy');
        expect(screen.getByTestId('list')).toHaveTextContent('0:30');
        expect(screen.getByTestId('list')).toHaveTextContent('1:00');
        // The row controls that element.
        fireEvent.click(button(/^Pause/));
        expect(el.pause).toHaveBeenCalledTimes(1);
    });

    it('shows a voice that waits for data as buffering', () => {
        const { rerender } = render(<List shown />);
        const el = playRow();
        rerender(<List shown={false} />);
        set(el, { readyState: 2 });
        rerender(<List shown />);
        expect(screen.getByTestId('voice-buffering')).toBeInTheDocument();
    });

    it('keeps the speed', () => {
        const { rerender } = render(<List shown />);
        const el = playRow();
        const speeds: number[] = [];
        let speed = 1.5;
        Object.defineProperty(el, 'playbackRate', { configurable: true, get: () => speed, set: (value: number) => { speed = value; speeds.push(value); } });
        rerender(<List shown={false} />);
        rerender(<List shown />);
        expect(el.playbackRate).toBe(1.5);
        expect(speeds.filter((value) => value !== 1.5)).toEqual([]); // not even for a moment
    });

    it('keeps the volume, and a muted voice muted until the button is used', () => {
        const { rerender } = render(<List shown />);
        playRow();
        expect(contexts[0].gains[0].value).toBeCloseTo(1.6);
        fireEvent.click(button(/^Mute/));
        expect(contexts[0].gains[0].value).toBe(0);
        const written: number[] = [];
        let gain = 0;
        Object.defineProperty(contexts[0].gains[0], 'value', { configurable: true, get: () => gain, set: (value: number) => { gain = value; written.push(value); } });
        rerender(<List shown={false} />);
        rerender(<List shown />);
        expect(written.filter((value) => value !== 0)).toEqual([]);
        fireEvent.click(button(/^Unmute/));
        expect(gain).toBeCloseTo(1.6);
    });

    it('goes away and comes back more than once', () => {
        const { rerender } = render(<List shown />);
        const el = playRow();
        for (let i = 0; i < 3; i += 1) {
            rerender(<List shown={false} />);
            expect(inHolder()).toBe(el);
            rerender(<List shown />);
            expect(sounding()).toBe(el);
        }
        expect(el.pause).not.toHaveBeenCalled();
    });

    it('is fresh when the voice was stopped while the row was away', () => {
        const { rerender } = render(<List shown />);
        const el = playRow();
        rerender(<List shown={false} />);
        act(() => { el.pause(); el.dispatchEvent(new Event('pause')); });
        rerender(<List shown />);
        expect(sounding()).not.toBe(el);
        expect(button(/^Play/)).toBeInTheDocument();
        expect(screen.getByTestId('list')).toHaveTextContent('0:00');
        expect(contexts[0].close).toHaveBeenCalledTimes(1);
    });

    it('stops when its row is rebuilt in one commit, as a row that is keyed by index is after an insertion', () => {
        const { rerender } = render(<List shown rowId="a" />);
        const el = playRow();
        rerender(<List shown rowId="b" />);
        expect(el.hasAttribute('src')).toBe(false);
        expect(sounding()).not.toBe(el);
        expect(inHolder()).toBeNull();
        expect(reasons()).toEqual(['row_left', 'row_rebuilt']);
    });

    it('releases a voice that does not play, as before', () => {
        const { rerender } = render(<List shown />);
        const el = playRow();
        act(() => { set(el, { paused: true }); el.dispatchEvent(new Event('pause')); });
        rerender(<List shown={false} />);
        expect(inHolder()).toBeNull();
        expect(el.hasAttribute('src')).toBe(false);
        expect(contexts[0].close).toHaveBeenCalledTimes(1);
        expect(clientLog).not.toHaveBeenCalled();
    });

    it('releases a playing voice when the whole list is closed', () => {
        const { unmount } = render(<List shown />);
        const el = playRow();
        unmount();
        expect(el.hasAttribute('src')).toBe(false);
        expect(contexts[0].close).toHaveBeenCalledTimes(1);
        expect(reasons()).toEqual(['list_closed']);
    });

    it('releases a playing voice without a keeper (gallery, Favourites, Memories)', () => {
        const { rerender } = render(<List shown keeps={false} />);
        const el = playRow();
        rerender(<List shown={false} keeps={false} />);
        expect(inHolder()).toBeNull();
        expect(el.hasAttribute('src')).toBe(false);
        expect(contexts[0].close).toHaveBeenCalledTimes(1);
        expect(clientLog).not.toHaveBeenCalled();
    });

    it('goes through StrictMode\'s double mount without a pause or a second graph', () => {
        const { rerender } = render(<StrictMode><List shown /></StrictMode>);
        const el = playRow();
        rerender(<StrictMode><List shown={false} /></StrictMode>);
        expect(inHolder()).toBe(el);
        rerender(<StrictMode><List shown /></StrictMode>);
        expect(sounding()).toBe(el);
        expect(el.pause).not.toHaveBeenCalled();
        act(() => { el.dispatchEvent(new Event('play')); });
        expect(contexts).toHaveLength(1);
        expect(contexts[0].close).not.toHaveBeenCalled();
    });
});
