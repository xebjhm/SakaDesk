import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import type { ReactNode } from 'react'
import { AuthProvider, useAuth } from '../context/AuthContext'

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }))
vi.mock('../../store/appStore', () => {
    const state = { activeService: null, setActiveService: vi.fn() }
    const useAppStore = Object.assign((select: (s: unknown) => unknown) => select(state), { getState: () => state })
    return { useAppStore }
})

const Wrapper = ({ children }: { children: ReactNode }) => <AuthProvider>{children}</AuthProvider>

const SVC = 'nogizaka46'
const UNAVAILABLE = { authenticated: false, token_expired: true, store_unavailable: true }
const NEVER = { authenticated: false }
const signedIn = () => ({ authenticated: true, expires_at: Math.floor(Date.now() / 1000) + 3600 })

/** Each status call answers the next status (the last one repeats). */
function stubStatuses(...answers: object[]) {
    let calls = 0
    vi.stubGlobal('fetch', vi.fn(() => {
        const answer = answers[Math.min(calls, answers.length - 1)]
        calls += 1
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ services: { [SVC]: answer } }) })
    }))
    return () => calls
}

const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

/** What the window makes of the group. */
async function start() {
    const { result } = renderHook(() => useAuth(), { wrapper: Wrapper })
    await advance(0)
    return () => ({
        connected: result.current.isServiceConnected(SVC),
        renewing: result.current.isServiceRenewing(SVC),
        lost: result.current.isServiceDisconnected(SVC) || result.current.disconnectedServices.includes(SVC),
        unavailable: result.current.isStoreUnavailable(SVC),
    })
}

describe('useAuth: the stored sign-in cannot be read', () => {
    beforeEach(() => { vi.useFakeTimers() })
    afterEach(() => {
        vi.useRealTimers()
        vi.unstubAllGlobals()
    })

    it('counts as renewing only until the first re-check, then as not connected, and is still checked', async () => {
        const calls = stubStatuses(UNAVAILABLE)
        const state = await start()
        expect(state()).toEqual({ connected: false, renewing: true, lost: false, unavailable: true })

        await advance(65_000)
        expect(state()).toEqual({ connected: false, renewing: false, lost: false, unavailable: true })
        expect(calls()).toBe(2)
        await advance(120_000)
        expect(calls()).toBe(3)
        await advance(300_000)
        expect(calls()).toBe(4)
    })

    it('a group that was never signed in reads as not signed in once the store is back', async () => {
        stubStatuses(UNAVAILABLE, UNAVAILABLE, NEVER)
        const state = await start()
        await advance(65_000)
        await advance(120_000)
        expect(state()).toEqual({ connected: false, renewing: false, lost: false, unavailable: false })
    })

    it('a group that was signed in is connected again once the store is back', async () => {
        stubStatuses(UNAVAILABLE, signedIn())
        const state = await start()
        await advance(65_000)
        expect(state()).toEqual({ connected: true, renewing: false, lost: false, unavailable: false })
    })

    it('a new outage gets its own first wait', async () => {
        stubStatuses(UNAVAILABLE, UNAVAILABLE, { authenticated: false, token_expired: true }, UNAVAILABLE)
        const state = await start()
        await advance(65_000)
        await advance(120_000)
        await advance(300_000)
        expect(state()).toMatchObject({ renewing: true, unavailable: true })
    })

    // An outage that outlasts the first wait leaves a group that was signed in as unknown, never as a lost login.
    it('a group that was signed in is not shown as signed out while the store stays unreadable', async () => {
        // The token is close to its end, so its renewal is due after exactly 60 s. That call gets an
        // answer without a known result here, and the status is read again.
        const nearExpiry = { authenticated: true, expires_at: Math.floor(Date.now() / 1000) + 300 }
        stubStatuses(nearExpiry, UNAVAILABLE)
        const state = await start()
        expect(state()).toEqual({ connected: true, renewing: false, lost: false, unavailable: false })

        await advance(60_000)
        expect(state()).toEqual({ connected: false, renewing: true, lost: false, unavailable: true })
        await advance(65_000)
        expect(state()).toEqual({ connected: false, renewing: false, lost: false, unavailable: true })
    })
})
