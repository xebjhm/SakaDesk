import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useBlogRest } from './useBlogRest';

const NOW = Date.UTC(2026, 11, 25, 3);
beforeEach(() => { vi.useFakeTimers({ now: NOW }); });
afterEach(() => { vi.useRealTimers(); });

describe('useBlogRest', () => {
    it('keeps a rest until its end, then drops it by itself and says so once', () => {
        const onEnd = vi.fn();
        const { result } = renderHook(() => useBlogRest(onEnd));
        const rest = { until: NOW + 150_000, kind: 'busy' as const };
        act(() => result.current[1](rest));
        expect(result.current[0]).toEqual(rest);
        act(() => { vi.advanceTimersByTime(149_000); });
        expect(result.current[0]).toEqual(rest);
        expect(onEnd).not.toHaveBeenCalled();
        act(() => { vi.advanceTimersByTime(1_000); });
        expect(result.current[0]).toBeNull();
        act(() => { vi.advanceTimersByTime(600_000); });
        expect(onEnd).toHaveBeenCalledTimes(1);
    });

    it('notices within a minute that a rest ended while the PC slept', () => {
        const { result } = renderHook(() => useBlogRest(vi.fn()));
        act(() => result.current[1]({ until: NOW + 3_600_000, kind: 'offline' }));
        vi.setSystemTime(NOW + 7_200_000); // the clock moved on, the timer did not
        act(() => { vi.advanceTimersByTime(60_000); });
        expect(result.current[0]).toBeNull();
    });

    it('never shows a rest that is already over, and can be cleared', () => {
        const { result } = renderHook(() => useBlogRest(vi.fn()));
        act(() => result.current[1]({ until: NOW - 1, kind: 'errors' }));
        expect(result.current[0]).toBeNull();
        act(() => result.current[1]({ until: NOW + 60_000, kind: 'errors' }));
        expect(result.current[0]).not.toBeNull();
        act(() => result.current[1](null));
        expect(result.current[0]).toBeNull();
    });

    it('reports no end for a rest that was cleared or replaced', () => {
        const onEnd = vi.fn();
        const { result } = renderHook(() => useBlogRest(onEnd));
        act(() => result.current[1]({ until: NOW + 10_000, kind: 'busy' }));
        act(() => result.current[1]({ until: NOW + 90_000, kind: 'busy' }));
        act(() => { vi.advanceTimersByTime(20_000); });
        act(() => result.current[1](null));
        act(() => { vi.advanceTimersByTime(600_000); });
        expect(onEnd).not.toHaveBeenCalled();
    });
});
