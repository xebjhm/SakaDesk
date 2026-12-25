import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import type { ReactNode } from 'react'
import { AuthProvider, useAuth } from '../context/AuthContext'

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }))
import { clientLog } from '../../utils/clientLog'

vi.mock('../../store/appStore', () => {
    const state = { activeService: null, setActiveService: vi.fn() }
    // getState: the check reads the live activeService when a service is signed in
    const useAppStore = Object.assign((select: (s: unknown) => unknown) => select(state), { getState: () => state })
    return { useAppStore }
})

function Wrapper({ children }: { children: ReactNode }) {
    return <AuthProvider>{children}</AuthProvider>
}

type Status = { authenticated: boolean; token_expired?: boolean; session_expired?: boolean; expires_at?: number }

const SVC = 'nogizaka46'
const nowS = () => Math.floor(Date.now() / 1000)
const renewing = (): Status => ({ authenticated: false, token_expired: true, expires_at: nowS() - 60 })
const dead = (): Status => ({ authenticated: false, token_expired: true, session_expired: true, expires_at: nowS() - 60 })
const authenticated = (): Status => ({ authenticated: true, expires_at: nowS() + 3600 })

/** fetch stub: each /api/auth/status call answers the next status (the last one repeats). */
function stubStatuses(...answers: Array<Status | Error>) {
    const calls: string[] = []
    let index = 0
    const fetchMock = vi.fn((url: string) => {
        calls.push(url)
        if (url !== '/api/auth/status') {
            return Promise.resolve({ ok: true, json: () => Promise.resolve({ status: 'valid', remaining_seconds: 3600 }) })
        }
        const answer = answers[Math.min(index, answers.length - 1)]
        index += 1
        if (answer instanceof Error) return Promise.reject(answer)
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ services: { [SVC]: answer } }) })
    })
    vi.stubGlobal('fetch', fetchMock)
    return { statusCalls: () => calls.filter(u => u === '/api/auth/status').length }
}

async function flush() {
    await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
    })
}

async function advance(ms: number) {
    await act(async () => {
        await vi.advanceTimersByTimeAsync(ms)
    })
}

function setVisibility(state: 'visible' | 'hidden') {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
    document.dispatchEvent(new Event('visibilitychange'))
}

describe('useAuth: a service whose renewal will be retried', () => {
    beforeEach(() => {
        vi.useFakeTimers()
    })
    afterEach(() => {
        vi.useRealTimers()
        vi.unstubAllGlobals()
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
    })

    it('shows no mark while renewing and checks again after 65 s', async () => {
        const fetches = stubStatuses(renewing(), renewing())
        const { result } = renderHook(() => useAuth(), { wrapper: Wrapper })
        await flush()
        expect(result.current.authCheckComplete).toBe(true)
        expect(result.current.isServiceDisconnected(SVC)).toBe(false)
        expect(result.current.disconnectedServices).toEqual([])
        expect(result.current.getServiceError(SVC)).toBeNull()
        expect(result.current.isServiceConnected(SVC)).toBe(false)
        expect(result.current.isServiceRenewing(SVC)).toBe(true)
        expect(fetches.statusCalls()).toBe(1)

        await advance(64_999)
        expect(fetches.statusCalls()).toBe(1)
        await advance(1)
        expect(fetches.statusCalls()).toBe(2)
    })

    it('keeps checking after 2 min, then every 5 min, also when a check fails', async () => {
        const fetches = stubStatuses(renewing(), new Error('offline'), renewing())
        vi.spyOn(console, 'error').mockImplementation(() => {})
        renderHook(() => useAuth(), { wrapper: Wrapper })
        await flush()
        await advance(65_000)
        expect(fetches.statusCalls()).toBe(2) // this one fails
        await advance(119_999)
        expect(fetches.statusCalls()).toBe(2)
        await advance(1)
        expect(fetches.statusCalls()).toBe(3)
        await advance(300_000)
        expect(fetches.statusCalls()).toBe(4)
        await advance(300_000)
        expect(fetches.statusCalls()).toBe(5)
    })

    it('keeps the schedule when a check rejects, with one breadcrumb and no unhandled rejection', async () => {
        const fetches = stubStatuses(renewing(), new Error('offline'), renewing())
        // checkAuth's own error log throws, so the check itself rejects.
        const consoleError = vi.spyOn(console, 'error').mockImplementationOnce(() => {
            throw new Error('log failed')
        })
        const unhandled = vi.fn()
        process.on('unhandledRejection', unhandled)
        try {
            renderHook(() => useAuth(), { wrapper: Wrapper })
            await flush()
            await advance(65_000)
            expect(fetches.statusCalls()).toBe(2) // this check rejected
            expect(clientLog).toHaveBeenCalledWith('auth_recheck_failed', { reason: 'check_threw' })
            await advance(120_000)
            expect(fetches.statusCalls()).toBe(3) // the chain survived
            await advance(0)
            expect(unhandled).not.toHaveBeenCalled()
        } finally {
            process.off('unhandledRejection', unhandled)
            consoleError.mockRestore()
        }
    })

    it('stops checking once the re-check reads authenticated', async () => {
        const fetches = stubStatuses(renewing(), authenticated())
        const { result } = renderHook(() => useAuth(), { wrapper: Wrapper })
        await flush()
        await advance(65_000)
        expect(result.current.isServiceConnected(SVC)).toBe(true)
        expect(result.current.isServiceDisconnected(SVC)).toBe(false)
        const after = fetches.statusCalls()
        await advance(30 * 60_000)
        expect(fetches.statusCalls()).toBe(after)
    })

    it('marks the service when the re-check reads session_expired, and keeps checking slowly', async () => {
        // Offline at start, never connected in this run: the backend may still recover it.
        const fetches = stubStatuses(renewing(), dead(), dead(), dead(), dead(), authenticated())
        const { result } = renderHook(() => useAuth(), { wrapper: Wrapper })
        await flush()
        expect(result.current.isServiceDisconnected(SVC)).toBe(false)
        await advance(65_000)
        expect(result.current.isServiceDisconnected(SVC)).toBe(true)
        expect(result.current.disconnectedServices).toEqual([SVC])
        expect(fetches.statusCalls()).toBe(2)
        await advance(609_999)
        expect(fetches.statusCalls()).toBe(2)
        await advance(1)
        expect(fetches.statusCalls()).toBe(3)
        await advance(610_000)
        expect(fetches.statusCalls()).toBe(4)
        await advance(1_219_999)
        expect(fetches.statusCalls()).toBe(4)
        await advance(1)
        expect(fetches.statusCalls()).toBe(5)
        await advance(1_220_000) // bounded: the last delay repeats
        expect(fetches.statusCalls()).toBe(6)
        expect(result.current.isServiceConnected(SVC)).toBe(true)
        await advance(60 * 60_000)
        expect(fetches.statusCalls()).toBe(6)
    })

    it('clears a dead mark when a later status reads authenticated', async () => {
        stubStatuses(dead(), authenticated())
        const { result } = renderHook(() => useAuth(), { wrapper: Wrapper })
        await flush()
        expect(result.current.isServiceDisconnected(SVC)).toBe(true)
        await act(async () => {
            await result.current.checkAuth()
        })
        expect(result.current.isServiceDisconnected(SVC)).toBe(false)
        expect(result.current.isServiceConnected(SVC)).toBe(true)
    })

    it('clears a dead mark when a later status reads authenticated with the same expiry', async () => {
        const exp = nowS() + 600
        stubStatuses(
            { authenticated: false, session_expired: true, expires_at: exp },
            { authenticated: true, expires_at: exp },
        )
        const { result } = renderHook(() => useAuth(), { wrapper: Wrapper })
        await flush()
        expect(result.current.isServiceDisconnected(SVC)).toBe(true)
        await act(async () => {
            await result.current.checkAuth()
        })
        expect(result.current.isServiceDisconnected(SVC)).toBe(false)
        expect(result.current.isServiceConnected(SVC)).toBe(true)
    })

    it('keeps a disconnect that sync reported while the status keeps the same token', async () => {
        const exp = nowS() + 600
        stubStatuses({ authenticated: true, expires_at: exp })
        const { result } = renderHook(() => useAuth(), { wrapper: Wrapper })
        await flush()
        act(() => {
            result.current.markServiceDisconnected(SVC)
        })
        await act(async () => {
            await result.current.checkAuth()
        })
        expect(result.current.isServiceDisconnected(SVC)).toBe(true)
    })

    it('marks a session_expired status even without token_expired', async () => {
        stubStatuses({ authenticated: false, session_expired: true, expires_at: nowS() + 600 })
        const { result } = renderHook(() => useAuth(), { wrapper: Wrapper })
        await flush()
        expect(result.current.isServiceDisconnected(SVC)).toBe(true)
    })

    it('checks on visibility change only while something is renewing', async () => {
        const fetches = stubStatuses(renewing(), authenticated())
        renderHook(() => useAuth(), { wrapper: Wrapper })
        await flush()
        expect(fetches.statusCalls()).toBe(1)
        setVisibility('hidden')
        await flush()
        expect(fetches.statusCalls()).toBe(1)
        setVisibility('visible')
        await flush()
        expect(fetches.statusCalls()).toBe(2) // reads authenticated: nothing renews now
        setVisibility('hidden')
        setVisibility('visible')
        await flush()
        expect(fetches.statusCalls()).toBe(2)
    })

    it('clears its timers on unmount', async () => {
        const fetches = stubStatuses(renewing())
        const { unmount } = renderHook(() => useAuth(), { wrapper: Wrapper })
        await flush()
        unmount()
        await advance(30 * 60_000)
        setVisibility('visible')
        await flush()
        expect(fetches.statusCalls()).toBe(1)
    })

    it('does not re-check an authenticated or never-signed-in service', async () => {
        const fetches = stubStatuses(authenticated())
        renderHook(() => useAuth(), { wrapper: Wrapper })
        await flush()
        await advance(10 * 60_000)
        setVisibility('visible')
        await flush()
        expect(fetches.statusCalls()).toBe(1)
    })
})

describe('useAuth: a failed re-check while one group renews', () => {
    const OTHER = 'hinatazaka46'
    beforeEach(() => {
        vi.useFakeTimers()
        vi.mocked(clientLog).mockClear()
        vi.spyOn(console, 'error').mockImplementation(() => {})
    })
    afterEach(() => {
        vi.useRealTimers()
        vi.unstubAllGlobals()
        vi.restoreAllMocks()
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
    })

    /** Each /api/auth/status call answers the next entry: both services' statuses, or a rejection. */
    function stubBoth(...answers: Array<Record<string, Status> | Error>) {
        let index = 0
        vi.stubGlobal('fetch', vi.fn((url: string) => {
            if (url !== '/api/auth/status') {
                return Promise.resolve({ ok: true, json: () => Promise.resolve({ status: 'valid', remaining_seconds: 3600 }) })
            }
            const answer = answers[Math.min(index, answers.length - 1)]
            index += 1
            if (answer instanceof Error) return Promise.reject(answer)
            return Promise.resolve({ ok: true, json: () => Promise.resolve({ services: answer }) })
        }))
    }
    const recheckFailed = () => vi.mocked(clientLog).mock.calls.filter(([event]) => event === 'auth_recheck_failed')

    it('keeps the signed-in state and every service as they were, logs once, and the next re-check updates', async () => {
        stubBoth(
            { [OTHER]: authenticated(), [SVC]: renewing() },
            new Error('offline'),
            { [OTHER]: authenticated(), [SVC]: authenticated() },
        )
        const { result } = renderHook(() => useAuth(), { wrapper: Wrapper })
        await flush()
        expect(result.current.isAuthenticated).toBe(true)
        await advance(65_000) // the timer's re-check rejects
        expect(result.current.isAuthenticated).toBe(true)
        expect(result.current.isServiceConnected(OTHER)).toBe(true)
        expect(result.current.isServiceRenewing(SVC)).toBe(true)
        expect(result.current.isServiceDisconnected(SVC)).toBe(false)
        expect(recheckFailed()).toEqual([['auth_recheck_failed', { reason: 'check_failed' }]])
        await advance(120_000) // the next re-check succeeds
        expect(result.current.isServiceConnected(SVC)).toBe(true)
        expect(result.current.isServiceRenewing(SVC)).toBe(false)
        expect(result.current.isAuthenticated).toBe(true)
        expect(recheckFailed()).toHaveLength(1)
    })

    it('a rejected check the user started keeps the signed-in state too', async () => {
        stubBoth({ [OTHER]: authenticated() }, new Error('offline'))
        const { result } = renderHook(() => useAuth(), { wrapper: Wrapper })
        await flush()
        expect(result.current.isAuthenticated).toBe(true)
        await act(async () => {
            expect(await result.current.checkAuth()).toBeNull()
        })
        expect(result.current.isAuthenticated).toBe(true)
        expect(result.current.isServiceConnected(OTHER)).toBe(true)
        expect(recheckFailed()).toEqual([['auth_recheck_failed', { reason: 'check_failed' }]])
    })

    it('a rejected check on the window becoming visible keeps the signed-in state', async () => {
        stubBoth({ [OTHER]: authenticated(), [SVC]: renewing() }, new Error('offline'))
        const { result } = renderHook(() => useAuth(), { wrapper: Wrapper })
        await flush()
        expect(result.current.isAuthenticated).toBe(true)
        setVisibility('visible')
        await flush()
        expect(result.current.isAuthenticated).toBe(true)
        expect(recheckFailed()).toEqual([['auth_recheck_failed', { reason: 'check_failed' }]])
    })
})

describe('useAuth: a failed login check at launch', () => {
    beforeEach(() => {
        vi.useFakeTimers()
        vi.spyOn(console, 'error').mockImplementation(() => {})
    })
    afterEach(() => {
        vi.useRealTimers()
        vi.unstubAllGlobals()
        vi.restoreAllMocks()
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
    })

    it('is tried again by itself with a bounded back-off, then signs in and stops', async () => {
        const down = new Error('offline')
        const fetches = stubStatuses(down, down, down, down, down, down, authenticated())
        const { result } = renderHook(() => useAuth(), { wrapper: Wrapper })
        await flush()
        expect(result.current.authCheckComplete).toBe(true)
        expect(result.current.isAuthenticated).toBe(false)
        let calls = 1
        for (const delay of [5_000, 15_000, 60_000, 300_000, 300_000]) {
            await advance(delay - 1)
            expect(fetches.statusCalls()).toBe(calls)
            await advance(1)
            calls += 1
            expect(fetches.statusCalls()).toBe(calls)
        }
        expect(result.current.isAuthenticated).toBe(false)
        await advance(300_000)
        expect(result.current.isAuthenticated).toBe(true)
        expect(result.current.isServiceConnected(SVC)).toBe(true)
        await advance(10 * 60_000)
        expect(fetches.statusCalls()).toBe(7)
    })

    it('is tried again when the window becomes visible', async () => {
        const fetches = stubStatuses(new Error('offline'), authenticated())
        const { result } = renderHook(() => useAuth(), { wrapper: Wrapper })
        await flush()
        setVisibility('hidden')
        await flush()
        expect(fetches.statusCalls()).toBe(1)
        setVisibility('visible')
        await flush()
        expect(result.current.isServiceConnected(SVC)).toBe(true)
        expect(fetches.statusCalls()).toBe(2)
    })
})
