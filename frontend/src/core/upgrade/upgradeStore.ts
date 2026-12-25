import { create } from 'zustand';
import { persisted } from '../persistence/persisted';
import { clientLog, type ClientLogFields } from '../../utils/clientLog';
import { breadcrumbCode } from '../../utils/breadcrumbCode';

/**
 * The one in-app upgrade state, shared by the rail's UpgradeIcon and the Settings
 * "Updates" tab, so both always show the same stage and act on the same download.
 * The backend (`/api/version/upgrade/*`) owns the real state; this store mirrors it:
 * reads it once at page start (`resumeStatus`) and polls `/upgrade/status` while a download runs.
 */

export interface VersionInfo {
    current_version: string;
    latest_version: string | null;
    update_available: boolean;
    release_url: string | null;
    release_notes: string | null;
    /** Set when the check itself failed; the other fields then describe the last release seen. */
    error: string | null;
    upgrade_supported: boolean;
}

export interface UpgradeStatus {
    state: 'idle' | 'downloading' | 'ready' | 'launching' | 'error';
    progress: number;
    error: string | null;
    /** A failure the UI explains itself (`not_verified`); absent or null otherwise. */
    error_code?: string | null;
    version: string | null;
}

export type UpgradeStage = 'hidden' | 'available' | 'downloading' | 'ready' | 'launching' | 'error';

/** Result of a version check: the new info, or null when the check failed. */
export type CheckResult = VersionInfo | null;

interface UpgradeState {
    versionInfo: VersionInfo | null;
    status: UpgradeStatus | null;
    /** The user skipped this latest version (rail icon hidden; Settings still offers it). */
    dismissed: boolean;
    /** Auto-download already ran, the user cancelled, or an earlier download was taken over, this app session. */
    autoDownloadTriggered: boolean;
    checkVersion: (force?: boolean) => Promise<CheckResult>;
    /** Page start: take over a download, finished installer or error the backend already has. Never rejects. */
    resumeStatus: () => Promise<void>;
    startDownload: () => Promise<void>;
    install: () => Promise<void>;
    cancel: () => Promise<void>;
    /** Clear an error (backend cancel + local reset) without retrying. */
    dismissError: () => void;
    /** Hide the rail icon for the current latest version. */
    skipVersion: () => void;
    /** Clear the error, then start the download again. */
    retry: () => Promise<void>;
    markAutoDownloadTriggered: () => void;
}

const POLL_MS = 500;
let pollTimer: ReturnType<typeof setInterval> | null = null;

/** After a failed check, look again once the backend's 5 min error cache has expired. */
const FAILED_CHECK_RETRY_MS = 5 * 60 * 1000;
let recheckTimer: ReturnType<typeof setTimeout> | null = null;

type RequestKey = 'version_check' | 'upgrade_status' | 'upgrade_start' | 'upgrade_install' | 'upgrade_cancel';

/** One `poll_failed` breadcrumb for a failed request. Codes only: never the backend's error text. */
function logFailed(key: RequestKey, fields: ClientLogFields) {
    clientLog('poll_failed', { key, ...fields });
}

function clearRecheck() {
    if (recheckTimer) clearTimeout(recheckTimer);
    recheckTimer = null;
}

function syncPolling(status: UpgradeStatus | null) {
    const downloading = status?.state === 'downloading';
    if (downloading && !pollTimer) {
        pollTimer = setInterval(() => { void pollStatus(); }, POLL_MS);
    } else if (!downloading && pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
    }
}

function setStatus(status: UpgradeStatus | null) {
    useUpgradeStore.setState({ status });
    syncPolling(status);
}

/** The last status read failed: a run of failed 500 ms polls leaves one breadcrumb, not one each. */
let statusReadFailing = false;

function statusReadFailed(fields: ClientLogFields) {
    if (!statusReadFailing) logFailed('upgrade_status', fields);
    statusReadFailing = true;
}

/** The backend's upgrade state, or null when it could not be read. */
async function readStatus(): Promise<UpgradeStatus | null> {
    try {
        const res = await fetch('/api/version/upgrade/status');
        if (!res.ok) {
            statusReadFailed({ error_code: res.status });
            return null;
        }
        const status: UpgradeStatus = await res.json();
        statusReadFailing = false;
        return status;
    } catch (err) {
        statusReadFailed({ error_type: breadcrumbCode(err) });
        return null;
    }
}

async function pollStatus() {
    const status = await readStatus();
    if (status) setStatus(status);
}

/** Ask the backend to drop the upgrade it holds; true when it did. Never rejects. */
async function requestCancel(): Promise<boolean> {
    try {
        const res = await fetch('/api/version/upgrade/cancel', { method: 'POST' });
        const data = res.ok ? await res.json() : null;
        if (data?.success === true) return true;
        logFailed('upgrade_cancel', { error_code: res.status });
    } catch (err) {
        logFailed('upgrade_cancel', { error_type: breadcrumbCode(err) });
    }
    return false;
}

function failed(error: string | null, progress = 0, errorCode: string | null = null): UpgradeStatus {
    const version = useUpgradeStore.getState().status?.version ?? null;
    return { state: 'error', progress, error, error_code: errorCode, version };
}

/** The stage to show. Settings passes `ignoreDismissed` so a skipped version can still be installed there. */
export function upgradeStage(
    state: Pick<UpgradeState, 'status' | 'versionInfo' | 'dismissed'>,
    ignoreDismissed = false,
): UpgradeStage {
    const s = state.status?.state;
    if (s === 'error' || s === 'launching' || s === 'ready' || s === 'downloading') return s;
    if (state.versionInfo?.update_available && (ignoreDismissed || !state.dismissed)) return 'available';
    return 'hidden';
}

/**
 * i18n key for an upgrade failure the UI explains in the user's language, or null to show
 * "Upgrade failed:" plus the backend text. `not_verified`: the release or the installer
 * did not match the signed manifest (backend/api/version.py).
 */
export function upgradeErrorKey(code?: string | null): string | null {
    return code === 'not_verified' ? 'update.notVerified' : null;
}

/** Open the GitHub release page (platforms without in-place upgrade). */
export function openReleasePage(url: string | null | undefined) {
    if (url && /^https:\/\/github\.com\//.test(url)) window.open(url, '_blank');
}

export const useUpgradeStore = create<UpgradeState>()((set, get) => ({
    versionInfo: null,
    status: null,
    dismissed: false,
    autoDownloadTriggered: false,

    checkVersion: async (force = false) => {
        try {
            // force=true bypasses the backend's 1 h cache (manual checks only).
            const res = await fetch(force ? '/api/version?force=true' : '/api/version');
            if (!res.ok) {
                logFailed('version_check', { error_code: res.status });
                return null;
            }
            const data: VersionInfo = await res.json();
            clearRecheck();
            const skipped = persisted.getPref<string | null>('dismissed_update', null);
            set((prev) => ({
                versionInfo: data,
                dismissed: skipped === data.latest_version ? true : data.update_available ? false : prev.dismissed,
            }));
            if (data.error) {
                // The backend answers 200 for a check that failed (offline, timeout, rate
                // limit). Keep the info, which may hold a known update, but report the failure.
                logFailed('version_check', { error_code: res.status, reason: 'release_check_failed' });
                recheckTimer = setTimeout(() => { void get().checkVersion(); }, FAILED_CHECK_RETRY_MS);
                return null;
            }
            return data;
        } catch (err) {
            logFailed('version_check', { error_type: breadcrumbCode(err) });
            return null;
        }
    },

    resumeStatus: async () => {
        if (get().status) return;
        const status = await readStatus();
        // Idle means nothing to take over; a status set meanwhile (a click) is newer than this read.
        if (!status || status.state === 'idle' || get().status) return;
        // A download already ran: closing its error must not make auto-download start another one.
        set({ autoDownloadTriggered: true });
        setStatus(status);
    },

    startDownload: async () => {
        try {
            const res = await fetch('/api/version/upgrade/start', { method: 'POST' });
            const data = await res.json();
            if (data.success) {
                setStatus({ state: 'downloading', progress: 0, error: null, version: data.version });
            } else if (data.error_code === 'already_downloading') {
                // Not a failure: follow the download that is already running (after a page
                // reload or a double click). Reading its status also starts the polling.
                console.warn('[upgrade] Start refused: attaching to the running download');
                const version = get().status?.version ?? null;
                setStatus({ state: 'downloading', progress: get().status?.progress ?? 0, error: null, version });
                await pollStatus();
            } else {
                logFailed('upgrade_start', { error_code: res.status, reason: 'refused' });
                setStatus(failed(data.error ?? null, 0, data.error_code ?? null));
            }
        } catch (err) {
            logFailed('upgrade_start', { error_type: breadcrumbCode(err) });
            setStatus(failed(null));
        }
    },

    install: async () => {
        try {
            const res = await fetch('/api/version/upgrade/install', { method: 'POST' });
            const data = await res.json();
            if (data.success) {
                const prev = get().status;
                setStatus(prev ? { ...prev, state: 'launching' } : { state: 'launching', progress: 100, error: null, version: null });
                // Close the window after a short delay to let the installer start.
                // The backend also exits after ~2 seconds as a fallback.
                setTimeout(() => window.close(), 1500);
            } else {
                logFailed('upgrade_install', { error_code: res.status, reason: 'refused' });
                setStatus(failed(data.error ?? null, 100, data.error_code ?? null));
            }
        } catch (err) {
            logFailed('upgrade_install', { error_type: breadcrumbCode(err) });
            setStatus(failed(null, 100));
        }
    },

    cancel: async () => {
        const cancelled = await requestCancel();
        // A user cancel must not make auto-download start again this session.
        set({ autoDownloadTriggered: true });
        if (cancelled) {
            setStatus(null);
            return;
        }
        // The cancel did not go through: show what the backend is really doing
        // (a download may still be running) instead of pretending it stopped.
        await pollStatus();
    },

    dismissError: () => {
        void requestCancel();
        setStatus(null);
    },

    skipVersion: () => {
        const latest = get().versionInfo?.latest_version;
        if (!latest) return;
        persisted.setPref('dismissed_update', latest);
        set({ dismissed: true });
    },

    retry: async () => {
        await requestCancel();
        setStatus(null);
        await get().startDownload();
    },

    markAutoDownloadTriggered: () => set({ autoDownloadTriggered: true }),
}));

/** Test helper: back to the initial state with no poll running. */
export function resetUpgradeStoreForTests() {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = null;
    clearRecheck();
    statusReadFailing = false;
    useUpgradeStore.setState({ versionInfo: null, status: null, dismissed: false, autoDownloadTriggered: false });
}
