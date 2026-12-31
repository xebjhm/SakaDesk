import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, render, renderHook } from '@testing-library/react';
import { useAppStore } from '../../store/appStore';
import { COPY_TEXT_ROOT_ATTR, MESSAGE_TEXT, useSelectableMessageText } from './messageText';
import { MemoryText } from '../../features/memories/shared/MemoryText';

afterEach(() => { act(() => useAppStore.setState({ goldenFingerActive: false })); });

describe('selectable message text', () => {
    it('the root attribute follows golden finger and goes on unmount', () => {
        const root = document.documentElement;
        const { unmount } = renderHook(() => useSelectableMessageText());
        expect(root.hasAttribute(COPY_TEXT_ROOT_ATTR)).toBe(false);
        act(() => useAppStore.setState({ goldenFingerActive: true }));
        expect(root.hasAttribute(COPY_TEXT_ROOT_ATTR)).toBe(true);
        act(() => useAppStore.setState({ goldenFingerActive: false }));
        expect(root.hasAttribute(COPY_TEXT_ROOT_ATTR)).toBe(false);
        act(() => useAppStore.setState({ goldenFingerActive: true }));
        unmount();
        expect(root.hasAttribute(COPY_TEXT_ROOT_ATTR)).toBe(false);
    });

    it('index.css turns selection on for marked text only, under the root attribute', () => {
        const css = readFileSync(resolve(__dirname, '../../index.css'), 'utf-8');
        const [attr] = Object.keys(MESSAGE_TEXT);
        expect(css).toMatch(new RegExp(`:root\\[${COPY_TEXT_ROOT_ATTR}\\] \\[${attr}\\] \\{\\s*user-select: text;\\s*\\}`));
        expect(css.match(/user-select: text/g)).toHaveLength(1);
    });

    it('her words in Memories are marked', () => {
        const { getByTestId } = render(<MemoryText text="おはよう🌸" nickname="ひな" />);
        expect(getByTestId('memory-text')).toHaveAttribute('data-message-text');
    });
});
