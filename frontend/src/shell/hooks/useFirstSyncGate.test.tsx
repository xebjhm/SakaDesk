import { describe, it, expect, vi, beforeEach } from 'vitest';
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
