import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import i18n from '../../i18n';
import { mockFocusVisible } from '../../__tests__/focusVisible';
import { pushDialog } from '../../design/dialog/dialogStack';
import { VideoPlayer } from './VideoPlayer';
import { VoicePlayer } from './VoicePlayer';
import { leavesKeysToControl } from './keyGuard';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));

beforeAll(async () => { await i18n.changeLanguage('en'); });
afterEach(() => vi.restoreAllMocks());

/** Presses `key` on `target`; true when a default action (native slider step, button click) may follow. */
function press(target: Element, key: string): boolean {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    act(() => { target.dispatchEvent(event); });
    return !event.defaultPrevented;
}

const spyPlay = () => vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
const slider = (name: string) => screen.getByRole('slider', { name }) as HTMLInputElement;
const focusBy = (el: HTMLElement, keyboard: boolean) => {
    mockFocusVisible(keyboard);
    act(() => el.focus());
};

describe('video player keys with its own sliders focused', () => {
    it.each(['Playback position', 'Volume'])('after a click on %s, Space, M, Up, Down and F still work, once', (name) => {
        const play = spyPlay();
        play.mockClear();
        const fullscreen = vi.fn(() => Promise.resolve());
        HTMLElement.prototype.requestFullscreen = fullscreen;
        render(<VideoPlayer src="/v.mp4" viewerMode />);
        const el = slider(name);
        focusBy(el, false);
        expect(press(el, ' ')).toBe(false);
        expect(play).toHaveBeenCalledTimes(1);
        const before = Number(slider('Volume').value);
        const key = before > 0.5 ? 'ArrowDown' : 'ArrowUp';
        expect(press(el, key)).toBe(false);
        expect(Math.abs(Number(slider('Volume').value) - before)).toBeCloseTo(0.05);
        expect(press(el, 'm')).toBe(false);
        expect(screen.getByRole('button', { name: 'Unmute' })).toBeInTheDocument();
        expect(press(el, 'f')).toBe(false);
        expect(fullscreen).toHaveBeenCalledTimes(1);
    });

    it('leaves the arrows to a slider reached with the keyboard, but not Space', () => {
        const play = spyPlay();
        play.mockClear();
        render(<VideoPlayer src="/v.mp4" viewerMode />);
        const el = slider('Playback position');
        focusBy(el, true);
        const volume = slider('Volume').value;
        expect(press(el, 'ArrowUp')).toBe(true);
        expect(slider('Volume').value).toBe(volume);
        expect(leavesKeysToControl(el, { current: false })).toBe(true);
        expect(press(el, ' ')).toBe(false);
        expect(play).toHaveBeenCalledTimes(1);
    });

    it('lets the viewer take Left / Right from a clicked slider', () => {
        render(<VideoPlayer src="/v.mp4" viewerMode />);
        const el = slider('Playback position');
        focusBy(el, false);
        expect(leavesKeysToControl(el, { current: false })).toBe(false);
    });

    it('ignores a slider and a text field that are not its own', () => {
        render(<><VideoPlayer src="/v.mp4" viewerMode /><input type="range" aria-label="other" /><input aria-label="note" /></>);
        expect(press(screen.getByRole('slider', { name: 'other' }), 'm')).toBe(true);
        expect(press(screen.getByRole('textbox', { name: 'note' }), ' ')).toBe(true);
    });

    it.each([['1.5x', 'menuitemradio'], ['Loop', 'menuitem']])('Space plays after %s was chosen with the mouse', (name, role) => {
        const play = spyPlay();
        play.mockClear();
        mockFocusVisible(false);
        render(<VideoPlayer src="/v.mp4" viewerMode />);
        const more = screen.getByRole('button', { name: 'More options' });
        act(() => more.focus());
        fireEvent.click(more);
        fireEvent.click(screen.getByRole(role, { name: new RegExp(name) }));
        expect(document.activeElement).toBe(more);
        expect(press(more, ' ')).toBe(false);
        expect(play).toHaveBeenCalledTimes(1);
    });

    it.each(['Mute', 'Full screen'])('Space plays or pauses after %s was clicked', (name) => {
        const play = spyPlay();
        play.mockClear();
        render(<VideoPlayer src="/v.mp4" viewerMode />);
        const el = screen.getByRole('button', { name: new RegExp(`^${name}`) }) as HTMLButtonElement;
        el.disabled = false;
        focusBy(el, false);
        expect(press(el, ' ')).toBe(false);
        expect(play).toHaveBeenCalledTimes(1);
    });

    it('leaves Space to a control button reached with Tab, and to a clicked button outside the player', () => {
        const play = spyPlay();
        play.mockClear();
        render(<><VideoPlayer src="/v.mp4" viewerMode /><button type="button">next</button></>);
        const mute = screen.getByRole('button', { name: /^Mute/ });
        focusBy(mute, true);
        expect(press(mute, ' ')).toBe(true);
        const next = screen.getByRole('button', { name: 'next' });
        focusBy(next, false);
        expect(press(next, ' ')).toBe(true);
        expect(play).not.toHaveBeenCalled();
    });

    it('leaves Space and Enter to the menu button reached with the keyboard', () => {
        const play = spyPlay();
        play.mockClear();
        render(<VideoPlayer src="/v.mp4" viewerMode />);
        const more = screen.getByRole('button', { name: 'More options' });
        focusBy(more, true);
        expect(press(more, ' ')).toBe(true);
        expect(press(more, 'Enter')).toBe(true);
        expect(play).not.toHaveBeenCalled();
    });
});

describe('gallery voice player keys', () => {
    const gallery = () => render(<VoicePlayer src="/v.m4a" variant="gallery" viewerMode />);
    const audioOf = (container: HTMLElement) => {
        const audio = container.querySelector('audio')!;
        Object.defineProperty(audio, 'duration', { configurable: true, value: 60 });
        audio.currentTime = 20;
        return audio;
    };

    it('Left / Right skip 5 seconds from the page, a list button or a clicked slider', () => {
        const { container } = gallery();
        const audio = audioOf(container);
        expect(press(document.body, 'ArrowLeft')).toBe(false);
        expect(audio.currentTime).toBe(15);
        expect(press(document.body, 'ArrowRight')).toBe(false);
        expect(audio.currentTime).toBe(20);
        const el = slider('Playback position');
        focusBy(el, false);
        expect(press(el, 'ArrowRight')).toBe(false);
        expect(audio.currentTime).toBe(25);
    });

    it('leaves keys to text fields, tab lists and a keyboard-focused slider', () => {
        const { container } = render(<><VoicePlayer src="/v.m4a" variant="gallery" viewerMode /><input aria-label="note" /><div role="tablist"><button type="button">tab</button></div></>);
        const audio = audioOf(container);
        expect(press(screen.getByRole('textbox', { name: 'note' }), 'ArrowLeft')).toBe(true);
        expect(press(screen.getByRole('button', { name: 'tab' }), 'ArrowLeft')).toBe(true);
        const el = slider('Playback position');
        focusBy(el, true);
        expect(press(el, 'ArrowLeft')).toBe(true);
        expect(audio.currentTime).toBe(20);
    });

    it('takes no keys while a dialog is open on top of it', () => {
        const { container } = gallery();
        const audio = audioOf(container);
        const frame = document.body.appendChild(document.createElement('div'));
        pushDialog({ node: () => frame, dismissible: true });
        expect(press(document.body, 'ArrowLeft')).toBe(true);
        expect(press(document.body, ' ')).toBe(true);
        expect(audio.currentTime).toBe(20);
        frame.remove();
    });

    it('Space toggles play after a skip button was clicked', () => {
        const play = spyPlay();
        play.mockClear();
        gallery();
        const skip = screen.getByRole('button', { name: /Forward 5 seconds/ }) as HTMLButtonElement;
        skip.disabled = false;
        focusBy(skip, false);
        expect(press(skip, ' ')).toBe(false);
        expect(play).toHaveBeenCalledTimes(1);
    });

    it('leaves Space to a skip button reached with the keyboard', () => {
        const play = spyPlay();
        play.mockClear();
        gallery();
        const mute = screen.getByRole('button', { name: /^Mute/ });
        focusBy(mute, true);
        expect(press(mute, ' ')).toBe(true);
        expect(play).not.toHaveBeenCalled();
    });

    it('names the arrow keys only where they skip', () => {
        const { unmount } = gallery();
        expect(screen.getByRole('button', { name: 'Back 5 seconds (←)' })).toBeInTheDocument();
        unmount();
        render(<VoicePlayer src="/v.m4a" variant="fullscreen" viewerMode />);
        expect(screen.getByRole('button', { name: 'Back 5 seconds' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Forward 5 seconds' })).toBeInTheDocument();
    });
});
