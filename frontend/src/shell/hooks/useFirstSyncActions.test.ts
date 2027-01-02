import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { clientLog } from '../../utils/clientLog';
import { QUIT_WAIT_MS, useFirstSyncActions } from './useFirstSyncActions';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));

describe('useFirstSyncActions', () => {
    const signOut = vi.fn(async (_service: string) => true);
    const mount = () => renderHook(
        ({ lockedServices }: { lockedServices: string[] }) => useFirstSyncActions({
            lockedServices, service: lockedServices[0] ?? null, retry: vi.fn(), signIn: vi.fn(), report: vi.fn(), signOut,
        }),
        { initialProps: { lockedServices: ['a', 'b'] } },
    );
    const flush = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

    beforeEach(() => {
        vi.useFakeTimers();
        vi.mocked(clientLog).mockClear();
        signOut.mockClear();
    });
    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it('an accepted quit that does not close the app ends in a way to close it', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 202 }));
        const { result } = mount();
        act(() => { result.current.onQuit(); });
        await flush(QUIT_WAIT_MS - 1);
        expect(result.current.quit).toBe('busy');
        await flush(1);
        expect(result.current.quit).toBe('unavailable');
        expect(clientLog).toHaveBeenCalledWith('gate_action', { action: 'quit', outcome: 'unavailable', reason: 'timeout' });
    });

    it('a quit that cannot be sent says so at once', async () => {
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
        const { result } = mount();
        act(() => { result.current.onQuit(); });
        await flush();
        expect(result.current.quit).toBe('unavailable');
    });

    it('a quit that did not work on the missing-folder screen is not told on the sync screen after it', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 503 }));
        const { result, rerender } = renderHook(
            ({ folderMissing }: { folderMissing: boolean }) => useFirstSyncActions({
                lockedServices: folderMissing ? [] : ['a'], folderMissing, service: 'a', retry: vi.fn(), signIn: vi.fn(), report: vi.fn(), signOut,
            }),
            { initialProps: { folderMissing: true } },
        );
        act(() => { result.current.onQuit(); });
        await flush();
        expect(result.current.quit).toBe('unavailable');
        rerender({ folderMissing: false });
        expect(result.current.quit).toBe('idle');
    });

    it('a sign-out is logged when it is confirmed, not when it is asked or cancelled, and a failed one says so', async () => {
        const { result } = mount();
        act(() => { result.current.onSignOut(); });
        act(() => { result.current.signOutQuestion!.onCancel(); });
        expect(clientLog).not.toHaveBeenCalled();

        signOut.mockResolvedValueOnce(false);
        act(() => { result.current.onSignOut(); });
        act(() => { result.current.signOutQuestion!.onConfirm(); });
        await flush();
        expect(vi.mocked(clientLog).mock.calls).toEqual([
            ['gate_action', { action: 'sign_out' }],
            ['gate_action', { action: 'sign_out', outcome: 'failed' }],
        ]);
        expect(result.current.signOutQuestion).toMatchObject({ service: 'a', busy: false, failed: true });
    });

    it('the sign-out question goes when its group leaves the gate, and does not come back with it', () => {
        const { result, rerender } = mount();
        act(() => { result.current.onSignOut(); });
        expect(result.current.signOutQuestion).toMatchObject({ service: 'a', busy: false, failed: false });
        rerender({ lockedServices: ['b'] });
        expect(result.current.signOutQuestion).toBeNull();
        rerender({ lockedServices: ['a', 'b'] });
        expect(result.current.signOutQuestion).toBeNull();
        expect(signOut).not.toHaveBeenCalled();
    });
});
