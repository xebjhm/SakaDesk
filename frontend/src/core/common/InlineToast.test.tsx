import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, render, screen } from '@testing-library/react';

vi.mock('../../design/primitives', () => ({ announce: vi.fn() }));
import { announce } from '../../design/primitives';
import { InlineToast } from './InlineToast';
import { INLINE_TOAST_MS, useInlineToast } from './useInlineToast';

beforeEach(() => { vi.useFakeTimers(); vi.mocked(announce).mockClear(); });
afterEach(() => { vi.useRealTimers(); });

describe('useInlineToast', () => {
    it('shows and announces a message, then drops it', () => {
        const { result } = renderHook(() => useInlineToast());
        act(() => result.current.show('保存しました🌸'));
        expect(result.current.message).toBe('保存しました🌸');
        expect(announce).toHaveBeenCalledWith('保存しました🌸');
        act(() => { vi.advanceTimersByTime(INLINE_TOAST_MS); });
        expect(result.current.message).toBeNull();
    });

    it('a repeat starts the time over; hide drops it at once', () => {
        const { result } = renderHook(() => useInlineToast());
        act(() => result.current.show('a'));
        act(() => { vi.advanceTimersByTime(INLINE_TOAST_MS - 1); });
        act(() => result.current.show('a'));
        act(() => { vi.advanceTimersByTime(INLINE_TOAST_MS - 1); });
        expect(result.current.message).toBe('a');
        act(() => result.current.hide());
        expect(result.current.message).toBeNull();
    });

    it('leaves no timer behind on unmount', () => {
        const { result, unmount } = renderHook(() => useInlineToast());
        act(() => result.current.show('a'));
        unmount();
        expect(vi.getTimerCount()).toBe(0);
    });
});

describe('InlineToast', () => {
    it('draws nothing without a message, else the text hidden from assistive tech (it is announced)', () => {
        const { container, rerender } = render(<InlineToast message={null} />);
        expect(container).toBeEmptyDOMElement();
        rerender(<InlineToast message="ok" />);
        expect(screen.getByText('ok')).toHaveAttribute('aria-hidden', 'true');
        expect(screen.getByText('ok')).toHaveClass('bg-toast', 'text-viewer');
    });
});
