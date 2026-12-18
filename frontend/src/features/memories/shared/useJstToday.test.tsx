import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { msUntilNextJstDay } from './jst';
import { useJstToday } from './useJstToday';

afterEach(() => { vi.useRealTimers(); });

const setVisibility = (state: DocumentVisibilityState) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
    document.dispatchEvent(new Event('visibilitychange'));
};

describe('msUntilNextJstDay', () => {
    it('counts to the next 00:00 in Japan, whatever the machine zone', () => {
        // 23:59:00 on Dec 18 in Japan
        expect(msUntilNextJstDay(Date.parse('2026-12-18T14:59:00Z'))).toBe(60_000);
        // exactly midnight: a whole day to the next one
        expect(msUntilNextJstDay(Date.parse('2026-12-18T15:00:00Z'))).toBe(86_400_000);
    });
});

describe('useJstToday', () => {
    it('turns over at Japan\'s midnight while the window stays open', () => {
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        vi.setSystemTime(new Date('2026-12-18T14:59:00Z'));
        const { result } = renderHook(() => useJstToday());
        expect(result.current).toBe('2026-12-18');
        act(() => { vi.advanceTimersByTime(59_000); });
        expect(result.current).toBe('2026-12-18');
        act(() => { vi.advanceTimersByTime(2_000); });
        expect(result.current).toBe('2026-12-19');
        // and again the next night
        act(() => { vi.advanceTimersByTime(86_400_000); });
        expect(result.current).toBe('2026-12-20');
    });

    it('re-reads the day when the window becomes visible again', () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-12-18T03:00:00Z'));
        const { result } = renderHook(() => useJstToday());
        expect(result.current).toBe('2026-12-18');
        // the machine slept through midnight: no timer fired
        vi.setSystemTime(new Date('2026-12-19T03:00:00Z'));
        act(() => { setVisibility('hidden'); });
        expect(result.current).toBe('2026-12-18');
        act(() => { setVisibility('visible'); });
        expect(result.current).toBe('2026-12-19');
    });
});
