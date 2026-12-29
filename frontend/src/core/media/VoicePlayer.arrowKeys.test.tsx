import { describe, it, expect, vi, beforeAll } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import i18n from '../../i18n';
import { VoicePlayer } from './VoicePlayer';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));

const volume = () => (screen.getByRole('slider', { name: i18n.t('media.volume') }) as HTMLInputElement).value;
/** Presses `key` on `target`; true when the page may still act on it (scroll). */
function press(target: Element, key: string): boolean {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    act(() => { target.dispatchEvent(event); });
    return !event.defaultPrevented;
}

describe('VoicePlayer Up / Down (FEMM-14)', () => {
    beforeAll(async () => { await i18n.changeLanguage('en'); });

    it.each(['ArrowUp', 'ArrowDown'])('the gallery player leaves %s to the voice list', (key) => {
        render(<><button type="button">声 🌸</button><VoicePlayer src="/v.m4a" variant="gallery" viewerMode /></>);
        const before = volume();
        expect(press(screen.getByRole('button', { name: '声 🌸' }), key)).toBe(true);
        expect(press(document.body, key)).toBe(true);
        expect(volume()).toBe(before);
    });

    it('the gallery player keeps its other keys', () => {
        render(<VoicePlayer src="/v.m4a" variant="gallery" viewerMode />);
        expect(press(document.body, 'm')).toBe(false);
        expect(press(document.body, ' ')).toBe(false);
    });

    it('the full-screen viewer still changes the volume', () => {
        render(<VoicePlayer src="/v.m4a" variant="fullscreen" viewerMode />);
        const before = Number(volume());
        expect(press(document.body, before > 0.5 ? 'ArrowDown' : 'ArrowUp')).toBe(false);
        expect(Number(volume())).not.toBe(before);
    });
});
