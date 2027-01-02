/**
 * Sync hook for managing message synchronization across services.
 *
 * Handles:
 * - Starting/stopping sync for individual or all services
 * - Polling for sync progress updates
 * - Session expiry detection and re-authentication flow
 * - Sync state management (idle, queued, running, complete, error), following the
 *   backend sync queue (one job at a time; start-all sequences via GET /api/sync/queue)
 * - Driving the verify/fix media flow (scanning for missing media and repairing gaps)
 *
 * @example
 * ```tsx
 * function SyncButton() {
 *   const { startSync } = useSync({
 *     isAuthenticated: true,
 *     appSettings: settings,
 *     connectedServices: ['hinatazaka46'],
 *     gatedServices: [],
 *     holdAutomaticStarts: null,
 *     setAuthError: setError,
 *     setIsAuthenticated: setAuth,
 *   });
 *
 *   // Progress is not returned: it lives in syncProgressStore and views subscribe with a selector.
 *   const isSyncing = useSyncProgressStore(selectIsSyncing);
 *
 *   return (
 *     <button onClick={() => startSync(true)}>
 *       {isSyncing ? 'Syncing...' : 'Sync Now'}
 *     </button>
 *   );
 * }
 * ```
 *
 * @module useSync
 */

import { useState, useRef, useEffect, useLayoutEffect, useCallback } from 'react';
import type { SyncProgress, AppSettings } from '../../features/messages/MessagesFeature';
import { useAppStore } from '../../store/appStore';
import i18n from '../../i18n';
import { clientLog } from '../../utils/clientLog';
import { pollJson, pollLogKey, useUnmountSignal } from '../../utils/pollJson';
import { getSyncUnitLabel } from '../../utils/syncFormatters';
import { setActiveProgress, setServiceProgress, useSyncProgressStore } from '../syncProgressStore';

// Debug flag - set localStorage.setItem('DEBUG_SYNC', 'true') to enable
const SYNC_DEBUG = typeof localStorage !== 'undefined' && localStorage.getItem('DEBUG_SYNC') === 'true';
const log = SYNC_DEBUG
    ? (...args: unknown[]) => console.log('[Sync]', ...args)
    : () => {};

// SD-CONTRACT-11: distinguish "sync already running" from every other 4xx.
// The old code treated ANY 400 as "already running" and started polling — so an
// invalid-service 400 (or any future 400 variant) sent the UI into a progress
// poll for a service the backend rejected. Only a genuine "already running"
// response should poll. Accepts:
//   - HTTP 409 (the intended status once the backend uses it), except `folder_missing`, or
//   - HTTP 400 whose body detail matches the current "already running" text
//     (backend/api/sync.py: "Sync already running for {service}").
// Any other 4xx is a real error.
function isAlreadyRunning(status: number, body: { detail?: unknown; code?: unknown } | null): boolean {
    if (isFolderMissing(status, body)) return false;
    if (status === 409) return true;
    if (status === 400 && typeof body?.detail === 'string') {
        return /already running/i.test(body.detail);
    }
    return false;
}

/** The start was refused because the output folder is missing. */
function isFolderMissing(status: number, body: { code?: unknown } | null): boolean {
    return status === 409 && body?.code === 'folder_missing';
}

// SD-FE-GAP-B-08: the backend's `detail` field doubles as human-readable
// progress text AND (for sync errors) a machine sentinel like "SESSION_EXPIRED".
// Known sentinels are mapped to localized strings at their handling sites, but
// an UNKNOWN sentinel would otherwise render verbatim in the modal (e.g. in the
// running-state detail line). Detect the sentinel shape (ALL_CAPS_UNDERSCORE,
// no spaces) and fall back to a friendly generic so a raw code never reaches
// the user. Ordinary progress text ("Fetching page 3") passes through unchanged.
// Exported for unit testing.
export function friendlySyncDetail(detail: unknown, fallback: string): string | undefined {
    if (typeof detail !== 'string' || detail.length === 0) return undefined;
    if (/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/.test(detail)) return fallback;
    return detail;
}

/**
 * How a sequential sync ended. `completed` counts services that reached `complete`;
 * `failed` counts the rest (error, idle, failed start, and, after a cancel, the
 * cancelled service plus every service the cancel skipped). `cancelled` is true
 * when the user's Cancel ended the sequence early. `lost` is true when the
 * followed sequence disappeared from the backend (restart, replaced): the counts
 * are those of the last queue read.
 */
export interface SequentialSyncOutcome {
    completed: number;
    failed: number;
    cancelled: boolean;
    lost?: boolean;
    /** Every service ended, but some rooms or files were left for the next sync. */
    incomplete?: boolean;
}

/** Info about an ongoing sequential (multi-service) sync */
export interface SequentialSyncInfo {
    /** Total number of services being synced */
    total: number;
    /** Zero-based index of the currently syncing service */
    currentIndex: number;
    /** Service ID currently being synced */
    currentService: string;
    /** Every service of the sequence, in sync order (the dialog's step row shows one marker each). */
    services: string[];
}

/** Return type for the useSync hook. */
export interface UseSyncReturn {
    /** Whether the sync modal is visible */
    showSyncModal: boolean;
    /** Toggle sync modal visibility */
    setShowSyncModal: (show: boolean) => void;
    /** Increments when sync completes (triggers message refresh) */
    syncVersion: number;
    /** Start sync for a specific service (or active service if not specified) */
    startSync: (blocking: boolean, service?: string, forceResync?: boolean) => Promise<void>;
    /** Verify downloaded media and re-download any missing files (or active service if not specified) */
    verifyAndFix: (service?: string) => Promise<void>;
    /**
     * Cancel a running or queued sync/verify and make the modal dismissible
     * (SD-FE-GAP-B-08). Without a service it targets the sequential sync's current
     * service, else the active service. During a followed sequential sync, calling
     * it without a service (or with the current service) ends the whole sequence
     * in the backend, also when the start-all has not answered yet.
     */
    cancelSync: (service?: string) => Promise<void>;
    /** Start the last blocking sync or verify again (the dialog's "try again");
     *  after a sequence, only the services that failed. */
    retrySync: () => Promise<void>;
    /** Start sync for all connected services */
    startSyncAllServices: (blocking: boolean) => Promise<void>;
    /** Start a sequential sync (one backend sequence in the backend's fixed service order,
     *  one at a time, with the blocking modal); a second call while one runs joins it. */
    startSequentialSync: (services: string[]) => Promise<SequentialSyncOutcome>;
    /** Info about the current sequential sync (null if not running) */
    sequentialSyncInfo: SequentialSyncInfo | null;
    /** The services of the blocking sequence this window follows, from its start (or its adoption
     *  after a reload) until it has ended; null when there is none. */
    followedSequence: string[] | null;
    /** The backend was asked for a blocking sequence still running from before a reload: one that
     *  was found is followed by now. False until the user is signed in and the app is configured. */
    resumeChecked: boolean;
    /** Service ID that triggered session expiry (shows LoginModal) */
    sessionExpiredService: string | null;
    /** Clear the session expiry state */
    clearSessionExpired: (reconnectedService?: string) => void;
    /** Whether a progress poll is currently running for the service */
    isPolling: (service: string) => boolean;
    /** Follow a sync that is already running (started by the backend) without blocking the UI */
    followSync: (service: string) => void;
    /** `run_id` of the last progress response a poller handled for the service (undefined if none) */
    lastHandledRunId: (service: string) => number | undefined;
}

/** Consecutive timed-out / failed progress reads tolerated (when not running) before "lost connection". */
const MAX_PROGRESS_RETRIES = 3;
/** Spacing between progress read retries. */
const PROGRESS_RETRY_MS = 1000;

/** `/api/sync/progress` body (every field optional: an unknown state is handled). */
interface SyncProgressResponse {
    run_id?: number;
    state?: string;
    phase?: string;
    phase_name?: string;
    phase_number?: number;
    completed?: number;
    total?: number;
    elapsed_seconds?: number;
    run_elapsed_seconds?: number;
    eta_seconds?: number;
    eta_reason?: SyncProgress['eta_reason'];
    failed?: number;
    resumed?: number;
    read?: number;
    queue_position?: number | null;
    /** Kind of the job the tracker shows ("sync" / "verify"). */
    job_kind?: string | null;
    speed?: number;
    speed_unit?: string;
    detail?: string;
    detail_extra?: string;
    /** Machine-readable detail: `initializing` / `scanning_media` are worded by `wordedDetail`,
     *  `scanning_history` by `getSyncDetail`. */
    detail_code?: string | null;
    error_code?: string;
    result?: SyncProgress['result'];
    left_out?: LeftOut | null;
}

/** What a completed sync could not read; the next one tries it again. */
interface LeftOut {
    rooms?: number;
    files?: number;
}

const someLeftOut = (left: LeftOut | null | undefined): left is LeftOut =>
    (left?.rooms ?? 0) > 0 || (left?.files ?? 0) > 0;

/** The end state of a sync that left something out: `detail_code: 'incomplete'`, the rooms line in
 *  `detail` and the files line in `detail_extra` (counts only, never a name). */
const leftOutFields = (left: LeftOut): Pick<SyncProgress, 'detail' | 'detail_extra' | 'detail_code'> => ({
    detail: left.rooms ? i18n.t('sync.leftOutRooms', { count: left.rooms }) : '',
    detail_extra: left.files ? i18n.t('sync.leftOutFiles', { count: left.files }) : '',
    detail_code: 'incomplete',
});

// End states the hook decides itself; the dialog words `detail_code`.
const lostConnection = (): SyncProgress => ({ state: 'error', detail: i18n.t('sync.lostConnection'), detail_code: 'lost_connection' });
const stopped = (): SyncProgress => ({ state: 'error', detail: i18n.t('sync.cancelled'), detail_code: 'cancelled' });
const startFailed = (): SyncProgress => ({ state: 'error', detail: i18n.t('sync.failedToStart'), detail_code: 'start_failed' });
const failedWith = (code: string): SyncProgress => ({
    state: 'error',
    detail: i18n.t(code === 'session_expired' ? 'sync.sessionExpired' : code === 'refresh_failed' ? 'sync.refreshFailed' : 'sync.error'),
    detail_code: code,
});

const UNIT_KEYS: Record<string, string> = { members: 'sync.members', files: 'sync.files' };

/** The backend's speed unit in the UI language ("" before the first counted phase). */
const wordedUnit = (unit: string | undefined): string | undefined =>
    unit ? i18n.t(UNIT_KEYS[unit] ?? 'sync.items') : unit;

/** The running detail line: words for a code or a file count; else the backend's data (a room or member name). */
function wordedDetail(data: SyncProgressResponse): string | undefined {
    if (data.detail_code === 'initializing') return i18n.t('sync.initializing');
    if (data.detail_code === 'scanning_media') return i18n.t('sync.scanningMedia');
    if (data.phase === 'downloading' || data.phase === 'repairing') {
        if (!data.completed) return undefined;
        const unit = getSyncUnitLabel({ state: 'running', phase: data.phase, phase_number: data.phase_number }, (key) => i18n.t(key));
        return `${data.completed.toLocaleString(i18n.language)} ${unit}`;
    }
    // SD-FE-GAP-B-08: never let an unknown machine sentinel reach the detail line verbatim.
    return friendlySyncDetail(data.detail, i18n.t('sync.processing'));
}

/** A blocking request the dialog can start again. */
type BlockingRequest =
    | { kind: 'sync'; service: string; forceResync: boolean }
    | { kind: 'verify'; service: string }
    | { kind: 'sequence'; services: string[] };

/** How long a finished or stopped sync stays on screen before the dialog closes by itself. */
const RESULT_SHOWN_MS = 2000;

/** The job ended because the service's session is gone (the user must log in again). */
function isSessionError(data: SyncProgressResponse): boolean {
    return data.error_code === 'session_expired' || data.detail === 'SESSION_EXPIRED'
        || data.error_code === 'refresh_failed' || data.detail === 'REFRESH_FAILED';
}

interface SequenceSnapshot {
    id: string;
    services: string[];
    current_index: number;
    blocking: boolean;
    state: 'running' | 'complete' | 'cancelled';
    completed: string[];
    failed: string[];
    /** `error_code` of each service that ended in an error. */
    error_codes?: Record<string, string>;
    /** Sums over the completed services. */
    left_out?: LeftOut | null;
}

/** `GET /api/sync/queue` body: the backend sync queue (spec 2026-11-10 S1). */
interface SyncQueueSnapshot {
    running?: { service: string; kind: string } | null;
    sequence?: SequenceSnapshot | null;
}

/** Spacing between reads of the backend sync queue while a sequence runs. */
const QUEUE_POLL_MS = 1000;

/** Options for the useSync hook. */
interface UseSyncOptions {
    /** Whether any service is authenticated */
    isAuthenticated: boolean | null;
    /** App settings (needed for output directory) */
    appSettings: AppSettings | null;
    /** List of connected service IDs */
    connectedServices: string[];
    /** Groups the start-up sync leaves alone: the first-sync gate starts them */
    gatedServices: string[];
    /** Why no start-up sync goes out for now: the first-sync gate has not decided, or the output folder is missing. Null: it may */
    holdAutomaticStarts: 'checking' | 'folder_missing' | null;
    /** Callback to set auth error (kept for interface compatibility) */
    setAuthError: (error: string | null) => void;
    /** Callback to update auth state (kept for interface compatibility) */
    setIsAuthenticated: (auth: boolean) => void;
    /** Called when sync completes successfully */
    onSyncComplete?: () => void;
    /** A start was refused, or a sync ended, because the output folder is missing */
    onFolderMissing?: () => void;
    /** A run ended without completing: it failed or was stopped (not for a missing folder, see above) */
    onRunFailed?: () => void;
    /** Called when a service's session expires */
    markServiceDisconnected?: (serviceId: string, error?: string) => void;
}

export function useSync({
    isAuthenticated,
    appSettings,
    connectedServices,
    gatedServices,
    holdAutomaticStarts,
    setAuthError: _setAuthError,  // Kept for interface compatibility
    setIsAuthenticated: _setIsAuthenticated,  // Kept for interface compatibility
    onSyncComplete,
    onFolderMissing,
    onRunFailed,
    markServiceDisconnected,
}: UseSyncOptions): UseSyncReturn {
    const activeService = useAppStore((s) => s.activeService);

    // Sync progress lives in syncProgressStore (UI health #2): writing it re-renders only the views
    // that subscribe, never App.
    const [showSyncModal, setShowSyncModal] = useState(false);
    const [syncVersion, setSyncVersion] = useState(0);
    const activeServiceRef = useRef(activeService);

    // Backend id of the sequence this window follows (start-all / resumed on mount).
    const sequenceIdRef = useRef<string | null>(null);

    // The dialog as the callbacks see it (state would be one render late).
    const dialogOpenRef = useRef(false);
    const closeTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    // The dialog shows an end result the user has to see (a failure, a stop, something left out, the
    // findings of a verify): later ticks, e.g. of a background sync, update `byService` only, until
    // the dialog closes or something is started from it.
    const resultHeldRef = useRef(false);
    const lastRequestRef = useRef<BlockingRequest | null>(null);

    const showProgress = useCallback((progress: SyncProgress) => {
        if (resultHeldRef.current) return;
        // One service of a running sequence failed or left something out: the next one follows,
        // and endSequence shows how the whole sequence ended.
        if (sequenceIdRef.current !== null && (progress.state === 'error' || progress.detail_code === 'incomplete')) return;
        setActiveProgress(progress);
    }, []);
    const holdResult = useCallback((progress: SyncProgress) => {
        setActiveProgress(progress);
        resultHeldRef.current = dialogOpenRef.current;
    }, []);
    /** The last progress of a request that ended here: held when the dialog was opened for it. */
    const showEnd = useCallback((progress: SyncProgress, blocking: boolean) => {
        if (blocking) holdResult(progress);
        else showProgress(progress);
    }, [holdResult, showProgress]);
    const openDialog = useCallback(() => {
        clearTimeout(closeTimerRef.current);
        dialogOpenRef.current = true;
        resultHeldRef.current = false;
        setShowSyncModal(true);
    }, []);
    const closeDialogSoon = useCallback(() => {
        clearTimeout(closeTimerRef.current);
        closeTimerRef.current = setTimeout(() => setShowSyncModal(false), RESULT_SHOWN_MS);
    }, []);
    useEffect(() => () => clearTimeout(closeTimerRef.current), []);
    useEffect(() => {
        dialogOpenRef.current = showSyncModal;
        if (showSyncModal) return;
        // Closed (by the timer or by Done): a pending close must not hit the next dialog.
        clearTimeout(closeTimerRef.current);
        if (!resultHeldRef.current) return;
        resultHeldRef.current = false;
        const shown = activeServiceRef.current;
        const entry = shown ? useSyncProgressStore.getState().byService[shown] : undefined;
        if (entry) setActiveProgress(entry);
    }, [showSyncModal]);

    // Track which service triggered session expiry (for showing LoginModal)
    const [sessionExpiredService, setSessionExpiredService] = useState<string | null>(null);

    // Cooldown: suppress SESSION_EXPIRED re-trigger for services that just reconnected.
    // Maps service ID → timestamp of successful reconnection.
    const recentlyReconnectedRef = useRef<Record<string, number>>({});
    const RECONNECT_COOLDOWN_MS = 10_000; // 10 seconds

    const clearSessionExpired = useCallback((reconnectedService?: string) => {
        setSessionExpiredService(null);
        if (reconnectedService) {
            recentlyReconnectedRef.current[reconnectedService] = Date.now();
        }
    }, []);

    // Sequential sync state (for onboarding multi-service sync)
    const [sequentialSyncInfo, setSequentialSyncInfo] = useState<SequentialSyncInfo | null>(null);
    const sequentialSyncServiceRef = useRef<string | null>(null);
    // Set by cancelSync during a sequential sync: the watcher ends the sequence at once.
    const sequenceCancelledRef = useRef(false);
    // The last read of a sequence that ran to its end: why it failed, what it left out.
    const endedSequenceRef = useRef<SequenceSnapshot | null>(null);
    // The last read of the followed sequence, ended or not: how each of its services did.
    const readSequenceRef = useRef<SequenceSnapshot | null>(null);
    // The followed sequence's outcome promise: a second request joins it instead of
    // posting another start-all.
    const activeSequenceRef = useRef<Promise<SequentialSyncOutcome> | null>(null);
    // `activeSequenceRef` for rendering: set and cleared together with it.
    const [followedSequence, setFollowedSequence] = useState<string[] | null>(null);

    const unmountSignal = useUnmountSignal();
    // Per-service generation of the progress chain: a chain that was cancelled and
    // replaced by a restart (while one of its reads was pending) must stop.
    const pollGenRef = useRef<Record<string, number>>({});
    const isPollingRef = useRef<Record<string, boolean>>({});
    // Per-service "a blocking modal owns this poll": set (never cleared) by any
    // pollSyncProgress(service, true) call, even one that returns early because a
    // non-blocking poll (e.g. the backend-sync watcher's follow) already runs, so
    // the poller closes the modal on completion. Cleared on terminal states.
    const blockingRef = useRef<Record<string, boolean>>({});
    // startSync's POST /api/sync/start is in flight for the service; isPolling()
    // reports true meanwhile so the backend-sync watcher does not attach a poller.
    const startingRef = useRef<Record<string, boolean>>({});
    // Kind of job ("sync" / "verify") a blocking start waits for: a queued verify
    // behind a sync of the same service must not end on the sync's completion.
    const expectedKindRef = useRef<Record<string, 'sync' | 'verify'>>({});
    // Per-service run_id of the last /api/sync/progress response a poller handled;
    // lets the backend-sync watcher skip runs the frontend already processed.
    const handledRunIdRef = useRef<Record<string, number>>({});
    // Track which services have already been synced on startup (to sync newly connected services)
    const syncedServicesRef = useRef<Set<string>>(new Set());
    // Services whose sync was refused, or ended, because the output folder is missing. Once the
    // folder is back (`holdAutomaticStarts` was `folder_missing` and is let go) they count as not
    // synced yet, so the start-up effect starts each of them once more.
    const folderMissedRef = useRef<Set<string>>(new Set());
    const folderWasMissingRef = useRef(false);
    // --- Refs to break dependency cascades ---
    // These allow callbacks and effects to read the latest values
    // without including them in dependency arrays, preventing the
    // cascading effect re-runs that cause rapid re-syncing.
    useEffect(() => { activeServiceRef.current = activeService; }, [activeService]);

    const markServiceDisconnectedRef = useRef(markServiceDisconnected);
    useEffect(() => { markServiceDisconnectedRef.current = markServiceDisconnected; }, [markServiceDisconnected]);

    const onFolderMissingRef = useRef(onFolderMissing);
    useEffect(() => { onFolderMissingRef.current = onFolderMissing; }, [onFolderMissing]);

    const onRunFailedRef = useRef(onRunFailed);
    useEffect(() => { onRunFailedRef.current = onRunFailed; }, [onRunFailed]);

    // The shown progress follows the active service and, during a sequential sync, its running step
    // (that one wins). It is re-applied when the followed service itself changes and after an update
    // of a followed service's progress once that update's synchronous work is done (a microtask). A
    // sequence ending (running step -> none) re-applies nothing, so the lost-connection error written
    // by endSequence is not overwritten.
    const sequentialService = sequentialSyncInfo?.currentService ?? null;
    const followRef = useRef<{ activeService: string | null; sequentialService: string | null }>({ activeService: null, sequentialService: null });
    useLayoutEffect(() => {
        followRef.current = { activeService, sequentialService };
    });
    useEffect(() => {
        // Only an update of a followed service is copied: an unrelated service's tick (or a poller
        // still finishing after the sequence ended) must not overwrite what useSync wrote to `active`.
        const follow = (changed: string[]) => {
            const { byService } = useSyncProgressStore.getState();
            const { activeService: shown, sequentialService: running } = followRef.current;
            if (shown && changed.includes(shown) && byService[shown]) showProgress(byService[shown]);
            if (running && changed.includes(running) && byService[running]) showProgress(byService[running]);
        };
        return useSyncProgressStore.subscribe((st, prev) => {
            if (st.byService === prev.byService) return;
            const changed = Object.keys(st.byService).filter((id) => st.byService[id] !== prev.byService[id]);
            queueMicrotask(() => follow(changed));
        });
    }, [showProgress]);
    useEffect(() => {
        const entry = activeService ? useSyncProgressStore.getState().byService[activeService] : undefined;
        if (entry) showProgress(entry);
    }, [activeService, showProgress]);
    useEffect(() => {
        const entry = sequentialService ? useSyncProgressStore.getState().byService[sequentialService] : undefined;
        if (entry) showProgress(entry);
    }, [sequentialService, showProgress]);

    const refreshUserProfile = useCallback(async (service: string) => {
        if (!service) {
            console.error('refreshUserProfile: No service specified');
            return;
        }
        try {
            const res = await fetch(`/api/profile/refresh?service=${encodeURIComponent(service)}`, { method: 'POST' });
            const data = await res.json();
            if (data.nickname) {
                onSyncComplete?.();
            }
        } catch (e) {
            console.error('Failed to refresh profile:', e);
        }
    }, [onSyncComplete]);


    // pollSyncProgress: reads activeService from a ref and progress from syncProgressStore
    // to avoid recreating this callback on every progress tick.
    const pollSyncProgress = useCallback(async (service: string, blocking: boolean) => {
        // Upgrade in place before the guard so a blocking request is never lost.
        if (blocking) blockingRef.current[service] = true;
        if (isPollingRef.current[service]) return;
        isPollingRef.current[service] = true;
        const gen = (pollGenRef.current[service] ?? 0) + 1;
        pollGenRef.current[service] = gen;
        const superseded = () => pollGenRef.current[service] !== gen;
        const progressKey = `sync_progress_${service}`;
        let failures = 0;

        const declareLostConnection = () => {
            delete expectedKindRef.current[service];
            setServiceProgress(prev => ({ ...prev, [service]: lostConnection() }));
            if (service === activeServiceRef.current) showEnd(lostConnection(), !!blockingRef.current[service]);
            isPollingRef.current[service] = false;
            blockingRef.current[service] = false;
            useAppStore.getState().removeInitialSyncService(service);
        };

        const check = async () => {
            if (superseded()) return;
            try {
                // Uncached, 4 s timeout, aborted on unmount. `replace`: a restarted
                // chain supersedes a read still pending from the cancelled one.
                const result = await pollJson<SyncProgressResponse>(
                    progressKey,
                    `/api/sync/progress?service=${encodeURIComponent(service)}`,
                    { signal: unmountSignal(), replace: true },
                );
                // Aborted: unmounted or superseded by a newer chain. (`skipped`
                // cannot happen with `replace`.) No state updates either way.
                if (result.status === 'aborted' || result.status === 'skipped' || superseded()) return;
                // Stopped while this read was in flight (cancelSync): its answer must
                // not overwrite the cancelled state the user just saw.
                if (!isPollingRef.current[service]) return;
                if (result.status !== 'ok') {
                    // Timeout / network error / non-2xx: pollJson logged why. A missed
                    // read must not end the check. While the service is known to be
                    // running (a long sync on a busy backend) keep retrying as long as
                    // it takes; otherwise (follow / terminal checks) retry a bounded
                    // number of times before declaring the connection lost.
                    failures += 1;
                    const state = useSyncProgressStore.getState().byService[service]?.state;
                    const running = state === 'running' || state === 'queued';
                    if (running || failures <= MAX_PROGRESS_RETRIES) {
                        // Rate-limited while running: the first few, then every 10th.
                        if (failures <= MAX_PROGRESS_RETRIES || failures % 10 === 0) {
                            clientLog('poll_retry', { key: pollLogKey(progressKey), count: failures });
                        }
                        if (isPollingRef.current[service]) setTimeout(check, PROGRESS_RETRY_MS);
                    } else {
                        clientLog('poll_gave_up', { key: pollLogKey(progressKey), count: MAX_PROGRESS_RETRIES });
                        declareLostConnection();
                    }
                    return;
                }
                failures = 0;
                const data = result.data;
                if (typeof data.run_id === 'number') handledRunIdRef.current[service] = data.run_id;

                const currentActiveService = activeServiceRef.current;
                // Read at completion time (not the call argument): the modal may
                // have been requested by a later call. Cleared on terminal states.
                const blocking = !!blockingRef.current[service];

                const updateProgress = (progress: SyncProgress) => {
                    setServiceProgress(prev => ({ ...prev, [service]: progress }));
                    if (service === currentActiveService || service === sequentialSyncServiceRef.current) {
                        // A plain "complete" is not held: the dialog closes by itself then.
                        const mustBeSeen = progress.state === 'error' || !!progress.result || progress.detail_code === 'incomplete';
                        showEnd(progress, mustBeSeen && blocking && service === currentActiveService);
                    }
                };

                if (data.state === 'idle') {
                    delete expectedKindRef.current[service];
                    updateProgress({ state: 'idle' });
                    isPollingRef.current[service] = false;
                    blockingRef.current[service] = false;
                    useAppStore.getState().removeInitialSyncService(service);
                    if (blocking && service === currentActiveService) setShowSyncModal(false);
                    setSyncVersion(v => v + 1);
                    if (service === currentActiveService) refreshUserProfile(service);
                } else if (
                    (data.state === 'complete' || (data.state === 'error' && !isSessionError(data)))
                    && expectedKindRef.current[service]
                    && data.job_kind
                    && data.job_kind !== expectedKindRef.current[service]
                ) {
                    // Another job of this service (e.g. the sync a queued verify
                    // waits behind) ended or failed: keep waiting for ours. A lost
                    // session is handled below instead: ours cannot run without a login.
                    updateProgress({ state: 'queued', phase: 'queued', queue_position: 1 });
                    if (isPollingRef.current[service]) setTimeout(check, 1000);
                } else if (data.state === 'complete') {
                    delete expectedKindRef.current[service];
                    const leftOut = someLeftOut(data.left_out) ? data.left_out : null;
                    updateProgress({
                        state: 'complete',
                        phase: 'complete',
                        phase_name: i18n.t('sync.complete'),
                        phase_number: data.phase_number,
                        completed: data.total || data.completed,
                        total: data.total,
                        elapsed_seconds: data.elapsed_seconds,
                        eta_seconds: 0,
                        speed: data.speed,
                        speed_unit: wordedUnit(data.speed_unit),
                        ...(leftOut
                            ? leftOutFields(leftOut)
                            : { detail: i18n.t('sync.syncComplete'), detail_extra: '' }),
                        result: data.result ?? null
                    });
                    isPollingRef.current[service] = false;
                    blockingRef.current[service] = false;
                    useAppStore.getState().removeInitialSyncService(service);
                    setSyncVersion(v => v + 1);
                    if (service === currentActiveService) refreshUserProfile(service);
                    // Auto-close only normal syncs. A verify/validation carries a
                    // `result` payload whose findings the user should be able to
                    // read — keep it open until they dismiss it (Done button). The
                    // same goes for a sync that left something for the next one.
                    if (blocking && service === currentActiveService && !data.result && !leftOut) {
                        closeDialogSoon();
                    }
                } else if (data.state === 'running') {
                    updateProgress({
                        state: 'running',
                        phase: data.phase,
                        phase_number: data.phase_number,
                        completed: data.completed,
                        total: data.total,
                        elapsed_seconds: data.elapsed_seconds,
                        run_elapsed_seconds: data.run_elapsed_seconds,
                        eta_seconds: data.eta_seconds,
                        eta_reason: data.eta_reason ?? null,
                        failed: data.failed ?? 0,
                        resumed: data.resumed ?? 0,
                        read: data.read ?? 0,
                        speed: data.speed,
                        speed_unit: wordedUnit(data.speed_unit),
                        detail: wordedDetail(data),
                        detail_extra: data.detail_extra,
                        detail_code: data.detail_code ?? null,
                    });
                    // SD-FE-GAP-B-08: stop re-scheduling once cancelled (the
                    // cancel path clears this flag) so the poller can't revive a
                    // modal the user dismissed.
                    if (isPollingRef.current[service]) setTimeout(check, 1000);
                } else if (data.state === 'queued') {
                    // Waiting in the backend sync queue (one sync runs at a time).
                    updateProgress({
                        state: 'queued',
                        phase: 'queued',
                        queue_position: data.queue_position ?? null,
                    });
                    if (isPollingRef.current[service]) setTimeout(check, 1000);
                } else if (data.state === 'error') {
                    delete expectedKindRef.current[service];
                    // Check cooldown: if the service was recently reconnected,
                    // suppress re-triggering the login modal to avoid a race
                    // where the sync started immediately after login picks up
                    // a stale session state.
                    const reconnectedAt = recentlyReconnectedRef.current[service];
                    const inCooldown = reconnectedAt && (Date.now() - reconnectedAt) < RECONNECT_COOLDOWN_MS;

                    if (data.error_code === 'session_expired' || data.detail === 'SESSION_EXPIRED') {
                        log(`${service}: session expired detected${inCooldown ? ' (suppressed - reconnect cooldown)' : ''}`);
                        if (!inCooldown) {
                            markServiceDisconnectedRef.current?.(service, 'Session expired');
                            if (service === currentActiveService) {
                                setSessionExpiredService(service);
                            }
                        }
                        updateProgress({ state: 'error', detail: i18n.t('sync.sessionExpired'), detail_code: 'session_expired' });
                        useAppStore.getState().removeInitialSyncService(service);
                    } else if (data.error_code === 'refresh_failed' || data.detail === 'REFRESH_FAILED') {
                        log(`${service}: refresh failed detected - possible bug${inCooldown ? ' (suppressed - reconnect cooldown)' : ''}`);
                        if (!inCooldown) {
                            markServiceDisconnectedRef.current?.(service, 'Refresh failed');
                            if (service === currentActiveService) {
                                setSessionExpiredService(service);
                            }
                        }
                        updateProgress({ state: 'error', detail: i18n.t('sync.refreshFailed'), detail_code: 'refresh_failed' });
                        useAppStore.getState().removeInitialSyncService(service);
                    } else if (data.error_code === 'cancelled' || data.detail === 'CANCELLED') {
                        updateProgress(stopped());
                        if (blocking && service === currentActiveService) closeDialogSoon();
                    } else {
                        // The dialog words the code (SD-CONTRACT-07). The backend's
                        // own text (maybe an exception's) stops here.
                        updateProgress({ state: 'error', detail: i18n.t('sync.error'), detail_code: data.error_code ?? null });
                        if (data.error_code === 'folder_missing') {
                            folderMissedRef.current.add(service);
                            onFolderMissingRef.current?.();
                        }
                    }
                    isPollingRef.current[service] = false;
                    blockingRef.current[service] = false;
                    useAppStore.getState().removeInitialSyncService(service);
                    // A failure stays on screen until the user closes it, except a lost
                    // session: its sign-in dialog takes over now.
                    if (blocking && service === currentActiveService && isSessionError(data) && !inCooldown) setShowSyncModal(false);
                    if (data.error_code !== 'folder_missing') onRunFailedRef.current?.();
                } else {
                    delete expectedKindRef.current[service];
                    updateProgress({ state: 'error', detail: i18n.t('sync.unknownError') });
                    isPollingRef.current[service] = false;
                    blockingRef.current[service] = false;
                    useAppStore.getState().removeInitialSyncService(service);
                }
            } catch {
                const currentServiceProgress = useSyncProgressStore.getState().byService[service];
                if (currentServiceProgress?.state === 'running' || currentServiceProgress?.state === 'queued') {
                    setTimeout(check, 1000);
                } else {
                    declareLostConnection();
                }
            }
        };
        check();
    }, [refreshUserProfile, unmountSignal, showEnd, closeDialogSoon]);

    // startSync: reads activeService from a ref and progress from syncProgressStore
    // to avoid recreating on every progress update.
    const startSync = useCallback(async (blocking: boolean, service?: string, forceResync?: boolean) => {
        const targetService = service || activeServiceRef.current;

        if (!targetService) {
            console.error('startSync: No service specified and no active service');
            return;
        }

        if (blocking) lastRequestRef.current = { kind: 'sync', service: targetService, forceResync: !!forceResync };

        // Skip if this service is already polling or its start POST is in flight: a second start
        // would hit the official API twice on a single-session token. A blocking caller still
        // gets the modal, and the live poller closes it (blockingRef is read at completion).
        if (isPollingRef.current[targetService] || startingRef.current[targetService]) {
            if (blocking) {
                blockingRef.current[targetService] = true;
                if (targetService === activeServiceRef.current) {
                    openDialog();
                    // Show the sync it joins now, not at that sync's next tick.
                    const live = useSyncProgressStore.getState().byService[targetService];
                    if (live) showProgress(live);
                }
            }
            // A pending sequential callback is not settled here: the owner settles it. A live
            // poller resolves it on its terminal state, and an in-flight start resolves it on a
            // refused or failed start, or hands it to the poller it attaches.
            clientLog('sync_start_skipped', { reason: isPollingRef.current[targetService] ? 'polling' : 'starting' });
            log(`${targetService}: already polling or starting, skipping startSync`);
            return;
        }

        if (blocking && targetService === activeServiceRef.current) openDialog();

        const currentProgress = useSyncProgressStore.getState().byService[targetService];
        if (currentProgress?.state !== 'running') {
            const initialProgress: SyncProgress = {
                state: 'running',
                phase: 'starting',
                phase_name: i18n.t('sync.starting'),
                detail: i18n.t('sync.initializing')
            };
            setServiceProgress(prev => ({ ...prev, [targetService]: initialProgress }));
            if (targetService === activeServiceRef.current) {
                showProgress(initialProgress);
            }
        }

        // In flight until the poll-or-error decision is made (not only during the POST), so a second
        // start that lands while a refused answer is still being read is skipped too.
        startingRef.current[targetService] = true;
        expectedKindRef.current[targetService] = 'sync';
        try {
            const startUrl = `/api/sync/start?service=${encodeURIComponent(targetService)}${forceResync ? '&force_resync=true' : ''}`;
            const response = await fetch(startUrl, { method: 'POST' });
            if (response.ok) {
                // Sync started successfully
                pollSyncProgress(targetService, blocking);
            } else {
                // SD-CONTRACT-11: only poll if the backend genuinely reports the
                // sync is already running; any other 4xx (e.g. invalid service,
                // shutting down) is surfaced as an error rather than polling a
                // service the backend rejected.
                const data = await response.json().catch(() => ({ detail: i18n.t('sync.unknownError') }));
                if (isAlreadyRunning(response.status, data)) {
                    log(`${targetService}: sync already running, polling existing progress`);
                    pollSyncProgress(targetService, blocking);
                } else {
                    log(`${targetService}: failed to start`, data.detail);
                    if (isFolderMissing(response.status, data)) {
                        folderMissedRef.current.add(targetService);
                        onFolderMissingRef.current?.();
                    }
                    // No poller owns this start: a modal request from a skipped start ends here.
                    blockingRef.current[targetService] = false;
                    if (currentProgress?.state !== 'running') {
                        const errorProgress: SyncProgress = { ...startFailed(), detail: data.detail || i18n.t('sync.failedToStart') };
                        setServiceProgress(prev => ({ ...prev, [targetService]: errorProgress }));
                        if (targetService === activeServiceRef.current) {
                            showEnd(errorProgress, blocking);
                        }
                    }
                }
            }
        } catch {
            blockingRef.current[targetService] = false;
            if (currentProgress?.state !== 'running') {
                const errorProgress: SyncProgress = startFailed();
                setServiceProgress(prev => ({ ...prev, [targetService]: errorProgress }));
                if (targetService === activeServiceRef.current) {
                    showEnd(errorProgress, blocking);
                }
            }
        } finally {
            startingRef.current[targetService] = false;
        }
    }, [pollSyncProgress, openDialog, showProgress, showEnd]);

    // verifyAndFix: scans downloaded messages for missing media and re-downloads
    // any gaps. Reuses the same sync progress modal + poller as startSync.
    const verifyAndFix = useCallback(async (service?: string) => {
        const targetService = service || activeServiceRef.current;
        if (!targetService) {
            console.error('verifyAndFix: No service specified and no active service');
            return;
        }
        lastRequestRef.current = { kind: 'verify', service: targetService };
        if (targetService === activeServiceRef.current) openDialog();

        const initialProgress: SyncProgress = {
            state: 'running',
            phase: 'starting',
            phase_name: i18n.t('settings.verifyFixRunning'),
            detail: i18n.t('sync.initializing'),
        };
        setServiceProgress(prev => ({ ...prev, [targetService]: initialProgress }));
        if (targetService === activeServiceRef.current) showProgress(initialProgress);

        expectedKindRef.current[targetService] = 'verify';
        try {
            const response = await fetch(
                `/api/sync/verify?service=${encodeURIComponent(targetService)}`,
                { method: 'POST' },
            );
            if (response.ok) {
                pollSyncProgress(targetService, true);
            } else {
                // SD-CONTRACT-11: poll only on a genuine "already running"
                // response; other 4xx (invalid service, etc.) become an error
                // instead of polling a service the backend rejected.
                const data = await response.json().catch(() => ({ detail: i18n.t('sync.unknownError') }));
                if (isAlreadyRunning(response.status, data)) {
                    pollSyncProgress(targetService, true);
                } else {
                    delete expectedKindRef.current[targetService];
                    const errorProgress: SyncProgress = { ...startFailed(), detail: data.detail || i18n.t('sync.failedToStart') };
                    setServiceProgress(prev => ({ ...prev, [targetService]: errorProgress }));
                    if (targetService === activeServiceRef.current) showEnd(errorProgress, true);
                }
            }
        } catch {
            delete expectedKindRef.current[targetService];
            const errorProgress: SyncProgress = startFailed();
            setServiceProgress(prev => ({ ...prev, [targetService]: errorProgress }));
            if (targetService === activeServiceRef.current) showEnd(errorProgress, true);
        }
    }, [pollSyncProgress, openDialog, showProgress, showEnd]);

    // POST a cancel and leave a breadcrumb when it did not take effect (the
    // backend then keeps syncing although the dialog was dismissed).
    const postCancel = useCallback(async (url: string, target: 'service' | 'sequence') => {
        try {
            const res = await fetch(url, { method: 'POST' });
            if (!res.ok) {
                clientLog('sync_cancel_failed', { target, reason: `http_${res.status}` });
                return;
            }
            const body = await res.json().catch(() => null) as { status?: string } | null;
            if (body?.status === 'not_found') clientLog('sync_cancel_failed', { target, reason: 'not_found' });
        } catch {
            clientLog('sync_cancel_failed', { target, reason: 'network' });
        }
    }, []);

    // SD-FE-GAP-B-08: cancel a running or queued sync/verify and make the modal
    // dismissible. The backend `/cancel` cancels the service's running job and
    // drops its queued ones (`?sequence=` ends a whole sequence), but we still
    // OPTIMISTICALLY transition to a terminal state so the user can always leave
    // the modal even if the cancel request fails or races the poller.
    const cancelSync = useCallback(async (service?: string) => {
        const sequenceService = sequentialSyncServiceRef.current;
        const targetService = service || sequenceService || activeServiceRef.current;

        // Cancel during a followed sequence (no service given, or its current
        // service) ends the whole sequence in the backend; the watcher ends at once.
        const inSequence = activeSequenceRef.current !== null
            && (service === undefined || service === sequenceService);
        const sequenceId = sequenceIdRef.current;
        if (inSequence) sequenceCancelledRef.current = true;

        if (targetService) {
            // Stop the local poller so it can't overwrite the terminal state below.
            isPollingRef.current[targetService] = false;
            blockingRef.current[targetService] = false;
            delete expectedKindRef.current[targetService];
            useAppStore.getState().removeInitialSyncService(targetService);

            setServiceProgress(prev => ({ ...prev, [targetService]: stopped() }));
        }
        // Optimistically show the sync as stopped, even if the cancel request fails
        // or races the poller; the dialog then closes by itself.
        if (inSequence || (targetService && targetService === activeServiceRef.current)) {
            holdResult(stopped());
            closeDialogSoon();
        }

        if (inSequence) {
            // Before the start-all answered there is no id yet: runSequentialSync
            // cancels the sequence as soon as it gets one.
            if (sequenceId !== null) {
                await postCancel(`/api/sync/cancel?sequence=${encodeURIComponent(sequenceId)}`, 'sequence');
            }
            return;
        }
        if (targetService) {
            await postCancel(`/api/sync/cancel?service=${encodeURIComponent(targetService)}`, 'service');
            onRunFailedRef.current?.();
        }
    }, [postCancel, holdResult, closeDialogSoon]);

    // Follow a backend sequence (start-all) until it ends: GET /api/sync/queue each
    // second drives sequentialSyncInfo (the backend is the single source of truth),
    // and the current service's progress poller feeds the dialog.
    const watchSequence = useCallback((sequenceId: string): Promise<SequentialSyncOutcome> => {
        return new Promise((resolve) => {
            let failures = 0;
            // Last queue read: a cancel ends the watch at once and reports its
            // counts (every service not completed yet counts as failed, as the
            // backend logs it).
            let last: { completed: number; total: number } = { completed: 0, total: 0 };
            const cancelledOutcome = (): SequentialSyncOutcome => ({
                completed: last.completed,
                failed: last.total - last.completed,
                cancelled: true,
            });
            const tick = async () => {
                if (sequenceIdRef.current !== sequenceId || sequenceCancelledRef.current) {
                    resolve(cancelledOutcome());
                    return;
                }
                const result = await pollJson<SyncQueueSnapshot>(
                    'sync_queue',
                    '/api/sync/queue',
                    { signal: unmountSignal(), replace: true },
                );
                if (result.status === 'aborted' || result.status === 'skipped') return;
                if (result.status !== 'ok') {
                    failures += 1;
                    if (failures <= MAX_PROGRESS_RETRIES || failures % 10 === 0) {
                        clientLog('poll_retry', { key: 'sync_queue', count: failures });
                    }
                    setTimeout(tick, QUEUE_POLL_MS);
                    return;
                }
                failures = 0;
                const seq = result.data.sequence;
                if (sequenceCancelledRef.current) {
                    // Cancelled while this read was in flight.
                    resolve(cancelledOutcome());
                    return;
                }
                if (!seq || seq.id !== sequenceId) {
                    // Replaced by a newer sequence (or the backend restarted): stop
                    // following, and say so (never as a successful run).
                    resolve({
                        completed: last.completed,
                        failed: last.total - last.completed,
                        cancelled: false,
                        lost: true,
                    });
                    return;
                }
                last = { completed: seq.completed.length, total: seq.services.length };
                readSequenceRef.current = seq;
                const current = seq.services[seq.current_index] ?? seq.services[seq.services.length - 1];
                if (current && current !== sequentialSyncServiceRef.current) {
                    sequentialSyncServiceRef.current = current;
                    const known = useSyncProgressStore.getState().byService[current];
                    if (known) showProgress(known);
                    void pollSyncProgress(current, false);
                }
                if (current) {
                    setSequentialSyncInfo({
                        total: seq.services.length,
                        currentIndex: seq.current_index,
                        currentService: current,
                        services: seq.services,
                    });
                }
                if (seq.state !== 'running') {
                    endedSequenceRef.current = seq;
                    resolve({
                        completed: seq.completed.length,
                        failed: seq.failed.length,
                        cancelled: seq.state === 'cancelled',
                        ...(seq.state === 'complete' && seq.failed.length === 0 && someLeftOut(seq.left_out) ? { incomplete: true } : {}),
                    });
                    return;
                }
                setTimeout(tick, QUEUE_POLL_MS);
            };
            void tick();
        });
    }, [pollSyncProgress, unmountSignal, showProgress]);

    // End of a followed sequence: every service of it gets its own end state in `byService`. A poller
    // that still runs reads the details a moment later; a service without one (it never had its
    // turn, or the start was refused) would otherwise keep what an earlier run left there.
    // `otherwise`: the end of one that neither completed nor has an `error_code`.
    const recordEnds = useCallback((services: string[], otherwise: () => SyncProgress) => {
        const seq = readSequenceRef.current;
        readSequenceRef.current = null;
        setServiceProgress(prev => {
            const next = { ...prev };
            for (const service of services) {
                if (seq?.completed.includes(service)) {
                    if (!isPollingRef.current[service] && prev[service]?.state !== 'complete') next[service] = { state: 'complete', phase: 'complete' };
                    continue;
                }
                const code = seq?.error_codes?.[service];
                next[service] = code ? failedWith(code) : otherwise();
            }
            return next;
        });
    }, []);

    // End of a followed sequence of `services`: clear its state and show how it ended. Only a clean
    // end or a stop closes the dialog by itself; anything else waits for the user.
    const endSequence = useCallback((outcome: SequentialSyncOutcome, services: string[]) => {
        const stoppedHere = sequenceCancelledRef.current;
        const seq = endedSequenceRef.current;
        const leftOut = seq?.left_out;
        endedSequenceRef.current = null;
        // Without a read of its end, and neither stopped nor lost, the start was refused.
        recordEnds(services, outcome.lost ? lostConnection : seq || outcome.cancelled || stoppedHere ? stopped : startFailed);
        sequenceCancelledRef.current = false;
        sequenceIdRef.current = null;
        sequentialSyncServiceRef.current = null;
        setSequentialSyncInfo(null);
        if (outcome.cancelled) {
            // cancelSync already shows the stop and closes the dialog.
            if (!stoppedHere) {
                holdResult(stopped());
                closeDialogSoon();
            }
        } else if (outcome.lost) {
            holdResult(lostConnection());
        } else if (outcome.failed > 0) {
            // Without `seq` the start itself was refused: runSequentialSync shows that.
            if (seq) {
                lastRequestRef.current = { kind: 'sequence', services: seq.failed };
                const codeOf = (service: string | null | undefined) => (service ? seq.error_codes?.[service] ?? null : null);
                const codes = new Set(seq.failed.map(codeOf));
                const activeCode = codeOf(activeServiceRef.current);
                if (activeCode === 'session_expired' || activeCode === 'refresh_failed') {
                    // Its sign-in dialog takes over. Where the sync screen stays (the first-sync
                    // gate), it says why the run ended.
                    showProgress(failedWith(activeCode));
                    setShowSyncModal(false);
                } else {
                    holdResult(outcome.completed === 0
                        // A reason is given only when it is every service's.
                        ? { state: 'error', detail: i18n.t('sync.error'), detail_code: codes.size === 1 ? codeOf(seq.failed[0]) : null }
                        : {
                            // The counts are those of the services that finished ('' when they left nothing out).
                            state: 'error', ...leftOutFields(leftOut ?? {}), detail_code: 'sequence_partial',
                            failed: outcome.failed, total: outcome.failed + outcome.completed,
                        });
                }
            }
        } else if (someLeftOut(leftOut)) {
            holdResult({ state: 'complete', phase: 'complete', ...leftOutFields(leftOut) });
        } else {
            closeDialogSoon();
        }
        clientLog('sync_sequence', {
            outcome: outcome.cancelled
                ? 'cancelled'
                : outcome.lost
                    ? 'lost'
                    : outcome.failed === 0 ? (outcome.incomplete ? 'partial' : 'all_complete') : outcome.completed === 0 ? 'none' : 'partial',
            count: outcome.completed,
        });
    }, [holdResult, showProgress, closeDialogSoon, recordEnds]);

    // POST /api/sync/start-all: the backend queues the services in its fixed order
    // (乃木坂46, 櫻坂46, 日向坂46, Yodel) and runs one at a time.
    const postStartAll = useCallback(async (services: string[], blocking: boolean): Promise<string | null> => {
        try {
            const res = await fetch('/api/sync/start-all', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ services, blocking }),
            });
            if (!res.ok) {
                const body = await res.json().catch(() => null) as { code?: unknown } | null;
                const folderMissing = isFolderMissing(res.status, body);
                clientLog('sync_start_all_failed', { reason: folderMissing ? 'folder_missing' : `http_${res.status}` });
                if (folderMissing) {
                    services.forEach(s => folderMissedRef.current.add(s));
                    onFolderMissingRef.current?.();
                }
                return null;
            }
            const data = await res.json().catch(() => null) as { sequence_id?: unknown } | null;
            if (typeof data?.sequence_id !== 'string') {
                clientLog('sync_start_all_failed', { reason: 'bad_response' });
                return null;
            }
            return data.sequence_id;
        } catch {
            clientLog('sync_start_all_failed', { reason: 'network' });
            return null;
        }
    }, []);

    // Non-blocking: queue every service as one backend sequence and follow each
    // service's progress (queued, then running) without the dialog. A service that is
    // already polling or starting (e.g. App's own startSync right after a login) is left
    // out: a second start would hit the official API twice on a single-session token.
    // The queued services count as starting until their pollers attach, so a startSync
    // that lands meanwhile is skipped too.
    const startAllInBackground = useCallback(async (services: string[]) => {
        if (services.length === 0) return;
        if (activeSequenceRef.current) {
            // The followed sequence already queues them (the backend would join anyway).
            clientLog('sync_start_skipped', { reason: 'sequence' });
            return;
        }
        const fresh = services.filter(s => !isPollingRef.current[s] && !startingRef.current[s]);
        if (fresh.length < services.length) {
            clientLog('sync_start_skipped', { reason: 'starting', count: services.length - fresh.length });
        }
        if (fresh.length === 0) return;
        fresh.forEach(s => { startingRef.current[s] = true; });
        try {
            const sequenceId = await postStartAll(fresh, false);
            if (sequenceId === null) {
                // Say so per service (a manual Sync now retries; no automatic retry,
                // which could loop while the backend keeps refusing).
                const errorProgress: SyncProgress = startFailed();
                setServiceProgress(prev => {
                    const next = { ...prev };
                    fresh.forEach(s => { next[s] = errorProgress; });
                    return next;
                });
                return;
            }
            // pollSyncProgress marks isPollingRef synchronously, before its first await.
            fresh.forEach(service => { void pollSyncProgress(service, false); });
        } finally {
            fresh.forEach(s => { startingRef.current[s] = false; });
        }
    }, [postStartAll, pollSyncProgress]);

    const runSequentialSync = useCallback(async (services: string[]): Promise<SequentialSyncOutcome> => {
        lastRequestRef.current = { kind: 'sequence', services };
        openDialog();
        sequenceCancelledRef.current = false;
        const initialProgress: SyncProgress = {
            state: 'running',
            phase: 'starting',
            phase_name: i18n.t('sync.starting'),
            detail: i18n.t('sync.initializing'),
        };
        showProgress(initialProgress);

        const sequenceId = await postStartAll(services, true);
        if (sequenceId === null) {
            if (!sequenceCancelledRef.current) holdResult(startFailed());
            const outcome = { completed: 0, failed: services.length, cancelled: false };
            endSequence(outcome, services);
            return outcome;
        }
        sequenceIdRef.current = sequenceId;
        if (sequenceCancelledRef.current) {
            // Cancel was pressed while the start-all was in flight.
            await postCancel(`/api/sync/cancel?sequence=${encodeURIComponent(sequenceId)}`, 'sequence');
            const outcome = { completed: 0, failed: services.length, cancelled: true };
            endSequence(outcome, services);
            return outcome;
        }
        const outcome = await watchSequence(sequenceId);
        endSequence(outcome, services);
        return outcome;
    }, [postStartAll, postCancel, watchSequence, endSequence, openDialog, showProgress, holdResult]);

    const startSequentialSync = useCallback((services: string[]): Promise<SequentialSyncOutcome> => {
        if (services.length === 0) return Promise.resolve({ completed: 0, failed: 0, cancelled: false });
        if (activeSequenceRef.current) return activeSequenceRef.current;
        // The startup effect must not start these as well.
        services.forEach(s => syncedServicesRef.current.add(s));
        // Also a service that already syncs or is starting: the backend takes its running or queued
        // job into the sequence, so nothing runs twice. Its poller is let go, as the sequence's
        // watcher starts one for each service in turn.
        services.forEach(s => {
            isPollingRef.current[s] = false;
            blockingRef.current[s] = false;
            delete expectedKindRef.current[s];
            pollGenRef.current[s] = (pollGenRef.current[s] ?? 0) + 1;
            startingRef.current[s] = true;
        });
        const run = runSequentialSync(services).finally(() => {
            services.forEach(s => { startingRef.current[s] = false; });
            activeSequenceRef.current = null;
            setFollowedSequence(null);
        });
        activeSequenceRef.current = run;
        setFollowedSequence(services);
        return run;
    }, [runSequentialSync]);

    const retrySync = useCallback(async () => {
        const request = lastRequestRef.current;
        if (!request) return;
        if (request.kind === 'sequence') await startSequentialSync(request.services);
        else if (request.kind === 'verify') await verifyAndFix(request.service);
        else await startSync(true, request.service, request.forceResync);
    }, [startSequentialSync, verifyAndFix, startSync]);

    const startSyncAllServices = useCallback(async (blocking: boolean) => {
        if (connectedServices.length === 0) return;
        if (blocking) await startSequentialSync(connectedServices);
        else await startAllInBackground(connectedServices);
    }, [connectedServices, startSequentialSync, startAllInBackground]);

    // Stable refs, so that the two effects below run only when their own inputs change: the
    // callbacks are recreated on most renders (`onSyncComplete` is a new function each time), and
    // a re-run would drop the queue read that is out.
    const watchSequenceRef = useRef(watchSequence);
    const endSequenceRef = useRef(endSequence);
    const startAllInBackgroundRef = useRef(startAllInBackground);
    useEffect(() => {
        watchSequenceRef.current = watchSequence;
        endSequenceRef.current = endSequence;
        startAllInBackgroundRef.current = startAllInBackground;
    }, [watchSequence, endSequence, startAllInBackground]);

    // A blocking sequence still running in the backend (window reload, crash):
    // reopen its dialog and follow it to the end.
    // Checked once, after login and setup (before that no sync can exist).
    const [resumeChecked, setResumeChecked] = useState(false);
    const canResume = !!isAuthenticated && !!appSettings?.is_configured;
    useEffect(() => {
        if (!canResume || resumeChecked) return;
        let cancelled = false;
        const adopt = (seq: SequenceSnapshot | null | undefined) => {
            if (!seq || seq.state !== 'running' || !seq.blocking || sequenceIdRef.current !== null) return;
            if (activeSequenceRef.current) return;
            clientLog('sync_sequence_resumed', { count: seq.services.length });
            seq.services.forEach(s => syncedServicesRef.current.add(s));
            sequenceIdRef.current = seq.id;
            lastRequestRef.current = { kind: 'sequence', services: seq.services };
            openDialog();
            activeSequenceRef.current = watchSequenceRef.current(seq.id)
                .then((outcome) => { endSequenceRef.current(outcome, seq.services); return outcome; })
                .finally(() => {
                    activeSequenceRef.current = null;
                    setFollowedSequence(null);
                });
            setFollowedSequence(seq.services);
        };
        void (async () => {
            const result = await pollJson<SyncQueueSnapshot>(
                'sync_queue_resume',
                '/api/sync/queue',
                { signal: unmountSignal(), replace: true },
            );
            if (cancelled) return;
            if (result.status === 'ok') adopt(result.data.sequence);
            // Also when the queue could not be read: a start then joins what runs in the backend.
            setResumeChecked(true);
        })();
        return () => { cancelled = true; };
    }, [canResume, resumeChecked, unmountSignal, openDialog]);

    // Effect 1: Startup sync — one-time per newly connected service, in the background, and once more
    // for a service that the missing output folder kept from syncing (`folderMissedRef`).
    // Only fires when app is fully configured (output_dir set) to avoid premature sync
    // that triggers SESSION_EXPIRED errors during onboarding, and once a sequence from before a
    // reload has been looked for. Groups in `gatedServices` are left to the first-sync gate, and
    // nothing starts while `holdAutomaticStarts` is set. A missing folder leaves one breadcrumb each
    // time; `checking` leaves none: it is the short wait of every start.
    const holdLoggedRef = useRef(false);
    useEffect(() => {
        if (holdAutomaticStarts !== 'folder_missing') holdLoggedRef.current = false;
        else folderWasMissingRef.current = true;
        // Only after a hold for the missing folder, never on a refusal alone: no loop while the
        // backend refuses a start that the gate would allow.
        if (holdAutomaticStarts === null && folderWasMissingRef.current) {
            folderWasMissingRef.current = false;
            folderMissedRef.current.forEach(s => syncedServicesRef.current.delete(s));
            folderMissedRef.current.clear();
        }
        if (!isAuthenticated || !appSettings?.is_configured || !resumeChecked) return;
        // Not while a sequential sync is running: this runs again when it has ended.
        if (followedSequence || activeSequenceRef.current !== null) return;

        const newServices = connectedServices.filter(s => !syncedServicesRef.current.has(s) && !gatedServices.includes(s));
        if (newServices.length === 0) return;
        if (holdAutomaticStarts) {
            if (holdAutomaticStarts === 'folder_missing' && !holdLoggedRef.current) {
                holdLoggedRef.current = true;
                clientLog('sync_start_skipped', { reason: 'folder_missing', count: newServices.length });
            }
            return;
        }

        newServices.forEach(s => syncedServicesRef.current.add(s));
        log(`Startup sync for new services: ${newServices.join(', ')}`);

        // One backend sequence (S1, spec 2026-11-10), never N parallel starts.
        void startAllInBackgroundRef.current(newServices);
    }, [isAuthenticated, appSettings, connectedServices, gatedServices, holdAutomaticStarts, resumeChecked, followedSequence]);

    // Backend-started syncs (the AutoSyncScheduler, tray "Sync now") are followed by
    // useBackendSyncWatcher through these two helpers; the frontend no longer
    // schedules syncs itself.
    const isPolling = useCallback(
        (service: string) => !!isPollingRef.current[service] || !!startingRef.current[service],
        [],
    );
    const lastHandledRunId = useCallback(
        (service: string): number | undefined => handledRunIdRef.current[service],
        [],
    );
    const followSync = useCallback((service: string) => {
        void pollSyncProgress(service, false);
    }, [pollSyncProgress]);

    return {
        showSyncModal,
        setShowSyncModal,
        syncVersion,
        startSync,
        verifyAndFix,
        cancelSync,
        retrySync,
        startSyncAllServices,
        startSequentialSync,
        sequentialSyncInfo,
        followedSequence,
        resumeChecked,
        sessionExpiredService,
        clearSessionExpired,
        isPolling,
        followSync,
        lastHandledRunId,
    };
}
