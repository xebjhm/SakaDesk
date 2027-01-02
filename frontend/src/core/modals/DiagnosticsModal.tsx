import { useState, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react';
import { Copy, RefreshCw, CheckCircle2, AlertCircle, Database, HardDrive, Clock, AlertTriangle, Unplug, ChevronRight, Terminal } from 'lucide-react';
import { useAuth } from '../../shell/hooks/useAuth';
import { getServiceDisplayName, sortByServiceOrder } from '../../data/services';
import { useAppStore } from '../../store/appStore';
import { useTranslation } from '../../i18n';
import { formatBytes } from '../../utils/formatBytes';
import { writeClipboardText } from '../../utils/clipboardText';
import { Modal, Button, Card, Pill, Spinner, StatusBlock } from '../../design/primitives';
import { logDialogLoad } from '../../design/dialog/dialogLog';
import { cn, formatDateTime } from '../../utils/classnames';
import { toValidDate } from '../../utils/dateFormatters';
import { clientLog } from '../../utils/clientLog';

/** How often the panel polls `/api/diagnostics/disk-usage` while it is `pending`. */
export const DISK_USAGE_POLL_MS = 2000;

/**
 * Returns the hashed filename of the currently-loaded frontend bundle
 * (e.g., "index-DRnvKcfw.js"), or "dev" when running the Vite dev server.
 * Useful for confirming which build is actually executing after upgrades —
 * compare against the file on disk in _internal/frontend/dist/assets/.
 */
function getFrontendBundle(): string {
    const scripts = Array.from(document.querySelectorAll<HTMLScriptElement>('script[src]'));
    const bundleSrc = scripts
        .map(s => s.src)
        .find(src => /\/assets\/index-[A-Za-z0-9_-]+\.js(\?|$)/.test(src));
    if (!bundleSrc) return 'dev';
    const filename = bundleSrc.split('/').pop() ?? '';
    return filename.split('?')[0] || 'unknown';
}

interface SystemInfo {
    os: string;
    os_release: string;
    python_version: string;
    app_version: string;
    pysaka_version: string;
    app_data_dir: string;
    settings_path: string;
    logs_dir: string;
    is_windows: boolean;
}

interface AuthStatus {
    has_token: boolean;
    token_expires_in?: string;
    token_expiry_seconds?: number;
    groups_configured: string[];
    /** Services whose stored sign-in could not be read. */
    groups_unreadable?: string[];
}

interface ServiceSyncInfo {
    service_id: string;
    display_name: string;
    last_sync?: string;
    last_error?: string;
    message_count: number;
    member_count: number;
}

interface DiskUsageCategory {
    name: string;
    bytes: number;
}

interface DiskUsageService {
    name: string;
    total_bytes: number;
    categories: DiskUsageCategory[];
}

interface DiskUsageDetailed {
    total_bytes: number;
    services: DiskUsageService[];
}

interface SyncState {
    last_error?: string;
    /** Mirrors of `disk_usage` (0 / absent until it is `ready`), kept for the copied JSON. */
    disk_usage_mb: number;
    file_count: number;
    disk_usage_detailed?: DiskUsageDetailed | null;
    services: ServiceSyncInfo[];
}

/**
 * Output-folder disk usage, computed by the backend off the request path. The
 * walk can take minutes on a large archive, so it starts `pending` and the
 * panel polls until it is `ready` or `failed`.
 */
interface DiskUsage {
    state: 'pending' | 'ready' | 'failed';
    size_mb: number;
    file_count: number;
    detailed?: DiskUsageDetailed | null;
    computed_at?: string | null;
    duration_ms?: number | null;
}

/** `errors` and `warnings` hold whole entries: a traceback is one entry of several lines. */
interface LogsSummary {
    recent: string[];
    errors: string[];
    warnings: string[];
}

/** What PC this is. A value the backend could not read is null. */
interface MachineFacts {
    app_version: string | null;
    sdk_version: string | null;
    os: string | null;
    os_build: string | null;
    locale: string | null;
    ram_gb: number | null;
    cpu_count: number | null;
    frozen: boolean | null;
    webview2_version: string | null;
    scale_percent: number | null;
}

interface ServiceProgress {
    state: string;
    phase: string | null;
    completed: number | null;
    total: number | null;
    failed: number | null;
    error_code: string | null;
}

/** What the sync is doing now, in codes and counts. */
interface SyncFacts {
    /** Service id to the code of its first sync. */
    first_sync: Record<string, string>;
    queue: { running: string | null; waiting: number };
    /** Only the services that synced, or tried to, since the app started. */
    services: Record<string, ServiceProgress>;
    free_gb: number | null;
}

interface DiagnosticsData {
    system: SystemInfo;
    auth_status: AuthStatus;
    config_state: Record<string, any>;
    sync_state: SyncState;
    disk_usage: DiskUsage;
    logs: LogsSummary;
    /** `machine` and `sync` are empty when they could not be gathered. */
    machine?: Partial<MachineFacts>;
    sync?: Partial<SyncFacts>;
    /** The end of the crash log, '' when there is none. */
    crash?: string;
    /** Why the log and crash text was left out (a code), or null when it was not. */
    withheld?: string | null;
}

/** Apply a polled disk-usage result, keeping the backend's `sync_state` mirrors in step. */
function withDiskUsage(data: DiagnosticsData, usage: DiskUsage): DiagnosticsData {
    const ready = usage.state === 'ready';
    return {
        ...data,
        disk_usage: usage,
        sync_state: {
            ...data.sync_state,
            disk_usage_mb: ready ? usage.size_mb : 0,
            file_count: ready ? usage.file_count : 0,
            disk_usage_detailed: ready ? usage.detailed ?? null : null,
        },
    };
}

interface DiagnosticsModalProps {
    isOpen: boolean;
    onClose: () => void;
}

type LogTab = 'recent' | 'errors' | 'warnings';

/** Shown for a value that is not known. */
const UNKNOWN = '—';
const GIB = 1024 ** 3;
/** A dark block that scrolls inside itself, with a focus ring as a Tab stop, and keeps the line breaks of its text. */
const CONSOLE_BLOCK = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent overflow-y-auto whitespace-pre-wrap break-words rounded-card bg-console p-4 font-mono text-caption text-console-muted';

function SectionTitle({ id, icon, children }: { id?: string; icon?: ReactNode; children: ReactNode }) {
    return (
        <h4 id={id} className="mb-3 flex items-center gap-2 text-caption font-semibold uppercase tracking-wider text-muted">
            {icon}
            {children}
        </h4>
    );
}

function FactRow({ label, value }: { label: string; value: ReactNode }) {
    return (
        <div className="flex justify-between gap-2">
            <span className="shrink-0 text-muted">{label}</span>
            <span className="min-w-0 break-words text-right font-mono text-primary">{value ?? UNKNOWN}</span>
        </div>
    );
}

/** Versions and machine. The product names are the same in every language, so they are not translated. */
function ThisPcCard({ data, frontendBundle }: { data: DiagnosticsData; frontendBundle: string }) {
    const { t, i18n } = useTranslation();
    const { system } = data;
    const machine = data.machine ?? {};
    const os = machine.os ?? `${system.os} ${system.os_release}`;
    const sdk = machine.sdk_version ?? (system.pysaka_version === 'unknown' ? null : system.pysaka_version);
    const size = (gb: number | null | undefined) => (gb == null ? null : formatBytes(gb * GIB, i18n.language));
    return (
        <Card className="p-4">
            <SectionTitle>{t('diagnostics.thisPc')}</SectionTitle>
            <div className="flex flex-col gap-2 text-small">
                <FactRow label="SakaDesk" value={`v${machine.app_version ?? system.app_version}`} />
                <FactRow label="pysaka" value={sdk && `v${sdk}`} />
                <FactRow label={t('diagnostics.os')} value={machine.os_build ? `${os} (${machine.os_build})` : os} />
                <FactRow label={t('diagnostics.windowsLanguage')} value={machine.locale} />
                <FactRow label={t('diagnostics.memory')} value={size(machine.ram_gb)} />
                <FactRow label={t('diagnostics.processors')} value={machine.cpu_count} />
                <FactRow label="WebView2" value={machine.webview2_version} />
                <FactRow label={t('diagnostics.scaling')} value={machine.scale_percent == null ? null : `${machine.scale_percent}%`} />
                <FactRow label={t('diagnostics.freeSpace')} value={size(data.sync?.free_gb)} />
                <FactRow label="Python" value={system.python_version} />
                <div className="flex justify-between gap-2">
                    <span className="shrink-0 text-muted">{t('diagnostics.frontend')}</span>
                    <span className="truncate font-mono text-caption text-primary" title={frontendBundle}>{frontendBundle}</span>
                </div>
            </div>
        </Card>
    );
}

/** The queue, and the first sync and live state of each group. States and phases are the backend's codes. */
function SyncFactsCard({ sync }: { sync: Partial<SyncFacts> }) {
    const { t } = useTranslation();
    const { queue, first_sync: firstSync = {}, services = {} } = sync;
    const ids = sortByServiceOrder(
        [...new Set([...Object.keys(firstSync), ...Object.keys(services)])],
        useAppStore.getState().getServiceOrder(),
        (id) => id,
    );
    return (
        <Card className="p-4">
            <SectionTitle icon={<RefreshCw className="h-3 w-3" />}>{t('common.sync')}</SectionTitle>
            {!queue ? (
                <p className="text-small text-muted">{t('loading.error')}</p>
            ) : (
                <div className="flex flex-col gap-3">
                    <div className="flex flex-col gap-2 text-small">
                        <FactRow label={t('diagnostics.queueRunning')} value={queue.running ? getServiceDisplayName(queue.running) : t('usage.none')} />
                        <FactRow label={t('diagnostics.queueWaiting')} value={queue.waiting} />
                    </div>
                    {ids.map((id) => {
                        const live = services[id];
                        const steps = live && [live.state, live.phase !== live.state && live.phase, live.total ? `${live.completed ?? 0}/${live.total}` : null].filter(Boolean);
                        return (
                            <div key={id} data-testid={`sync-facts-${id}`} className="flex flex-col gap-2 rounded-card bg-sunken p-3 text-caption">
                                <span className="font-medium text-primary">{getServiceDisplayName(id)}</span>
                                <div className="flex flex-wrap gap-x-4 gap-y-1">
                                    <LabelledCode label={t('diagnostics.firstSync')} value={firstSync[id] ?? UNKNOWN} />
                                    <LabelledCode label={t('diagnostics.current')} value={steps ? steps.join(' · ') : UNKNOWN} />
                                    {!!live?.failed && <LabelledCode label={t('diagnostics.failedItems')} value={live.failed} />}
                                    {live?.error_code && <LabelledCode label={t('common.error')} value={live.error_code} />}
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}
        </Card>
    );
}

/** A label and its value on a grey block, where `text-muted` is too pale. */
function LabelledCode({ label, value }: { label: string; value: ReactNode }) {
    return (
        <div>
            <span className="text-secondary">{label}:</span>
            <span className="ml-1 font-mono text-primary">{value}</span>
        </div>
    );
}

function DiskUsageServiceRow({ service }: { service: DiskUsageService }) {
    const { i18n } = useTranslation();
    const [expanded, setExpanded] = useState(false);
    return (
        <div>
            <button
                onClick={() => setExpanded(!expanded)}
                className="flex w-full items-center justify-between rounded-pill px-2 py-1 hover:bg-sunken"
            >
                <span className="text-secondary flex items-center gap-1">
                    <ChevronRight className={`h-3 w-3 transition-transform ${expanded ? 'rotate-90' : ''}`} />
                    {service.name}
                </span>
                <span className="font-mono text-secondary">{formatBytes(service.total_bytes, i18n.language)}</span>
            </button>
            {expanded && (
                <div className="ml-5 flex flex-col gap-1">
                    {service.categories.map(cat => (
                        <div key={cat.name} className="flex justify-between py-1">
                            <span className="text-muted">{cat.name}</span>
                            <span className="font-mono text-secondary">{formatBytes(cat.bytes, i18n.language)}</span>
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
}

export function DiagnosticsModal({ isOpen, onClose }: DiagnosticsModalProps) {
    const { t, i18n } = useTranslation();
    const [data, setData] = useState<DiagnosticsData | null>(null);
    const [loading, setLoading] = useState(false);
    const [failed, setFailed] = useState(false);
    const [copyState, setCopyState] = useState<'idle' | 'busy' | 'copied' | 'failed'>('idle');
    /** The latest press on Copy; a refresh counts up too, so that the result of an earlier press is dropped. */
    const copyPressRef = useRef(0);
    const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const logsTitleId = useId();
    const crashTitleId = useId();
    const [logTab, setLogTab] = useState<LogTab>('recent');
    // A disk-usage poll request itself failed (backend unreachable); Refresh clears it.
    const [diskPollFailed, setDiskPollFailed] = useState(false);
    const frontendBundle = useMemo(() => getFrontendBundle(), []);

    // Get live auth status from context
    const { connectedServices, disconnectedServices, isServiceConnected, isServiceDisconnected, isServiceRenewing, getServiceExpiresAt, getScheduledRefreshServices } = useAuth();

    // The groups on the rail whose stored sign-in the backend could not read.
    const selectedServices = useAppStore((s) => s.selectedServices);
    const unreadableServices = (data?.auth_status.groups_unreadable ?? []).filter((id) => selectedServices.includes(id));

    const formatMinutes = (ms: number): string => {
        const minutes = Math.floor(ms / 60000);
        const hours = Math.floor(minutes / 60);
        const rest = t('time.minute', { count: minutes % 60 });
        return hours > 0 ? `${t('time.hour', { count: hours })} ${rest}` : rest;
    };

    // Helper to format remaining time
    const formatRemainingTime = (expiresAtMs: number | null): string => {
        if (!expiresAtMs) return UNKNOWN;
        const remainingMs = expiresAtMs - Date.now();
        if (remainingMs <= 0) return t('diagnostics.expired');
        return t('diagnostics.remaining', { time: formatMinutes(remainingMs) });
    };

    // Helper to format scheduled refresh time
    const formatScheduledRefresh = (expiresAtMs: number | null): string => {
        if (!expiresAtMs) return t('diagnostics.notScheduled');
        // Refresh is scheduled 10 minutes before expiry
        const refreshAt = expiresAtMs - (10 * 60 * 1000);
        const now = Date.now();
        if (refreshAt <= now) return t('diagnostics.soon');
        return t('diagnostics.remaining', { time: formatMinutes(refreshAt - now) });
    };

    /** Ends what the last press on Copy still had to say, and gives the number of the new one. */
    const startCopyPress = useCallback(() => {
        clearTimeout(copiedTimerRef.current);
        copyPressRef.current += 1;
        return copyPressRef.current;
    }, []);

    /**
     * Load the summary. It answers at once; disk usage may still be `pending`
     * (then the poll effect below takes over). `refreshDiskUsage` (the Refresh
     * button) asks the backend to recompute its cached disk usage.
     */
    const fetchDiagnostics = useCallback(async (refreshDiskUsage = false) => {
        setLoading(true);
        setFailed(false);
        startCopyPress();
        setCopyState('idle');
        setDiskPollFailed(false);
        try {
            const res = await fetch(refreshDiskUsage ? '/api/diagnostics?refresh_disk_usage=true' : '/api/diagnostics');
            if (!res.ok) throw new Error('Failed to fetch diagnostics');
            const json: DiagnosticsData = await res.json();
            setData(json);
            logDialogLoad('diagnostics', 'ok');
            clientLog('diagnostics_disk_usage', { outcome: json.disk_usage.state, phase: refreshDiskUsage ? 'refresh' : 'load' });
        } catch {
            logDialogLoad('diagnostics', 'error');
            setFailed(true);
        } finally {
            setLoading(false);
        }
    }, [startCopyPress]);

    useEffect(() => {
        if (isOpen) {
            fetchDiagnostics();
        }
    }, [isOpen, fetchDiagnostics]);

    // While disk usage is `pending`, poll the background result until it is
    // `ready` / `failed`. Stops when the panel closes or unmounts while still
    // pending (logged as abandoned) — not when a Refresh response settled it.
    const diskState = data?.disk_usage.state;
    // The latest state, read by the poll cleanup to tell "settled elsewhere" from
    // "abandoned". Layout effects run before passive cleanups, so it is current.
    const diskStateRef = useRef(diskState);
    useLayoutEffect(() => {
        diskStateRef.current = diskState;
    });
    useEffect(() => {
        if (!isOpen || diskState !== 'pending' || diskPollFailed) return;
        let settled = false;
        let polls = 0;
        let timer: ReturnType<typeof setTimeout>;
        const poll = async () => {
            polls += 1;
            try {
                const res = await fetch('/api/diagnostics/disk-usage');
                if (!res.ok) throw new Error('Failed to fetch disk usage');
                const usage: DiskUsage = await res.json();
                if (settled) return;
                if (usage.state === 'pending') {
                    timer = setTimeout(poll, DISK_USAGE_POLL_MS);
                    return;
                }
                settled = true;
                clientLog('diagnostics_disk_usage', { outcome: usage.state, phase: 'poll', count: polls });
                setData(prev => (prev ? withDiskUsage(prev, usage) : prev));
            } catch {
                if (settled) return;
                settled = true;
                clientLog('diagnostics_disk_usage', { outcome: 'error', phase: 'poll', count: polls });
                setDiskPollFailed(true);
            }
        };
        timer = setTimeout(poll, DISK_USAGE_POLL_MS);
        return () => {
            clearTimeout(timer);
            if (settled) return;
            settled = true;
            // Became ready / failed through the Refresh response (already logged there).
            if (diskStateRef.current !== 'pending') return;
            clientLog('diagnostics_disk_usage', { outcome: 'abandoned', phase: 'poll', count: polls });
        };
    }, [isOpen, diskState, diskPollFailed]);

    const handleCopy = async () => {
        if (!data) return;
        const text = JSON.stringify({ ...data, frontend_bundle: frontendBundle }, null, 2);
        const press = startCopyPress();
        setCopyState('busy');
        const outcome = await writeClipboardText(text);
        if (press !== copyPressRef.current) return;
        if (outcome !== 'copied') {
            setCopyState('failed');
            return;
        }
        setCopyState('copied');
        copiedTimerRef.current = setTimeout(() => setCopyState('idle'), 2000);
    };

    const getLogsForTab = (): string[] => {
        if (!data) return [];
        switch (logTab) {
            case 'errors': return data.logs.errors;
            case 'warnings': return data.logs.warnings;
            default: return data.logs.recent;
        }
    };

    // Said in place of the logs and of the crash: neither was read, so "none" would not be known.
    const logsUnreadable = data?.logs.recent.length === 1 && data.logs.recent[0] === 'logs_unreadable';
    const logNoticeKey = data?.withheld ? 'diagnostics.logsWithheld' : logsUnreadable ? 'loading.error' : null;

    return (
        <Modal scope="brand" isOpen={isOpen} onClose={onClose} title={t('diagnostics.title')} header="console" icon={<Terminal className="text-console-prompt" />} closeLabel={t('common.close')} logId="diagnostics" className="max-w-3xl"
            headerExtra={<span className="rounded-pill bg-console-badge px-2 py-1 font-mono text-caption uppercase tracking-wide text-console-badge">{t('diagnostics.hiddenPanel')}</span>}
            bodyClassName="flex flex-col gap-4"
            footerDivider
            footer={
                <>
                    <Button variant="ghost" className="mr-auto" onClick={() => fetchDiagnostics(true)}>
                        {loading ? <Spinner size="sm" tone="current" decorative /> : <RefreshCw className="h-4 w-4" />}
                        {t('diagnostics.refresh')}
                    </Button>
                    {/* Always there: a live region must exist before its text does. */}
                    <p role="status" data-testid="diagnostics-copy-status" className="text-small text-secondary">
                        {copyState === 'failed' && t('diagnostics.copyFailed')}
                    </p>
                    <Button
                        variant="secondary"
                        className="border-transparent bg-console text-console hover:bg-console hover:opacity-90 disabled:hover:bg-console disabled:hover:opacity-100 aria-disabled:hover:bg-console"
                        onClick={() => void handleCopy()}
                        loading={copyState === 'busy'}
                        disabled={!data}
                    >
                        {copyState === 'copied' ? <CheckCircle2 className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                        {t(copyState === 'copied' ? 'diagnostics.copied' : 'diagnostics.copyJson')}
                    </Button>
                </>
            }
        >
                    {loading && <StatusBlock kind="loading" surface="dialog_diagnostics" />}

                    {failed && <StatusBlock kind="error" surface="dialog_diagnostics" onRetry={() => fetchDiagnostics()} />}

                    {data && !loading && (
                        <>
                            {/* This PC & Auth Grid */}
                            <div className="grid grid-cols-2 gap-4">
                                <ThisPcCard data={data} frontendBundle={frontendBundle} />

                                {/* Per-Service Auth Status (Live from Context) */}
                                <Card className="p-4">
                                    <SectionTitle>{t('diagnostics.signIn')}</SectionTitle>
                                    <div className="flex flex-col gap-1 text-small">
                                        {data.auth_status.groups_configured.length === 0 && connectedServices.length === 0 && unreadableServices.length === 0 ? (
                                            <div className="text-muted text-caption">{t('diagnostics.noServices')}</div>
                                        ) : (
                                            // Show all known services from backend + live status from context, sorted by global order
                                            sortByServiceOrder(
                                                [...new Set([...data.auth_status.groups_configured, ...unreadableServices, ...connectedServices, ...disconnectedServices])],
                                                useAppStore.getState().getServiceOrder(),
                                                (id) => id,
                                            ).map(serviceId => {
                                                const displayName = getServiceDisplayName(serviceId);
                                                const connected = isServiceConnected(serviceId);
                                                // The stored sign-in cannot be read: whether there is one is unknown.
                                                const unreadable = !connected && unreadableServices.includes(serviceId);
                                                // Token expired, the backend retries the renewal: signed in, not lost.
                                                const renewing = !connected && isServiceRenewing(serviceId);
                                                const disconnected = isServiceDisconnected(serviceId);
                                                const expiresAt = getServiceExpiresAt(serviceId);
                                                const scheduledServices = getScheduledRefreshServices();
                                                const hasScheduledRefresh = scheduledServices.includes(serviceId);

                                                return (
                                                    <div key={serviceId} className="py-2">
                                                        <div className="flex items-center justify-between">
                                                            <span className="text-secondary font-medium">{displayName}</span>
                                                            <div className="flex items-center gap-2">
                                                                {connected ? (
                                                                    <span className="flex items-center gap-1 text-status-success text-caption">
                                                                        <CheckCircle2 className="h-4 w-4" />
                                                                        {t('login.connected')}
                                                                    </span>
                                                                ) : unreadable ? (
                                                                    <span className="flex items-center gap-1 text-muted text-caption">
                                                                        <AlertCircle className="h-4 w-4" />
                                                                        {t('diagnostics.sessionUnreadable')}
                                                                    </span>
                                                                ) : renewing ? (
                                                                    <span className="flex items-center gap-1 text-muted text-caption">
                                                                        <RefreshCw className="h-4 w-4" />
                                                                        {t('diagnostics.sessionRenewing')}
                                                                    </span>
                                                                ) : disconnected ? (
                                                                    <span className="flex items-center gap-1 text-status-warning text-caption">
                                                                        <Unplug className="h-4 w-4" />
                                                                        {t('diagnostics.disconnected')}
                                                                    </span>
                                                                ) : (
                                                                    <span className="flex items-center gap-1 text-muted text-caption">
                                                                        <AlertCircle className="h-4 w-4" />
                                                                        {t('diagnostics.notLoggedIn')}
                                                                    </span>
                                                                )}
                                                            </div>
                                                        </div>
                                                        {connected && (
                                                            <div className="mt-1 flex items-center gap-4 text-caption text-muted">
                                                                <span className="flex items-center gap-1">
                                                                    <Clock className="h-3 w-3" />
                                                                    {t('diagnostics.expires')}: {formatRemainingTime(expiresAt)}
                                                                </span>
                                                                <span className="flex items-center gap-1">
                                                                    <RefreshCw className="h-3 w-3" />
                                                                    {t('diagnostics.renewal')}: {hasScheduledRefresh ? formatScheduledRefresh(expiresAt) : t('diagnostics.notScheduled')}
                                                                </span>
                                                            </div>
                                                        )}
                                                    </div>
                                                );
                                            })
                                        )}
                                    </div>
                                </Card>
                            </div>

                            {/* Config & Sync Grid */}
                            <div className="grid grid-cols-2 gap-4">
                                {/* Config State */}
                                <Card className="p-4">
                                    <SectionTitle>{t('diagnostics.configuration')}</SectionTitle>
                                    <div className="flex flex-col gap-2 text-small">
                                        <div className="flex justify-between items-center">
                                            <span className="text-muted">{t('diagnostics.configured')}</span>
                                            {data.config_state.is_configured ?
                                                <CheckCircle2 className="h-4 w-4 text-status-success" /> :
                                                <AlertCircle className="h-4 w-4 text-status-warning" />
                                            }
                                        </div>
                                        <div className="flex justify-between items-center">
                                            <span className="text-muted">{t('settings.outputFolder')}</span>
                                            {data.config_state.output_dir_configured ?
                                                <CheckCircle2 className="h-4 w-4 text-status-success" /> :
                                                <AlertCircle className="h-4 w-4 text-status-warning" />
                                            }
                                        </div>
                                        <div className="flex justify-between items-center">
                                            <span className="text-muted">{t('settings.autoSync')}</span>
                                            {!data.config_state.auto_sync ? (
                                                <span className="text-muted">{t('settings.syncOff')}</span>
                                            ) : data.config_state.adaptive_sync ? (
                                                <span className="text-status-success font-mono">{t('settings.syncSmart')}</span>
                                            ) : (
                                                <span className="text-status-success font-mono">{t('time.minute', { count: data.config_state.sync_interval })}</span>
                                            )}
                                        </div>
                                    </div>
                                </Card>

                                {/* Disk Usage - Expandable */}
                                <Card className="p-4">
                                    <SectionTitle icon={<Database className="h-3 w-3" />}>{t('diagnostics.diskUsage')}</SectionTitle>
                                    <div className="flex flex-col gap-1 text-small">
                                        {data.disk_usage.state === 'pending' && !diskPollFailed ? (
                                            <div role="status" data-testid="disk-usage-pending" className="flex items-center gap-2 text-muted">
                                                <Spinner size="sm" tone="current" decorative />
                                                {t('diagnostics.diskUsageCalculating')}
                                            </div>
                                        ) : data.disk_usage.state !== 'ready' || diskPollFailed ? (
                                            <div role="status" data-testid="disk-usage-failed" className="flex items-center gap-2 text-status-warning">
                                                <AlertCircle className="h-3 w-3" />
                                                {t('diagnostics.diskUsageFailed')}
                                            </div>
                                        ) : (
                                            <>
                                                {data.disk_usage.computed_at && toValidDate(data.disk_usage.computed_at) && (
                                                    <div data-testid="disk-usage-computed-at" className="text-caption text-muted">
                                                        {t('diagnostics.diskUsageComputedAt', { time: formatDateTime(data.disk_usage.computed_at) })}
                                                    </div>
                                                )}
                                                {/* Total */}
                                                <div className="flex justify-between font-medium">
                                                    <span className="text-secondary">{t('diagnostics.total')}</span>
                                                    <span className="font-mono text-primary">
                                                        {data.disk_usage.detailed
                                                            ? formatBytes(data.disk_usage.detailed.total_bytes, i18n.language)
                                                            : formatBytes(data.disk_usage.size_mb * 1024 ** 2, i18n.language)}
                                                    </span>
                                                </div>
                                                <div className="flex justify-between text-caption">
                                                    <span className="text-muted">{t('diagnostics.files')}</span>
                                                    <span className="font-mono text-muted">{data.disk_usage.file_count.toLocaleString(i18n.language)}</span>
                                                </div>
                                                {/* Per-service expandable */}
                                                {data.disk_usage.detailed?.services?.map((svc) => (
                                                    <DiskUsageServiceRow key={svc.name} service={svc} />
                                                ))}
                                            </>
                                        )}
                                    </div>
                                </Card>
                            </div>

                            <SyncFactsCard sync={data.sync ?? {}} />

                            {/* Per-Service Sync Status */}
                            {data.sync_state.services && data.sync_state.services.length > 0 && (
                                <Card className="p-4">
                                    <SectionTitle icon={<Clock className="h-3 w-3" />}>{t('diagnostics.syncByService')}</SectionTitle>
                                    <div className="flex flex-col gap-3">
                                        {data.sync_state.services.map((service) => (
                                            <div key={service.service_id} className="rounded-card bg-sunken p-3">
                                                <div className="flex items-center justify-between mb-2">
                                                    <span className="font-medium text-primary">{service.display_name}</span>
                                                    {/* The only verdict is a known failure. Its absence proves nothing (a restart,
                                                        a retry or Verify & Fix forgets one), and neither does a missing time
                                                        (a partial sync or unreadable metadata leaves none). */}
                                                    {service.last_error && (
                                                        <span className="flex items-center gap-1 text-status-danger text-caption">
                                                            <AlertCircle className="h-4 w-4" />
                                                            {t('common.error')}
                                                        </span>
                                                    )}
                                                </div>
                                                <div className="grid grid-cols-3 gap-2 text-caption">
                                                    <div>
                                                        <span className="text-muted">{t('diagnostics.lastSync')}:</span>
                                                        <span className="ml-1 font-mono text-secondary">
                                                            {service.last_sync || UNKNOWN}
                                                        </span>
                                                    </div>
                                                    <div>
                                                        <span className="text-muted">{t('diagnostics.members')}:</span>
                                                        <span className="ml-1 font-mono text-secondary">
                                                            {service.member_count}
                                                        </span>
                                                    </div>
                                                    <div>
                                                        <span className="text-muted">{t('common.messages')}:</span>
                                                        <span className="ml-1 font-mono text-secondary">
                                                            {service.message_count.toLocaleString(i18n.language)}
                                                        </span>
                                                    </div>
                                                </div>
                                                {service.last_error && (
                                                    <div className="mt-2 rounded-card bg-sunken p-2 font-mono text-caption text-status-danger">
                                                        {service.last_error}
                                                    </div>
                                                )}
                                            </div>
                                        ))}
                                    </div>
                                </Card>
                            )}

                            {/* Paths */}
                            <Card className="p-4">
                                <SectionTitle icon={<HardDrive className="h-3 w-3" />}>{t('diagnostics.paths')}</SectionTitle>
                                <div className="flex flex-col gap-2 text-caption font-mono text-secondary">
                                    <div>
                                        <span className="text-muted">{t('diagnostics.appData')}: </span>
                                        <span className="break-all">{data.system.app_data_dir}</span>
                                    </div>
                                    <div>
                                        <span className="text-muted">{t('common.settings')}: </span>
                                        <span className="break-all">{data.system.settings_path}</span>
                                    </div>
                                    <div>
                                        <span className="text-muted">{t('diagnostics.logs')}: </span>
                                        <span className="break-all">{data.system.logs_dir}</span>
                                    </div>
                                </div>
                            </Card>

                            {/* Logs with Tabs */}
                            <div>
                                <div className="flex items-center gap-2 mb-2">
                                    <h4 id={logsTitleId} className="text-caption font-semibold uppercase tracking-wider text-muted">{t('diagnostics.logs')}</h4>
                                    {!logNoticeKey && <div className="flex gap-1 ml-auto">
                                        <Pill selected={logTab === 'recent'} onClick={() => setLogTab('recent')}>{t('diagnostics.recent')} ({data.logs.recent.length})</Pill>
                                        <Pill selected={logTab === 'errors'} onClick={() => setLogTab('errors')}>
                                            <AlertCircle className="h-3 w-3 text-status-danger" />
                                            {t('diagnostics.errors')} ({data.logs.errors.length})
                                        </Pill>
                                        <Pill selected={logTab === 'warnings'} onClick={() => setLogTab('warnings')}>
                                            <AlertTriangle className="h-3 w-3 text-status-warning" />
                                            {t('diagnostics.warnings')} ({data.logs.warnings.length})
                                        </Pill>
                                    </div>}
                                </div>
                                {logNoticeKey ? (
                                    <p className="text-small text-secondary">{t(logNoticeKey)}</p>
                                ) : <div
                                    data-surface="dark"
                                    role="region"
                                    aria-labelledby={logsTitleId}
                                    // A Tab stop, so that the arrow keys scroll it.
                                    tabIndex={0}
                                    className={cn('h-48', CONSOLE_BLOCK)}
                                >
                                    {getLogsForTab().length > 0 ? (
                                        getLogsForTab().map((line, i) => (
                                            <div
                                                key={i}
                                                className={cn(
                                                    line.includes(' - ERROR - ') && 'text-console-error',
                                                    line.includes(' - WARNING - ') && !line.includes(' - ERROR - ') && 'text-console-warning',
                                                )}
                                            >
                                                {line}
                                            </div>
                                        ))
                                    ) : (
                                        <span>{t('diagnostics.noLogs')}</span>
                                    )}
                                </div>}
                            </div>

                            {/* Last crash */}
                            <div>
                                <SectionTitle id={crashTitleId}>{t('diagnostics.lastCrash')}</SectionTitle>
                                {data.crash && !logNoticeKey ? (
                                    <div
                                        data-surface="dark"
                                        data-testid="diagnostics-crash"
                                        role="region"
                                        aria-labelledby={crashTitleId}
                                        // A Tab stop, so that the arrow keys scroll it.
                                        tabIndex={0}
                                        className={cn('max-h-48', CONSOLE_BLOCK)}
                                    >
                                        {data.crash}
                                    </div>
                                ) : (
                                    <p className="text-small text-secondary">{t(logNoticeKey ?? 'diagnostics.noCrash')}</p>
                                )}
                            </div>
                        </>
                    )}
        </Modal>
    );
}
