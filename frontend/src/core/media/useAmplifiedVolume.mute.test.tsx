import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import i18n from '../../i18n';
import { persisted } from '../persistence/persisted';
import { useAmplifiedVolume } from './useAmplifiedVolume';
import { VideoPlayer } from './VideoPlayer';
import { VoicePlayer } from './VoicePlayer';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));

/** The stored volume each test starts with. */
let stored = '0.8';

describe('mute and unmute (FEMM-6)', () => {
    beforeAll(async () => { await i18n.changeLanguage('en'); });
    beforeEach(() => {
        stored = '0.8';
        vi.restoreAllMocks();
        vi.spyOn(persisted, 'setPref').mockImplementation(() => {});
        vi.spyOn(persisted, 'getPref').mockImplementation(<T,>(key: string, fallback: T) => (key.endsWith('_amp') ? (stored as T) : fallback));
    });

    it('one toggle at volume 0 restores the last audible level', () => {
        const { result } = renderHook(() => useAmplifiedVolume('test_amp'));
        act(() => { result.current.setVolume(0); });
        act(() => { result.current.toggleMute(); });
        expect(result.current.volume).toBe(0.8);
        expect(result.current.isMuted).toBe(false);
        expect(persisted.setPref).toHaveBeenLastCalledWith('test_amp', '0.8');
    });

    it('a stored volume of 0 unmutes to the default with one toggle', () => {
        stored = '0';
        const { result } = renderHook(() => useAmplifiedVolume('test_amp'));
        act(() => { result.current.toggleMute(); });
        expect(result.current.volume).toBe(0.5);
    });

    it('still mutes and unmutes an audible volume', () => {
        const { result } = renderHook(() => useAmplifiedVolume('test_amp'));
        act(() => { result.current.toggleMute(); });
        expect(result.current).toMatchObject({ volume: 0, isMuted: true });
        act(() => { result.current.toggleMute(); });
        expect(result.current).toMatchObject({ volume: 0.8, isMuted: false });
    });

    it.each([
        ['voice bubble', () => render(<VoicePlayer src="/api/content/media/hinatazaka46/v.m4a" />)],
        ['voice card', () => render(<VoicePlayer src="/api/content/media/hinatazaka46/v.m4a" variant="premium" />)],
        ['video', () => render(<VideoPlayer src="/api/content/media/hinatazaka46/v.mp4" />)],
    ])('%s: after a drag to 0, one click brings back the level from before the drag', (_name, mount) => {
        mount();
        const slider = () => screen.getByRole('slider', { name: 'Volume' }) as HTMLInputElement;
        expect(slider().value).toBe('0.8');
        fireEvent.pointerDown(slider());
        for (const value of ['0.4', '0.01', '0']) fireEvent.change(slider(), { target: { value } });
        fireEvent.pointerUp(slider());
        fireEvent.click(screen.getByRole('button', { name: /Unmute/ }));
        expect(slider().value).toBe('0.8');
        expect(screen.getByRole('button', { name: /^Mute/ })).toBeInTheDocument();
    });

    it('a slow drag up from 0 and back to 0 does not leave an inaudible level behind', () => {
        stored = '0';
        const { result } = renderHook(() => useAmplifiedVolume('test_amp'));
        act(() => { result.current.startVolumeDrag(); });
        for (const value of [0.01, 0.3, 0.01, 0]) act(() => { result.current.setVolume(value); });
        act(() => { result.current.endVolumeDrag(); });
        act(() => { result.current.toggleMute(); });
        expect(result.current.volume).toBe(0.5);
    });

    it('a stored inaudible rest from older key steps counts as 0', () => {
        stored = '6.938893903907228e-17';
        const { result } = renderHook(() => useAmplifiedVolume('test_amp'));
        expect(result.current.volume).toBe(0);
        act(() => { result.current.toggleMute(); });
        expect(result.current.volume).toBe(0.5);
    });

    it('a very quiet level the user muted comes back as it was', () => {
        stored = '0.03';
        const { result } = renderHook(() => useAmplifiedVolume('test_amp'));
        act(() => { result.current.toggleMute(); });
        act(() => { result.current.toggleMute(); });
        expect(result.current).toMatchObject({ volume: 0.03, isMuted: false });
    });

    const players: [string, () => unknown][] = [
        ['voice', () => render(<VoicePlayer src="/api/content/media/hinatazaka46/v.m4a" variant="premium" viewerMode />)],
        ['video', () => render(<VideoPlayer src="/api/content/media/hinatazaka46/v.mp4" viewerMode />)],
    ];
    const slider = () => screen.getByRole('slider', { name: 'Volume' }) as HTMLInputElement;

    it.each(players)('%s: the Down key reaches exactly 0 in ten steps, and one M brings back an audible level', (_name, mount) => {
        stored = '0.5';
        mount();
        for (let i = 0; i < 10; i += 1) fireEvent.keyDown(window, { key: 'ArrowDown' });
        expect(persisted.setPref).toHaveBeenLastCalledWith(expect.stringMatching(/_amp$/), '0');
        expect(screen.getByRole('button', { name: /^Unmute/ })).toBeInTheDocument();
        fireEvent.keyDown(window, { key: 'm' });
        expect(Number(slider().value)).toBeGreaterThanOrEqual(0.05);
        expect(screen.getByRole('button', { name: /^Mute/ })).toBeInTheDocument();
    });

    it.each(players)('%s: after the slider\'s own 0.01 key steps to 0, one click brings back an audible level', (_name, mount) => {
        stored = '0.1';
        mount();
        for (let step = 9; step >= 0; step -= 1) fireEvent.change(slider(), { target: { value: String(step / 100) } });
        fireEvent.click(screen.getByRole('button', { name: /^Unmute/ }));
        expect(Number(slider().value)).toBeGreaterThanOrEqual(0.05);
    });
});
