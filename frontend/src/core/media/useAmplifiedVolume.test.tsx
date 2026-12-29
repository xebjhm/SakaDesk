import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useAmplifiedVolume } from './useAmplifiedVolume';
import { persisted } from '../persistence/persisted';
import { clientLog } from '../../utils/clientLog';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));

const contexts: FakeContext[] = [];

class FakeContext {
    destination = {};
    state: AudioContextState = 'suspended';
    gains: Array<{ value: number }> = [];
    createMediaElementSource = vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() }));
    createGain = vi.fn(() => {
        const gain = { value: 1 };
        this.gains.push(gain);
        return { gain, connect: vi.fn(), disconnect: vi.fn() };
    });
    resume = vi.fn(() => { this.state = 'running'; return Promise.resolve(); });
    close = vi.fn(() => { this.state = 'closed'; return Promise.resolve(); });
    constructor() { contexts.push(this); }
}

const realAudioContext = globalThis.AudioContext;
beforeEach(() => {
    contexts.length = 0;
    vi.mocked(clientLog).mockClear();
    globalThis.AudioContext = FakeContext as unknown as typeof AudioContext;
});
afterEach(() => { globalThis.AudioContext = realAudioContext; });

describe('useAmplifiedVolume (lazy AudioContext)', () => {
    it('creates no AudioContext when an element is connected but never played', () => {
        const { result, unmount } = renderHook(() => useAmplifiedVolume('test_amp'));
        act(() => { result.current.connectElement(document.createElement('video')); });
        expect(contexts).toHaveLength(0);
        unmount();
        expect(contexts).toHaveLength(0);
    });

    it('builds the graph on the first play event and resumes a suspended context', () => {
        const { result } = renderHook(() => useAmplifiedVolume('test_amp'));
        const video = document.createElement('video');
        act(() => { result.current.connectElement(video); });
        act(() => { video.dispatchEvent(new Event('play')); });
        expect(contexts).toHaveLength(1);
        expect(contexts[0].createMediaElementSource).toHaveBeenCalledWith(video);
        expect(contexts[0].resume).toHaveBeenCalledTimes(1);
        expect(contexts[0].gains[0].value).toBeCloseTo(1); // default volume 0.5 → gain 1
    });

    it('prepareForPlayback builds the graph before play() and later plays reuse it', () => {
        const { result } = renderHook(() => useAmplifiedVolume('test_amp'));
        const audio = document.createElement('audio');
        act(() => { result.current.connectElement(audio); });
        act(() => { result.current.prepareForPlayback(); });
        expect(contexts).toHaveLength(1);
        act(() => { audio.dispatchEvent(new Event('play')); });
        act(() => { audio.dispatchEvent(new Event('play')); });
        expect(contexts).toHaveLength(1);
        expect(contexts[0].createMediaElementSource).toHaveBeenCalledTimes(1);
    });

    it('resumes the context again when it was suspended between plays', () => {
        const { result } = renderHook(() => useAmplifiedVolume('test_amp'));
        const audio = document.createElement('audio');
        act(() => { result.current.connectElement(audio); });
        act(() => { audio.dispatchEvent(new Event('play')); });
        contexts[0].state = 'suspended';
        act(() => { audio.dispatchEvent(new Event('play')); });
        expect(contexts[0].resume).toHaveBeenCalledTimes(2);
    });

    it('closes the context on unmount and stops listening for play', () => {
        const { result, unmount } = renderHook(() => useAmplifiedVolume('test_amp'));
        const audio = document.createElement('audio');
        act(() => { result.current.connectElement(audio); });
        act(() => { audio.dispatchEvent(new Event('play')); });
        unmount();
        expect(contexts[0].close).toHaveBeenCalledTimes(1);
        audio.dispatchEvent(new Event('play'));
        expect(contexts).toHaveLength(1);
    });

    it('does nothing when nothing is registered', () => {
        const { result } = renderHook(() => useAmplifiedVolume('test_amp'));
        act(() => { result.current.prepareForPlayback(); });
        expect(contexts).toHaveLength(0);
    });
});

describe('useAmplifiedVolume: a graph that changes hands', () => {
    beforeEach(() => { vi.spyOn(persisted, 'setPref').mockImplementation(() => {}); });
    afterEach(() => { vi.mocked(persisted.setPref).mockRestore(); });

    function playing() {
        const hook = renderHook(() => useAmplifiedVolume('test_amp'));
        const audio = document.createElement('audio');
        act(() => { hook.result.current.connectElement(audio); });
        act(() => { audio.dispatchEvent(new Event('play')); });
        return { ...hook, audio };
    }

    it('detachGraph gives graph and levels away: unmounting closes nothing and hears no more plays', () => {
        const { result, unmount, audio } = playing();
        act(() => { result.current.setVolume(0.8); });
        act(() => { result.current.toggleMute(); });
        const graph = result.current.detachGraph();
        expect(graph.context).toBe(contexts[0]);
        expect(graph.levels).toEqual({ volume: 0, isMuted: true, mutedVolume: 0.8, savedVolume: 0.8 });
        unmount();
        expect(contexts[0].close).not.toHaveBeenCalled();
        audio.dispatchEvent(new Event('play'));
        expect(contexts).toHaveLength(1);
        expect(contexts[0].resume).toHaveBeenCalledTimes(1);
    });

    it('adoptGraph uses that graph on, with its levels, and closes it on unmount', () => {
        const first = playing();
        act(() => { first.result.current.setVolume(0.8); });
        act(() => { first.result.current.toggleMute(); });
        const graph = first.result.current.detachGraph();
        first.unmount();

        const { result, unmount } = renderHook(() => useAmplifiedVolume('test_amp', graph.levels));
        act(() => { result.current.adoptGraph(first.audio, graph); });
        act(() => { result.current.connectElement(first.audio); });
        act(() => { first.audio.dispatchEvent(new Event('play')); });
        expect(contexts).toHaveLength(1);
        expect(contexts[0].createMediaElementSource).toHaveBeenCalledTimes(1);
        expect(contexts[0].gains[0].value).toBe(0);
        expect(result.current).toMatchObject({ volume: 0, isMuted: true });
        act(() => { result.current.toggleMute(); });
        expect(contexts[0].gains[0].value).toBeCloseTo(1.6);
        unmount();
        expect(contexts[0].close).toHaveBeenCalledTimes(1);
    });
});

describe('useAmplifiedVolume failure breadcrumbs', () => {

    it('logs a failed createMediaElementSource once per hook instance', () => {
        globalThis.AudioContext = class extends FakeContext {
            constructor() {
                super();
                this.createMediaElementSource = vi.fn(() => { throw new DOMException('in use', 'InvalidStateError'); });
            }
        } as unknown as typeof AudioContext;
        const { result } = renderHook(() => useAmplifiedVolume('test_amp'));
        act(() => { result.current.connectElement(document.createElement('video')); });
        act(() => { result.current.prepareForPlayback(); });
        act(() => { result.current.prepareForPlayback(); });
        const calls = vi.mocked(clientLog).mock.calls.filter(([, f]) => f?.phase === 'amp_connect_failed');
        expect(calls).toEqual([['media_playback', { phase: 'amp_connect_failed', error_type: 'invalidstateerror' }]]);
    });

    it('logs a rejected resume once per hook instance', async () => {
        globalThis.AudioContext = class extends FakeContext {
            constructor() {
                super();
                this.resume = vi.fn(() => Promise.reject(new DOMException('no gesture', 'NotAllowedError')));
            }
        } as unknown as typeof AudioContext;
        const { result } = renderHook(() => useAmplifiedVolume('test_amp'));
        act(() => { result.current.connectElement(document.createElement('video')); });
        await act(async () => { result.current.prepareForPlayback(); await Promise.resolve(); });
        await act(async () => { result.current.prepareForPlayback(); await Promise.resolve(); });
        const calls = vi.mocked(clientLog).mock.calls.filter(([, f]) => f?.phase === 'amp_resume_failed');
        expect(calls).toEqual([['media_playback', { phase: 'amp_resume_failed', error_type: 'notallowederror' }]]);
    });
});
