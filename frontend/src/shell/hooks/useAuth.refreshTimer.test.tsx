import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import type { ReactNode } from 'react'
import { AuthProvider, useAuth } from '../context/AuthContext'

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }))
import { clientLog } from '../../utils/clientLog'

vi.mock('../../store/appStore', () => {
    const state = { activeService: null, setActiveService: vi.fn() }
    const useAppStore = Object.assign((select: (s: unknown) => unknown) => select(state), { getState: () => state })
    return { useAppStore }
})

const SVC = 'hinatazaka46'
const MIN = 60_000

type Status = { authenticated: boolean; token_expired?: boolean; session_expired?: boolean; expires_at?: number }
type Refresh = { status: string; remaining_seconds: number; refreshed?: boolean } | { http: number } | Error

/** The backend: /status answers `statuses` in order (the last repeats), the renewal always answers `refresh`. */
function stubBackend(refresh: Refresh, ...statuses: Array<Status | { http: number } | Error>) {
    let statusCalls = 0
    let refreshCalls = 0
    vi.stubGlobal('fetch', vi.fn((url: string) => {
        if (url === '/api/auth/status') {
            const answer = statuses[Math.min(statusCalls, statuses.length - 1)]
            statusCalls += 1
            if (answer instanceof Error) return Promise.reject(answer)
            if ('http' in answer) {
                return Promise.resolve({ ok: false, status: answer.http, json: () => Promise.resolve({ detail: 'x' }) })
            }
            return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ services: { [SVC]: answer } }) })
        }
        refreshCalls += 1
        if (refresh instanceof Error) return Promise.reject(refresh)
        if ('http' in refresh) {
            return Promise.resolve({ ok: false, status: refresh.http, json: () => Promise.resolve({ detail: 'x' }) })
        }
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(refresh) })
    }))
    return { statusCalls: () => statusCalls, refreshCalls: () => refreshCalls }
}

const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

const becomeVisible = () => act(async () => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(0)
})

async function mount() {
    const { result } = renderHook(() => useAuth(), {
        wrapper: ({ children }: { children: ReactNode }) => <AuthProvider>{children}</AuthProvider>,
    })
    await advance(0)
    expect(result.current.isServiceConnected(SVC)).toBe(true)
    return result
}

describe('useAuth: the timer that renews the sign-in', () => {
    let connected: Status
    const dead: Status = { authenticated: false, session_expired: true }

    beforeEach(() => {
        vi.useFakeTimers()
        vi.mocked(clientLog).mockClear()
        vi.spyOn(Math, 'random').mockReturnValue(0) // no jitter
        vi.spyOn(console, 'error').mockImplementation(() => {})
        // 11 minutes left: the renewal (10 min before expiry) is due after one minute.
        connected = { authenticated: true, expires_at: Math.floor(Date.now() / 1000) + 11 * 60 }
    })
    afterEach(() => {
        vi.useRealTimers()
        vi.unstubAllGlobals()
        vi.restoreAllMocks()
    })

    it.each<[string, Refresh]>([
        ['error', { status: 'error', remaining_seconds: 0 }],
        ['skipped', { status: 'skipped', remaining_seconds: 0 }],
        ['refresh_failed', { status: 'refresh_failed', remaining_seconds: 300 }],
        ['unknown_status', { status: 'something_new', remaining_seconds: 300 }],
        ['call_failed', { http: 500 }],
        ['call_failed', new TypeError('Failed to fetch')],
    ])('%s: a session the status calls expired is shown as lost', async (reason, refresh) => {
        const backend = stubBackend(refresh, connected, dead)
        const result = await mount()
        await advance(MIN)
        expect(backend.statusCalls()).toBe(2)
        expect(result.current.isServiceConnected(SVC)).toBe(false)
        expect(result.current.isServiceDisconnected(SVC)).toBe(true)
        expect(clientLog).toHaveBeenCalledWith('auth_recheck_failed', { service: SVC, phase: 'refresh', reason })
        await advance(30 * MIN)
        expect(backend.refreshCalls()).toBe(1) // no more renewals for a lost session
    })

    it.each<[string, Refresh]>([
        ['error', { status: 'error', remaining_seconds: 0 }],
        ['skipped', { status: 'skipped', remaining_seconds: 300 }],
        ['refresh_failed', { status: 'refresh_failed', remaining_seconds: 300 }],
        ['a failed call', new TypeError('Failed to fetch')],
    ])('%s: a first failure the status does not call expired keeps the group signed in, and it is tried again', async (_name, refresh) => {
        const backend = stubBackend(refresh, connected)
        const result = await mount()
        await advance(MIN)
        expect(backend.refreshCalls()).toBe(1)
        expect(result.current.isServiceConnected(SVC)).toBe(true)
        expect(result.current.isServiceDisconnected(SVC)).toBe(false)
        await advance(MIN)
        expect(backend.refreshCalls()).toBe(2)
    })

    it('error: an expired token the backend will retry reads as renewing, not lost', async () => {
        stubBackend({ status: 'error', remaining_seconds: 0 }, connected, { authenticated: false, token_expired: true })
        const result = await mount()
        await advance(MIN)
        expect(result.current.isServiceRenewing(SVC)).toBe(true)
        expect(result.current.isServiceDisconnected(SVC)).toBe(false)
    })

    it('error with the status unreachable too: keeps the group as it is and tries again', async () => {
        const backend = stubBackend({ status: 'error', remaining_seconds: 0 }, connected, new Error('offline'))
        const result = await mount()
        await advance(5 * MIN)
        expect(backend.refreshCalls()).toBe(5)
        expect(result.current.isServiceConnected(SVC)).toBe(true)
        expect(result.current.isAuthenticated).toBe(true)
    })

    it('error with a status answer that is not 2xx: keeps the group as it is', async () => {
        stubBackend({ status: 'error', remaining_seconds: 0 }, connected, { http: 500 })
        const result = await mount()
        await advance(MIN)
        expect(result.current.isServiceConnected(SVC)).toBe(true)
        expect(result.current.isAuthenticated).toBe(true)
    })

    it('a lost group that the backend recovers by itself (it was only offline) is connected again', async () => {
        const recovered: Status = { authenticated: true, expires_at: Math.floor(Date.now() / 1000) + 2 * 3600 }
        const backend = stubBackend({ status: 'error', remaining_seconds: 0 }, connected, dead, dead, recovered)
        const result = await mount()
        await advance(MIN)
        expect(result.current.isServiceDisconnected(SVC)).toBe(true)
        await advance(10 * MIN)
        expect(backend.statusCalls()).toBe(2) // slow: not before the backend's own retry is due
        await advance(MIN)
        expect(backend.statusCalls()).toBe(3)
        expect(result.current.isServiceDisconnected(SVC)).toBe(true)
        await advance(11 * MIN)
        expect(result.current.isServiceConnected(SVC)).toBe(true)
        expect(result.current.getServiceError(SVC)).toBeNull()
        expect(result.current.getScheduledRefreshServices()).toEqual([SVC]) // renewals go on
        const after = backend.statusCalls()
        await advance(30 * MIN)
        expect(backend.statusCalls()).toBe(after) // nothing is lost: no more re-checks
    })

    it('a lost group is read again when the window becomes visible', async () => {
        stubBackend({ status: 'error', remaining_seconds: 0 }, connected, dead, connected)
        const result = await mount()
        await advance(MIN)
        expect(result.current.isServiceDisconnected(SVC)).toBe(true)
        await becomeVisible()
        expect(result.current.isServiceConnected(SVC)).toBe(true)
    })

    it('a failed re-check of a lost group changes nothing and the next one still comes', async () => {
        stubBackend({ status: 'error', remaining_seconds: 0 }, connected, dead, new Error('offline'), connected)
        const result = await mount()
        await advance(MIN)
        await advance(11 * MIN)
        expect(result.current.isServiceDisconnected(SVC)).toBe(true)
        await advance(11 * MIN)
        expect(result.current.isServiceConnected(SVC)).toBe(true)
    })

    it('no_token: the group is signed out without asking the status', async () => {
        const backend = stubBackend({ status: 'no_token', remaining_seconds: 0 }, connected)
        const result = await mount()
        await advance(MIN)
        expect(result.current.isServiceDisconnected(SVC)).toBe(true)
        expect(backend.statusCalls()).toBe(1)
    })

    it('refreshed: stores the new expiry and plans the next renewal from it', async () => {
        const backend = stubBackend({ status: 'refreshed', remaining_seconds: 3600, refreshed: true }, connected)
        const result = await mount()
        await advance(MIN)
        expect(result.current.getServiceExpiresAt(SVC)).toBe(Date.now() + 3600_000)
        expect(backend.statusCalls()).toBe(1)
        await advance(49 * MIN)
        expect(backend.refreshCalls()).toBe(1)
        await advance(MIN)
        expect(backend.refreshCalls()).toBe(2)
    })

    it.each(['valid', 'test_mode'])('%s: plans the next renewal from the time left', async (status) => {
        const backend = stubBackend({ status, remaining_seconds: 1800 }, connected)
        const result = await mount()
        await advance(MIN)
        expect(result.current.isServiceConnected(SVC)).toBe(true)
        expect(backend.statusCalls()).toBe(1)
        await advance(20 * MIN - 1)
        expect(backend.refreshCalls()).toBe(1)
        await advance(1)
        expect(backend.refreshCalls()).toBe(2)
    })
})
