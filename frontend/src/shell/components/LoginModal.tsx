import React, { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { AlertCircle, LogIn, X } from 'lucide-react';
import { useTranslation } from '../../i18n';
import { Button, IconButton, LiveRegion, Modal } from '../../design/primitives';
import { groupTokens } from '../../design/tokens';
import { groupScopeStyle } from '../../design/groupScope';
import { ScopeContext } from '../../design/scopeContext';
import { logDialogLoad } from '../../design/dialog/dialogLog';
import { logWait, useLoadingStages } from '../../design/loading';
import { clientLog } from '../../utils/clientLog';
import { openExternal } from '../../utils/openExternal';
import { pollJson } from '../../utils/pollJson';
import { serviceIdToGroupId } from '../../config/colors';
import { getServiceById } from '../../data/services';
import { FEATURE_DEFINITIONS } from '../../config/features';
import type { FeatureId } from '../../store/appStore';
import type { LoginAnswer } from '../../types';
import { cn } from '../../utils/classnames';
import { ConfirmDialog } from './ConfirmDialog';
import { useOptionalAuth } from '../context/AuthContext';
import { noteSignInRunOnly, noteSignInStored, useLastSignInNotStored, useSignInRunOnly } from '../hooks/useStartupNotices';
import {
    type CancelLoginResult,
    type LoginVerifier,
    awaitLoginCancel,
    cancelLogin,
    getLoginPhase,
    getLoginStartedAt,
    isLoginCancelling,
    loginGeneration,
    newLoginAttempt,
    ownsLogin,
    setLoginAbort,
    setLoginFinishing,
    subscribeLoginLock,
    tryLockLogin,
    unlockLogin,
} from './loginLock';

/** The `detail` and `code` of an error answer, each null when absent (never shown or logged as text). */
async function readError(res: Response): Promise<{ detail: string | null; code: string | null }> {
    try {
        const body = (await res.json()) as { detail?: unknown; code?: unknown } | null;
        return {
            detail: typeof body?.detail === 'string' ? body.detail : null,
            code: typeof body?.code === 'string' ? body.code : null,
        };
    } catch {
        return { detail: null, code: null };
    }
}

/**
 * Whether an OK login answer says that the sign-in was stored. Only `stored: false` says it was
 * not: an answer without the field, or with a body that cannot be read, counts as stored.
 */
async function readStored(res: Response): Promise<boolean> {
    try {
        const body: unknown = await res.json();
        return (body as Partial<LoginAnswer> | null)?.stored !== false;
    } catch {
        return true;
    }
}

/** Where Google Chrome, which the sign-in opens, is had from. */
const CHROME_URL = 'https://www.google.com/chrome/';

/**
 * Why a login did not work: `chrome_not_found` (the backend's `detail`), `closed`, `timeout` or
 * `offline` (the `code` of its 401 answer) or anything else.
 */
type LoginFailure = 'failed' | 'chrome_not_found' | 'closed' | 'timeout' | 'offline';

const FAILURE_BY_CODE: Partial<Record<string, LoginFailure>> = {
    login_closed: 'closed',
    login_timeout: 'timeout',
    login_offline: 'offline',
};

const FAILURE_KEY: Record<Exclude<LoginFailure, 'chrome_not_found'>, string> = {
    failed: 'login.loginFailed',
    closed: 'login.failedClosed',
    timeout: 'login.failedTimeout',
    offline: 'login.failedOffline',
};

/** A login stopped by Cancel: the dialog breadcrumb plus `ui_wait` with how long it had waited since `started`. */
function logCancelled(started: number | null): void {
    logDialogLoad('login', 'cancelled');
    logWait('login', 'cancelled', started === null ? 0 : Date.now() - started);
}

/**
 * The `login_cancel` breadcrumb (codes only): `ok` cancelled; `ok`/`not_cancelled` nothing left to
 * cancel and the service is not logged in; `skipped`/`completed` the login had succeeded after
 * all (its success path runs); `error`/`failed|unreachable|timeout` the cancel request failed;
 * `skipped` nothing to cancel.
 */
function logCancelOutcome({ backend, completed }: CancelLoginResult): void {
    if (completed) logDialogLoad('login_cancel', 'skipped', undefined, 'completed');
    else if (backend === 'cancelled') logDialogLoad('login_cancel', 'ok');
    else if (backend === 'not_cancelled') logDialogLoad('login_cancel', 'ok', undefined, 'not_cancelled');
    else if (backend === 'failed' || backend === 'unreachable' || backend === 'timeout') logDialogLoad('login_cancel', 'error', undefined, backend);
    else logDialogLoad('login_cancel', 'skipped');
}

interface LoginModalProps {
    serviceId: string;
    featureId: FeatureId;
    onClose: () => void;
    /** Awaited: the login stays locked until a returned promise settles. */
    onSuccess: () => void | Promise<void>;
    isDisconnected?: boolean;  // true if session expired (vs never connected)
    isFreshPrompt?: boolean;   // true for gentle "connect your account?" prompt after adding service
    /** Place in a run of several logins (first launch); not shown when there is only one. */
    step?: { current: number; total: number };
    /** Opens the report dialog; with it, a failure line is followed by "Report a problem". */
    onReport?: () => void;
}

/**
 * Login for one service (spec D2d decisions 5–7, 22): the service's official banner, like its
 * chat header, in that service's colours (group scope), and one primary sign-in button.
 *
 * While it connects (loading UX L6), Close, Cancel, Escape and the backdrop stay usable: they
 * cancel the login (`cancelLogin`: abort, backend cancel, unlock) and close. A cancel is not a
 * failure (no error text). Staged copy appears at 3 s and 10 s. Once the login answered OK
 * (`finishing`), Cancel and Close are blocked with a reason: the single-session login is kept.
 *
 * Google Chrome: on open (and for another service) it asks whether Chrome is installed, without
 * holding anything back. Only "not installed" shows something: a sentence, handed to the polite
 * announcer too, and a link to get Chrome, with the sign-in button still enabled (the check can be
 * wrong).
 *
 * A failure says which way it went (closed, took too long, no connection, no Chrome, else
 * failed), with the way to report it. Logs `chrome_preflight` and `login_failure`.
 *
 * What it says about storing the sign-in:
 * - While the store of the shown service's sign-in does not answer (`isStoreUnavailable`), the
 *   dialog says so (`login.storeUnavailable`), and hands the sentence to the polite announcer.
 * - The line that sign-ins are stored (`login.credentialsSaved`) is left out, with nothing in its
 *   place: until the shown service changes, once the store did not answer for it while this
 *   dialog showed it or once this dialog's sign-in is known not to be stored; and in every
 *   dialog while some service's sign-in of this run is on record as not stored
 *   (`useSignInRunOnly`), or while the last sign-in of this run that worked was not stored
 *   (`useLastSignInNotStored`). The second holds for the whole run and for every service, also
 *   after that service's session ended or it was removed and the record is empty again; it
 *   ends only with a stored sign-in of any service.
 * - A sign-in that worked is put on that record when its success path goes on (1.5 s after it
 *   is known), whatever the dialog shows by then: not stored, with `noteSignInRunOnly`, which
 *   raises the start-up notice's line; stored, with `noteSignInStored`, which takes its service
 *   off the record again. The same two calls set the run-wide flag and set it back. The `login`
 *   breadcrumb of a sign-in that is not stored carries the reason `not_stored`, with the
 *   outcome `ok` and with `skipped` (the dialog shows another service by then). Not stored
 *   means: the answer says `stored: false`, or, for a cancel that found the sign-in completed
 *   (it has no answer), the store did not answer for the service as that sign-in started.
 */
export const LoginModal: React.FC<LoginModalProps> = ({
    serviceId,
    featureId,
    onClose,
    onSuccess,
    isDisconnected = false,
    isFreshPrompt = false,
    step,
    onReport,
}) => {
    const { t } = useTranslation();
    const titleId = useId();
    // App-wide (loginLock): a dialog mounted while another one's login is in flight shows it as busy.
    const phase = useSyncExternalStore(subscribeLoginLock, getLoginPhase);
    const startedAt = useSyncExternalStore(subscribeLoginLock, getLoginStartedAt);
    const cancelling = useSyncExternalStore(subscribeLoginLock, isLoginCancelling);
    const isLoading = phase !== 'idle';
    const finishing = phase === 'finishing';
    // A login being cancelled is winding down: no "finish in the browser" copy for it.
    const { stage } = useLoadingStages(phase === 'connecting' && !cancelling, { surface: 'login', startedAt: startedAt ?? undefined });
    // A cancel waiting on the backend (browser closing; at most 15 s): "still cancelling" from 3 s.
    const { stage: cancelStage } = useLoadingStages(cancelling, { surface: 'login_cancel' });
    const cancelSlow = cancelStage === 'slow' || cancelStage === 'verySlow';
    // Null outside an AuthProvider (dialog tests): a cancel then cannot re-check and stays a cancel.
    const auth = useOptionalAuth();
    const authRef = useRef(auth);
    authRef.current = auth;
    // Some service's sign-in of this run is on record as not stored.
    const signInRunOnly = useSignInRunOnly();
    // The last sign-in of this run that worked was not stored (run-wide; outlives the record's entry).
    const lastSignInNotStored = useLastSignInNotStored();
    const onCloseRef = useRef(onClose);
    onCloseRef.current = onClose;
    const [error, setError] = useState<LoginFailure | null>(null);
    const [showGeoWarning, setShowGeoWarning] = useState(false);
    // The check on open said that Google Chrome is not installed.
    const [chromeMissing, setChromeMissing] = useState(false);

    // The service this dialog currently shows; a login that finishes for another one is stale.
    const currentServiceRef = useRef(serviceId);
    currentServiceRef.current = serviceId;

    // The dialog is reused across services (login carousel): a new service starts clean, so a
    // failed login's error never shows on the next service's dialog. The login lock is app-wide
    // (loginLock), so a login still in flight keeps blocking a second one (single-session token).
    const [shownService, setShownService] = useState(serviceId);
    // The shown service's sign-in is not stored, or would not be: set, and kept until the service
    // changes, once its store did not answer or this dialog's sign-in was found not stored.
    const [unstored, setUnstored] = useState(false);
    if (shownService !== serviceId) {
        setShownService(serviceId);
        setError(null);
        setShowGeoWarning(false);
        setUnstored(false);
    }
    const storeUnavailable = auth?.isStoreUnavailable(serviceId) === true;
    // Kept after that state ends: a status that reads signed in ends it, and a cancel that finds
    // the sign-in completed reads such a status before the result is known here.
    if (storeUnavailable && !unstored) setUnstored(true);
    const saysStored = !storeUnavailable && !unstored && !signInRunOnly && !lastSignInNotStored;

    const service = getServiceById(serviceId);
    const feature = FEATURE_DEFINITIONS[featureId];
    const groupId = serviceIdToGroupId(serviceId);
    const isLight = groupTokens[groupId].official.headerStyle === 'light';

    // A Yodel geo check that resolves after this dialog unmounted must not log in.
    const mountedRef = useRef(true);
    useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; };
    }, []);

    // Nothing waits for this answer; one that comes after the dialog closed or moved to another
    // service is dropped.
    // The request's key is this dialog's own: another mounted dialog's question does not abort it.
    useEffect(() => {
        const controller = new AbortController();
        void pollJson<{ chrome?: boolean | null }>(`chrome_preflight${titleId}`, '/api/auth/browser', {
            signal: controller.signal,
            replace: true,
        }).then((answer) => {
            if (controller.signal.aborted || answer.status === 'aborted') return;
            const chrome = answer.status === 'ok' ? answer.data?.chrome : null;
            clientLog('chrome_preflight', { result: chrome === true ? 'present' : chrome === false ? 'missing' : 'unknown' });
            setChromeMissing(chrome === false);
        });
        return () => controller.abort();
    }, [serviceId, titleId]);

    // One login at a time for the whole app (single-session token): the lock is taken
    // synchronously on the first click, before the Yodel geo check, so a second click (in this
    // dialog or in one mounted later) cannot start a second login.

    /**
     * After a cancel the backend did not confirm: did the login of `service` complete after all?
     * True when the re-checked status shows it authenticated with a new token (a still-valid old
     * token of an expired session does not count).
     */
    const verifyLogin: LoginVerifier = async (service, baselineExpiresAt) => {
        const current = authRef.current;
        if (!current) return false;
        const snapshot = await current.checkAuth();
        const status = snapshot?.[service];
        if (!status?.authenticated) return false;
        const expiresAt = status.expires_at ? status.expires_at * 1000 : null;
        return baselineExpiresAt === null || expiresAt !== baselineExpiresAt;
    };

    /** Logs in for `loginService`; the caller holds the lock (taken at `gen`), which this releases when done. */
    const doLogin = async (loginService: string, gen: number) => {
        setError(null);
        let failure: LoginFailure = 'failed';
        const controller = new AbortController();
        const attempt = newLoginAttempt();
        const started = getLoginStartedAt();
        // What a sign-in with no answer goes by (a cancel that finds it completed).
        const storeAwayAtStart = authRef.current?.isStoreUnavailable(loginService) === true;
        setLoginAbort(controller, {
            service: loginService,
            attempt,
            baselineExpiresAt: authRef.current?.getServiceExpiresAt(loginService) ?? null,
        });
        try {
            let res: Response | null = null;
            try {
                res = await fetch(
                    `/api/auth/login?service=${encodeURIComponent(loginService)}&attempt=${encodeURIComponent(attempt)}`,
                    { method: 'POST', signal: controller.signal }
                );
            } catch (err: unknown) {
                if (!controller.signal.aborted) throw err;
                // Cancel (this dialog or another): it decides whether the login completed after all.
                const result = await awaitLoginCancel();
                if (!result?.completed) {
                    logCancelled(started);
                    return;
                }
            }
            const { detail, code } = res && !res.ok ? await readError(res) : { detail: null, code: null };
            if (res?.status === 409 && detail === 'login_cancelled') {
                // The backend stopped this login (POST /login/cancel): a cancel, not a failure.
                logCancelled(started);
                return;
            }
            if (res && !res.ok) {
                failure = detail === 'chrome_not_found' ? 'chrome_not_found' : FAILURE_BY_CODE[code ?? ''] ?? 'failed';
                throw new Error(failure);
            }
            // Answered OK, or a cancel found it completed: the normal success path.
            setLoginFinishing();
            const stored = res ? await readStored(res) : !storeAwayAtStart;
            if (!stored && currentServiceRef.current === loginService) setUnstored(true);

            // Brief delay before advancing to prevent concurrent browser launches
            await new Promise(resolve => setTimeout(resolve, 1500));
            // Whatever is open by now: the sign-in happened, so the record of this run follows it
            // (the notice gets its line, or loses it once no service is left on the record).
            if (stored) noteSignInStored(loginService);
            else noteSignInRunOnly(loginService);
            const reason = stored ? undefined : 'not_stored';
            if (currentServiceRef.current === loginService) {
                logDialogLoad('login', 'ok', undefined, reason);
                // Hold the lock until the caller has moved on (e.g. App's auth check has advanced).
                // The login itself worked: a failure here is not a failed login, so the user is
                // never asked to sign in again on a single-session token.
                try {
                    await onSuccess();
                } catch {
                    logDialogLoad('login', 'error', undefined, 'after_login');
                }
            } else {
                logDialogLoad('login', 'skipped', undefined, reason);
            }
        } catch {
            logDialogLoad('login', 'error', undefined, 'failed');
            if (mountedRef.current && currentServiceRef.current === loginService) {
                clientLog('login_failure', { reason: failure });
                setError(failure);
            }
        } finally {
            // A cancelled (or replaced) login is not ours to release.
            if (ownsLogin(gen)) unlockLogin();
        }
    };

    const handleLogin = async () => {
        if (!tryLockLogin()) return;
        const gen = loginGeneration();
        const loginService = serviceId;
        // Yodel's web service is Japan-only. Warn before a login attempt from
        // another region, since the login/data servers reject non-JP connections.
        if (loginService === 'yodel') {
            let blocked = false;
            try {
                const res = await fetch('/api/auth/geo-availability?service=yodel', { cache: 'no-store' });
                if (!res.ok) {
                    logDialogLoad('login_geo', 'error', undefined, 'failed');
                } else if ((await res.json()).blocked) {
                    blocked = true;
                } else {
                    logDialogLoad('login_geo', 'ok');
                }
            } catch {
                // Check failed (offline, etc.) — don't block the user; let login proceed.
                logDialogLoad('login_geo', 'error', undefined, 'unreachable');
            }
            // Cancelled during the check: cancelLogin already released the lock.
            if (!ownsLogin(gen)) {
                logDialogLoad('login', 'skipped');
                return;
            }
            // The dialog closed, or moved to another service, while the check was pending: never
            // log in (or warn) for the old one.
            if (!mountedRef.current || currentServiceRef.current !== loginService) {
                logDialogLoad('login', 'skipped');
                unlockLogin();
                return;
            }
            if (blocked) {
                logDialogLoad('login_geo', 'skipped', undefined, 'blocked');
                setShowGeoWarning(true);
                unlockLogin();
                return;
            }
        }
        await doLogin(loginService, gen);
    };

    const confirmGeoWarning = () => {
        setShowGeoWarning(false);
        if (!tryLockLogin()) return;
        void doLogin(serviceId, loginGeneration());
    };

    /**
     * Close, Cancel, Escape and the backdrop. While connecting they cancel the login, then close
     * once the backend answered (if the login turns out to have succeeded, its success path runs
     * instead). Once the login answered OK (`finishing`) they are refused, so a working login is
     * never undone.
     */
    const handleDismiss = () => {
        if (getLoginPhase() === 'finishing') {
            logDialogLoad('login_cancel', 'skipped');
            return;
        }
        if (getLoginPhase() === 'connecting') {
            if (isLoginCancelling()) return; // already winding down
            void cancelLogin(serviceId, verifyLogin).then((result) => {
                logCancelOutcome(result);
                // This dialog's login completed after all: its success path moves on (onSuccess).
                if (result.completed && result.service === currentServiceRef.current) return;
                onCloseRef.current();
            });
            return;
        }
        onClose();
    };

    const title = isFreshPrompt
        ? t('login.connectPromptTitle')
        : isDisconnected
            ? t('login.sessionExpired')
            : t('login.loginRequired');
    const description = isFreshPrompt
        ? t('login.connectPromptDesc', { service: service?.displayName ?? serviceId })
        : isDisconnected
            ? t('login.sessionExpiredDesc', {
                service: service?.displayName ?? serviceId,
                feature: feature ? t(feature.labelKey) : featureId,
            })
            : t('login.premiumFeatureDesc', {
                feature: feature ? t(feature.labelKey) : featureId,
                service: service?.name ?? serviceId,
            });

    const scopeStyle = groupScopeStyle(groupId);
    // A sign-in window that was closed, timed out or found no connection did open: Chrome is there.
    const saysNoChrome = error === 'chrome_not_found' || (chromeMissing && (error === null || error === 'failed'));

    return (
        <>
            <Modal isOpen onClose={handleDismiss} layout="bare" labelledBy={titleId} logId="login" className="max-w-md">
                <div className="flex min-h-0 flex-col" style={scopeStyle}>
                    {/* The service's official banner, drawn like its chat header. */}
                    <div
                        data-testid="login-banner"
                        className={cn('flex shrink-0 items-center gap-3 px-6 py-4', isLight ? 'bg-sheet text-group-title' : 'bg-group-title text-inverse')}
                    >
                        <span
                            aria-hidden="true"
                            className={cn('flex h-10 w-10 shrink-0 items-center justify-center rounded-pill', isLight ? 'bg-accent-subtle' : 'bg-viewer-control')}
                        >
                            <LogIn className="h-5 w-5" />
                        </span>
                        <div className="min-w-0 flex-1">
                            <h2 id={titleId} className="truncate text-title font-bold">{title}</h2>
                            <p className={cn('truncate text-small', isLight && 'text-secondary')}>{service?.displayName ?? serviceId}</p>
                        </div>
                        <IconButton
                            size="sm"
                            variant={isLight ? 'ghost' : 'overlay'}
                            shape="rounded"
                            aria-label={t('common.close')}
                            aria-disabled={finishing || undefined}
                            title={finishing ? t('login.finishing') : undefined}
                            icon={<X />}
                            onClick={handleDismiss}
                        />
                    </div>
                    {isLight && <div className="h-1 shrink-0 bg-group-title-bar" />}

                    <div className="flex flex-col gap-4 overflow-y-auto p-6">
                        {step && step.total > 1 && (
                            <p className="text-caption text-muted">{t('login.step', { current: step.current, total: step.total })}</p>
                        )}
                        <p className="text-body text-secondary">{description}</p>
                        {/* The Chrome sentence below says the same of a PC without Chrome. */}
                        {!saysNoChrome && <p className="text-small text-secondary">{t('login.chromeOpens')}</p>}
                        {storeUnavailable && <p className="text-body text-secondary">{t('login.storeUnavailable')}</p>}

                        {(stage === 'slow' || stage === 'verySlow' || cancelSlow) && (
                            <p role="status" aria-live="polite" className="text-small text-secondary">
                                {cancelSlow
                                    ? t('login.cancelling')
                                    : stage === 'verySlow' ? t('login.waitingVerySlow') : t('login.waitingSlow')}
                            </p>
                        )}

                        {saysNoChrome && (
                            <div className="flex flex-col items-start gap-2">
                                {/* Information before any sign-in, an alert once one failed for it: keyed, so the alert is a new element. */}
                                {error === 'chrome_not_found'
                                    ? <p key="alert" role="alert" className="text-small text-primary">{t('login.chromeNotFound')}</p>
                                    : <p key="notice" className="text-small text-primary">{t('login.chromeNeeded')}</p>}
                                <Button variant="ghost" size="sm" onClick={() => openExternal(CHROME_URL, 'login')}>
                                    {t('login.getChrome')}
                                </Button>
                            </div>
                        )}
                        {error !== null && error !== 'chrome_not_found' && (
                            <p role="alert" className="flex items-center gap-2 text-small text-status-danger">
                                <AlertCircle aria-hidden="true" className="h-4 w-4 shrink-0" />
                                {t(FAILURE_KEY[error])}
                            </p>
                        )}
                        {error !== null && onReport && (
                            <Button variant="ghost" size="sm" className="self-start" onClick={onReport}>
                                {t('reportFlow.menu')}
                            </Button>
                        )}

                        <div className="flex gap-3">
                            <Button
                                variant="secondary"
                                className="flex-1"
                                onClick={handleDismiss}
                                loading={cancelling}
                                disabledReason={finishing ? t('login.finishing') : undefined}
                            >
                                {isFreshPrompt ? t('login.maybeLater') : t('common.cancel')}
                            </Button>
                            <Button variant="primary" className="flex-1" onClick={handleLogin} loading={isLoading}>
                                {isLoading
                                    ? t('login.connecting')
                                    : isFreshPrompt ? t('login.connectAccount') : t('common.login')}
                            </Button>
                        </div>

                        {saysStored && <p className="text-center text-caption text-muted">{t('login.credentialsSaved')}</p>}
                    </div>
                </div>
            </Modal>
            {/* One message, so that neither sentence replaces the other. */}
            <LiveRegion
                message={[
                    storeUnavailable ? t('login.storeUnavailable') : '',
                    chromeMissing && error === null ? t('login.chromeNeeded') : '',
                ].filter(Boolean).join(' ')}
            />
            {/* The warning is its own portal: hand it this login's group so it does not inherit the screen behind (spec §4). */}
            <ScopeContext.Provider value={{ scope: 'group', style: scopeStyle }}>
                <ConfirmDialog
                    open={showGeoWarning}
                    title={t('login.yodelJpOnlyTitle')}
                    message={t('login.yodelJpOnlyMessage')}
                    confirmLabel={t('login.loginAnyway')}
                    cancelLabel={t('common.close')}
                    variant="warning"
                    onConfirm={confirmGeoWarning}
                    onCancel={() => { logDialogLoad('login', 'cancelled'); setShowGeoWarning(false); }}
                />
            </ScopeContext.Provider>
        </>
    );
};
