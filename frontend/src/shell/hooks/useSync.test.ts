import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, waitFor, act } from '@testing-library/react'
import { useSync } from './useSync'
import { clientLog } from '../../utils/clientLog'
import i18n from '../../i18n'
import { getSyncDetail } from '../../utils/syncFormatters'
import { resetSyncProgressStore, setServiceProgress, useSyncProgressStore } from '../syncProgressStore'

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }))

// Mock appStore
const { mockRemoveInitialSyncService } = vi.hoisted(() => ({
    mockRemoveInitialSyncService: vi.fn(),
}))
vi.mock('../../store/appStore', () => {
    const mockUseAppStore = Object.assign(
        (select: (s: unknown) => unknown) => select({ activeService: 'hinatazaka46' }),
        { getState: () => ({ removeInitialSyncService: mockRemoveInitialSyncService }) },
    )
    return { useAppStore: mockUseAppStore }
})

describe('useSync', () => {
    const defaultOptions = {
        isAuthenticated: true,
        appSettings: {
            output_dir: '/test/output',
            auto_sync_enabled: false,
            sync_interval_minutes: 30,
            is_configured: true,
        },
        connectedServices: ['hinatazaka46'],
        gatedServices: [] as string[],
        holdAutomaticStarts: null as 'checking' | 'folder_missing' | null,
        setAuthError: vi.fn(),
        setIsAuthenticated: vi.fn(),
        onSyncComplete: vi.fn(),
        markServiceDisconnected: vi.fn(),
    }

    beforeEach(() => {
        resetSyncProgressStore()
        vi.clearAllMocks()
        vi.stubGlobal('fetch', vi.fn())
    })

    it('should initialize with idle sync state', () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
            ok: true,
            json: () => Promise.resolve({}),
        }))

        const { result } = renderHook(() => useSync(defaultOptions))

        expect(useSyncProgressStore.getState().active.state).toBe('idle')
        expect(result.current.showSyncModal).toBe(false)
        expect(result.current.syncVersion).toBe(0)
        expect(result.current.sessionExpiredService).toBeNull()
    })

    it('should track sync progress by service', () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
            ok: true,
            json: () => Promise.resolve({}),
        }))

        renderHook(() => useSync(defaultOptions))

        expect(useSyncProgressStore.getState().byService).toEqual({})
    })

    it('should provide clearSessionExpired callback', () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
            ok: true,
            json: () => Promise.resolve({}),
        }))

        const { result } = renderHook(() => useSync(defaultOptions))

        expect(typeof result.current.clearSessionExpired).toBe('function')
    })

    it('should provide startSync callback', () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
            ok: true,
            json: () => Promise.resolve({}),
        }))

        const { result } = renderHook(() => useSync(defaultOptions))

        expect(typeof result.current.startSync).toBe('function')
    })

    it('should provide startSyncAllServices callback', () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
            ok: true,
            json: () => Promise.resolve({}),
        }))

        const { result } = renderHook(() => useSync(defaultOptions))

        expect(typeof result.current.startSyncAllServices).toBe('function')
    })

    it('should allow toggling sync modal', () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
            ok: true,
            json: () => Promise.resolve({}),
        }))

        const { result } = renderHook(() => useSync(defaultOptions))

        expect(result.current.showSyncModal).toBe(false)

        act(() => {
            result.current.setShowSyncModal(true)
        })

        expect(result.current.showSyncModal).toBe(true)
    })

    it('should start sync when authenticated with app settings', async () => {
        // Mock the queue read and the sync start
        vi.stubGlobal('fetch', vi.fn()
            .mockResolvedValueOnce({
                ok: true,
                json: () => Promise.resolve({}),
            })
            .mockResolvedValueOnce({
                ok: true,
                json: () => Promise.resolve({ status: 'started', service: 'hinatazaka46' }),
            })
            .mockResolvedValueOnce({
                ok: true,
                json: () => Promise.resolve({ state: 'complete', total: 100, completed: 100 }),
            })
        )

        renderHook(() => useSync(defaultOptions))

        // Hook should trigger sync on mount when authenticated
        await waitFor(() => {
            expect(fetch).toHaveBeenCalled()
        })
    })

    it('should not start sync when not authenticated', () => {
        vi.stubGlobal('fetch', vi.fn())

        const options = {
            ...defaultOptions,
            isAuthenticated: false,
        }

        renderHook(() => useSync(options))

        expect(fetch).not.toHaveBeenCalled()
    })

    it('should not start sync without app settings', () => {
        vi.stubGlobal('fetch', vi.fn())

        const options = {
            ...defaultOptions,
            appSettings: null,
        }

        renderHook(() => useSync(options))

        // Sync should not start without settings
        expect(fetch).not.toHaveBeenCalled()
    })

    it('should update sync state when startSync is called', async () => {
        vi.stubGlobal('fetch', vi.fn((url: string) => {
            const reply = (body: unknown) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) })
            if (url.includes('/api/sync/progress')) return reply({ state: 'running', phase: 'messages', completed: 50, total: 100 })
            if (url.includes('/api/sync/queue')) return reply({ running: null, queued: [], sequence: null })
            if (url.includes('/api/sync/start')) return reply({ status: 'started', sequence_id: 's1' })
            return reply({})
        }))

        const { result } = renderHook(() => useSync(defaultOptions))

        // Wait for initial load
        await waitFor(() => {
            expect(useSyncProgressStore.getState().active).toBeDefined()
        })

        // Trigger a manual sync
        await act(async () => {
            await result.current.startSync(false, 'hinatazaka46')
        })

        // Should update progress state
        expect(useSyncProgressStore.getState().active.state).not.toBe('error')
    })

    // SD-CONTRACT-11: an invalid-service 400 must surface as an error, not be
    // mistaken for "already running" and sent into a progress poll.
    // URL-aware mock so the mount auto-sync effect doesn't consume ordered mocks.
    it('marks an invalid-service 400 as an error instead of polling', async () => {
        vi.stubGlobal('fetch', vi.fn((url: string) => {
            if (url.includes('/api/sync/start') && url.includes('service=bogus')) {
                return Promise.resolve({
                    ok: false, status: 400,
                    json: () => Promise.resolve({ detail: 'Invalid service: bogus' }),
                })
            }
            if (url.includes('/api/sync/progress')) {
                return Promise.resolve({ ok: true, json: () => Promise.resolve({ state: 'complete', total: 1, completed: 1 }) })
            }
            // any other start/verify
            return Promise.resolve({ ok: true, json: () => Promise.resolve({ status: 'started' }) })
        }))

        const { result } = renderHook(() => useSync(defaultOptions))
        await waitFor(() => expect(useSyncProgressStore.getState().active).toBeDefined())

        await act(async () => {
            await result.current.startSync(false, 'bogus')
        })

        expect(useSyncProgressStore.getState().byService['bogus']?.state).toBe('error')
        expect(useSyncProgressStore.getState().byService['bogus']?.detail).toContain('Invalid service')
    })

    it('treats a genuine "already running" 400 as a poll, not an error', async () => {
        vi.stubGlobal('fetch', vi.fn((url: string) => {
            if (url.includes('/api/sync/start') && url.includes('service=sakurazaka46')) {
                return Promise.resolve({
                    ok: false, status: 400,
                    json: () => Promise.resolve({ detail: 'Sync already running for sakurazaka46' }),
                })
            }
            if (url.includes('/api/sync/progress')) {
                return Promise.resolve({ ok: true, json: () => Promise.resolve({ state: 'running', phase: 'messages', completed: 1, total: 10 }) })
            }
            return Promise.resolve({ ok: true, json: () => Promise.resolve({ status: 'started' }) })
        }))

        const { result } = renderHook(() => useSync(defaultOptions))
        await waitFor(() => expect(useSyncProgressStore.getState().active).toBeDefined())

        await act(async () => {
            await result.current.startSync(false, 'sakurazaka46')
        })

        // Not an error — it polled the existing run rather than reporting failure.
        expect(useSyncProgressStore.getState().byService['sakurazaka46']?.state).not.toBe('error')
    })

    // C2: the backend AutoSyncScheduler owns periodic syncs; the frontend only
    // does the one-time startup sync and never schedules timers of its own.
    describe('no frontend auto-sync timers', () => {
        beforeEach(() => { vi.useFakeTimers() })
        afterEach(() => { vi.useRealTimers() })

        it.each([false, true])('does not start syncs on a timer (adaptive=%s)', async (adaptive) => {
            const fetchMock = vi.fn((url: string) => {
                if (url.includes('/api/sync/start')) {
                    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ status: 'started' }) })
                }
                if (url.includes('/api/sync/progress')) {
                    return Promise.resolve({ ok: true, json: () => Promise.resolve({ state: 'idle' }) })
                }
                return Promise.resolve({ ok: true, json: () => Promise.resolve({ interval_minutes: 1 }) })
            })
            vi.stubGlobal('fetch', fetchMock)

            renderHook(() => useSync({
                ...defaultOptions,
                appSettings: {
                    ...defaultOptions.appSettings,
                    auto_sync_enabled: true,
                    adaptive_sync_enabled: adaptive,
                    sync_interval_minutes: 1,
                },
            }))
            await act(async () => { await vi.advanceTimersByTimeAsync(0) })
            const startCalls = () => fetchMock.mock.calls.filter(([u]) => String(u).includes('/api/sync/start')).length
            const afterStartup = startCalls()
            expect(afterStartup).toBe(1)
            expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/api/sync/next_interval'))).toBe(false)

            await act(async () => { await vi.advanceTimersByTimeAsync(10 * 60 * 1000) })
            expect(startCalls()).toBe(afterStartup)
        })
    })

    it('exposes isPolling and followSync for the backend sync watcher', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
            ok: true,
            json: () => Promise.resolve({ state: 'idle' }),
        }))
        const { result } = renderHook(() => useSync({ ...defaultOptions, isAuthenticated: false }))
        expect(result.current.isPolling('hinatazaka46')).toBe(false)
        await act(async () => { result.current.followSync('hinatazaka46') })
        await waitFor(() => expect(useSyncProgressStore.getState().byService['hinatazaka46']?.state).toBe('idle'))
        expect(result.current.isPolling('hinatazaka46')).toBe(false)
    })

    describe('followSync on a backend sync that already finished', () => {
        const progressFetch = (body: Record<string, unknown>) =>
            vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
                ok: true,
                json: () => Promise.resolve({ ...body }),
            }))

        it('surfaces session expiry: modal, disconnected marking, no leftover poller', async () => {
            progressFetch({ state: 'error', run_id: 5, error_code: 'session_expired', detail: 'SESSION_EXPIRED' })
            const { result } = renderHook(() => useSync({ ...defaultOptions, isAuthenticated: false }))
            await act(async () => { result.current.followSync('hinatazaka46') })
            await waitFor(() => expect(result.current.sessionExpiredService).toBe('hinatazaka46'))
            expect(defaultOptions.markServiceDisconnected).toHaveBeenCalledWith('hinatazaka46', 'Session expired')
            expect(result.current.isPolling('hinatazaka46')).toBe(false)
            expect(result.current.showSyncModal).toBe(false)
        })

        it.each([['network', 1], ['cancelled', 1], ['session_expired', 1], ['folder_missing', 0]])(
            'tells that a run ended without completing (%s: %i), once', async (error_code, times) => {
                progressFetch({ state: 'error', run_id: 5, error_code })
                const onRunFailed = vi.fn()
                const { result } = renderHook(() => useSync({ ...defaultOptions, isAuthenticated: false, onRunFailed }))
                await act(async () => { result.current.followSync('hinatazaka46') })
                await waitFor(() => expect(useSyncProgressStore.getState().byService.hinatazaka46?.state).toBe('error'))
                expect(result.current.isPolling('hinatazaka46')).toBe(false)
                expect(onRunFailed).toHaveBeenCalledTimes(times)
                expect(result.current.syncVersion).toBe(0)
            })

        it('refreshes messages once for a run that completed unseen', async () => {
            progressFetch({ state: 'complete', run_id: 5 })
            const { result } = renderHook(() => useSync({ ...defaultOptions, isAuthenticated: false }))
            const before = result.current.syncVersion
            await act(async () => { result.current.followSync('hinatazaka46') })
            await waitFor(() => expect(result.current.syncVersion).toBe(before + 1))
            expect(result.current.isPolling('hinatazaka46')).toBe(false)
            expect(defaultOptions.markServiceDisconnected).not.toHaveBeenCalled()
        })
    })

    it('records the run_id of every handled progress response per service', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
            ok: true,
            json: () => Promise.resolve({ state: 'complete', run_id: 9 }),
        }))
        const { result } = renderHook(() => useSync({ ...defaultOptions, isAuthenticated: false }))
        expect(result.current.lastHandledRunId('hinatazaka46')).toBeUndefined()
        await act(async () => { result.current.followSync('hinatazaka46') })
        await waitFor(() => expect(result.current.lastHandledRunId('hinatazaka46')).toBe(9))
        expect(result.current.lastHandledRunId('sakurazaka46')).toBeUndefined()
    })

    describe('progress polling', () => {
        const hanging = () => vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_res, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
        }))

        afterEach(() => { vi.useRealTimers() })

        it('reads progress uncached', async () => {
            const fetchMock = vi.fn().mockResolvedValue({
                ok: true,
                json: () => Promise.resolve({ state: 'complete', run_id: 3 }),
            })
            vi.stubGlobal('fetch', fetchMock)
            const { result } = renderHook(() => useSync({ ...defaultOptions, isAuthenticated: false }))
            await act(async () => { result.current.followSync('hinatazaka46') })
            await waitFor(() => expect(result.current.lastHandledRunId('hinatazaka46')).toBe(3))
            const call = fetchMock.mock.calls.find(c => String(c[0]).startsWith('/api/sync/progress'))
            expect(call?.[1]).toMatchObject({ cache: 'no-store' })
        })

        const completeBody = { ok: true, json: () => Promise.resolve({ state: 'complete', run_id: 5 }) }

        it('a timed-out read is retried and a later answer completes the follow normally', async () => {
            vi.useFakeTimers()
            const fetchMock = hanging()
            vi.stubGlobal('fetch', fetchMock)
            const { result } = renderHook(() => useSync({ ...defaultOptions, isAuthenticated: false }))
            await act(async () => { result.current.followSync('hinatazaka46') })
            await act(async () => { await vi.advanceTimersByTimeAsync(4000) })
            expect(clientLog).toHaveBeenCalledWith('poll_timeout', { key: 'sync_progress_hinatazaka46', timeout_ms: 4000 })
            expect(clientLog).toHaveBeenCalledWith('poll_retry', { key: 'sync_progress_hinatazaka46', count: 1 })
            expect(result.current.isPolling('hinatazaka46')).toBe(true)
            fetchMock.mockResolvedValueOnce(completeBody as unknown as Response)
            await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
            expect(useSyncProgressStore.getState().byService.hinatazaka46?.state).toBe('complete')
            expect(result.current.lastHandledRunId('hinatazaka46')).toBe(5)
            expect(clientLog).not.toHaveBeenCalledWith('poll_gave_up', expect.anything())
        })

        it('a running sync survives more than MAX consecutive timeouts and then completes', async () => {
            vi.useFakeTimers()
            const running = { ok: true, json: () => Promise.resolve({ state: 'running', run_id: 6, phase: 'x', completed: 1, total: 5 }) }
            const fetchMock = vi.fn().mockResolvedValueOnce(running)
            vi.stubGlobal('fetch', fetchMock)
            const { result } = renderHook(() => useSync({ ...defaultOptions, isAuthenticated: false }))
            await act(async () => { result.current.followSync('hinatazaka46') })
            await act(async () => { await vi.advanceTimersByTimeAsync(0) })
            expect(useSyncProgressStore.getState().byService.hinatazaka46?.state).toBe('running')
            // Then the backend stops answering: 6 timed-out reads (> MAX_PROGRESS_RETRIES).
            fetchMock.mockImplementation(hanging().getMockImplementation()!)
            await act(async () => { await vi.advanceTimersByTimeAsync(1000 + 6 * 5000) })
            expect(clientLog).toHaveBeenCalledWith('poll_retry', { key: 'sync_progress_hinatazaka46', count: 3 })
            expect(clientLog).not.toHaveBeenCalledWith('poll_gave_up', expect.anything())
            expect(result.current.isPolling('hinatazaka46')).toBe(true)
            expect(useSyncProgressStore.getState().byService.hinatazaka46?.state).toBe('running')
            fetchMock.mockResolvedValue(completeBody as unknown as Response)
            await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
            expect(useSyncProgressStore.getState().byService.hinatazaka46?.state).toBe('complete')
            expect(result.current.isPolling('hinatazaka46')).toBe(false)
        })

        it('a non-running follow gives up after MAX retries and reports lost connection', async () => {
            vi.useFakeTimers()
            const fetchMock = hanging()
            vi.stubGlobal('fetch', fetchMock)
            const { result } = renderHook(() => useSync({ ...defaultOptions, isAuthenticated: false }))
            await act(async () => { result.current.followSync('hinatazaka46') })
            // 4 reads (1 + 3 retries), each 4 s timeout + 1 s spacing between.
            await act(async () => { await vi.advanceTimersByTimeAsync(4000 + 3 * 5000) })
            expect(fetchMock).toHaveBeenCalledTimes(4)
            expect(clientLog).toHaveBeenCalledWith('poll_retry', { key: 'sync_progress_hinatazaka46', count: 3 })
            expect(clientLog).toHaveBeenCalledWith('poll_gave_up', { key: 'sync_progress_hinatazaka46', count: 3 })
            expect(result.current.isPolling('hinatazaka46')).toBe(false)
            expect(useSyncProgressStore.getState().byService.hinatazaka46?.state).toBe('error')
            await act(async () => { await vi.advanceTimersByTimeAsync(20000) })
            expect(fetchMock).toHaveBeenCalledTimes(4)
        })

        it('unmounting aborts the pending request: no timeout breadcrumb, no retry, no further fetch', async () => {
            vi.useFakeTimers()
            const fetchMock = hanging()
            vi.stubGlobal('fetch', fetchMock)
            const { result, unmount } = renderHook(() => useSync({ ...defaultOptions, isAuthenticated: false }))
            await act(async () => { result.current.followSync('hinatazaka46') })
            const callsBefore = fetchMock.mock.calls.length
            unmount()
            await act(async () => { await vi.advanceTimersByTimeAsync(10000) })
            expect(fetchMock).toHaveBeenCalledTimes(callsBefore)
            expect(clientLog).not.toHaveBeenCalledWith('poll_timeout', expect.anything())
            expect(clientLog).not.toHaveBeenCalledWith('poll_retry', expect.anything())
        })
    })

    describe('startSync racing the backend sync watcher', () => {
        afterEach(() => { vi.useRealTimers() })

        function stubStartAndProgress() {
            let resolvePost: (r: unknown) => void = () => {}
            const progress = { state: 'running' as string }
            vi.stubGlobal('fetch', vi.fn((url: string) => {
                if (String(url).includes('/api/sync/start')) {
                    return new Promise(resolve => { resolvePost = resolve })
                }
                return Promise.resolve({ ok: true, json: () => Promise.resolve({ ...progress }) })
            }))
            return { progress, resolvePost: (r: unknown) => resolvePost(r) }
        }

        it('reports isPolling true while the start POST is in flight', async () => {
            const { resolvePost } = stubStartAndProgress()
            const { result } = renderHook(() => useSync({ ...defaultOptions, isAuthenticated: false }))
            expect(result.current.isPolling('hinatazaka46')).toBe(false)

            let pending: Promise<void> = Promise.resolve()
            act(() => { pending = result.current.startSync(true, 'hinatazaka46') })
            expect(result.current.isPolling('hinatazaka46')).toBe(true)

            await act(async () => {
                resolvePost({ ok: false, status: 500, json: () => Promise.resolve({ detail: 'boom' }) })
                await pending
            })
            expect(result.current.isPolling('hinatazaka46')).toBe(false)
        })

        it('closes the blocking modal when a follow lands before the start POST resolves', async () => {
            vi.useFakeTimers()
            const { progress, resolvePost } = stubStartAndProgress()
            const { result } = renderHook(() => useSync({ ...defaultOptions, isAuthenticated: false }))

            let pending: Promise<void> = Promise.resolve()
            act(() => { pending = result.current.startSync(true, 'hinatazaka46') })
            expect(result.current.showSyncModal).toBe(true)

            // Watcher-style follow (non-blocking) attaches the poller first.
            await act(async () => { result.current.followSync('hinatazaka46') })
            expect(useSyncProgressStore.getState().byService['hinatazaka46']?.state).toBe('running')

            // POST resolves afterwards: its blocking poll request must upgrade the live poller.
            await act(async () => {
                resolvePost({ ok: true, json: () => Promise.resolve({ status: 'started' }) })
                await pending
            })
            expect(result.current.showSyncModal).toBe(true)

            progress.state = 'idle'
            await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
            expect(useSyncProgressStore.getState().byService['hinatazaka46']?.state).toBe('idle')
            expect(result.current.showSyncModal).toBe(false)
            expect(result.current.isPolling('hinatazaka46')).toBe(false)
        })

        it('starts the same service once when two starts overlap', async () => {
            const { resolvePost } = stubStartAndProgress()
            const { result } = renderHook(() => useSync({ ...defaultOptions, isAuthenticated: false }))

            let first: Promise<void> = Promise.resolve()
            let second: Promise<void> = Promise.resolve()
            act(() => { first = result.current.startSync(false, 'hinatazaka46') })
            act(() => { second = result.current.startSync(true, 'hinatazaka46') })
            // The skipped blocking start still asks for the modal.
            expect(result.current.showSyncModal).toBe(true)
            expect(clientLog).toHaveBeenCalledWith('sync_start_skipped', { reason: 'starting' })

            await act(async () => {
                resolvePost({ ok: false, status: 500, json: () => Promise.resolve({ detail: 'boom' }) })
                await Promise.all([first, second])
            })
            const posts = vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes('/api/sync/start'))
            expect(posts).toHaveLength(1)
        })

        it('a skipped blocking start does not outlive a failed first start', async () => {
            const { progress, resolvePost } = stubStartAndProgress()
            const { result } = renderHook(() => useSync({ ...defaultOptions, isAuthenticated: false }))

            let first: Promise<void> = Promise.resolve()
            act(() => { first = result.current.startSync(false, 'hinatazaka46') })
            act(() => { void result.current.startSync(true, 'hinatazaka46') })
            expect(result.current.showSyncModal).toBe(true)

            await act(async () => {
                resolvePost({ ok: false, status: 500, json: () => Promise.resolve({ detail: 'boom' }) })
                await first
            })
            expect(useSyncProgressStore.getState().byService['hinatazaka46']?.state).toBe('error')

            // A later non-blocking follow must not act as the failed start's modal owner.
            progress.state = 'idle'
            await act(async () => { result.current.followSync('hinatazaka46') })
            await waitFor(() => expect(useSyncProgressStore.getState().byService['hinatazaka46']?.state).toBe('idle'))
            expect(result.current.showSyncModal).toBe(true)
        })

        it('keeps the start marked in flight while a refused start reads its answer', async () => {
            const { resolvePost } = stubStartAndProgress()
            const { result } = renderHook(() => useSync({ ...defaultOptions, isAuthenticated: false }))

            let first: Promise<void> = Promise.resolve()
            act(() => { first = result.current.startSync(false, 'hinatazaka46') })
            let readBody!: (v: unknown) => void
            await act(async () => {
                resolvePost({ ok: false, status: 500, json: () => new Promise(resolve => { readBody = resolve }) })
            })
            // The POST has answered but its body is still being read: a second start is skipped.
            expect(result.current.isPolling('hinatazaka46')).toBe(true)
            await act(async () => { await result.current.startSync(false, 'hinatazaka46') })
            const posts = vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes('/api/sync/start'))
            expect(posts).toHaveLength(1)

            await act(async () => { readBody({ detail: 'boom' }); await first })
            expect(result.current.isPolling('hinatazaka46')).toBe(false)
        })
    })

    it('should provide verifyAndFix callback', () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
            ok: true,
            json: () => Promise.resolve({}),
        }))

        const { result } = renderHook(() => useSync(defaultOptions))

        expect(typeof result.current.verifyAndFix).toBe('function')
    })

    it('should POST to the verify endpoint and open the sync modal when verifyAndFix is called', async () => {
        vi.stubGlobal('fetch', vi.fn()
            .mockResolvedValueOnce({
                ok: true,
                json: () => Promise.resolve({}),
            })
            .mockResolvedValueOnce({
                ok: true,
                json: () => Promise.resolve({ status: 'started' }),
            })
            .mockResolvedValueOnce({
                ok: true,
                json: () => Promise.resolve({ state: 'complete', total: 100, completed: 100 }),
            })
        )

        const { result } = renderHook(() => useSync(defaultOptions))

        await waitFor(() => {
            expect(useSyncProgressStore.getState().active).toBeDefined()
        })

        await act(async () => {
            await result.current.verifyAndFix('hinatazaka46')
        })

        expect(fetch).toHaveBeenCalledWith(
            '/api/sync/verify?service=hinatazaka46',
            { method: 'POST' },
        )
        expect(result.current.showSyncModal).toBe(true)
    })

    // S1 (spec 2026-11-10): the backend owns the sequence (start-all + GET /api/sync/queue);
    // the hook only displays it and never starts the services one by one itself.
    describe('sequential sync driven by the backend queue', () => {
        type Seq = {
            id: string; services: string[]; current_index: number; blocking: boolean;
            state: 'running' | 'complete' | 'cancelled'; completed: string[]; failed: string[];
            error_codes?: Record<string, string>; left_out?: { rooms: number; files: number };
        }
        function fakeBackend(services: string[], opts: { startAllStatus?: number; progress?: (svc: string) => unknown } = {}) {
            const seq: Seq = { id: 'seq1', services, current_index: 0, blocking: true, state: 'running', completed: [], failed: [] }
            const startAllBodies: unknown[] = []
            vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
                const url = String(input)
                const reply = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body })
                if (url.includes('/api/sync/start-all')) {
                    startAllBodies.push(JSON.parse(String(init?.body)))
                    if (opts.startAllStatus) return reply({ detail: 'boom' }, opts.startAllStatus)
                    return reply({ sequence_id: seq.id, results: {} })
                }
                if (url.includes('/api/sync/queue')) return reply({ running: null, queued: [], sequence: { ...seq } })
                if (url.includes('/api/sync/cancel?sequence=')) {
                    seq.state = 'cancelled'
                    return reply({ status: 'cancelled', sequence: seq.id })
                }
                if (url.includes('/api/sync/progress')) {
                    const svc = new URL(url, 'http://x').searchParams.get('service') ?? ''
                    return reply(opts.progress?.(svc) ?? { state: 'running', phase: 'syncing', completed: 1, total: 4 })
                }
                return reply({})
            }))
            const advance = (outcome: 'complete' | 'failed') => {
                const svc = seq.services[seq.current_index]
                if (outcome === 'complete') seq.completed.push(svc)
                else seq.failed.push(svc)
                if (seq.current_index < seq.services.length - 1) seq.current_index += 1
                else seq.state = 'complete'
            }
            return { seq, startAllBodies, advance }
        }
        const urls = () => vi.mocked(fetch).mock.calls.map(([url]) => String(url))
        const unconfigured = { ...defaultOptions, appSettings: { ...defaultOptions.appSettings, is_configured: false } }

        it('posts one start-all and follows the backend order to its outcome', async () => {
            const backend = fakeBackend(['nogizaka46', 'sakurazaka46', 'hinatazaka46'])
            const { result } = renderHook(() => useSync(unconfigured))
            let pending: Promise<unknown> = Promise.resolve()
            act(() => { pending = result.current.startSequentialSync(['hinatazaka46', 'sakurazaka46', 'nogizaka46']) })

            await waitFor(() => expect(result.current.sequentialSyncInfo?.currentService).toBe('nogizaka46'))
            expect(result.current.sequentialSyncInfo?.services).toEqual(['nogizaka46', 'sakurazaka46', 'hinatazaka46'])
            expect(result.current.showSyncModal).toBe(true)
            expect(backend.startAllBodies).toEqual([{ services: ['hinatazaka46', 'sakurazaka46', 'nogizaka46'], blocking: true }])

            act(() => backend.advance('complete'))
            await waitFor(() => expect(result.current.sequentialSyncInfo?.currentIndex).toBe(1))
            act(() => backend.advance('failed'))
            await waitFor(() => expect(result.current.sequentialSyncInfo?.currentService).toBe('hinatazaka46'))
            act(() => backend.advance('failed'))

            let outcome: unknown
            await act(async () => { outcome = await pending })
            expect(outcome).toEqual({ completed: 1, failed: 2, cancelled: false })
            expect(clientLog).toHaveBeenCalledWith('sync_sequence', { outcome: 'partial', count: 1 })
            expect(result.current.sequentialSyncInfo).toBeNull()
            // Never the old per-service starts.
            expect(urls().some(u => u.includes('/api/sync/start?'))).toBe(false)
        })

        it('cancel ends the whole backend sequence and shows it as stopped for a moment', async () => {
            const backend = fakeBackend(['nogizaka46', 'sakurazaka46', 'hinatazaka46'])
            const { result } = renderHook(() => useSync(unconfigured))
            let pending: Promise<unknown> = Promise.resolve()
            act(() => { pending = result.current.startSequentialSync(['sakurazaka46', 'hinatazaka46', 'nogizaka46']) })
            // 乃木坂46 completes; the user cancels while 櫻坂46 syncs.
            await waitFor(() => expect(result.current.sequentialSyncInfo?.currentService).toBe('nogizaka46'))
            act(() => backend.advance('complete'))
            await waitFor(() => expect(result.current.sequentialSyncInfo?.currentService).toBe('sakurazaka46'))
            await waitFor(() => expect(useSyncProgressStore.getState().byService['sakurazaka46']?.phase).toBe('syncing'))

            // The dialog's Cancel button calls cancelSync() with no service.
            let outcome: unknown
            await act(async () => {
                await result.current.cancelSync()
                outcome = await pending
            })
            // The counts come from the last queue read (the backend logs the same).
            expect(outcome).toEqual({ completed: 1, failed: 2, cancelled: true })
            expect(urls().filter(u => u.includes('/api/sync/cancel'))).toEqual(['/api/sync/cancel?sequence=seq1'])
            expect(useSyncProgressStore.getState().byService['sakurazaka46']?.state).toBe('error')
            expect(result.current.sequentialSyncInfo).toBeNull()
            expect(clientLog).toHaveBeenCalledWith('sync_sequence', { outcome: 'cancelled', count: 1 })
            // Stopped, not "Starting", then the dialog leaves by itself.
            expect(result.current.showSyncModal).toBe(true)
            expect(useSyncProgressStore.getState().active).toMatchObject({ state: 'error', detail_code: 'cancelled' })
            await waitFor(() => expect(result.current.showSyncModal).toBe(false), { timeout: 4000 })
        }, 10000)

        it('a sequence with a failed service ends in a failure that stays, and retry starts only that service', async () => {
            let ended = false
            const backend = fakeBackend(['sakurazaka46', 'hinatazaka46'], {
                progress: (svc) => svc === 'hinatazaka46' && ended
                    ? { state: 'complete', completed: 4, total: 4 }
                    : { state: 'running', phase: 'syncing', completed: 1, total: 4 },
            })
            const { result } = renderHook(() => useSync(unconfigured))
            let pending: Promise<unknown> = Promise.resolve()
            act(() => { pending = result.current.startSequentialSync(['sakurazaka46', 'hinatazaka46']) })
            await waitFor(() => expect(result.current.sequentialSyncInfo?.currentService).toBe('sakurazaka46'))
            backend.seq.error_codes = { sakurazaka46: 'network' }
            act(() => backend.advance('failed'))
            await waitFor(() => expect(result.current.sequentialSyncInfo?.currentService).toBe('hinatazaka46'))
            act(() => { ended = true; backend.advance('complete') })
            await act(async () => { await pending })

            // The last service's own "complete" arrives later and must not replace the result.
            await waitFor(() => expect(useSyncProgressStore.getState().byService['hinatazaka46']?.state).toBe('complete'), { timeout: 4000 })
            await act(async () => { await Promise.resolve() })
            expect(useSyncProgressStore.getState().active).toMatchObject({ state: 'error', detail_code: 'sequence_partial', failed: 1, total: 2 })
            await new Promise(resolve => setTimeout(resolve, 2100))
            expect(result.current.showSyncModal).toBe(true)

            // Its poller still runs (the fake never ends it): the button must work all the same.
            expect(result.current.isPolling('sakurazaka46')).toBe(true)
            act(() => { void result.current.retrySync() })
            expect(backend.startAllBodies).toHaveLength(2)
            expect(backend.startAllBodies[1]).toEqual({ services: ['sakurazaka46'], blocking: true })
        }, 15000)

        it('a sequence with a failure also says what the finished services left out', async () => {
            const backend = fakeBackend(['sakurazaka46', 'yodel'])
            const { result } = renderHook(() => useSync(unconfigured))
            let pending: Promise<unknown> = Promise.resolve()
            act(() => { pending = result.current.startSequentialSync(['sakurazaka46', 'yodel']) })
            await waitFor(() => expect(result.current.sequentialSyncInfo?.currentService).toBe('sakurazaka46'))
            backend.seq.error_codes = { sakurazaka46: 'network' }
            backend.seq.left_out = { rooms: 0, files: 3 }
            act(() => { backend.advance('failed'); backend.advance('complete') })
            await act(async () => { await pending })
            expect(useSyncProgressStore.getState().active).toMatchObject({
                state: 'error', detail_code: 'sequence_partial', failed: 1, total: 2,
                detail: '', detail_extra: i18n.t('sync.leftOutFiles', { count: 3 }),
            })
        }, 10000)

        it.each([
            [{ sakurazaka46: 'network', yodel: 'network' }, 'network'],
            [{ sakurazaka46: 'network', yodel: 'server_error' }, null],
        ])('when every service failed, a reason is given only if it is everyone\'s (%o)', async (codes: Record<string, string>, shown) => {
            const backend = fakeBackend(['sakurazaka46', 'yodel'])
            const { result } = renderHook(() => useSync(unconfigured))
            let pending: Promise<unknown> = Promise.resolve()
            act(() => { pending = result.current.startSequentialSync(['sakurazaka46', 'yodel']) })
            await waitFor(() => expect(result.current.sequentialSyncInfo?.currentService).toBe('sakurazaka46'))
            backend.seq.error_codes = codes
            act(() => { backend.advance('failed'); backend.advance('failed') })
            await act(async () => { await pending })
            expect(useSyncProgressStore.getState().active).toMatchObject({ state: 'error', detail_code: shown })
        }, 10000)

        it('a sequence that left rooms or files out says so and stays open', async () => {
            const backend = fakeBackend(['yodel'])
            const { result } = renderHook(() => useSync(unconfigured))
            let pending: Promise<unknown> = Promise.resolve()
            act(() => { pending = result.current.startSequentialSync(['yodel']) })
            await waitFor(() => expect(result.current.sequentialSyncInfo?.currentService).toBe('yodel'))
            backend.seq.left_out = { rooms: 2, files: 0 }
            act(() => backend.advance('complete'))
            let outcome: unknown
            await act(async () => { outcome = await pending })
            expect(outcome).toEqual({ completed: 1, failed: 0, cancelled: false, incomplete: true })
            expect(useSyncProgressStore.getState().active).toMatchObject({
                state: 'complete', detail_code: 'incomplete', detail: i18n.t('sync.leftOutRooms', { count: 2 }), detail_extra: '',
            })
            expect(clientLog).toHaveBeenCalledWith('sync_sequence', { outcome: 'partial', count: 1 })
            await new Promise(resolve => setTimeout(resolve, 2100))
            expect(result.current.showSyncModal).toBe(true)
        }, 10000)

        it('takes a service that is already polling into the sequence', async () => {
            const backend = fakeBackend(['hinatazaka46', 'sakurazaka46'])
            const { result } = renderHook(() => useSync(unconfigured))
            await act(async () => { result.current.followSync('hinatazaka46') })
            expect(result.current.isPolling('hinatazaka46')).toBe(true)

            let pending: Promise<unknown> = Promise.resolve()
            act(() => { pending = result.current.startSequentialSync(['hinatazaka46', 'sakurazaka46']) })
            await waitFor(() => expect(result.current.sequentialSyncInfo?.currentService).toBe('hinatazaka46'))
            expect(backend.startAllBodies).toEqual([{ services: ['hinatazaka46', 'sakurazaka46'], blocking: true }])
            expect(result.current.followedSequence).toEqual(['hinatazaka46', 'sakurazaka46'])
            expect(clientLog).not.toHaveBeenCalledWith('sync_start_skipped', expect.anything())

            act(() => backend.advance('complete'))
            await waitFor(() => expect(result.current.sequentialSyncInfo?.currentService).toBe('sakurazaka46'), { timeout: 3000 })
            expect(result.current.isPolling('sakurazaka46')).toBe(true)
            act(() => backend.advance('complete'))
            await act(async () => { await pending })
            // The start guard is released once the sequence is over.
            expect(result.current.sequentialSyncInfo).toBeNull()
        })

        it('follows the one service asked for to its end although it was already polling', async () => {
            const backend = fakeBackend(['hinatazaka46'])
            const { result } = renderHook(() => useSync(unconfigured))
            await act(async () => { result.current.followSync('hinatazaka46') })

            let pending: Promise<unknown> = Promise.resolve()
            act(() => { pending = result.current.startSequentialSync(['hinatazaka46']) })
            await waitFor(() => expect(backend.startAllBodies).toEqual([{ services: ['hinatazaka46'], blocking: true }]))
            act(() => backend.advance('complete'))
            let outcome: unknown
            await act(async () => { outcome = await pending })
            expect(outcome).toEqual({ completed: 1, failed: 0, cancelled: false })
        })

        it('a refused start-all settles as all failed', async () => {
            fakeBackend(['yodel'], { startAllStatus: 503 })
            const { result } = renderHook(() => useSync(unconfigured))
            let outcome: unknown
            await act(async () => { outcome = await result.current.startSequentialSync(['yodel']) })
            expect(outcome).toEqual({ completed: 0, failed: 1, cancelled: false })
            expect(clientLog).toHaveBeenCalledWith('sync_start_all_failed', { reason: 'http_503' })
            expect(clientLog).toHaveBeenCalledWith('sync_sequence', { outcome: 'none', count: 0 })
            expect(result.current.showSyncModal).toBe(true)
            expect(useSyncProgressStore.getState().active).toMatchObject({ state: 'error', detail_code: 'start_failed' })
            // Its own record too, in place of what an earlier run left.
            expect(useSyncProgressStore.getState().byService['yodel']).toMatchObject({ state: 'error', detail_code: 'start_failed' })
        })

        it('records the end of a service whose turn was over between two reads', async () => {
            const backend = fakeBackend(['nogizaka46', 'sakurazaka46', 'hinatazaka46'])
            const { result } = renderHook(() => useSync(unconfigured))
            let pending: Promise<unknown> = Promise.resolve()
            act(() => { pending = result.current.startSequentialSync(['nogizaka46', 'sakurazaka46', 'hinatazaka46']) })
            await waitFor(() => expect(result.current.sequentialSyncInfo?.currentService).toBe('nogizaka46'))
            // All three end between two reads: 櫻坂46 never had a poller.
            backend.seq.error_codes = { nogizaka46: 'network', sakurazaka46: 'refresh_failed' }
            act(() => { backend.advance('failed'); backend.advance('failed'); backend.advance('complete') })
            await act(async () => { await pending })
            expect(useSyncProgressStore.getState().byService['sakurazaka46']).toMatchObject({ state: 'error', detail_code: 'refresh_failed' })
        }, 10000)

        it('a queued service keeps its poller alive and shows its place in line', async () => {
            fakeBackend(['nogizaka46', 'yodel'], {
                progress: (svc) => svc === 'yodel'
                    ? { state: 'queued', queue_position: 1 }
                    : { state: 'running', phase: 'syncing', completed: 1, total: 4 },
            })
            const { result } = renderHook(() => useSync({ ...defaultOptions, isAuthenticated: false }))
            await act(async () => { result.current.followSync('yodel') })
            await waitFor(() => expect(useSyncProgressStore.getState().byService['yodel']?.state).toBe('queued'))
            expect(useSyncProgressStore.getState().byService['yodel']?.queue_position).toBe(1)
            expect(result.current.isPolling('yodel')).toBe(true)
        })

        it('reopens the dialog on a blocking sequence that is still running (reload)', async () => {
            fakeBackend(['nogizaka46', 'hinatazaka46'])
            const { result } = renderHook(() => useSync({ ...defaultOptions, connectedServices: [] }))
            await waitFor(() => expect(result.current.showSyncModal).toBe(true))
            await waitFor(() => expect(result.current.sequentialSyncInfo?.currentService).toBe('nogizaka46'))
            expect(clientLog).toHaveBeenCalledWith('sync_sequence_resumed', { count: 2 })
        })

        it('the startup sync sends a single non-blocking start-all, not one start per service', async () => {
            const backend = fakeBackend(['nogizaka46', 'hinatazaka46'])
            vi.mocked(fetch).mockImplementationOnce(async () => ({ ok: true, status: 200, json: async () => ({ running: null, queued: [], sequence: null }) }) as unknown as Response)
            renderHook(() => useSync({ ...defaultOptions, connectedServices: ['hinatazaka46', 'nogizaka46'] }))
            await waitFor(() => expect(backend.startAllBodies).toHaveLength(1))
            expect(backend.startAllBodies[0]).toEqual({ services: ['hinatazaka46', 'nogizaka46'], blocking: false })
            expect(urls().some(u => u.includes('/api/sync/start?'))).toBe(false)
        })
    })

    // --- release v0.4.2 review follow-ups ------------------------------------
    describe('review follow-ups', () => {
        const reply = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body })
        const urls = () => vi.mocked(fetch).mock.calls.map(([url]) => String(url))
        const unconfigured = { ...defaultOptions, appSettings: { ...defaultOptions.appSettings, is_configured: false } }

        it('a verify queued behind a sync of the same service waits for its own result', async () => {
            const steps = [
                { state: 'running', phase: 'syncing', job_kind: 'sync', completed: 1, total: 4 },
                { state: 'complete', job_kind: 'sync', completed: 4, total: 4 },
                { state: 'running', phase: 'verifying', job_kind: 'verify', completed: 1, total: 2 },
                { state: 'complete', job_kind: 'verify', completed: 2, total: 2, result: { members: 1, checked: 3, missing: 0, repaired: 0, failed: 0, still_missing: 0 } },
            ]
            let i = 0
            vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
                const url = String(input)
                if (url.includes('/api/sync/verify')) return reply({ status: 'queued', position: 1 })
                if (url.includes('/api/sync/progress')) return reply(steps[Math.min(i++, steps.length - 1)])
                return reply({})
            }))
            const { result } = renderHook(() => useSync({ ...defaultOptions, isAuthenticated: false }))
            await act(async () => { await result.current.verifyAndFix('hinatazaka46') })
            await waitFor(() => expect(useSyncProgressStore.getState().byService['hinatazaka46']?.result).toBeTruthy(), { timeout: 8000 })
            // The sync's completion did not end it; the verify findings are shown.
            expect(useSyncProgressStore.getState().byService['hinatazaka46']?.state).toBe('complete')
            expect(result.current.showSyncModal).toBe(true)
        }, 15000)

        /** Answers the progress reads with `steps` in order (the last one repeats). */
        const stubSteps = (steps: unknown[], verify: unknown = reply({ status: 'queued', position: 1 })) => {
            let i = 0
            vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
                const url = String(input)
                if (url.includes('/api/sync/verify')) return verify
                if (url.includes('/api/sync/progress')) return reply(steps[Math.min(i++, steps.length - 1)])
                return reply({})
            }))
        }
        const progressOf = (service: string) => useSyncProgressStore.getState().byService[service]

        it('a verify queued behind a sync that fails keeps waiting for its own result', async () => {
            stubSteps([
                { state: 'error', job_kind: 'sync', detail: 'boom' },
                { state: 'complete', job_kind: 'verify', completed: 2, total: 2, result: { members: 1, checked: 3, missing: 0, repaired: 0, failed: 0, still_missing: 0 } },
            ])
            const { result } = renderHook(() => useSync({ ...defaultOptions, isAuthenticated: false }))
            await act(async () => { await result.current.verifyAndFix('hinatazaka46') })
            await waitFor(() => expect(progressOf('hinatazaka46')?.state).toBe('queued'))
            expect(result.current.showSyncModal).toBe(true)
            await waitFor(() => expect(progressOf('hinatazaka46')?.result).toBeTruthy(), { timeout: 8000 })
            expect(result.current.showSyncModal).toBe(true)
        }, 15000)

        it.each([
            ['its own error', { state: 'error', job_kind: 'verify', detail: 'boom' }, null],
            ['an error with no job kind', { state: 'error', detail: 'boom' }, null],
            ['a lost session of the sync before it', { state: 'error', job_kind: 'sync', error_code: 'session_expired' }, 'hinatazaka46'],
        ])('a waiting verify ends on %s', async (_name, step, expired) => {
            stubSteps([step])
            const { result } = renderHook(() => useSync({ ...defaultOptions, isAuthenticated: false }))
            await act(async () => { await result.current.verifyAndFix('hinatazaka46') })
            await waitFor(() => expect(progressOf('hinatazaka46')?.state).toBe('error'))
            // A failure stays until the user closes it; a lost session gives way to its sign-in dialog.
            await waitFor(() => expect(result.current.showSyncModal).toBe(expired === null))
            expect(result.current.isPolling('hinatazaka46')).toBe(false)
            expect(result.current.sessionExpiredService).toBe(expired)
        })

        it('a failed sync stays on screen with its code, never the backend text, and can start again', async () => {
            stubSteps([{ state: 'error', job_kind: 'sync', error_code: 'network', detail: 'Cannot connect to host' }])
            const { result } = renderHook(() => useSync({ ...defaultOptions, isAuthenticated: false }))
            await act(async () => { await result.current.startSync(true, 'hinatazaka46', true) })
            await waitFor(() => expect(useSyncProgressStore.getState().active).toMatchObject({ state: 'error', detail_code: 'network' }))
            expect(JSON.stringify(useSyncProgressStore.getState())).not.toContain('Cannot connect')
            expect(result.current.showSyncModal).toBe(true)

            await act(async () => { await result.current.retrySync() })
            const starts = urls().filter(u => u.includes('/api/sync/start?'))
            expect(starts).toEqual(Array(2).fill('/api/sync/start?service=hinatazaka46&force_resync=true'))
        })

        it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
            ['a failed sync', { state: 'error', job_kind: 'sync', error_code: 'network' }, { state: 'error', detail_code: 'network' }],
            ['a partial sync', { state: 'complete', job_kind: 'sync', left_out: { rooms: 1, files: 0 } }, { state: 'complete', detail_code: 'incomplete' }],
        ])('%s stays on screen while a background sync runs and completes, until it is closed', async (_name, end, shown) => {
            const steps: unknown[] = [end]
            stubSteps(steps)
            const { result } = renderHook(() => useSync({ ...defaultOptions, isAuthenticated: false }))
            await act(async () => { await result.current.startSync(true, 'hinatazaka46') })
            await waitFor(() => expect(useSyncProgressStore.getState().active).toMatchObject(shown))
            await waitFor(() => expect(result.current.isPolling('hinatazaka46')).toBe(false))

            // The scheduler syncs the same service; the watcher follows it.
            steps.push({ state: 'running', phase: 'syncing', job_kind: 'sync', completed: 1, total: 4 }, { state: 'complete', job_kind: 'sync', completed: 4, total: 4 })
            await act(async () => { result.current.followSync('hinatazaka46') })
            await waitFor(() => expect(progressOf('hinatazaka46')?.state).toBe('running'))
            expect(useSyncProgressStore.getState().active).toMatchObject(shown)
            await waitFor(() => expect(progressOf('hinatazaka46')).toMatchObject({ state: 'complete', completed: 4 }), { timeout: 4000 })
            await act(async () => { await Promise.resolve() })
            expect(useSyncProgressStore.getState().active).toMatchObject(shown)
            expect(result.current.showSyncModal).toBe(true)

            act(() => result.current.setShowSyncModal(false))
            expect(useSyncProgressStore.getState().active).toMatchObject({ state: 'complete', completed: 4 })
        }, 10000)

        it('a sync that left rooms and files out ends with their counts and stays open', async () => {
            stubSteps([{ state: 'complete', job_kind: 'sync', completed: 9, total: 9, left_out: { rooms: 1, files: 3 } }])
            const { result } = renderHook(() => useSync({ ...defaultOptions, isAuthenticated: false }))
            await act(async () => { await result.current.startSync(true, 'hinatazaka46') })
            await waitFor(() => expect(progressOf('hinatazaka46')).toMatchObject({
                state: 'complete', detail_code: 'incomplete',
                detail: i18n.t('sync.leftOutRooms', { count: 1 }), detail_extra: i18n.t('sync.leftOutFiles', { count: 3 }),
            }))
            await new Promise(resolve => setTimeout(resolve, 2100))
            expect(result.current.showSyncModal).toBe(true)
        }, 10000)

        it('a stopped sync stays "stopped" until the dialog closes, whatever the tracker says next', async () => {
            stubSteps([{ state: 'running', phase: 'syncing', job_kind: 'sync', completed: 1, total: 4 }])
            const { result } = renderHook(() => useSync({ ...defaultOptions, isAuthenticated: false }))
            await act(async () => { await result.current.startSync(true, 'hinatazaka46') })
            await waitFor(() => expect(progressOf('hinatazaka46')?.phase).toBe('syncing'))
            await act(async () => { await result.current.cancelSync() })
            // The cancel resets the backend tracker to idle, and the watcher follows that.
            await act(async () => { setServiceProgress({ hinatazaka46: { state: 'idle' } }) })
            expect(useSyncProgressStore.getState().active).toMatchObject({ state: 'error', detail_code: 'cancelled' })
            await waitFor(() => expect(result.current.showSyncModal).toBe(false), { timeout: 4000 })
            expect(useSyncProgressStore.getState().active.state).toBe('idle')
        }, 10000)

        it.each<[string, Record<string, unknown>, () => string]>([
            ['the start', { phase: 'starting', phase_name: 'Starting', detail: 'Initializing...', detail_code: 'initializing' }, (): string => i18n.t('sync.initializing')],
            ['the media scan', { phase: 'starting', phase_name: 'Starting', detail_code: 'scanning_media' }, (): string => i18n.t('sync.scanningMedia')],
            ['downloads', { phase: 'downloading', phase_number: 3, completed: 1234, total: 2000 }, (): string => `1,234 ${i18n.t('sync.files')}`],
            ['a member', { phase: 'verifying', completed: 1, detail: '月丘 みのり' }, (): string => '月丘 みのり'],
        ])('words the detail of %s in the UI language', async (_name, step, expected) => {
            await i18n.changeLanguage('ja')
            try {
                stubSteps([{ state: 'running', speed_unit: 'files', ...step }])
                const { result } = renderHook(() => useSync({ ...defaultOptions, isAuthenticated: false }))
                await act(async () => { result.current.followSync('hinatazaka46') })
                await waitFor(() => expect(progressOf('hinatazaka46')?.state).toBe('running'))
                expect(progressOf('hinatazaka46')?.detail).toBe(expected())
                expect(progressOf('hinatazaka46')?.phase_name).toBeUndefined()
                expect(progressOf('hinatazaka46')?.speed_unit).toBe(i18n.t('sync.files'))
            } finally {
                await i18n.changeLanguage('en')
            }
        })

        it('keeps how many files were already saved when a run resumes, and 0 when it does not say', async () => {
            stubSteps([{ state: 'running', phase: 'resuming', phase_number: 1, completed: 70, total: 100, resumed: 60 }])
            const { result } = renderHook(() => useSync({ ...defaultOptions, isAuthenticated: false }))
            await act(async () => { result.current.followSync('hinatazaka46') })
            await waitFor(() => expect(progressOf('hinatazaka46')).toMatchObject({ phase: 'resuming', completed: 70, resumed: 60 }))
            stubSteps([{ state: 'running', phase: 'syncing', phase_number: 2, completed: 1, total: 5 }])
            await waitFor(() => expect(progressOf('hinatazaka46')).toMatchObject({ phase: 'syncing', resumed: 0 }), { timeout: 4000 })
        })

        it('a refused verify does not make the next sync look like another job', async () => {
            stubSteps([{ state: 'complete', job_kind: 'sync', completed: 1, total: 1 }], reply({ detail: 'refused' }, 503))
            const { result } = renderHook(() => useSync({ ...defaultOptions, isAuthenticated: false }))
            await act(async () => { await result.current.verifyAndFix('hinatazaka46') })
            await act(async () => { result.current.followSync('hinatazaka46') })
            await waitFor(() => expect(progressOf('hinatazaka46')?.state).toBe('complete'))
        })

        it('a verify ended by an unknown state does not make the next sync look like another job', async () => {
            stubSteps([
                { state: 'unheard-of', job_kind: 'verify', detail: 'boom' },
                { state: 'complete', job_kind: 'sync', completed: 1, total: 1 },
            ])
            const { result } = renderHook(() => useSync({ ...defaultOptions, isAuthenticated: false }))
            await act(async () => { await result.current.verifyAndFix('hinatazaka46') })
            await waitFor(() => expect(progressOf('hinatazaka46')?.state).toBe('error'))
            await act(async () => { result.current.followSync('hinatazaka46') })
            await waitFor(() => expect(progressOf('hinatazaka46')?.state).toBe('complete'))
        })

        it('the first full history scan reaches the user as its localised line', async () => {
            stubSteps([{ state: 'running', phase: 'syncing', job_kind: 'sync', completed: 0, total: 4, detail: '架空の部屋🌸', detail_code: 'scanning_history' }])
            const { result } = renderHook(() => useSync({ ...defaultOptions, isAuthenticated: false }))
            await act(async () => { result.current.followSync('hinatazaka46') })
            await waitFor(() => expect(progressOf('hinatazaka46')?.detail).toBe('架空の部屋🌸'))
            const line = getSyncDetail(progressOf('hinatazaka46')!, (key) => i18n.t(key), '')
            expect(line).toBe(`${i18n.t('sync.scanningHistory')} · 架空の部屋🌸`)
        })

        it('a sequence that disappears from the backend is reported as lost, not complete', async () => {
            let reads = 0
            vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
                const url = String(input)
                if (url.includes('/api/sync/start-all')) return reply({ sequence_id: 'seq1', results: {} })
                if (url.includes('/api/sync/queue')) {
                    reads += 1
                    return reply(reads === 1
                        ? { sequence: { id: 'seq1', services: ['yodel'], current_index: 0, blocking: true, state: 'running', completed: [], failed: [] } }
                        : { sequence: null })
                }
                return reply({ state: 'running', phase: 'syncing', completed: 0, total: 1 })
            }))
            const { result } = renderHook(() => useSync(unconfigured))
            let outcome: unknown
            await act(async () => { outcome = await result.current.startSequentialSync(['yodel']) })
            expect(outcome).toEqual({ completed: 0, failed: 1, cancelled: false, lost: true })
            expect(clientLog).toHaveBeenCalledWith('sync_sequence', { outcome: 'lost', count: 0 })
            expect(useSyncProgressStore.getState().active.state).toBe('error')
        })

        it('keeps the lost-connection error when the active service has a progress entry of its own', async () => {
            setServiceProgress({ hinatazaka46: { state: 'complete' } })
            let reads = 0
            vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
                const url = String(input)
                if (url.includes('/api/sync/start-all')) return reply({ sequence_id: 'seq1', results: {} })
                if (url.includes('/api/sync/queue')) {
                    reads += 1
                    return reply(reads === 1
                        ? { sequence: { id: 'seq1', services: ['yodel'], current_index: 0, blocking: true, state: 'running', completed: [], failed: [] } }
                        : { sequence: null })
                }
                return reply({ state: 'running', phase: 'syncing', completed: 0, total: 1 })
            }))
            const { result } = renderHook(() => useSync(unconfigured))
            await act(async () => { await result.current.startSequentialSync(['yodel']) })
            // Let the commit-time effects and follower microtasks settle.
            await act(async () => { await Promise.resolve() })
            expect(useSyncProgressStore.getState().active.state).toBe('error')
            expect(useSyncProgressStore.getState().active.detail).toBe(i18n.t('sync.lostConnection'))
        })

        it.each([
            [500, {}, 'http_500'],
            [200, { status: 'not_found' }, 'not_found'],
        ])('a cancel that did not take effect leaves a breadcrumb (%s)', async (status, body, reason) => {
            vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
                const url = String(input)
                if (url.includes('/api/sync/cancel')) return reply(body, status)
                return reply({ state: 'running', phase: 'syncing', completed: 1, total: 4 })
            }))
            const { result } = renderHook(() => useSync({ ...defaultOptions, isAuthenticated: false }))
            await act(async () => { await result.current.cancelSync('yodel') })
            expect(clientLog).toHaveBeenCalledWith('sync_cancel_failed', { target: 'service', reason })
        })

        it('a cancel pressed while the start-all is in flight cancels the sequence once it exists', async () => {
            let answer!: (r: unknown) => void
            vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
                const url = String(input)
                if (url.includes('/api/sync/start-all')) return new Promise(resolve => { answer = resolve })
                return Promise.resolve(reply({ status: 'cancelled' }))
            }))
            const { result } = renderHook(() => useSync(unconfigured))
            let pending: Promise<unknown> = Promise.resolve()
            act(() => { pending = result.current.startSequentialSync(['nogizaka46', 'yodel']) })
            await act(async () => { await result.current.cancelSync() })
            let outcome: unknown
            await act(async () => {
                answer(reply({ sequence_id: 'seq9', results: {} }))
                outcome = await pending
            })
            expect(outcome).toEqual({ completed: 0, failed: 2, cancelled: true })
            expect(urls().filter(u => u.includes('/api/sync/cancel'))).toEqual(['/api/sync/cancel?sequence=seq9'])
            expect(urls().some(u => u.includes('/api/sync/queue'))).toBe(false)
        })

        it('a second sequential start joins the running one', async () => {
            let answer!: (r: unknown) => void
            vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
                const url = String(input)
                if (url.includes('/api/sync/start-all')) return new Promise(resolve => { answer = resolve })
                return Promise.resolve(reply({ sequence: { id: 's', services: ['yodel'], current_index: 0, blocking: true, state: 'complete', completed: ['yodel'], failed: [] } }))
            }))
            const { result } = renderHook(() => useSync(unconfigured))
            let first: Promise<unknown> = Promise.resolve()
            let second: Promise<unknown> = Promise.resolve()
            act(() => {
                first = result.current.startSequentialSync(['yodel'])
                second = result.current.startSequentialSync(['yodel', 'nogizaka46'])
            })
            expect(second).toBe(first)
            await act(async () => { answer(reply({ sequence_id: 's', results: {} })); await first })
            expect(urls().filter(u => u.includes('/api/sync/start-all'))).toHaveLength(1)
        })

        /** A backend whose start-all only records the request; its queue is empty. */
        const recordStarts = () => {
            const bodies: unknown[] = []
            vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
                const url = String(input)
                if (url.includes('/api/sync/start-all')) { bodies.push(JSON.parse(String(init?.body))); return reply({ sequence_id: 's1', results: {} }) }
                if (url.includes('/api/sync/queue')) return reply({ running: null, queued: [], sequence: null })
                return reply({ state: 'running', phase: 'syncing', completed: 0, total: 1 })
            }))
            return bodies
        }

        it('groups handed to the gate are not started by the start-up effect', async () => {
            const bodies = recordStarts()
            const options = { ...defaultOptions, connectedServices: ['hinatazaka46', 'yodel'], gatedServices: ['hinatazaka46'] }
            const { result, rerender } = renderHook((props: typeof defaultOptions) => useSync(props), { initialProps: options })
            await waitFor(() => expect(bodies).toEqual([{ services: ['yodel'], blocking: false }]))
            expect(result.current.showSyncModal).toBe(false)

            // Let go by the gate without a first sync of its own (an earlier one was complete): it syncs now.
            rerender({ ...options, gatedServices: [] })
            await waitFor(() => expect(bodies).toHaveLength(2))
            expect(bodies[1]).toEqual({ services: ['hinatazaka46'], blocking: false })
        })

        it('nothing starts while automatic starts are held; the start follows when they are let go', async () => {
            const bodies = recordStarts()
            const options = { ...defaultOptions, holdAutomaticStarts: 'folder_missing' as const }
            const held = () => vi.mocked(clientLog).mock.calls.filter(([, fields]) => fields?.reason === 'folder_missing')
            const { rerender } = renderHook((props: typeof defaultOptions) => useSync(props), { initialProps: options as typeof defaultOptions })
            await waitFor(() => expect(clientLog).toHaveBeenCalledWith('sync_start_skipped', { reason: 'folder_missing', count: 1 }))
            // The effect runs again during the same hold: no second breadcrumb.
            rerender({ ...options, gatedServices: [] })
            expect(held()).toHaveLength(1)
            expect(bodies).toEqual([])

            // Undecided again: still nothing.
            rerender({ ...options, holdAutomaticStarts: 'checking' })
            expect(bodies).toEqual([])
            rerender({ ...options, holdAutomaticStarts: null })
            await waitFor(() => expect(bodies).toEqual([{ services: ['hinatazaka46'], blocking: false }]))
        })

        it('a start refused for the missing folder is made once more after that hold, and only after it', async () => {
            const bodies: unknown[] = []
            let missing = true
            const onFolderMissing = vi.fn()
            vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
                const url = String(input)
                if (url.includes('/api/sync/start-all')) {
                    bodies.push(JSON.parse(String(init?.body)))
                    return missing ? reply({ code: 'folder_missing' }, 409) : reply({ sequence_id: 's1', results: {} })
                }
                if (url.includes('/api/sync/queue')) return reply({ running: null, queued: [], sequence: null })
                return reply({ state: 'running', phase: 'syncing', completed: 0, total: 1 })
            }))
            const options = { ...defaultOptions, onFolderMissing }
            const { rerender } = renderHook((props: typeof options) => useSync(props), { initialProps: options })
            await waitFor(() => expect(onFolderMissing).toHaveBeenCalledTimes(1))
            await act(async () => {})
            // Refused, but the gate says nothing of a missing folder: no second try.
            rerender({ ...options, gatedServices: [] })
            expect(bodies).toHaveLength(1)

            rerender({ ...options, holdAutomaticStarts: 'folder_missing' })
            expect(bodies).toHaveLength(1)
            missing = false
            rerender({ ...options, holdAutomaticStarts: null })
            await waitFor(() => expect(bodies).toHaveLength(2))
            expect(bodies[1]).toEqual({ services: ['hinatazaka46'], blocking: false })
            rerender({ ...options, holdAutomaticStarts: 'folder_missing' })
            rerender({ ...options, holdAutomaticStarts: null })
            await act(async () => {})
            expect(bodies).toHaveLength(2)
        })

        it('a sequence from before a reload is found although the window renders meanwhile', async () => {
            let answerQueue!: (r: unknown) => void
            vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => String(input).includes('/api/sync/queue')
                ? new Promise(resolve => { answerQueue = resolve })
                : Promise.resolve(reply({ state: 'running', phase: 'syncing', completed: 0, total: 1 }))))
            const options = { ...defaultOptions, gatedServices: ['hinatazaka46'] }
            const { result, rerender } = renderHook((props: typeof defaultOptions) => useSync(props), { initialProps: options })
            // A new callback on each render, as App passes it.
            rerender({ ...options, onSyncComplete: vi.fn() })
            expect(result.current.resumeChecked).toBe(false)
            await act(async () => {
                answerQueue(reply({ sequence: { id: 's1', services: ['hinatazaka46'], current_index: 0, blocking: true, state: 'running', completed: [], failed: [] } }))
            })
            await waitFor(() => expect(result.current.resumeChecked).toBe(true))
            expect(result.current.followedSequence).toEqual(['hinatazaka46'])
            expect(result.current.showSyncModal).toBe(true)
            expect(urls().some(u => u.includes('/api/sync/start'))).toBe(false)
        })

        it('a queue that cannot be read is logged and does not hold back the start-up sync', async () => {
            const starts: unknown[] = []
            vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
                const url = String(input)
                if (url.includes('/api/sync/queue')) return reply({ detail: 'boom' }, 503)
                if (url.includes('/api/sync/start-all')) {
                    starts.push(JSON.parse(String(init?.body)))
                    return reply({ sequence_id: 's1', results: {} })
                }
                return reply({ state: 'running', phase: 'syncing', completed: 0, total: 1 })
            }))
            renderHook(() => useSync(defaultOptions))
            await waitFor(() => expect(starts).toEqual([{ services: defaultOptions.connectedServices, blocking: false }]))
            expect(clientLog).toHaveBeenCalledWith('poll_failed', { key: 'sync_queue_resume', error_code: 503 })
        })

        it('a refused background start-all marks each service as failed to start', async () => {
            vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
                const url = String(input)
                if (url.includes('/api/sync/start-all')) return reply({ detail: 'boom' }, 503)
                if (url.includes('/api/sync/queue')) return reply({ sequence: null })
                return reply({})
            }))
            renderHook(() => useSync({ ...defaultOptions, connectedServices: ['hinatazaka46', 'yodel'] }))
            await waitFor(() => expect(useSyncProgressStore.getState().byService['yodel']?.state).toBe('error'))
            expect(useSyncProgressStore.getState().byService['hinatazaka46']?.state).toBe('error')
            expect(clientLog).toHaveBeenCalledWith('sync_start_all_failed', { reason: 'http_503' })
        })
    })

    describe('one start per service (Plan C ledger C-T10)', () => {
        const reply = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body })
        const urls = () => vi.mocked(fetch).mock.calls.map(([url]) => String(url))

        it('a start already in flight for a new login is not queued again by the start-up sync', async () => {
            let answerStart: (v: unknown) => void = () => {}
            vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
                const url = String(input)
                if (url.includes('/api/sync/start?')) return new Promise(resolve => { answerStart = resolve })
                if (url.includes('/api/sync/queue')) return reply({ running: null, queued: [], sequence: null })
                if (url.includes('/api/sync/start-all')) return reply({ sequence_id: 's', results: {} })
                return reply({ state: 'running', phase: 'syncing', completed: 0, total: 1 })
            }))
            const { result, rerender } = renderHook((props: typeof defaultOptions) => useSync(props), {
                initialProps: { ...defaultOptions, connectedServices: [] as string[] },
            })
            act(() => { void result.current.startSync(false, 'hinatazaka46') })
            rerender({ ...defaultOptions, connectedServices: ['hinatazaka46'] })
            await waitFor(() => expect(clientLog).toHaveBeenCalledWith('sync_start_skipped', { reason: 'starting', count: 1 }))
            expect(urls().filter(u => u.includes('/api/sync/start-all'))).toHaveLength(0)
            await act(async () => { answerStart(reply({})) })
        })

        it('a start-all in flight makes a later startSync for the same service a no-op', async () => {
            let answerAll: (v: unknown) => void = () => {}
            vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
                const url = String(input)
                if (url.includes('/api/sync/start-all')) return new Promise(resolve => { answerAll = resolve })
                if (url.includes('/api/sync/queue')) return reply({ running: null, queued: [], sequence: null })
                return reply({ state: 'running', phase: 'syncing', completed: 0, total: 1 })
            }))
            const { result } = renderHook(() => useSync({ ...defaultOptions, isAuthenticated: false }))
            act(() => { void result.current.startSyncAllServices(false) })
            await act(async () => { await result.current.startSync(false, 'hinatazaka46') })
            expect(urls().some(u => u.includes('/api/sync/start?'))).toBe(false)
            expect(clientLog).toHaveBeenCalledWith('sync_start_skipped', { reason: 'starting' })
            await act(async () => { answerAll(reply({ sequence_id: 's', results: {} })) })
        })
    })
})
