import { describe, it, expect, afterEach, vi } from 'vitest';
import React from 'react';
import { act, renderHook } from '@testing-library/react';
import { SlideClockAt, useSlideClock } from './useSlideClock';

/** Wakes every second up to 10 s. */
const everySecond = (ms: number) => (ms < 10_000 ? (Math.floor(ms / 1000) + 1) * 1000 : null);
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

afterEach(() => { vi.useRealTimers(); });

describe('useSlideClock', () => {
    it('counts from mount and re-renders at the moments that matter', () => {
        vi.useFakeTimers();
        const { result } = renderHook(() => useSlideClock(true, everySecond));
        expect(result.current).toBe(0);
        tick(999);
        expect(result.current).toBe(0);
        tick(1);
        expect(result.current).toBe(1000);
        tick(2500);
        expect(result.current).toBe(3000);
    });

    it('holds while not running and resumes from the time banked', () => {
        vi.useFakeTimers();
        const { result, rerender } = renderHook(({ running }) => useSlideClock(running, everySecond), { initialProps: { running: true } });
        tick(2400);
        rerender({ running: false });
        expect(result.current).toBe(2400);
        tick(60_000);
        expect(result.current).toBe(2400);
        rerender({ running: true });
        tick(599);
        expect(result.current).toBe(2400);
        tick(1);
        expect(result.current).toBe(3000);
    });

    it('never starts when it is not running from the first render', () => {
        vi.useFakeTimers();
        const { result } = renderHook(() => useSlideClock(false, everySecond));
        tick(5000);
        expect(result.current).toBe(0);
    });

    it('stops waking once nothing more changes', () => {
        vi.useFakeTimers();
        const { result } = renderHook(() => useSlideClock(true, everySecond));
        tick(10_000);
        expect(result.current).toBe(10_000);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('starts again at zero on a new mount (the player remounts a restarted slide)', () => {
        vi.useFakeTimers();
        const first = renderHook(() => useSlideClock(true, everySecond));
        tick(4000);
        first.unmount();
        const again = renderHook(() => useSlideClock(true, everySecond));
        expect(again.result.current).toBe(0);
    });

    it('reads a fixed time from the gallery and never runs', () => {
        vi.useFakeTimers();
        const wrapper: React.FC<{ children: React.ReactNode }> = ({ children }) => (
            <SlideClockAt.Provider value={7250}>{children}</SlideClockAt.Provider>
        );
        const { result } = renderHook(() => useSlideClock(true, everySecond), { wrapper });
        expect(result.current).toBe(7250);
        tick(5000);
        expect(result.current).toBe(7250);
        expect(vi.getTimerCount()).toBe(0);
    });
});
