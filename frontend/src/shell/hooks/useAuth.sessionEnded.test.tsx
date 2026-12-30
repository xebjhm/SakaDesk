import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, fireEvent, renderHook, screen } from '@testing-library/react'
import { useState, type ReactNode } from 'react'
import { AuthProvider, useAuth } from '../context/AuthContext'
import { LoginModal } from '../components/LoginModal'
import { StartupNotice } from '../components/StartupNotice'
import { noteSignInRunOnly, noteSignInStored, resetSignInRunOnly, useSignInRunOnly } from './useStartupNotices'
import i18n from '../../i18n'
import { clientLog } from '../../utils/clientLog'

vi.mock('../../utils/clientLog', async (orig) => ({ ...(await orig<typeof import('../../utils/clientLog')>()), clientLog: vi.fn() }))
vi.mock('../../store/appStore', () => {
    const state = { activeService: null, setActiveService: vi.fn() }
    const useAppStore = Object.assign((select: (s: unknown) => unknown) => select(state), { getState: () => state })
    return { useAppStore }
})

const SVC = 'hinatazaka46'
const OTHER = 'sakurazaka46'
const MIN = 60_000
const SHOWN = ['startup_notice', { kind: 'sign_in_run_only', phase: 'shown' }]
const WITHDRAWN = ['startup_notice', { kind: 'sign_in_run_only', phase: 'withdrawn' }]

type Status = { authenticated: boolean; token_expired?: boolean; session_expired?: boolean; store_unavailable?: boolean; expires_at?: number }
type Answer = Status | { http: number } | Error
type Refresh = { status: string; remaining_seconds: number }

const nowS = () => Math.floor(Date.now() / 1000)
const signedIn = (): Status => ({ authenticated: true, expires_at: nowS() + 3600 })
/** As the backend sends it: the expired token's status with `session_expired` added. */
const EXPIRED: Status = { authenticated: false, token_expired: true, session_expired: true }
const NO_SIGN_IN: Status = { authenticated: false }

/**
 * The backend: each status read answers the next of `statuses` for `SVC` (the last repeats), a
 * renewal answers `refresh`. Returns how often the status was read.
 */
function stubBackend(statuses: Answer[], refresh: Refresh = { status: 'valid', remaining_seconds: 3600 }) {
    let reads = 0
    vi.stubGlobal('fetch', vi.fn((url: string) => {
        if (url !== '/api/auth/status') {
            return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(refresh) })
        }
        const answer = statuses[Math.min(reads, statuses.length - 1)]
        reads += 1
        if (answer instanceof Error) return Promise.reject(answer)
        if ('http' in answer) {
            return Promise.resolve({ ok: false, status: answer.http, json: () => Promise.resolve({ detail: 'x' }) })
        }
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ services: { [SVC]: answer } }) })
    }))
    return () => reads
}

const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const line = () => screen.queryByTestId('startup-notice')
const noticeLogs = () => vi.mocked(clientLog).mock.calls.filter(([event]) => event === 'startup_notice')

/**
 * The provider with the notice (and `extra`) under it, after the first status read, which finds
 * `SVC` signed in. Beside them: the auth context and the record's reading.
 */
async function mount(extra: ReactNode = null) {
    const { result } = renderHook(() => ({ auth: useAuth(), runOnly: useSignInRunOnly() }), {
        wrapper: ({ children }: { children: ReactNode }) => <AuthProvider>{children}<StartupNotice />{extra}</AuthProvider>,
    })
    await advance(0)
    expect(result.current.auth.isServiceConnected(SVC)).toBe(true)
    return result
}

/** `mount`, then `SVC` is put on record as signed in for this run only: the line is shown. */
async function mountOnRecord(extra: ReactNode = null) {
    const result = await mount(extra)
    act(() => noteSignInRunOnly(SVC))
    expect(line()).toHaveTextContent(i18n.t('login.keptForThisRun'))
    expect(result.current.runOnly).toBe(true)
    return result
}

type Mounted = Awaited<ReturnType<typeof mount>>

/** A button that opens the real sign-in dialog for `SVC`, under the provider. */
function DialogOnRequest() {
    const [open, setOpen] = useState(false)
    if (!open) return <button data-testid="open-dialog" onClick={() => setOpen(true)} />
    return <LoginModal serviceId={SVC} featureId="messages" onClose={() => setOpen(false)} onSuccess={() => {}} />
}
const openDialog = () => act(() => { fireEvent.click(screen.getByTestId('open-dialog')) })
/** The dialog's line that sign-ins are stored. */
const storedLine = () => screen.queryByText(i18n.t('login.credentialsSaved'))

const readStatus = (result: Mounted) => act(async () => { await result.current.auth.checkAuth() })

/** The service left the record, which is empty now: the line went, with its breadcrumb. */
function expectTakenOut(result: Mounted) {
    expect(line()).toBeNull()
    expect(result.current.runOnly).toBe(false)
    expect(noticeLogs()).toEqual([SHOWN, WITHDRAWN])
}

/** The service is still on record: the line is shown as before, and nothing more was logged. */
function expectStillOnRecord(result: Mounted) {
    expect(line()).toHaveTextContent(i18n.t('login.keptForThisRun'))
    expect(result.current.runOnly).toBe(true)
    expect(noticeLogs()).toEqual([SHOWN])
}

describe('useAuth: a session that ends takes its service out of the record of sign-ins held for this run', () => {
    beforeEach(() => {
        vi.useFakeTimers()
        vi.mocked(clientLog).mockClear()
        vi.spyOn(Math, 'random').mockReturnValue(0) // no jitter on the renewal timer
        vi.spyOn(console, 'error').mockImplementation(() => {})
    })
    afterEach(() => {
        act(() => resetSignInRunOnly())
        vi.useRealTimers()
        vi.unstubAllGlobals()
        vi.restoreAllMocks()
    })

    it.each<[string, Status]>([
        ['its session expired', EXPIRED],
        ['no sign-in of it is left', NO_SIGN_IN],
    ])('a status answer that says %s takes it out: the line goes, with its breadcrumb', async (_name, ended) => {
        stubBackend([signedIn(), ended])
        const result = await mountOnRecord()
        await readStatus(result)
        expect(result.current.auth.isServiceDisconnected(SVC)).toBe(true)
        expectTakenOut(result)
    })

    it('sync reporting that its session ended takes it out', async () => {
        const reads = stubBackend([signedIn()])
        const result = await mountOnRecord()
        act(() => result.current.auth.markServiceDisconnected(SVC, 'Session expired'))
        expect(result.current.auth.isServiceDisconnected(SVC)).toBe(true)
        expect(reads()).toBe(1)
        expectTakenOut(result)
    })

    it('a renewal that finds no sign-in of it takes it out, without a status read', async () => {
        // 11 minutes left: the renewal (10 min before expiry) is due after one minute.
        const reads = stubBackend(
            [{ authenticated: true, expires_at: nowS() + 11 * 60 }],
            { status: 'no_token', remaining_seconds: 0 },
        )
        const result = await mountOnRecord()
        await advance(MIN)
        expect(result.current.auth.isServiceDisconnected(SVC)).toBe(true)
        expect(reads()).toBe(1)
        expectTakenOut(result)
    })

    it('only the service whose session ended leaves it: the line stays for another one', async () => {
        stubBackend([signedIn(), EXPIRED])
        const result = await mountOnRecord()
        act(() => noteSignInRunOnly(OTHER))
        await readStatus(result)
        expectStillOnRecord(result)
        // The ended one is off it: the other one's leaving empties it.
        act(() => noteSignInStored(OTHER))
        expectTakenOut(result)
    })

    it('a later sign-in of it that is not stored brings the line back, and a status that finds it signed in leaves it', async () => {
        stubBackend([signedIn(), EXPIRED, signedIn()])
        const result = await mountOnRecord()
        await readStatus(result)
        expectTakenOut(result)
        act(() => noteSignInRunOnly(SVC))
        await readStatus(result)
        expect(result.current.auth.isServiceConnected(SVC)).toBe(true)
        expect(line()).toHaveTextContent(i18n.t('login.keptForThisRun'))
        expect(result.current.runOnly).toBe(true)
        expect(noticeLogs()).toEqual([SHOWN, WITHDRAWN, SHOWN])
    })

    // What is not an ended session. A read that fails says nothing; the two answers after it leave
    // the question open (the store's answer comes with and without `token_expired`: the backend
    // sends both flags, and the page reads the store's one by itself).
    it.each<[string, Answer]>([
        ['gets no answer', new TypeError('Failed to fetch')],
        ['is answered with an error', { http: 500 }],
        ['says the token is being renewed', { authenticated: false, token_expired: true }],
        ['says the stored sign-in cannot be read', { authenticated: false, token_expired: true, store_unavailable: true }],
        ['says only that the stored sign-in cannot be read', { authenticated: false, store_unavailable: true }],
    ])('a status read that %s leaves it on record, and the line stays', async (_name, answer) => {
        const reads = stubBackend([signedIn(), answer])
        const result = await mountOnRecord()
        await readStatus(result)
        expect(reads()).toBe(2)
        expect(result.current.auth.isServiceDisconnected(SVC)).toBe(false)
        expectStillOnRecord(result)
    })

    // The record is empty after such an ending, but nothing was stored: the run-wide flag stays,
    // and the sign-in dialog goes by it.
    describe('and what a sign-in dialog opened afterwards says about storing', () => {
        // A dead session while the store refuses: the backend's answer carries both flags, and the
        // page reads the dead session first, so the store does not read as unavailable for it.
        const EXPIRED_STORE_AWAY: Status = { ...EXPIRED, store_unavailable: true }

        it('after a sign-in that was not stored: not that sign-ins are stored, though the record is empty and the store reads as answering', async () => {
            stubBackend([signedIn(), EXPIRED_STORE_AWAY])
            const result = await mountOnRecord(<DialogOnRequest />)
            await readStatus(result)
            expectTakenOut(result)
            expect(result.current.auth.isStoreUnavailable(SVC)).toBe(false)
            openDialog()
            expect(screen.getByRole('dialog')).toBeInTheDocument()
            expect(storedLine()).toBeNull()
        })

        it('with no sign-in refused in the run: that sign-ins are stored, as before', async () => {
            stubBackend([signedIn(), EXPIRED_STORE_AWAY])
            const result = await mount(<DialogOnRequest />)
            await readStatus(result)
            expect(result.current.auth.isServiceDisconnected(SVC)).toBe(true)
            expect(result.current.auth.isStoreUnavailable(SVC)).toBe(false)
            openDialog()
            expect(screen.getByRole('dialog')).toBeInTheDocument()
            expect(storedLine()).not.toBeNull()
        })
    })
})
