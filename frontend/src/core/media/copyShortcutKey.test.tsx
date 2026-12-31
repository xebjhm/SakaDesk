import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, renderHook } from '@testing-library/react';
import { useAppStore } from '../../store/appStore';
import { useClipboardShortcut } from './useClipboardShortcut';
import { VideoPlayer } from './VideoPlayer';

vi.mock('../../utils/clipboard', () => ({
    // Never settles: these tests look at the key only, not at the toast after it.
    copyImageToClipboard: vi.fn(() => new Promise(() => {})),
    copyVideoToClipboard: vi.fn(() => new Promise(() => {})),
}));
import { copyImageToClipboard, copyVideoToClipboard } from '../../utils/clipboard';

const COPY: [string, KeyboardEventInit][] = [
    ['Ctrl+C', { key: 'c', code: 'KeyC', ctrlKey: true }],
    ['Ctrl+C with Caps Lock on', { key: 'C', code: 'KeyC', ctrlKey: true }],
    ['the C key of a Russian layout', { key: 'с', code: 'KeyC', ctrlKey: true }],
];
const OTHER: KeyboardEventInit = { key: 'x', code: 'KeyX', ctrlKey: true };

beforeEach(() => {
    vi.mocked(copyImageToClipboard).mockClear();
    vi.mocked(copyVideoToClipboard).mockClear();
    useAppStore.setState({ goldenFingerActive: true });
});
afterEach(() => { useAppStore.setState({ goldenFingerActive: false }); });

describe('the copy shortcut', () => {
    it.each(COPY)('copies the viewer\'s picture on %s', (_name, init) => {
        renderHook(() => useClipboardShortcut('/a.jpg', 'picture'));
        fireEvent.keyDown(window, OTHER);
        expect(copyImageToClipboard).not.toHaveBeenCalled();
        fireEvent.keyDown(window, init);
        expect(copyImageToClipboard).toHaveBeenCalledWith('/a.jpg');
    });

    it.each(COPY)('copies a chat video in fullscreen on %s', (_name, init) => {
        const { container } = render(<VideoPlayer src="/v.mp4" />);
        Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: container.firstElementChild });
        try {
            fireEvent.keyDown(window, OTHER);
            expect(copyVideoToClipboard).not.toHaveBeenCalled();
            fireEvent.keyDown(window, init);
            expect(copyVideoToClipboard).toHaveBeenCalledWith('/v.mp4');
        } finally {
            Reflect.deleteProperty(document, 'fullscreenElement');
        }
    });

    it.each<[string, KeyboardEventInit]>([
        ['Ctrl+Shift+C', { key: 'C', code: 'KeyC', ctrlKey: true, shiftKey: true }],
        ['AltGr+C', { key: 'c', code: 'KeyC', ctrlKey: true, altKey: true }],
    ])('leaves %s alone', (_name, init) => {
        renderHook(() => useClipboardShortcut('/a.jpg', 'picture'));
        const { container } = render(<VideoPlayer src="/v.mp4" />);
        Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: container.firstElementChild });
        try {
            expect(fireEvent.keyDown(window, init)).toBe(true);
            expect(copyImageToClipboard).not.toHaveBeenCalled();
            expect(copyVideoToClipboard).not.toHaveBeenCalled();
        } finally {
            Reflect.deleteProperty(document, 'fullscreenElement');
        }
    });
});
