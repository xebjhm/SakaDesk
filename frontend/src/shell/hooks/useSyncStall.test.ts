// frontend/src/shell/hooks/useSyncStall.test.ts
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useSyncStall } from './useSyncStall';
import { clientLog } from '../../utils/clientLog';
import type { SyncProgress } from '../../features/messages/MessagesFeature';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));

const RUNNING: SyncProgress = {
    state: 'running', phase: 'syncing', completed: 5, total: 20, detail: 'Fixture detail',
};

const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const render = (initial: SyncProgress = RUNNING) =>
    renderHook(({ progress }) => useSyncStall(progress), { initialProps: { progress: initial } });

beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(clientLog).mockClear();
});
afterEach(() => { vi.useRealTimers(); });

describe('useSyncStall', () => {
    it('turns true after 60 s without movement and logs once', () => {
        const { result } = render();
        advance(59_999);
        expect(result.current).toBe(false);
        advance(1);
        expect(result.current).toBe(true);
        advance(120_000);
        expect(clientLog).toHaveBeenCalledTimes(1);
        expect(clientLog).toHaveBeenCalledWith('sync_stall', { phase: 'syncing', seconds: 60 });
    });

    it('counts messages read within one conversation as movement', () => {
        // One long conversation: `completed` stays put for minutes while its pages come in.
        const { result, rerender } = render({ ...RUNNING, completed: 0, read: 100 });
        advance(59_000);
        rerender({ progress: { ...RUNNING, completed: 0, read: 300 } });
        advance(59_000);
        expect(result.current).toBe(false);
        expect(clientLog).not.toHaveBeenCalled();
        advance(1_000);
        expect(result.current).toBe(true);
    });

    it('does not count elapsed time, ETA or speed as movement', () => {
        const { result, rerender } = render();
        advance(30_000);
        rerender({ progress: { ...RUNNING, elapsed_seconds: 30, run_elapsed_seconds: 30, eta_seconds: 90, speed: 1.5 } });
        advance(30_000);
        expect(result.current).toBe(true);
    });

    it.each<[string, Partial<SyncProgress>]>([
        ['phase', { phase: 'resuming' }],
        ['completed', { completed: 6 }],
        ['detail', { detail: 'Another detail' }],
        ['detail_code', { detail_code: 'scanning_history' }],
        ['failed', { failed: 1 }],
    ])('is false again when %s changes, and a second stall is logged', (_field, change) => {
        const { result, rerender } = render();
        advance(60_000);
        rerender({ progress: { ...RUNNING, ...change } });
        expect(result.current).toBe(false);
        advance(59_999);
        expect(result.current).toBe(false);
        advance(1);
        expect(result.current).toBe(true);
        expect(clientLog).toHaveBeenCalledTimes(2);
    });

    it.each(['idle', 'queued', 'complete', 'error'] as const)('is never true while %s', (state) => {
        const { result } = render({ ...RUNNING, state });
        advance(300_000);
        expect(result.current).toBe(false);
        expect(clientLog).not.toHaveBeenCalled();
    });

    it('starts the wait afresh when a sync leaves running and comes back', () => {
        const { result, rerender } = render();
        advance(60_000);
        rerender({ progress: { ...RUNNING, state: 'queued' } });
        expect(result.current).toBe(false);
        rerender({ progress: RUNNING });
        expect(result.current).toBe(false);
        advance(60_000);
        expect(result.current).toBe(true);
    });
});
