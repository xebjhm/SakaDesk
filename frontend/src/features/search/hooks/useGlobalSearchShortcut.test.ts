import { describe, it, expect, vi } from 'vitest';
import { fireEvent, renderHook } from '@testing-library/react';
import { useGlobalSearchShortcut } from './useGlobalSearchShortcut';

/** Presses a key; returns whether search opened. */
function press(init: KeyboardEventInit): boolean {
    const onOpen = vi.fn();
    const { unmount } = renderHook(() => useGlobalSearchShortcut(onOpen));
    const notPrevented = fireEvent.keyDown(document.body, init);
    unmount();
    expect(notPrevented).toBe(onOpen.mock.calls.length === 0); // claimed exactly when it opens
    return onOpen.mock.calls.length === 1;
}

describe('useGlobalSearchShortcut', () => {
    it.each<[string, KeyboardEventInit]>([
        ['Ctrl+K', { key: 'k', code: 'KeyK', ctrlKey: true }],
        ['Ctrl+K with Caps Lock on', { key: 'K', code: 'KeyK', ctrlKey: true }],
        ['the K key of a Russian layout', { key: 'л', code: 'KeyK', ctrlKey: true }],
        ['the K key of a Zhuyin layout', { key: 'ㄜ', code: 'KeyK', ctrlKey: true }],
        ['K where a Dvorak layout puts it', { key: 'k', code: 'KeyV', ctrlKey: true }],
    ])('opens search on %s', (_name, init) => {
        expect(press(init)).toBe(true);
    });

    it.each<[string, KeyboardEventInit]>([
        ['K alone', { key: 'k', code: 'KeyK' }],
        ['Ctrl+T on a Dvorak layout (the physical K key)', { key: 't', code: 'KeyK', ctrlKey: true }],
        ['Ctrl+Shift+K', { key: 'K', code: 'KeyK', ctrlKey: true, shiftKey: true }],
        ['AltGr+K typing a character', { key: 'œ', code: 'KeyK', ctrlKey: true, altKey: true }],
        ['a key an IME is handling', { key: 'Process', code: 'KeyK', ctrlKey: true }],
    ])('leaves %s alone', (_name, init) => {
        expect(press(init)).toBe(false);
    });
});
