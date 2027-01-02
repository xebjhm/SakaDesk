// frontend/src/shell/context/AuthContext.tsx
import { createContext, useContext, useState, useEffect, useRef, useCallback, useMemo, type ReactNode } from 'react';
import type { MultiGroupAuthStatus } from '../../types';
import { useAppStore } from '../../store/appStore';
import { clientLog } from '../../utils/clientLog';
import { noteSignedOut } from '../hooks/useStartupNotices';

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
     * When the backend first said that the store of the sign-ins cannot be reached
     * (`store_unavailable`), in ms; null once it answers. Whether the service is signed in is
     * unknown then: it counts as `renewing` for `STORE_GRACE_MS`, later as not connected, so the
     * ways to sign in are open. Never a lost session.
     */
    storeUnavailableSince: number | null;
    /**
     * The disconnect came from `markServiceDisconnected` (sync reported the
     * session expired), not from a status. Only such a disconnect survives a
     * later authenticated status with the same token expiry.
     */
    syncMarked: boolean;
}

/** The login is lost: once signed in, now neither connected nor renewing nor unknown. */
const isLost = (state: ServiceAuthState): boolean =>
    state.wasEverConnected === true && state.connected === false && state.renewing !== true
    && !state.storeUnavailableSince;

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
 * `store_unavailable: true` beside it: the stored sign-in cannot be read, so there may be none.
 */
export type AuthStatusSnapshot = Record<string, { authenticated: boolean; token_expired?: boolean; session_expired?: boolean; store_unavailable?: boolean; expires_at?: number }>;

/**
 * Whether a status answer calls the service signed out: its session is dead (`session_expired`),
 * or it is not authenticated and the answer has neither of the two readings that leave the
 * question open (`token_expired`: the backend retries the renewal; `store_unavailable`: there may
 * be a sign-in that cannot be read). These are the answers that `checkAuth` reads as not
 * connected, not renewing and not unknown.
 */
const saysSignedOut = (status: AuthStatusSnapshot[string]): boolean =>
    status.authenticated !== true
    && (status.session_expired === true
        || (status.token_expired !== true && status.store_unavailable !== true));

/**
 * While a service is renewing, the status is checked again after these delays
 * (the backend's retry cooldown is 60 s); the last delay repeats.
 */
const RENEW_RECHECK_DELAYS_MS = [65_000, 120_000, 300_000] as const;

/** An unreachable store may answer soon (e.g. right after the PC started): the first re-check comes later than this. */
const STORE_GRACE_MS = 60_000;

/**
 * When the status of a lost service is read again; the last delay repeats. The backend retries a
 * mark it set for a renewal that only failed (e.g. offline) no sooner than 10 minutes after the
 * last failure (`MARKED_RETRY_SECONDS` in `session_alert.py`); the first delays wait a little longer.
 */
const LOST_RECHECK_DELAYS_MS = [610_000, 610_000, 1_220_000] as const;

/** When a status check that failed is tried again; the last delay repeats. */
const FAILED_CHECK_DELAYS_MS = [5_000, 15_000, 60_000, 300_000] as const;

export interface AuthContextValue {
    isAuthenticated: boolean | null;
    authCheckComplete: boolean;
    authStatus: MultiGroupAuthStatus | null;
    authError: string | null;
    setAuthError: (error: string | null) => void;
    /** Re-reads every service's status; resolves with the backend's answer, or null when the check failed. */
    checkAuth: () => Promise<AuthStatusSnapshot | null>;
    connectedServices: string[];
    /**
     * Services with a sign-in the user did not take away: connected, renewing, or waiting for a new
     * login after the session ended. Only `forgetService` (the group was removed) takes one out. One
     * whose stored sign-in cannot be read counts only if it was seen signed in before.
     */
    signedInServices: string[];
    isServiceConnected: (serviceId: string) => boolean;
    isServiceDisconnected: (serviceId: string) => boolean;
    /** The token expired and the backend retries its renewal: signed in, not yet connected, needs no login. */
    isServiceRenewing: (serviceId: string) => boolean;
    /** The stored sign-in cannot be read just now, so whether there is one is unknown. */
    isStoreUnavailable: (serviceId: string) => boolean;
    getServiceError: (serviceId: string) => string | null;
    clearServiceError: (serviceId: string) => void;
    disconnectedServices: string[];
    // New: mark a service as disconnected (called by sync when SESSION_EXPIRED)
    markServiceDisconnected: (serviceId: string, error?: string) => void;
    /** Drops everything known about a service that was removed: it is not "lost", it was never signed in. */
    forgetService: (serviceId: string) => void;
    /**
     * Signs the service out: the backend deletes its stored sign-in (saved messages stay), the status
     * is read again, and a service it reads signed out is forgotten here. False, with the service
     * kept, when the sign-out was refused, or when the status could not be read or does not say that
     * the sign-in is gone. It does not stop a running sync: the caller does that first.
     */
    signOutService: (serviceId: string) => Promise<boolean>;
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
 * - Re-checking the status while a service is renewing or its stored sign-in cannot be read
 *   (`RENEW_RECHECK_DELAYS_MS`, and whenever the window becomes visible)
 * - Re-checking the status of a lost service, which the backend may still recover
 *   (`LOST_RECHECK_DELAYS_MS`, and whenever the window becomes visible)
 * - Trying a failed status check again (`FAILED_CHECK_DELAYS_MS`, and whenever the window
 *   becomes visible); until one succeeds, what was known before stays
 * - Taking a service out of the page's record of sign-ins held for this run only
 *   (`noteSignedOut`, which the start-up notice's line follows) at the three places where this
 *   provider learns that it is signed out: a status answer that says so (`saysSignedOut`), a
 *   renewal that finds no sign-in of it (`no_token`), and sync's report
 *   (`markServiceDisconnected`); never after a status read that failed, and never for an answer
 *   that leaves the question open (the token is being renewed, the store cannot be read)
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

    // The last status check failed.
    const [checkFailed, setCheckFailed] = useState(false);

    const refreshTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
    const hasInitializedRef = useRef(false);

    // Status requests are numbered. An answer says nothing about a service that was forgotten after
    // its request went out: it would bring the sign-in back.
    const statusAskedRef = useRef(0);
    const forgottenAtRef = useRef<Record<string, number>>({});

    const checkAuth = useCallback(async (): Promise<AuthStatusSnapshot | null> => {
        log(' Checking auth status for all services...');
        const asked = ++statusAskedRef.current;
        try {
            const res = await fetch('/api/auth/status');
            if (!res.ok) throw new Error(`http_${res.status}`);
            const answer: { services: AuthStatusSnapshot } = await res.json();
            // One that was forgotten after this was asked may be known again from a later answer.
            const unheard = Object.keys(answer.services).filter(serviceId => asked <= (forgottenAtRef.current[serviceId] ?? 0));
            const data = {
                services: Object.fromEntries(Object.entries(answer.services)
                    .filter(([serviceId]) => !unheard.includes(serviceId))),
            };

            // Use functional update to access previous state and merge properly.
            // This prevents clearing frontend-only disconnect state for services
            // whose JWT is still valid but whose server-side session was invalidated
            // (detected by sync as SESSION_EXPIRED).
            setServiceAuth(prev => {
                const newServiceAuth: ServiceAuthRecord = {};
                for (const serviceId of unheard) if (prev[serviceId]) newServiceAuth[serviceId] = prev[serviceId];

                for (const [serviceId, status] of Object.entries(data.services)) {
                    const connected = status.authenticated === true;
                    const dead = !connected && status.session_expired === true;
                    const unavailable = !connected && !dead && status.store_unavailable === true;
                    const storeUnavailableSince = unavailable ? prev[serviceId]?.storeUnavailableSince ?? Date.now() : null;
                    const renewing = !connected && !dead && status.token_expired === true
                        && (storeUnavailableSince === null || Date.now() - storeUnavailableSince < STORE_GRACE_MS);
                    const wasEverConnected = connected || dead || (renewing && !unavailable);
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
                            storeUnavailableSince,
                            syncMarked: false,
                        };

                        if (connected) {
                            log(`${serviceId}: connected, expires at ${status.expires_at ? new Date(status.expires_at * 1000).toLocaleTimeString() : 'unknown'}`);
                        } else if (dead) {
                            log(`${serviceId}: disconnected (session expired)`);
                        } else if (unavailable) {
                            log(`${serviceId}: unknown (the stored sign-in cannot be read)`);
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

            // A service this answer calls signed out has no sign-in left that is held for this
            // run: it leaves the page's record of them. Here, not in the updater above: this
            // tells the record's subscribers, and an updater must have no effects.
            for (const [serviceId, status] of Object.entries(data.services)) {
                if (saysSignedOut(status)) noteSignedOut(serviceId);
            }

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
            setCheckFailed(false);
            log(`Auth check complete: ${authenticatedServices.length} service(s) authenticated (backend)`);
            return data.services;
        } catch (e) {
            // One failed check says nothing about the groups that are signed in: keep
            // isAuthenticated and every service's state (at launch: nobody signed in yet), so
            // sync is not paused for all. An effect below tries again.
            setCheckFailed(true);
            console.error('[Auth] Auth check failed:', e);  // Keep error logging
            clientLog('auth_recheck_failed', { reason: 'check_failed' });
            return null;
        } finally {
            setAuthCheckComplete(true);
        }
    }, [setActiveService]);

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
    // Only `no_token` ends the connection here (and takes the service out of the record of
    // sign-ins held for this run). Any answer that is neither a success nor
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
                    noteSignedOut(serviceId);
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
        if (await checkAuth() === null) {
            // The status is unknown too: keep the service as it is and try again in a minute
            // (a target 10 min past that is what the scheduler turns into 1 min, plus jitter).
            scheduleRefreshForService(serviceId, Date.now() + 11 * 60_000);
        }
    }, [scheduleRefreshForService, checkAuth]);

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
                storeUnavailableSince: null,
                syncMarked: true,
            },
        }));
        // The session ended: no sign-in of the service is held for this run any more.
        noteSignedOut(serviceId);
    }, []);

    const forgetService = useCallback((serviceId: string) => {
        log(`${serviceId}: forgotten (removed)`);
        clearTimeout(refreshTimersRef.current[serviceId]);
        delete refreshTimersRef.current[serviceId];
        forgottenAtRef.current[serviceId] = statusAskedRef.current;
        setServiceAuth(prev => {
            const next = { ...prev };
            delete next[serviceId];
            return next;
        });
    }, []);

    const signOutService = useCallback(async (serviceId: string): Promise<boolean> => {
        let reason: string | null = null;
        try {
            const res = await fetch(`/api/auth/logout?service=${encodeURIComponent(serviceId)}`, { method: 'POST' });
            if (!res.ok) reason = `http_${res.status}`;
        } catch {
            reason = 'unreachable';
        }
        if (reason === null) {
            // `/logout` also answers 200 when the deletion failed: only the status tells. An expired
            // or dead sign-in is still a stored one.
            const statuses = await checkAuth();
            const status = statuses?.[serviceId];
            if (status && saysSignedOut(status) && !status.token_expired && !status.session_expired) {
                forgetService(serviceId);
                noteSignedOut(serviceId);
                return true;
            }
            reason = statuses ? 'still_signed_in' : 'status_unread';
        }
        clientLog('auth_recheck_failed', { service: serviceId, phase: 'sign_out', reason });
        return false;
    }, [forgetService, checkAuth]);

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
        () => Object.values(serviceAuth).some(s => s.renewing === true || !!s.storeUnavailableSince),
        [serviceAuth]
    );

    const anyLost = useMemo(() => Object.values(serviceAuth).some(isLost), [serviceAuth]);

    // The re-check schedule below must not restart when the check's identity
    // changes, so it calls the latest one through this ref.
    const checkAuthRef = useRef(checkAuth);
    useEffect(() => {
        checkAuthRef.current = checkAuth;
    }, [checkAuth]);

    // One re-check loop at a time. While any service is renewing (or unknown) it follows
    // RENEW_RECHECK_DELAYS_MS; else, while one is lost (the backend recovers a service that was
    // only offline, and nothing else would tell the window), LOST_RECHECK_DELAYS_MS; else, after
    // a failed check, FAILED_CHECK_DELAYS_MS. Each also checks when the window becomes visible.
    // A failed check changes nothing and keeps the schedule, also when the check rejects
    // (breadcrumb auth_recheck_failed, reason check_threw). The checks stop (timer and listener
    // removed) when none of the three holds any more and on unmount.
    const recheckMode = anyRenewing ? 'renewing' : anyLost ? 'lost' : checkFailed ? 'failed' : null;
    useEffect(() => {
        if (!recheckMode) return;
        const delays = {
            renewing: RENEW_RECHECK_DELAYS_MS,
            lost: LOST_RECHECK_DELAYS_MS,
            failed: FAILED_CHECK_DELAYS_MS,
        }[recheckMode];
        let cancelled = false;
        let step = 0;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const recheck = async () => {
            try {
                await checkAuthRef.current();
            } catch {
                clientLog('auth_recheck_failed', { reason: 'check_threw' });
            }
        };
        const scheduleNext = () => {
            const delay = delays[Math.min(step, delays.length - 1)];
            step += 1;
            log(`${recheckMode}: re-checking status in ${Math.round(delay / 1000)} s`);
            timer = setTimeout(async () => {
                await recheck();
                if (!cancelled) scheduleNext();
            }, delay);
        };
        const onVisibility = () => {
            if (document.visibilityState === 'visible') {
                log(`${recheckMode}: window visible, re-checking status`);
                void recheck();
            }
        };
        scheduleNext();
        document.addEventListener('visibilitychange', onVisibility);
        return () => {
            cancelled = true;
            if (timer) clearTimeout(timer);
            document.removeEventListener('visibilitychange', onVisibility);
        };
    }, [recheckMode]);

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

    const signedInServices = useMemo(
        () => Object.entries(serviceAuth)
            .filter(([_, state]) => state.wasEverConnected === true)
            .map(([serviceId]) => serviceId),
        [serviceAuth]
    );

    // Update isAuthenticated based on serviceAuth.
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

    const isStoreUnavailable = useCallback(
        (serviceId: string) => !!serviceAuth[serviceId]?.storeUnavailableSince,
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
            .filter(([_, state]) => isLost(state))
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
            signedInServices,
            isServiceConnected,
            isServiceDisconnected,
            isServiceRenewing,
            isStoreUnavailable,
            getServiceError,
            clearServiceError,
            disconnectedServices,
            markServiceDisconnected,
            forgetService,
            signOutService,
            getServiceExpiresAt,
            getScheduledRefreshServices,
        }),
        [
            isAuthenticated, authCheckComplete, authStatus, authError, setAuthError,
            checkAuth, connectedServices, signedInServices, isServiceConnected, isServiceDisconnected, isServiceRenewing, isStoreUnavailable,
            getServiceError, clearServiceError, disconnectedServices,
            markServiceDisconnected, forgetService, signOutService, getServiceExpiresAt, getScheduledRefreshServices,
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
