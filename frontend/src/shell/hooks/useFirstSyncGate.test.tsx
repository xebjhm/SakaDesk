import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../__tests__/mocks/server';
import { clientLog } from '../../utils/clientLog';
import type { FirstSyncStatus } from '../firstSyncGate';
import { useFirstSyncGate, type StatusRead } from './useFirstSyncGate';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));

let statuses: Record<string, FirstSyncStatus>;
let requests: number;
let fail: boolean;
/** While set, a request waits for it before it answers (with the statuses at arrival). */
let hold: Promise<void> | null;

const body = () => ({
    configured: true,
    folder_missing: false,
    services: Object.fromEntries(Object.entries(statuses).map(
        ([id, status]) => [id, { status, left_out_rooms: 0 }],
    )),
});

interface Props { authCheckComplete: boolean; isConfigured: boolean | null; outputDir?: string | null; connectedServices: string[] }

const mount = (initialProps: Partial<Props> = {}) => renderHook(
    (props: Props) => useFirstSyncGate(props),
    { initialProps: { authCheckComplete: true, isConfigured: true, connectedServices: ['a'], ...initialProps } },
);

const gateLogs = () => vi.mocked(clientLog).mock.calls.filter(c => c[0] === 'first_sync_gate').map(c => c[1]);

describe('useFirstSyncGate', () => {
    beforeEach(() => {
        vi.mocked(clientLog).mockClear();
        statuses = { a: 'pending', b: 'pending' };
        requests = 0;
        fail = false;
        hold = null;
        server.use(http.get('/api/sync/first-status', async () => {
            requests += 1;
            const answer = fail ? new HttpResponse(null, { status: 503 }) : HttpResponse.json(body());
            if (hold) await hold;
            return answer;
        }));
    });

    it('is checking and asks nothing before the sign-in check is done', async () => {
        const { result } = mount({ authCheckComplete: false });
        await act(() => result.current.refresh());
        expect(result.current.state).toBe('checking');
        expect(requests).toBe(0);
    });

    it('asks again on refresh() and when a group signs in', async () => {
        const { result, rerender } = mount();
        await waitFor(() => expect(result.current.state).toBe('locked'));
        expect(requests).toBe(1);

        // The same groups in a new array ask nothing.
        rerender({ authCheckComplete: true, isConfigured: true, connectedServices: ['a'] });
        await act(() => result.current.refresh());
        expect(requests).toBe(2);

        rerender({ authCheckComplete: true, isConfigured: true, connectedServices: ['a', 'b'] });
        await waitFor(() => expect(requests).toBe(3));
        expect(result.current.services).toEqual(['a', 'b']);
    });

    it('does not lose a refresh() made while a request is out', async () => {
        let release = () => {};
        hold = new Promise<void>(resolve => { release = resolve; });
        const { result } = mount();
        await waitFor(() => expect(requests).toBe(1));

        statuses = { a: 'complete' };
        let refreshed!: Promise<StatusRead>;
        act(() => { refreshed = result.current.refresh(); });
        await act(async () => { release(); await refreshed; });

        expect(requests).toBe(2);
        expect(result.current.state).toBe('open');
    });

    it('refresh() tells a status that could not be read from an answer', async () => {
        const { result } = mount();
        await waitFor(() => expect(result.current.state).toBe('locked'));
        fail = true;
        let read: StatusRead | undefined;
        await act(async () => { read = await result.current.refresh(); });
        expect(read).toBe('failed');
        fail = false;
        await act(async () => { read = await result.current.refresh(); });
        expect(read).toBe('answered');
    });

    it('stays locked when a request fails and opens on complete', async () => {
        const { result } = mount();
        await waitFor(() => expect(result.current.state).toBe('locked'));

        fail = true;
        await act(() => result.current.refresh());
        expect(result.current).toMatchObject({ state: 'locked', services: ['a'] });

        fail = false;
        statuses = { a: 'unknown' };
        await act(() => result.current.refresh());
        expect(result.current.state).toBe('locked');

        statuses = { a: 'complete' };
        await act(() => result.current.refresh());
        expect(result.current.state).toBe('open');
    });

    it('does not lock on an answer that was asked for before the app was configured', async () => {
        let releaseFirst = () => {};
        let releaseSecond = () => {};
        hold = new Promise<void>(resolve => { releaseFirst = resolve; });
        const { result, rerender } = mount({ isConfigured: false });
        await waitFor(() => expect(requests).toBe(1));

        rerender({ authCheckComplete: true, isConfigured: true, connectedServices: ['a'] });
        expect(result.current.state).toBe('checking');

        // The first answer says `pending`, as everything does while nothing is configured.
        statuses = { a: 'complete' };
        hold = new Promise<void>(resolve => { releaseSecond = resolve; });
        releaseFirst();
        // The second request goes out only after the first answer was taken in.
        await waitFor(() => expect(requests).toBe(2));
        await act(async () => { await Promise.resolve(); });
        expect(result.current.state).toBe('checking');

        releaseSecond();
        await waitFor(() => expect(result.current.state).toBe('open'));
        expect(gateLogs()).not.toContainEqual(expect.objectContaining({ state: 'locked' }));
    });

    it('asks again for a changed folder, and never uses the answer about the old one', async () => {
        statuses = { a: 'complete' };
        const props = { authCheckComplete: true, isConfigured: true, connectedServices: ['a'] };
        const { result, rerender } = mount({ outputDir: 'D:/前' });
        await waitFor(() => expect(result.current.state).toBe('open'));

        // A request about the old folder is still out when the folder changes.
        let release = () => {};
        hold = new Promise<void>(resolve => { release = resolve; });
        statuses = { a: 'pending' };
        act(() => { void result.current.refresh(); });
        await waitFor(() => expect(requests).toBe(2));
        statuses = { a: 'complete' };
        rerender({ ...props, outputDir: 'D:/後🌸' });
        expect(result.current.state).toBe('open');
        release();
        await waitFor(() => expect(requests).toBe(3));
        await act(() => result.current.refresh());
        expect(result.current.state).toBe('open');
        expect(gateLogs()).toEqual([{ state: 'opened', services: 0 }]);

        statuses = { a: 'pending' };
        rerender({ ...props, outputDir: 'D:/空' });
        await waitFor(() => expect(result.current).toMatchObject({ state: 'locked', services: ['a'] }));
    });

    it('logs once that the lock is held without an answer, per episode', async () => {
        const { result } = mount();
        await waitFor(() => expect(result.current.state).toBe('locked'));
        fail = true;
        await act(() => result.current.refresh());
        await act(() => result.current.refresh());
        fail = false;
        await act(() => result.current.refresh());
        statuses = { a: 'unknown' };
        await act(() => result.current.refresh());

        expect(gateLogs()).toEqual([
            { state: 'locked', services: 1 },
            { state: 'locked', services: 1, reason: 'status_failed' },
            { state: 'locked', services: 1, reason: 'status_unknown' },
        ]);
    });

    it('logs each state change once', async () => {
        const { result } = mount();
        await waitFor(() => expect(result.current.state).toBe('locked'));
        await act(() => result.current.refresh());
        statuses = { a: 'complete' };
        await act(() => result.current.refresh());
        await act(() => result.current.refresh());

        expect(gateLogs()).toEqual([
            { state: 'locked', services: 1 },
            { state: 'opened', services: 0 },
        ]);
    });

    it('opens and says why when the first request fails', async () => {
        fail = true;
        const { result } = mount();
        await waitFor(() => expect(result.current.state).toBe('open'));
        expect(gateLogs()).toEqual([{ state: 'unknown', services: 0, reason: 'status_failed' }]);
    });
});

describe('a gate that is open only because the status could not be told', () => {
    let calls: number;
    let pendingRequests: number;
    let mostAtOnce: number;
    /** Answers that take this long, in ms. */
    let answerAfter: number;
    beforeEach(() => {
        vi.useFakeTimers();
        vi.mocked(clientLog).mockClear();
        statuses = { a: 'pending' };
        fail = false;
        calls = pendingRequests = mostAtOnce = answerAfter = 0;
        vi.stubGlobal('fetch', vi.fn(async () => {
            calls += 1;
            pendingRequests += 1;
            mostAtOnce = Math.max(mostAtOnce, pendingRequests);
            const answer = fail ? { ok: false, status: 503 } : { ok: true, status: 200, json: async () => body() };
            if (answerAfter > 0) await new Promise((resolve) => { setTimeout(resolve, answerAfter); });
            pendingRequests -= 1;
            return answer;
        }));
    });
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });
    const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

    it.each([
        ['failed', () => { fail = true; }],
        ['unknown', () => { statuses = { a: 'unknown' }; }],
    ] as const)('asks again 5 s, 15 s and 60 s after an answer that was %s, then no more', async (_name, given) => {
        given();
        const { result } = mount();
        await pass(0);
        expect(result.current.state).toBe('open');
        for (const [wait, asked] of [[4_999, 1], [1, 2], [14_999, 2], [1, 3], [59_999, 3], [1, 4], [600_000, 4]] as const) {
            await pass(wait);
            expect(calls, `after ${wait} more ms`).toBe(asked);
        }
        expect(result.current.state).toBe('open');
        expect(vi.mocked(clientLog).mock.calls.filter(([event]) => event === 'poll_retry').map(([, fields]) => fields?.count)).toEqual([1, 2, 3]);
        expect(vi.mocked(clientLog).mock.calls.filter(([event]) => event === 'poll_gave_up')).toEqual([['poll_gave_up', { key: 'first_sync_status', count: 3 }]]);
    });

    it('locks on a later `pending`, and stops asking', async () => {
        fail = true;
        const { result } = mount();
        await pass(0);
        fail = false;
        await pass(5_000);
        expect(result.current).toMatchObject({ state: 'locked', services: ['a'] });
        await pass(600_000);
        expect(calls).toBe(2);
    });

    it('stays open on a later `complete`, and stops asking', async () => {
        statuses = { a: 'unknown' };
        const { result } = mount();
        await pass(0);
        statuses = { a: 'complete' };
        await pass(5_000);
        expect(result.current.state).toBe('open');
        await pass(600_000);
        expect(calls).toBe(2);
        expect(gateLogs()).toEqual([
            { state: 'unknown', services: 0, reason: 'status_unknown' },
            { state: 'opened', services: 0 },
        ]);
    });

    it('asks nothing after the unmount', async () => {
        fail = true;
        const { unmount } = mount();
        await pass(0);
        unmount();
        await pass(600_000);
        expect(calls).toBe(1);
    });

    it('a changed folder ends the wait for the old one', async () => {
        fail = true;
        const { rerender } = mount({ outputDir: 'D:/前' });
        await pass(0);
        await pass(4_000);
        fail = false;
        statuses = { a: 'complete' };
        rerender({ authCheckComplete: true, isConfigured: true, connectedServices: ['a'], outputDir: 'D:/後🌸' });
        await pass(0);
        expect(calls).toBe(2);
        await pass(600_000);
        expect(calls).toBe(2);
    });

    it('never has two requests out, also when something else asks at the same time', async () => {
        fail = true;
        answerAfter = 3_000;
        const { result } = mount();
        await pass(3_000);
        await pass(5_000);
        expect(calls).toBe(2);
        act(() => { void result.current.refresh(); });
        await pass(2_999);
        expect(calls).toBe(2);
        await pass(1);
        expect(calls).toBe(3);
        expect(mostAtOnce).toBe(1);
    });
});
