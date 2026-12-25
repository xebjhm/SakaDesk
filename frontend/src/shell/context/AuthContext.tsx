// frontend/src/shell/context/AuthContext.tsx
import { createContext, useContext, useState, useEffect, useRef, useCallback, useMemo, type ReactNode } from 'react';
import type { MultiGroupAuthStatus } from '../../types';
import { useAppStore } from '../../store/appStore';
import { clientLog } from '../../utils/clientLog';

// Debug logging for auth flows - enable via localStorage for troubleshooting
const AUTH_DEBUG = typeof localStorage !== 'undefined' && localStorage.getItem('DEBUG_AUTH') === 'true';
const log = AUTH_DEBUG
    ? (msg: string, ...args: unknown[]) => console.log(`[Auth] ${msg}`, ...args)
    : () => {};
const warn = AUTH_DEBUG
    ? (msg: string, ...args: unknown[]) => console.warn(`[Auth] ${msg}`, ...args)
    : () => {};

/**
 * Authentication state for a single service.
 */
export interface ServiceAuthState {
    /** Whether the service is currently connected with a valid token */
    connected: boolean;
    /** Unix timestamp (ms) when the token expires, or null if unknown */
    tokenExpiresAt: number | null;
    /** Error message if authentication failed, or null */
    error: string | null;
    /** Whether the user was ever authenticated (helps detect expired sessions) */
    wasEverConnected: boolean;
    /**
     * The token expired and the backend will retry its renewal (`token_expired`
     * without `session_expired`). Not connected, but never shown as a lost
     * session: no rail mark, no login prompt.
     */
    renewing: boolean;
    /**
     * The disconnect came from `markServiceDisconnected` (sync reported the
     * session expired), not from a status. Only such a disconnect survives a
     * later authenticated status with the same token expiry.
     */
    syncMarked: boolean;
    /** The service read connected at least once since the app started. */
    connectedThisRun: boolean;
}

/** The login is lost: once signed in, now neither connected nor renewing. */
const isLost = (state: ServiceAuthState): boolean =>
    state.wasEverConnected === true && state.connected === false && state.renewing !== true;

/** Map of service IDs to their authentication states. */
export type ServiceAuthRecord = Record<string, ServiceAuthState>;

/**
 * Auth context value providing authentication state and actions.
 * Use the `useAuth` hook to access this in components.
 */
/**
 * `GET /api/auth/status` per service, as `checkAuth` read it (`expires_at` in epoch seconds).
 * `session_expired: true` means the session is dead; `token_expired` without it
 * means "not renewed this time, will retry" (the backend's `_settle` contract).
 */
export type AuthStatusSnapshot = Record<string, { authenticated: boolean; token_expired?: boolean; session_expired?: boolean; expires_at?: number }>;

/**
 * While a service is renewing, the status is checked again after these delays
 * (the backend's retry cooldown is 60 s); the last delay repeats.
 */
const RENEW_RECHECK_DELAYS_MS = [65_000, 120_000, 300_000] as const;

/**
 * How often the status of a lost service is read again. The backend retries a mark it set for a
 * renewal that only failed (e.g. offline) no sooner than 10 minutes after the last failure
 * (`MARKED_RETRY_SECONDS` in `session_alert.py`); this waits a little longer.
 */
const LOST_RECHECK_MS = 610_000;

export interface AuthContextValue {
    isAuthenticated: boolean | null;
    authCheckComplete: boolean;
    authStatus: MultiGroupAuthStatus | null;
    authError: string | null;
    setAuthError: (error: string | null) => void;
    /** Re-reads every service's status; resolves with the backend's answer, or null when the check failed. */
    checkAuth: () => Promise<AuthStatusSnapshot | null>;
    connectedServices: string[];
    isServiceConnected: (serviceId: string) => boolean;
    isServiceDisconnected: (serviceId: string) => boolean;
    /** The token expired and the backend retries its renewal: signed in, not yet connected, needs no login. */
    isServiceRenewing: (serviceId: string) => boolean;
    getServiceError: (serviceId: string) => string | null;
    clearServiceError: (serviceId: string) => void;
    disconnectedServices: string[];
    // New: mark a service as disconnected (called by sync when SESSION_EXPIRED)
    markServiceDisconnected: (serviceId: string, error?: string) => void;
    // For diagnostics: get expiry time and scheduled refresh time
    getServiceExpiresAt: (serviceId: string) => number | null;
    getScheduledRefreshServices: () => string[];
}

const AuthContext = createContext<AuthContextValue | null>(null);

/**
 * Provides authentication state management for all services.
 *
 * Handles:
 * - Initial auth check on mount
 * - Automatic token refresh scheduling; after a refresh that did not succeed the
 *   status decides whether the service is still connected
 * - Per-service connection tracking
 * - Session expiry detection
 * - Re-checking the status while a service is renewing
 *   (`RENEW_RECHECK_DELAYS_MS`, and whenever the window becomes visible)
 * - Re-checking the status of a lost service, which the backend may still recover, whenever the
 *   window becomes visible, and every `LOST_RECHECK_MS` if it was connected in this run
 *
 * Every status replaces the earlier one per service, with one exception: a
 * disconnect that sync reported (`markServiceDisconnected`) stays when a
 * status reads the service authenticated with the same token expiry; only a
 * new token clears it. A mark that came from a status is always replaced.
 */
export function AuthProvider({ children }: { children: ReactNode }) {
    const setActiveService = useAppStore((s) => s.setActiveService);

    const [isAuthenticated, setIsAuthenticated] = useState<boolean | null>(null);
    const [authCheckComplete, setAuthCheckComplete] = useState(false);
    const [authError, setAuthError] = useState<string | null>(null);
    const [authStatus, setAuthStatus] = useState<MultiGroupAuthStatus | null>(null);
    const [serviceAuth, setServiceAuth] = useState<ServiceAuthRecord>({});

    const refreshTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
    const hasInitializedRef = useRef(false);

    // `recheck`: started by a timer (the renewal re-check or a token refresh that did not
    // succeed, both below), with no user action.
    const runCheck = useCallback(async (recheck: boolean): Promise<AuthStatusSnapshot | null> => {
        log(' Checking auth status for all services...');
        try {
            const res = await fetch('/api/auth/status');
            if (!res.ok) throw new Error(`http_${res.status}`);
            const data: { services: AuthStatusSnapshot } = await res.json();

            // Use functional update to access previous state and merge properly.
            // This prevents clearing frontend-only disconnect state for services
            // whose JWT is still valid but whose server-side session was invalidated
            // (detected by sync as SESSION_EXPIRED).
            setServiceAuth(prev => {
                const newServiceAuth: ServiceAuthRecord = {};

                for (const [serviceId, status] of Object.entries(data.services)) {
                    const connected = status.authenticated === true;
                    const dead = !connected && status.session_expired === true;
                    const renewing = !connected && !dead && status.token_expired === true;
                    const wasEverConnected = connected || dead || renewing;
                    const newExpiresAt = status.expires_at ? status.expires_at * 1000 : null;

                    const prevState = prev[serviceId];
                    const syncDisconnected = prevState?.syncMarked === true
                        && prevState?.connected === false;
                    const tokenChanged = prevState?.tokenExpiresAt !== newExpiresAt;

                    if (syncDisconnected && connected && !tokenChanged) {
                        // Backend says JWT is valid, but frontend knows the server-side
                        // session was invalidated (sync detected SESSION_EXPIRED).
                        // Preserve the disconnect state — only a new token (re-login)
                        // should clear it.
                        log(`${serviceId}: preserving disconnect state (JWT valid but session invalidated)`);
                        newServiceAuth[serviceId] = {
                            ...prevState,
                            tokenExpiresAt: newExpiresAt,
                        };
                    } else {
                        newServiceAuth[serviceId] = {
                            connected,
                            tokenExpiresAt: newExpiresAt,
                            error: dead ? 'Session expired' : null,
                            wasEverConnected: wasEverConnected || (prevState?.wasEverConnected ?? false),
                            renewing,
                            syncMarked: false,
                            connectedThisRun: connected || (prevState?.connectedThisRun ?? false),
                        };

                        if (connected) {
                            log(`${serviceId}: connected, expires at ${status.expires_at ? new Date(status.expires_at * 1000).toLocaleTimeString() : 'unknown'}`);
                        } else if (dead) {
                            log(`${serviceId}: disconnected (session expired)`);
                        } else if (renewing) {
                            log(`${serviceId}: renewing (token expired, the backend retries)`);
                        } else {
                            log(`${serviceId}: not connected`);
                        }
                    }
                }

                return newServiceAuth;
            });

            setAuthStatus(data.services);

            // Compute authenticated services from backend response for activeService fallback.
            // isAuthenticated is derived from serviceAuth below (useMemo).
            const authenticatedServices = Object.entries(data.services)
                .filter(([_, s]) => s.authenticated === true)
                .map(([id]) => id);

            // Read the live activeService at response time, not the closed-over
            // value. This callback is created once at mount with activeService=null
            // (pre-rehydration); using the stale closure would stomp the user's
            // restored last-active service with authenticatedServices[0] on every
            // launch (SD-FE-STATE-02). Combined with the persistence hydration gate
            // (SD-FE-STATE-01), the fallback only takes effect post-rehydration.
            if (authenticatedServices.length > 0 && !useAppStore.getState().activeService) {
                setActiveService(authenticatedServices[0]);
            }

            setAuthError(null);
            log(`Auth check complete: ${authenticatedServices.length} service(s) authenticated (backend)`);
            return data.services;
        } catch (e) {
            console.error('[Auth] Auth check failed:', e);  // Keep error logging
            if (recheck) {
                // One failed timer re-check says nothing about the groups that are signed in:
                // keep isAuthenticated and every service's state, so sync is not paused for all.
                clientLog('auth_recheck_failed', { reason: 'check_failed' });
                return null;
            }
            // Force false on any other check failure (launch, focus, a user action) so sync guards bail.
            setIsAuthenticated(false);
            return null;
        } finally {
            setAuthCheckComplete(true);
        }
    }, [setActiveService]);

    const checkAuth = useCallback(() => runCheck(false), [runCheck]);

    const scheduleRefreshForService = useCallback((serviceId: string, expiresAt: number) => {
        if (refreshTimersRef.current[serviceId]) {
            clearTimeout(refreshTimersRef.current[serviceId]);
            delete refreshTimersRef.current[serviceId];
        }

        const now = Date.now();
        const timeUntilExpiry = expiresAt - now;
        const refreshThreshold = 10 * 60 * 1000;  // 10 min before expiry
        const jitterMs = Math.floor(Math.random() * 2 * 60 * 1000);  // 0-2 min random jitter (spread out requests)

        // Calculate when to refresh: (expiry - threshold) + jitter
        // Jitter is ADDED to spread out refresh attempts across time window
        // e.g., 60 min token → refresh at 50-52 min mark (10 min before, plus 0-2 min jitter)
        const targetRefreshTime = expiresAt - refreshThreshold + jitterMs;
        const delayMs = Math.max(targetRefreshTime - now, 60_000);  // minimum 1 min

        log(`${serviceId}: scheduling refresh in ${Math.round(delayMs / 60000)} min (expiry in ${Math.round(timeUntilExpiry / 60000)} min, jitter: +${Math.round(jitterMs / 1000)}s)`);

        refreshTimersRef.current[serviceId] = setTimeout(() => {
            refreshServiceToken(serviceId);
        }, delayMs);
    }, []);

    // Asks the backend to renew the token when it is near its expiry (`refresh_if_needed`).
    // Only `no_token` ends the connection here. Any answer that is neither a success nor
    // `no_token`, and a call that fails, says nothing final about the session (the backend
    // allows a first failed renewal): the status decides, as it does for a renewing service.
    const refreshServiceToken = useCallback(async (serviceId: string) => {
        let status = 'call_failed';
        try {
            log(`${serviceId}: refreshing token...`);
            const res = await fetch(
                `/api/auth/refresh-if-needed?service=${encodeURIComponent(serviceId)}`,
                { method: 'POST' }
            );
            if (!res.ok) throw new Error(`http_${res.status}`);
            const data = await res.json();
            log(`${serviceId}: refresh result: ${data.status}, remaining: ${Math.round(data.remaining_seconds / 60)} min`);

            switch (data.status) {
                case 'refreshed': {
                    // Token was actually refreshed - update expiry and reschedule
                    const newExpiresAt = Date.now() + (data.remaining_seconds * 1000);
                    setServiceAuth(prev => ({
                        ...prev,
                        [serviceId]: {
                            ...prev[serviceId],
                            tokenExpiresAt: newExpiresAt,
                            error: null,
                        },
                    }));
                    scheduleRefreshForService(serviceId, newExpiresAt);
                    return;
                }
                case 'valid':
                case 'test_mode':
                    // Not renewed because it is not due yet: we called too early.
                    // Reschedule based on actual remaining time.
                    scheduleRefreshForService(serviceId, Date.now() + (data.remaining_seconds * 1000));
                    return;
                case 'no_token':
                    clientLog('auth_recheck_failed', { service: serviceId, phase: 'refresh', reason: 'no_token' });
                    setServiceAuth(prev => ({
                        ...prev,
                        [serviceId]: {
                            ...prev[serviceId],
                            connected: false,
                            error: 'Session expired. Please re-login.',
                        },
                    }));
                    return;
                case 'error':
                case 'skipped':
                case 'refresh_failed':
                    status = data.status;
                    break;
                default:
                    status = 'unknown_status';
            }
        } catch (e) {
            warn(`${serviceId}: refresh call failed`, e);
        }

        clientLog('auth_recheck_failed', { service: serviceId, phase: 'refresh', reason: status });
        // This timer has fired. Forget it, so a status that reads connected schedules the
        // next refresh (the effect on serviceAuth below).
        delete refreshTimersRef.current[serviceId];
        if (await runCheck(true) === null) {
            // The status is unknown too: keep the service as it is and try again in a minute
            // (a target 10 min past that is what the scheduler turns into 1 min, plus jitter).
            scheduleRefreshForService(serviceId, Date.now() + 11 * 60_000);
        }
    }, [scheduleRefreshForService, runCheck]);

    // New: allow external code (like useSync) to mark a service as disconnected
    const markServiceDisconnected = useCallback((serviceId: string, error?: string) => {
        log(`${serviceId}: marked as disconnected${error ? ` (${error})` : ''}`);
        setServiceAuth(prev => ({
            ...prev,
            [serviceId]: {
                ...prev[serviceId],
                connected: false,
                error: error || 'Session expired. Please re-login.',
                wasEverConnected: true,
                renewing: false,
                syncMarked: true,
            },
        }));
    }, []);

    useEffect(() => {
        // Prevent double execution in React StrictMode
        if (hasInitializedRef.current) return;
        hasInitializedRef.current = true;
        checkAuth();
    }, []);

    // Schedule refresh timers when serviceAuth changes
    useEffect(() => {
        for (const [serviceId, state] of Object.entries(serviceAuth)) {
            if (state.connected && state.tokenExpiresAt) {
                if (!refreshTimersRef.current[serviceId]) {
                    scheduleRefreshForService(serviceId, state.tokenExpiresAt);
                }
            } else {
                if (refreshTimersRef.current[serviceId]) {
                    clearTimeout(refreshTimersRef.current[serviceId]);
                    delete refreshTimersRef.current[serviceId];
                }
            }
        }
    }, [serviceAuth, scheduleRefreshForService]);

    const anyRenewing = useMemo(
        () => Object.values(serviceAuth).some(s => s.renewing === true),
        [serviceAuth]
    );

    // The re-check schedule below must not restart when the check's identity
    // changes, so it calls the latest one through this ref.
    const runCheckRef = useRef(runCheck);
    useEffect(() => {
        runCheckRef.current = runCheck;
    }, [runCheck]);

    // While any service is renewing, check the status again on the
    // RENEW_RECHECK_DELAYS_MS schedule and whenever the window becomes visible.
    // A failed check keeps the schedule, also when the check rejects
    // (breadcrumb auth_recheck_failed, reason check_threw). A timer re-check
    // whose status call fails keeps the signed-in state and every service's
    // state (auth_recheck_failed, reason check_failed); a check on the window
    // becoming visible fails like any other check. The checks stop (timer and
    // listener removed) when nothing renews any more and on unmount.
    useEffect(() => {
        if (!anyRenewing) return;
        const recheck = () => runCheckRef.current(true);
        const checkAuth = () => runCheckRef.current(false);
        let cancelled = false;
        let step = 0;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const scheduleNext = () => {
            const delay = RENEW_RECHECK_DELAYS_MS[Math.min(step, RENEW_RECHECK_DELAYS_MS.length - 1)];
            step += 1;
            log(`renewing: re-checking status in ${Math.round(delay / 1000)} s`);
            timer = setTimeout(async () => {
                try {
                    await recheck();
                } catch {
                    clientLog('auth_recheck_failed', { reason: 'check_threw' });
                } finally {
                    if (!cancelled) scheduleNext();
                }
            }, delay);
        };
        const onVisibility = () => {
            if (document.visibilityState === 'visible') {
                log('renewing: window visible, re-checking status');
                checkAuth().catch(() => {
                    clientLog('auth_recheck_failed', { reason: 'check_threw' });
                });
            }
        };
        scheduleNext();
        document.addEventListener('visibilitychange', onVisibility);
        return () => {
            cancelled = true;
            if (timer) clearTimeout(timer);
            document.removeEventListener('visibilitychange', onVisibility);
        };
    }, [anyRenewing]);

    const anyLost = useMemo(() => Object.values(serviceAuth).some(isLost), [serviceAuth]);
    const anyLostThisRun = useMemo(
        () => Object.values(serviceAuth).some(s => isLost(s) && s.connectedThisRun === true),
        [serviceAuth]
    );

    // A lost service follows the backend's status too: the backend recovers a service that was
    // only offline, and nothing else would tell the window. While something is renewing, the
    // schedule above already reads every service. A failed check changes nothing.
    useEffect(() => {
        if (!anyLost || anyRenewing) return;
        let cancelled = false;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const recheck = async () => {
            try {
                await runCheckRef.current(true);
            } catch {
                clientLog('auth_recheck_failed', { reason: 'check_threw' });
            }
        };
        const scheduleNext = () => {
            timer = setTimeout(async () => {
                await recheck();
                if (!cancelled) scheduleNext();
            }, LOST_RECHECK_MS);
        };
        const onVisibility = () => {
            if (document.visibilityState === 'visible') void recheck();
        };
        if (anyLostThisRun) scheduleNext();
        document.addEventListener('visibilitychange', onVisibility);
        return () => {
            cancelled = true;
            if (timer) clearTimeout(timer);
            document.removeEventListener('visibilitychange', onVisibility);
        };
    }, [anyLost, anyLostThisRun, anyRenewing]);

    // Cleanup all timers on unmount
    useEffect(() => {
        return () => {
            for (const timerId of Object.values(refreshTimersRef.current)) {
                clearTimeout(timerId);
            }
            refreshTimersRef.current = {};
        };
    }, []);

    const connectedServices = useMemo(
        () => Object.entries(serviceAuth)
            .filter(([_, state]) => state.connected === true)
            .map(([serviceId]) => serviceId),
        [serviceAuth]
    );

    // Update isAuthenticated based on serviceAuth. (Kept as state+effect rather than a
    // pure derivation so the check's catch can force it false on a failed check.)
    useEffect(() => {
        setIsAuthenticated(Object.values(serviceAuth).some(s => s.connected));
    }, [serviceAuth]);

    const isServiceConnected = useCallback(
        (serviceId: string) => serviceAuth[serviceId]?.connected === true,
        [serviceAuth]
    );

    const isServiceRenewing = useCallback(
        (serviceId: string) => serviceAuth[serviceId]?.renewing === true,
        [serviceAuth]
    );

    const isServiceDisconnected = useCallback(
        (serviceId: string) => {
            const state = serviceAuth[serviceId];
            return state !== undefined && isLost(state);
        },
        [serviceAuth]
    );

    const getServiceError = useCallback(
        (serviceId: string) => serviceAuth[serviceId]?.error ?? null,
        [serviceAuth]
    );

    const clearServiceError = useCallback(
        (serviceId: string) => {
            setServiceAuth(prev => ({
                ...prev,
                [serviceId]: {
                    ...prev[serviceId],
                    error: null,
                },
            }));
        },
        []
    );

    const getServiceExpiresAt = useCallback(
        (serviceId: string) => serviceAuth[serviceId]?.tokenExpiresAt ?? null,
        [serviceAuth]
    );

    const getScheduledRefreshServices = useCallback(
        () => Object.keys(refreshTimersRef.current),
        []
    );

    const disconnectedServices = useMemo(
        () => Object.entries(serviceAuth)
            .filter(([_, state]) => state.wasEverConnected && !state.connected && !state.renewing)
            .map(([serviceId]) => serviceId),
        [serviceAuth]
    );

    const value: AuthContextValue = useMemo(
        () => ({
            isAuthenticated,
            authCheckComplete,
            authStatus,
            authError,
            setAuthError,
            checkAuth,
            connectedServices,
            isServiceConnected,
            isServiceDisconnected,
            isServiceRenewing,
            getServiceError,
            clearServiceError,
            disconnectedServices,
            markServiceDisconnected,
            getServiceExpiresAt,
            getScheduledRefreshServices,
        }),
        [
            isAuthenticated, authCheckComplete, authStatus, authError, setAuthError,
            checkAuth, connectedServices, isServiceConnected, isServiceDisconnected, isServiceRenewing,
            getServiceError, clearServiceError, disconnectedServices,
            markServiceDisconnected, getServiceExpiresAt, getScheduledRefreshServices,
        ]
    );

    return (
        <AuthContext.Provider value={value}>
            {children}
        </AuthContext.Provider>
    );
}

/** `useAuth` for components that may render outside an `AuthProvider` (dialog tests): null there. */
export function useOptionalAuth(): AuthContextValue | null {
    return useContext(AuthContext);
}

export function useAuth(): AuthContextValue {
    const context = useContext(AuthContext);
    if (!context) {
        throw new Error('useAuth must be used within an AuthProvider');
    }
    return context;
}
