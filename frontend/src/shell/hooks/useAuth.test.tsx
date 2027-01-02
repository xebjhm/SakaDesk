import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, waitFor, act } from '@testing-library/react'
import { AuthProvider, useAuth } from '../context/AuthContext'
import type { ReactNode } from 'react'

// Mock appStore - needs to be before other imports that use it
vi.mock('../../store/appStore', () => ({
    useAppStore: (select: (s: unknown) => unknown) => select({
        activeService: null,
        setActiveService: vi.fn(),
    }),
}))

// Wrapper component for tests
function Wrapper({ children }: { children: ReactNode }) {
    return <AuthProvider>{children}</AuthProvider>
}

describe('useAuth', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        // Reset fetch mock before each test
        vi.stubGlobal('fetch', vi.fn())
    })

    it('should throw if used outside AuthProvider', () => {
        // Suppress console.error for this test
        const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

        expect(() => {
            renderHook(() => useAuth())
        }).toThrow('useAuth must be used within an AuthProvider')

        consoleSpy.mockRestore()
    })

    it('should complete auth check and detect connected services', async () => {
        const expiresAt = Math.floor(Date.now() / 1000) + 3600 // 1 hour from now
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
            ok: true,
            json: () => Promise.resolve({
                services: {
                    hinatazaka46: { authenticated: true, expires_at: expiresAt },
                    sakurazaka46: { authenticated: false },
                },
            }),
        }))

        const { result } = renderHook(() => useAuth(), { wrapper: Wrapper })

        await waitFor(() => {
            expect(result.current.authCheckComplete).toBe(true)
        })

        expect(result.current.isAuthenticated).toBe(true)
        expect(result.current.connectedServices).toEqual(['hinatazaka46'])
        expect(result.current.isServiceConnected('hinatazaka46')).toBe(true)
        expect(result.current.isServiceConnected('sakurazaka46')).toBe(false)
        expect(result.current.getServiceExpiresAt('hinatazaka46')).toBe(expiresAt * 1000)
    })

    it('should set isAuthenticated false when no services connected', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
            ok: true,
            json: () => Promise.resolve({
                services: {
                    hinatazaka46: { authenticated: false },
                },
            }),
        }))

        const { result } = renderHook(() => useAuth(), { wrapper: Wrapper })

        await waitFor(() => {
            expect(result.current.authCheckComplete).toBe(true)
        })

        expect(result.current.isAuthenticated).toBe(false)
        expect(result.current.connectedServices).toEqual([])
    })

    it('should detect dead (session_expired) services', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
            ok: true,
            json: () => Promise.resolve({
                services: {
                    hinatazaka46: { authenticated: false, token_expired: true, session_expired: true },
                },
            }),
        }))

        const { result } = renderHook(() => useAuth(), { wrapper: Wrapper })

        await waitFor(() => {
            expect(result.current.authCheckComplete).toBe(true)
        })

        expect(result.current.isServiceDisconnected('hinatazaka46')).toBe(true)
        expect(result.current.getServiceError('hinatazaka46')).toBe('Session expired')
        expect(result.current.disconnectedServices).toContain('hinatazaka46')
    })

    it('should allow setting and clearing auth errors', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
            ok: true,
            json: () => Promise.resolve({ services: {} }),
        }))

        const { result } = renderHook(() => useAuth(), { wrapper: Wrapper })

        await waitFor(() => {
            expect(result.current.authCheckComplete).toBe(true)
        })

        act(() => {
            result.current.setAuthError('Test error')
        })
        expect(result.current.authError).toBe('Test error')

        act(() => {
            result.current.setAuthError(null)
        })
        expect(result.current.authError).toBeNull()
    })

    it('should allow marking a service as disconnected', async () => {
        const expiresAt = Math.floor(Date.now() / 1000) + 3600
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
            ok: true,
            json: () => Promise.resolve({
                services: {
                    hinatazaka46: { authenticated: true, expires_at: expiresAt },
                },
            }),
        }))

        const { result } = renderHook(() => useAuth(), { wrapper: Wrapper })

        await waitFor(() => {
            expect(result.current.isServiceConnected('hinatazaka46')).toBe(true)
        })

        act(() => {
            result.current.markServiceDisconnected('hinatazaka46', 'Session expired')
        })

        expect(result.current.isServiceConnected('hinatazaka46')).toBe(false)
        expect(result.current.isServiceDisconnected('hinatazaka46')).toBe(true)
        expect(result.current.getServiceError('hinatazaka46')).toBe('Session expired')
    })

    it('should allow clearing service errors', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
            ok: true,
            json: () => Promise.resolve({
                services: {
                    hinatazaka46: { authenticated: false, token_expired: true, session_expired: true },
                },
            }),
        }))

        const { result } = renderHook(() => useAuth(), { wrapper: Wrapper })

        await waitFor(() => {
            expect(result.current.authCheckComplete).toBe(true)
        })

        expect(result.current.getServiceError('hinatazaka46')).toBe('Session expired')

        act(() => {
            result.current.clearServiceError('hinatazaka46')
        })

        expect(result.current.getServiceError('hinatazaka46')).toBeNull()
    })

    it('should return null/false for unknown service queries', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
            ok: true,
            json: () => Promise.resolve({ services: {} }),
        }))

        const { result } = renderHook(() => useAuth(), { wrapper: Wrapper })

        await waitFor(() => {
            expect(result.current.authCheckComplete).toBe(true)
        })

        expect(result.current.isServiceConnected('unknown')).toBe(false)
        expect(result.current.isServiceDisconnected('unknown')).toBe(false)
        expect(result.current.getServiceError('unknown')).toBeNull()
        expect(result.current.getServiceExpiresAt('unknown')).toBeNull()
    })

    it('should handle network errors during auth check', async () => {
        const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Network error')))

        const { result } = renderHook(() => useAuth(), { wrapper: Wrapper })

        await waitFor(() => {
            expect(result.current.authCheckComplete).toBe(true)
        })

        expect(result.current.isAuthenticated).toBe(false) // nobody is known to be signed in yet
        consoleSpy.mockRestore()
    })

    it('counts as signed in: connected, renewing and expired services, until they are removed', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
            ok: true,
            json: () => Promise.resolve({
                services: {
                    nogizaka46: { authenticated: false, token_expired: true },
                    sakurazaka46: { authenticated: false },
                    hinatazaka46: { authenticated: false, token_expired: true, session_expired: true },
                    yodel: { authenticated: false, token_expired: true, store_unavailable: true },
                },
            }),
        }))
        const { result } = renderHook(() => useAuth(), { wrapper: Wrapper })
        await waitFor(() => expect(result.current.signedInServices).toEqual(['nogizaka46', 'hinatazaka46']))
        expect(result.current.connectedServices).toEqual([])
        act(() => { result.current.forgetService('hinatazaka46') })
        expect(result.current.signedInServices).toEqual(['nogizaka46'])
    })

    it('forgets a removed service: it is not a lost login', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
            ok: true,
            json: () => Promise.resolve({
                services: { hinatazaka46: { authenticated: false, token_expired: true, session_expired: true } },
            }),
        }))
        const { result } = renderHook(() => useAuth(), { wrapper: Wrapper })
        await waitFor(() => expect(result.current.isServiceDisconnected('hinatazaka46')).toBe(true))
        act(() => { result.current.forgetService('hinatazaka46') })
        expect(result.current.isServiceDisconnected('hinatazaka46')).toBe(false)
        expect(result.current.disconnectedServices).toEqual([])
    })

    describe('a service that is forgotten or signed out', () => {
        const SVC = 'hinatazaka46'
        const body = (status: Record<string, unknown>) => ({ ok: true, json: () => Promise.resolve({ services: { [SVC]: status } }) })

        it('a status read that was out when it was removed does not bring it back', async () => {
            let answerLate = (_: unknown) => {}
            vi.stubGlobal('fetch', vi.fn()
                .mockResolvedValueOnce(body({ authenticated: true }))
                .mockImplementationOnce(() => new Promise((resolve) => { answerLate = resolve }))
                .mockResolvedValue(body({ authenticated: false })))
            const { result } = renderHook(() => useAuth(), { wrapper: Wrapper })
            await waitFor(() => expect(result.current.signedInServices).toEqual([SVC]))

            let late: Promise<unknown> = Promise.resolve()
            act(() => { late = result.current.checkAuth() })
            act(() => { result.current.forgetService(SVC) })
            await act(async () => {
                answerLate(body({ authenticated: true }))
                await late
            })
            expect(result.current.signedInServices).toEqual([])
            // A later read counts again, and it says signed out.
            await act(async () => { await result.current.checkAuth() })
            expect(result.current.signedInServices).toEqual([])
            expect(result.current.isServiceDisconnected(SVC)).toBe(false)
        })

        it('a new sign-in after the removal counts', async () => {
            vi.stubGlobal('fetch', vi.fn().mockResolvedValue(body({ authenticated: true })))
            const { result } = renderHook(() => useAuth(), { wrapper: Wrapper })
            await waitFor(() => expect(result.current.signedInServices).toEqual([SVC]))
            act(() => { result.current.forgetService(SVC) })
            expect(result.current.signedInServices).toEqual([])
            await act(async () => { await result.current.checkAuth() })
            expect(result.current.signedInServices).toEqual([SVC])
        })

        it('a status read from before the removal does not take a newer sign-in away', async () => {
            let answerLate = (_: unknown) => {}
            vi.stubGlobal('fetch', vi.fn()
                .mockResolvedValueOnce(body({ authenticated: true }))
                .mockImplementationOnce(() => new Promise((resolve) => { answerLate = resolve }))
                .mockResolvedValue(body({ authenticated: true })))
            const { result } = renderHook(() => useAuth(), { wrapper: Wrapper })
            await waitFor(() => expect(result.current.signedInServices).toEqual([SVC]))
            let late: Promise<unknown> = Promise.resolve()
            act(() => { late = result.current.checkAuth() })
            act(() => { result.current.forgetService(SVC) })
            // Signed in again: this read is a later one.
            await act(async () => { await result.current.checkAuth() })
            expect(result.current.connectedServices).toEqual([SVC])
            await act(async () => {
                answerLate(body({ authenticated: false }))
                await late
            })
            expect(result.current.connectedServices).toEqual([SVC])
        })

        const OUT = { authenticated: false }
        it.each([
            ['done', 200, OUT, true, []],
            ['refused', 500, OUT, false, [SVC]],
            // `/logout` answers 200 although the deletion failed.
            ['still signed in', 200, { authenticated: true }, false, [SVC]],
            ['an expired sign-in that is still stored', 200, { authenticated: false, token_expired: true }, false, [SVC]],
            ['a dead sign-in that is still stored', 200, { authenticated: false, token_expired: true, session_expired: true }, false, [SVC]],
            ['the store cannot be read', 200, { authenticated: false, store_unavailable: true }, false, [SVC]],
            ['the status cannot be read', 200, null, false, [SVC]],
        ] as const)('signing out: %s', async (_name, status, after, expected, signedIn) => {
            const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
            const calls: string[] = []
            let out = false
            vi.stubGlobal('fetch', vi.fn((url: string) => {
                calls.push(url)
                if (url.startsWith('/api/auth/logout')) {
                    out = status === 200
                    return Promise.resolve({ ok: out, status, json: () => Promise.resolve({}) })
                }
                if (!out) return Promise.resolve(body({ authenticated: true }))
                return Promise.resolve(after ? body(after) : { ok: false, status: 500 })
            }))
            const { result } = renderHook(() => useAuth(), { wrapper: Wrapper })
            await waitFor(() => expect(result.current.signedInServices).toEqual([SVC]))
            let answer: boolean | undefined
            await act(async () => { answer = await result.current.signOutService(SVC) })
            expect(answer).toBe(expected)
            expect(calls).toContain(`/api/auth/logout?service=${SVC}`)
            expect(result.current.signedInServices).toEqual(signedIn)
            consoleSpy.mockRestore()
        })
    })
})
