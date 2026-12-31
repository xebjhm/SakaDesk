import React, { useState, useCallback, useEffect, useId, useMemo, useRef } from 'react';
import { RefreshCw, Shield, SlidersHorizontal, Sparkles, Download } from 'lucide-react';
import { useAppStore } from '../../store/appStore';
import { useTranslation, SUPPORTED_LANGUAGES, type SupportedLanguage } from '../../i18n';
import { Modal, Button, Switch, Input, Select, Spinner, StatusBlock, announce } from '../../design/primitives';
import { useDelayedLoading } from '../../design/loading';
import { logDialogLoad, type DialogLoadSurface, type DialogLoadReason } from '../../design/dialog/dialogLog';
import { cn } from '../../utils/classnames';
import { InlineToast } from '../../core/common/InlineToast';
import { useInlineToast } from '../../core/common/useInlineToast';
import { joinIds } from '../../design/primitives/joinIds';
import { ConfirmDialog } from './ConfirmDialog';
import { PrivacyTab } from './PrivacyTab';
import { SettingRow } from './SettingRow';
import { useUsageStore } from '../../core/usage/usageStore';
import type { AppSettings } from '../../features/messages/MessagesFeature';
import { clearTranslationCache } from '../../hooks/useMessageTranslation';
import { apiKeyStatus } from './apiKeyStatus';
import { AUTO_MODEL, aiRequestLimit, aiSavesSettled, getStoredAiConfig, queueAiSave, readAiConfig, readAiModels, setStoredAiConfig, type AiModels, type StoredAiConfig } from './aiConfigCache';
import { defaultTranslationTarget } from '../../hooks/useTranslationTarget';
import { persisted } from '../../core/persistence/persisted';
import { useGroupMarker } from '../../design/useGroupMarker';
import { getServiceDisplayName } from '../../data/services';
import { pollJson, SIDEBAR_POLL_TIMEOUT_MS } from '../../utils/pollJson';
import { updateCheckKey, useUpgradeStore } from '../../core/upgrade/upgradeStore';
import { UpdateActions } from '../../core/upgrade/UpdateActions';
import { isJstSlot, jstSlotToLocal } from '../../features/memories/shared/jst';
import { pregenLabelKey, pregenProgress } from '../../core/media/grid/galleryStatus';
import { UI_ZOOM_DEFAULT, UI_ZOOM_STEPS, uiZoomOf } from '../uiZoom';

interface SettingsModalProps {
    /** The saved settings, or null while they have not been read: the dialog then says so. */
    appSettings: AppSettings | null;
    /** With no settings: the read failed (else it is still running). */
    readFailed?: boolean;
    /** With no settings: read them again. */
    onReadAgain?: () => void;
    /** The folder the read-only field shows: the saved one, or one just picked with Browse. */
    outputDirInput: string;
    /** Open the native folder picker (the only way to choose the output folder). */
    onSelectFolder: () => void;
    /** i18n key of the newest output-folder problem (a failed pick or a refused save), or null. */
    folderErrorKey?: string | null;
    onSaveSettings: (updates: Partial<AppSettings>) => Promise<boolean>;
    onClose: () => void;
    activeService: string;
    onVerifyAndFix: (service: string) => void;
    onDeepResync: (service: string) => void;
    /** Watch the feature tour again; called after `onClose`. */
    onReplayTour: () => void;
    /** The tab the dialog opens on (default General). A tab that is not there shows General. */
    initialTab?: SettingsTab;
}

type SettingsTab = 'general' | 'sync' | 'ai' | 'updates' | 'privacy';

/** A settings row that saves app settings (the failure shows on that row). */
type SaveRow = 'uiZoom' | 'outputDir' | 'incomingCall' | 'callPopup' | 'closeToTray' | 'autostart' | 'notifications'
    | 'notificationsHideContent' | MemoriesNotifyRow | 'syncMode' | 'blogFullBackup' | 'syncReadToPhone' | 'autoDownload' | 'reset';

/** The Memories notification kinds with a switch each: the i18n key under `settings.memoriesNotify`, the settings key, its default. */
const MEMORIES_NOTIFY_KINDS = [
    { id: 'onThisDay', key: 'memories_notify_on_this_day', fallback: true },
    { id: 'birthday', key: 'memories_notify_birthday', fallback: true },
    { id: 'anniversary', key: 'memories_notify_anniversary', fallback: true },
    { id: 'recap', key: 'memories_notify_recap', fallback: true },
    { id: 'cards', key: 'memories_notify_cards', fallback: false },
] as const;

/** A Memories notification row (its own save-failure slot): the time or one kind. */
type MemoriesNotifyRow = `memoriesNotify.${'time' | (typeof MEMORIES_NOTIFY_KINDS)[number]['id']}`;

/** The kinds that fire at the configurable JST time (cards are event-driven). */
const MEMORIES_TIMED_KINDS = MEMORIES_NOTIFY_KINDS.filter(({ id }) => id !== 'cards');

/** The default JST time of the daily Memories notifications. */
const MEMORIES_NOTIFY_TIME_DEFAULT = '12:00';

/** The hourly JST times the Memories time select offers (`00:00`–`23:00`). */
const MEMORIES_NOTIFY_HOURS = Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, '0')}:00`);

/** The time options: every hour, plus a well-formed saved value that is not on the hour, in time order. */
function memoriesTimeOptions(value: string): string[] {
    if (MEMORIES_NOTIFY_HOURS.includes(value) || !isJstSlot(value)) return MEMORIES_NOTIFY_HOURS;
    return [...MEMORIES_NOTIFY_HOURS, value].sort();
}

/** The fixed intervals the menu offers, in minutes. */
const SYNC_INTERVALS = [1, 5, 10, 15, 30, 60];

/** The interval options: the offered ones, plus a saved value that is not one of them, in order. */
function syncIntervalOptions(saved: number): number[] {
    if (SYNC_INTERVALS.includes(saved)) return SYNC_INTERVALS;
    return [...SYNC_INTERVALS, saved].sort((a, b) => a - b);
}

/** The in-app confirm on screen: reset, delete backup (two steps), deep re-sync. */
type ConfirmKind = 'reset' | 'clean' | 'clean2' | 'deep' | null;

const SETTINGS_TABS: { id: SettingsTab; labelKey: string; Icon: typeof SlidersHorizontal }[] = [
    { id: 'general', labelKey: 'settings.tabGeneral', Icon: SlidersHorizontal },
    { id: 'sync', labelKey: 'settings.tabSync', Icon: RefreshCw },
    { id: 'ai', labelKey: 'settings.tabAi', Icon: Sparkles },
    { id: 'updates', labelKey: 'settings.tabUpdates', Icon: Download },
    // Only while app usage notes can be sent (`usageStatus.available`).
    { id: 'privacy', labelKey: 'settings.tabPrivacy', Icon: Shield },
];

/** A sync-mode radio row (the radio, its title and hint). */
const RADIO_ROW = 'flex cursor-pointer items-center gap-3 rounded-card p-2 transition-colors duration-fast ease-standard hover:bg-sunken';
/** A field label above an Input or Select. */
const FIELD_LABEL = 'text-small font-semibold text-secondary';
/** Text-only danger action (Delete backup, Clear API key). */
const DANGER_GHOST = 'text-status-danger hover:text-status-danger';

/** `GET /api/media/status`, the parts the thumbnail cache row reads. */
interface MediaCacheStatus {
    state: 'idle' | 'running' | 'paused' | 'stopped';
    /** Why the worker is paused (`sync`, `refresh`, `blog_backup`, `foreground`, `shutdown`), else null. */
    paused_reason: string | null;
    /** The thumbnail cache is at the worker's fill line: no new variants are made. */
    thumbs_full: boolean;
    services: Record<string, { done: number; total: number }>;
    cache: { thumbs_bytes: number; posters_bytes: number };
}

/** Re-read the thumbnail worker's status this often while it prepares thumbnails. */
const MEDIA_STATUS_POLL_MS = 5000;
/** How long the "cache cleared" toast stays. */
const MEDIA_TOAST_MS = 2000;

/** A status body with the fields the row reads, else null (a refused or malformed answer). */
function asMediaStatus(data: unknown): MediaCacheStatus | null {
    const d = data as Partial<MediaCacheStatus> | null;
    if (!d || typeof d.state !== 'string' || typeof d.cache?.thumbs_bytes !== 'number'
        || typeof d.cache?.posters_bytes !== 'number') return null;
    return {
        state: d.state, paused_reason: typeof d.paused_reason === 'string' ? d.paused_reason : null,
        thumbs_full: d.thumbs_full === true, services: d.services ?? {}, cache: d.cache,
    };
}

/** Outcome of a per-service batch: `ok`, `error` when every request failed, else `partial` with the failure count. */
function batchOutcome(failed: number, total: number): ['ok'] | ['error'] | ['partial', number] {
    if (failed === 0) return ['ok'];
    return failed >= total ? ['error'] : ['partial', failed];
}

function logBatch(surface: DialogLoadSurface, failed: number, total: number): void {
    const [outcome, count] = batchOutcome(failed, total);
    logDialogLoad(surface, outcome, count);
}

/** The group a per-group row acts on (spec section 4 marker): a dot in the group colour and its name (data). */
const GroupChip: React.FC<{ serviceId: string }> = ({ serviceId }) => (
    <span data-testid="settings-group-chip" lang="ja" className="inline-flex items-center gap-1 rounded-pill bg-accent-subtle px-2 py-0.5 text-caption font-semibold text-accent-strong">
        <span aria-hidden="true" className="h-1.5 w-1.5 rounded-pill bg-accent" />
        {getServiceDisplayName(serviceId)}
    </span>
);

/** Frame size of the dialog, the same with and without settings. */
const SETTINGS_FRAME = 'h-[600px] max-h-[min(90vh,100%)] max-w-3xl';

/** The Settings dialog. Without settings it shows that they are being read, or could not be, in place of the controls. */
export const SettingsModal: React.FC<SettingsModalProps> = ({ appSettings, readFailed = false, onReadAgain, ...rest }) => {
    const { t } = useTranslation();
    if (appSettings) return <LoadedSettings appSettings={appSettings} {...rest} />;
    return (
        <Modal
            isOpen
            scope="brand"
            onClose={rest.onClose}
            title={t('settings.title')}
            closeLabel={t('common.close')}
            logId="settings"
            className={SETTINGS_FRAME}
            bodyClassName="flex flex-col"
        >
            {readFailed
                ? <StatusBlock kind="error" variant="pane" surface="settings" title={t('settings.readFailed')} onRetry={onReadAgain} />
                : <StatusBlock kind="loading" variant="pane" surface="settings" />}
        </Modal>
    );
};

type LoadedSettingsProps = Omit<SettingsModalProps, 'appSettings' | 'readFailed' | 'onReadAgain'> & { appSettings: AppSettings };

const LoadedSettings: React.FC<LoadedSettingsProps> = ({
    appSettings,
    outputDirInput,
    onSelectFolder,
    folderErrorKey = null,
    onSaveSettings,
    onClose,
    activeService,
    onVerifyAndFix,
    onDeepResync,
    onReplayTour,
    initialTab = 'general',
}) => {
    const { t, i18n } = useTranslation();
    const selectedServices = useAppStore(s => s.selectedServices);
    const setTranscriptionEnabled = useAppStore(s => s.setTranscriptionEnabled);
    const setTranslationEnabled = useAppStore(s => s.setTranslationEnabled);
    const setTranslationTargetLanguage = useAppStore(s => s.setTranslationTargetLanguage);
    const [chosenTab, setActiveTab] = useState<SettingsTab>(initialTab);
    const usageStatus = useUsageStore((s) => s.status);
    const usageAvailable = usageStatus?.available === true;
    const activeTab: SettingsTab = chosenTab === 'privacy' && !usageAvailable ? 'general' : chosenTab;
    const [confirm, setConfirm] = useState<ConfirmKind>(null);
    const [blogCacheSize, setBlogCacheSize] = useState<string | null>(null);
    const [blogSizeLoading, setBlogSizeLoading] = useState(false);
    const [isClearing, setIsClearing] = useState(false);
    // The last backup deletion failed, for one group or more (shown on the row).
    const [blogCleanFailed, setBlogCleanFailed] = useState(false);
    const [blogBackupRunning, setBlogBackupRunning] = useState(false);
    const [blogBackupStats, setBlogBackupStats] = useState<{cached: number, total: number} | null>(null);
    const [mediaStatus, setMediaStatus] = useState<MediaCacheStatus | null>(null);
    const [mediaLoading, setMediaLoading] = useState(false);
    const [mediaClearing, setMediaClearing] = useState(false);
    const [mediaReload, setMediaReload] = useState(0);
    const [mediaToast, setMediaToast] = useState<string | null>(null);
    // The last thumbnail-cache request that failed (shown on the row), or null.
    const [mediaError, setMediaError] = useState<'load' | 'clear' | null>(null);
    const mediaToastTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    // Optimistic toggle: local override while the API call is in flight (dropped when the save fails)
    const [blogTogglePending, setBlogTogglePending] = useState<boolean | null>(null);
    const blogBackupEnabled = blogTogglePending ?? appSettings.blogs_full_backup;
    // A loaded settings object without the field means the default: on.
    const incomingCallEnabled = appSettings.incoming_call_enabled ?? true;
    const callPopupEnabled = appSettings.call_popup_enabled ?? true;
    const closeToTray = appSettings.close_to_tray ?? true;
    const autostart = appSettings.autostart ?? false;
    const autostartOffInWindows = appSettings.autostart_problem === 'disabled_by_windows';
    // Windows did not take the saved choice: the switch shows what Windows does, the row that the choice did not stick.
    const autostartNotApplied = appSettings.autostart_problem === 'not_registered' || appSettings.autostart_problem === 'not_removed';
    const notificationsEnabled = appSettings.notifications_enabled ?? true;
    const notificationsHideContent = appSettings.notifications_hide_content ?? false;
    const syncReadToPhone = appSettings.sync_read_to_phone ?? false;
    // The time drives every timed kind: it is idle only when all of them are off.
    const memoriesTimeIdle = MEMORIES_TIMED_KINDS.every(({ key, fallback }) => !(appSettings[key] ?? fallback));
    // A malformed saved time (never written by the backend) shows as the default.
    const savedMemoriesTime = appSettings.memories_notify_time ?? MEMORIES_NOTIFY_TIME_DEFAULT;
    const memoriesTime = isJstSlot(savedMemoriesTime) ? savedMemoriesTime : MEMORIES_NOTIFY_TIME_DEFAULT;
    const memoriesTimeLocal = jstSlotToLocal(memoriesTime);
    // Clear pending state once appSettings catches up
    React.useEffect(() => {
        if (blogTogglePending !== null && appSettings.blogs_full_backup === blogTogglePending) {
            setBlogTogglePending(null);
        }
    }, [appSettings.blogs_full_backup, blogTogglePending]);

    // The row whose last save failed: it shows the failure inline (the App toast says it too).
    const [failedRow, setFailedRow] = useState<SaveRow | null>(null);
    // Mirrors failedRow so a successful save on another row does not schedule a render.
    const failedRowRef = React.useRef<SaveRow | null>(null);
    const save = async (row: SaveRow, updates: Partial<AppSettings>): Promise<boolean> => {
        const ok = await onSaveSettings(updates);
        logDialogLoad('settings_app_save', ok ? 'ok' : 'error');
        const next = ok ? (failedRowRef.current === row ? null : failedRowRef.current) : row;
        if (next !== failedRowRef.current) {
            failedRowRef.current = next;
            setFailedRow(next);
        }
        return ok;
    };
    const rowError = (row: SaveRow): string | undefined => (failedRow === row ? t('settings.saveFailed') : undefined);

    // The output folder comes only from the native picker (security audit 2026-11-13). The row
    // shows the newest problem: the specific reason from the hook (a failed pick or a refused
    // save), else the generic message of a failed save. A new pick drops the old generic one.
    const outputFolderDescId = useId();
    const outputFolderErrorId = useId();
    const outputFolderUnsavedId = useId();
    // A folder picked with Browse that Save has not stored: the row says so, since the field already shows it.
    const outputFolderUnsaved = outputDirInput !== appSettings.output_dir;
    const { message: folderSaved, show: showFolderSaved, hide: hideFolderSaved } = useInlineToast();
    const outputFolderError = folderErrorKey ? t(folderErrorKey) : rowError('outputDir');
    const browseOutputFolder = () => {
        if (failedRowRef.current === 'outputDir') {
            failedRowRef.current = null;
            setFailedRow(null);
        }
        hideFolderSaved();
        onSelectFolder();
    };
    const saveOutputFolder = async () => {
        hideFolderSaved();
        if (await save('outputDir', { output_dir: outputDirInput })) showFolderSaved(t('settings.outputFolderSaved'));
    };

    const formatBytes = (bytes: number): string => {
        if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
        if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(0)} MB`;
        if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
        return `${bytes} B`;
    };

    const loadBlogCacheSize = async () => {
        setBlogSizeLoading(true);
        try {
            let totalBytes = 0;
            let failed = 0;
            for (const service of selectedServices) {
                const res = await fetch(`/api/blogs/cache-size?service=${encodeURIComponent(service)}`);
                if (res.ok) {
                    const data = await res.json();
                    totalBytes += data.size_bytes || 0;
                } else {
                    failed += 1;
                }
            }
            setBlogCacheSize(totalBytes > 0 ? formatBytes(totalBytes) : null);
            logBatch('settings_blog_cache', failed, selectedServices.length);
        } catch {
            setBlogCacheSize(null);
            logDialogLoad('settings_blog_cache', 'error');
        } finally {
            setBlogSizeLoading(false);
        }
    };

    useEffect(() => {
        if (appSettings.blogs_full_backup && selectedServices.length > 0) {
            loadBlogCacheSize();
        }
    }, [appSettings.blogs_full_backup, selectedServices]);

    // Poll blog backup status when backup is enabled
    useEffect(() => {
        if (!appSettings.blogs_full_backup) {
            setBlogBackupRunning(false);
            return;
        }
        let cancelled = false;
        let pollTimer: ReturnType<typeof setTimeout> | undefined;
        // Aborts a stats read still pending when the dialog closes.
        const statsAbort = new AbortController();
        // One `ok` breadcrumb per open, not one per 5 s poll while a backup runs.
        let logged = false;
        // The stats breadcrumb repeats only when its outcome changes between polls.
        let lastStats = '';
        const check = () => {
            fetch('/api/blogs/backup/status')
                .then(res => {
                    if (!res.ok) throw new Error('backup status refused');
                    return res.json();
                })
                .then(data => {
                    if (cancelled) return;
                    if (!logged) {
                        logged = true;
                        logDialogLoad('settings_blog_backup', 'ok');
                    }
                    const running = Object.keys(data.running ?? {}).length > 0;
                    setBlogBackupRunning(running);
                    if (running) pollTimer = setTimeout(check, 5000);
                    // Fetch aggregate cache stats for all services. A read still
                    // pending from the previous 5 s poll is skipped, not repeated:
                    // stats on a large archive can take longer than the interval.
                    if (running || appSettings.blogs_full_backup) {
                        Promise.all(
                            selectedServices.map(s =>
                                pollJson<{ cached_blogs?: number; available_blogs?: number }>(
                                    `blog_stats_${s}`,
                                    `/api/blogs/cache-stats?service=${encodeURIComponent(s)}`,
                                    { timeoutMs: SIDEBAR_POLL_TIMEOUT_MS, signal: statsAbort.signal },
                                )
                            )
                        ).then(polls => {
                            if (cancelled) return;
                            // The pending read from the earlier poll updates the stats when it lands.
                            if (polls.some(p => p.status === 'skipped' || p.status === 'aborted')) return;
                            const results = polls.map(p => (p.status === 'ok' ? p.data : null));
                            const failed = results.filter(r => r === null).length;
                            const outcome = batchOutcome(failed, results.length);
                            if (results.length > 0 && outcome.join() !== lastStats) {
                                lastStats = outcome.join();
                                logBatch('settings_blog_stats', failed, results.length);
                            }
                            let cached = 0, total = 0;
                            for (const r of results) {
                                if (r) { cached += r.cached_blogs || 0; total += r.available_blogs || 0; }
                            }
                            setBlogBackupStats(total > 0 ? { cached, total } : null);
                        });
                    }
                })
                .catch(() => {
                    if (!cancelled) logDialogLoad('settings_blog_backup', 'error');
                });
        };
        check();
        // Stop the poll when the dialog closes: no status request after it is gone.
        return () => { cancelled = true; clearTimeout(pollTimer); statsAbort.abort(); };
    }, [appSettings.blogs_full_backup, selectedServices]);

    // The thumbnail cache row (Sync tab): read the worker's status when the tab opens,
    // and again every few seconds while it prepares thumbnails; stop when the tab or dialog closes.
    const syncTabOpen = activeTab === 'sync';
    useEffect(() => {
        if (!syncTabOpen) return;
        let cancelled = false;
        let pollTimer: ReturnType<typeof setTimeout> | undefined;
        // One `ok` breadcrumb per open, not one per poll.
        let logged = false;
        const load = () => {
            fetch('/api/media/status')
                .then(res => {
                    if (!res.ok) throw new Error('media status refused');
                    return res.json();
                })
                .then(body => {
                    const data = asMediaStatus(body);
                    if (!data) throw new Error('media status malformed');
                    if (cancelled) return;
                    if (!logged) {
                        logged = true;
                        logDialogLoad('settings_media_cache', 'ok');
                    }
                    setMediaStatus(data);
                    setMediaError(e => (e === 'load' ? null : e));
                    if (data.state === 'running' || data.state === 'paused') {
                        pollTimer = setTimeout(load, MEDIA_STATUS_POLL_MS);
                    }
                })
                .catch(() => {
                    if (cancelled) return;
                    setMediaStatus(null);
                    setMediaError('load');
                    logDialogLoad('settings_media_cache', 'error');
                })
                .finally(() => {
                    if (!cancelled) setMediaLoading(false);
                });
        };
        setMediaLoading(true);
        load();
        return () => { cancelled = true; clearTimeout(pollTimer); };
    }, [syncTabOpen, mediaReload]);

    useEffect(() => () => {
        if (mediaToastTimer.current) clearTimeout(mediaToastTimer.current);
    }, []);

    const showMediaToast = (message: string) => {
        if (mediaToastTimer.current) clearTimeout(mediaToastTimer.current);
        setMediaToast(message);
        mediaToastTimer.current = setTimeout(() => setMediaToast(null), MEDIA_TOAST_MS);
    };

    // Thumbnails and posters are regenerated in the background, so no confirm is needed.
    const handleClearMediaCache = async () => {
        setMediaClearing(true);
        try {
            const res = await fetch('/api/media/cache', { method: 'DELETE' });
            if (!res.ok) throw new Error('media cache clear refused');
            logDialogLoad('settings_media_clean', 'ok');
            setMediaError(null);
            showMediaToast(t('settings.mediaCacheCleared'));
            setMediaReload(n => n + 1);
        } catch {
            setMediaError('clear');
            logDialogLoad('settings_media_clean', 'error');
        } finally {
            setMediaClearing(false);
        }
    };
    // The galleries' rule (`pregenProgress`), over every service. A full cache shows its own line instead.
    const mediaPreparing = pregenProgress(mediaStatus, undefined);
    const mediaLoadingShown = useDelayedLoading(mediaLoading && !mediaStatus);

    // Runs after both in-app confirmations (see the ConfirmDialog below).
    const handleCleanBlogCache = async () => {
        setIsClearing(true);
        setBlogCleanFailed(false);
        try {
            let failed = 0;
            for (const service of selectedServices) {
                const res = await fetch(`/api/blogs/cache?service=${encodeURIComponent(service)}`, { method: 'DELETE' });
                if (!res.ok) failed += 1;
            }
            logBatch('settings_blog_clean', failed, selectedServices.length);
            setBlogCleanFailed(failed > 0);
            await loadBlogCacheSize();
        } catch {
            logDialogLoad('settings_blog_clean', 'error');
            setBlogCleanFailed(true);
        } finally {
            setIsClearing(false);
        }
    };

    const handleLanguageChange = (lang: SupportedLanguage) => {
        i18n.changeLanguage(lang);
        persisted.setPref('language', lang);
    };

    // A new value remounts the AI tab, so it shows what the reset stored.
    const [aiTabKey, setAiTabKey] = useState(0);
    const resetError = rowError('reset');
    // The reset has no row: its failure is said beside its button, and announced as the rows do.
    useEffect(() => { if (resetError) announce(resetError); }, [resetError]);

    // Restore behavioural preferences to defaults. Non-destructive: keeps the
    // data folder, the AI provider with its saved API key, and the chosen language.
    // Runs after the in-app confirm. All or nothing: one request saves every default, the
    // cleared target language included, and the switches kept in the app follow only then.
    const handleResetDefaults = async () => {
        await aiSavesSettled();  // an AI change still being saved must not land after the reset
        const ok = await save('reset', {
            auto_sync_enabled: true,
            adaptive_sync_enabled: true,
            sync_interval_minutes: 15,
            blogs_full_backup: false,
            auto_download_updates: false,
            sync_read_to_phone: false,
            incoming_call_enabled: true,
            call_popup_enabled: true,
            close_to_tray: true,
            autostart: false,
            notifications_enabled: true,
            notifications_hide_content: false,
            ...Object.fromEntries(MEMORIES_NOTIFY_KINDS.map(({ key, fallback }) => [key, fallback])),
            memories_notify_time: MEMORIES_NOTIFY_TIME_DEFAULT,
            ui_zoom: UI_ZOOM_DEFAULT,
            translation_target_language: null,
        });
        if (!ok) return;
        const storedAi = getStoredAiConfig();
        if (storedAi) setStoredAiConfig({ ...storedAi, targetLang: null });
        setTranscriptionEnabled(true);
        setTranslationEnabled(false);
        setTranslationTargetLanguage(null);
        setAiTabKey(n => n + 1);
    };

    const syncModeLabelId = useId();
    // The inline reason lines of the held notification controls (DESIGN_SYSTEM.md §9): the held
    // controls are described by the line in place of their own hidden copy, so it is read once.
    const hideContentHeldId = useId();
    const memoriesHeldId = useId();
    const memoriesTimeHeldId = useId();
    const memoriesTimeDescId = useId();
    const memoriesTimeErrorId = useId();
    const notificationsOffHeld = t('settings.notificationsOffHeld');
    // Why the time is held: Notifications is off (the Memories group's line says it), or every
    // timed kind is off (the time row's own line says it); null while it is free.
    const memoriesTimeHeld = !notificationsEnabled ? 'notificationsOff' : memoriesTimeIdle ? 'idle' : null;
    const percentFormat = useMemo(() => new Intl.NumberFormat(i18n.language, { style: 'percent' }), [i18n.language]);
    const groupMarker = useGroupMarker(activeService, 'settings_row');
    const syncMode = !appSettings.auto_sync_enabled ? 'off' : appSettings.adaptive_sync_enabled ? 'smart' : 'fixed';

    return (
        <Modal
            isOpen
            scope="brand"
            onClose={onClose}
            title={t('settings.title')}
            closeLabel={t('common.close')}
            logId="settings"
            className={SETTINGS_FRAME}
            bodyClassName="flex min-h-0 gap-0 px-0 pb-4"
            footer={<>
                {resetError && <p className="text-small text-status-danger">{resetError}</p>}
                <Button variant="ghost" size="sm" onClick={() => setConfirm('reset')}>{t('settings.resetDefaults')}</Button>
            </>}
        >
            <nav aria-label={t('settings.sections')} className="flex w-44 shrink-0 flex-col gap-1 overflow-y-auto p-3">
                {SETTINGS_TABS.filter(({ id }) => id !== 'privacy' || usageAvailable).map(({ id, labelKey, Icon }) => (
                    <button
                        key={id}
                        type="button"
                        aria-current={activeTab === id ? 'true' : undefined}
                        onClick={() => setActiveTab(id)}
                        className={cn(
                            'flex w-full items-center gap-2 rounded-pill px-3 py-2 text-left text-small transition-colors duration-fast ease-standard',
                            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
                            activeTab === id ? 'bg-accent-subtle font-semibold text-accent-strong' : 'text-secondary hover:bg-sunken hover:text-primary',
                        )}
                    >
                        <Icon className="h-4 w-4 shrink-0" />
                        {t(labelKey)}
                    </button>
                ))}
            </nav>
            <div className="flex min-w-0 flex-1 flex-col gap-6 overflow-y-auto scrollbar-stable px-6 pb-6 pt-2">
                {activeTab === 'general' && (<>
                    <SettingRow label={t('settings.language')} description={t('settings.languageDesc')}>
                        <Select
                            aria-label={t('settings.language')}
                            value={i18n.language}
                            onChange={(e) => handleLanguageChange(e.target.value as SupportedLanguage)}
                        >
                            {Object.entries(SUPPORTED_LANGUAGES).map(([code, { nativeName }]) => (
                                <option key={code} value={code}>
                                    {nativeName}
                                </option>
                            ))}
                        </Select>
                    </SettingRow>

                    <SettingRow label={t('settings.uiZoom')} description={t('settings.uiZoomDesc')} error={rowError('uiZoom')}>
                        <Select
                            aria-label={t('settings.uiZoom')}
                            value={String(uiZoomOf(appSettings.ui_zoom))}
                            onChange={(e) => save('uiZoom', { ui_zoom: Number(e.target.value) })}
                            className="w-auto"
                        >
                            {UI_ZOOM_STEPS.map((step) => (
                                <option key={step} value={step}>{percentFormat.format(step / 100)}</option>
                            ))}
                        </Select>
                    </SettingRow>

                    <SettingRow
                        label={t('settings.tour')}
                        description={t('settings.tourDesc')}
                        control={
                            <Button variant="ghost" size="sm" onClick={() => { onClose(); onReplayTour(); }}>
                                {t('settings.tourAction')}
                            </Button>
                        }
                    />

                    <SettingRow
                        label={t('settings.outputFolder')}
                        description={t('settings.outputFolderDesc')}
                        descriptionId={outputFolderDescId}
                        error={outputFolderError}
                        errorId={outputFolderErrorId}
                    >
                        <div className="flex gap-2">
                            <Input
                                aria-label={t('settings.outputFolder')}
                                value={outputDirInput}
                                readOnly
                                aria-invalid={outputFolderError ? true : undefined}
                                aria-describedby={joinIds(outputFolderDescId, outputFolderUnsaved && outputFolderUnsavedId, outputFolderError && outputFolderErrorId)}
                                className="flex-1"
                            />
                            <Button variant="secondary" onClick={browseOutputFolder}>
                                {t('common.browse')}
                            </Button>
                            <Button variant="primary" onClick={() => { void saveOutputFolder(); }}>
                                {t('common.save')}
                            </Button>
                        </div>
                        {outputFolderUnsaved && <p id={outputFolderUnsavedId} className="text-small text-secondary">{t('settings.outputFolderUnsaved')}</p>}
                        <InlineToast message={folderSaved} className="self-start" />
                    </SettingRow>

                    <SettingRow
                        label={t('settings.incomingCall')}
                        error={rowError('incomingCall')}
                        description={t('settings.incomingCallDesc')}
                        control={<Switch checked={incomingCallEnabled} onCheckedChange={(v) => save('incomingCall', { incoming_call_enabled: v })} aria-label={t('settings.incomingCall')} />}
                    />

                    <SettingRow
                        label={t('settings.callPopup')}
                        error={rowError('callPopup')}
                        description={t('settings.callPopupDesc')}
                        control={<Switch checked={callPopupEnabled} onCheckedChange={(v) => save('callPopup', { call_popup_enabled: v })} aria-label={t('settings.callPopup')} />}
                    />

                    <SettingRow
                        label={t('settings.closeToTray')}
                        error={rowError('closeToTray')}
                        description={t('settings.closeToTrayDesc')}
                        control={<Switch checked={closeToTray} onCheckedChange={(v) => save('closeToTray', { close_to_tray: v })} aria-label={t('settings.closeToTray')} />}
                    />

                    <SettingRow
                        label={t('settings.autostart')}
                        error={rowError('autostart') ?? (autostartNotApplied ? t('settings.saveFailed') : undefined)}
                        description={
                            <>
                                <span className="block">{t('settings.autostartDesc')}</span>
                                {autostartOffInWindows && <span className="block">{t('settings.autostartOffInWindows')}</span>}
                            </>
                        }
                        control={<Switch checked={autostart} onCheckedChange={(v) => save('autostart', { autostart: v })} aria-label={t('settings.autostart')} />}
                    />

                    <SettingRow
                        label={t('settings.notifications')}
                        error={rowError('notifications')}
                        description={t('settings.notificationsDesc')}
                        control={<Switch checked={notificationsEnabled} onCheckedChange={(v) => save('notifications', { notifications_enabled: v })} aria-label={t('settings.notifications')} />}
                    />

                    <SettingRow
                        label={t('settings.notificationsHideContent')}
                        error={rowError('notificationsHideContent')}
                        description={t('settings.notificationsHideContentDesc')}
                        control={
                            <Switch
                                checked={notificationsHideContent}
                                onCheckedChange={(v) => save('notificationsHideContent', { notifications_hide_content: v })}
                                disabledReason={notificationsEnabled ? undefined : notificationsOffHeld}
                                reasonId={hideContentHeldId}
                                logTarget="notify_hide_content"
                                aria-label={t('settings.notificationsHideContent')}
                            />
                        }
                    >
                        {!notificationsEnabled && <p id={hideContentHeldId} className="max-w-md text-small text-muted">{notificationsOffHeld}</p>}
                    </SettingRow>

                    <section className="flex flex-col gap-1">
                        <h3 className={FIELD_LABEL}>{t('settings.memoriesNotify.title')}</h3>
                        <p className="max-w-md text-small text-muted">{t('settings.memoriesNotify.desc')}</p>
                        {/* Every control below is held for this one reason while Notifications is off. */}
                        {!notificationsEnabled && <p id={memoriesHeldId} className="max-w-md text-small text-muted">{notificationsOffHeld}</p>}
                    </section>

                    <SettingRow
                        label={t('settings.memoriesNotify.time')}
                        error={rowError('memoriesNotify.time')}
                        errorId={memoriesTimeErrorId}
                        descriptionId={memoriesTimeDescId}
                        description={
                            <>
                                <span className="block">{t('settings.memoriesNotify.timeDesc')}</span>
                                {memoriesTimeLocal && <span className="block">{t('settings.memoriesNotify.timeHint', { local: memoriesTimeLocal })}</span>}
                            </>
                        }
                        control={
                            <Select
                                aria-label={t('settings.memoriesNotify.time')}
                                value={memoriesTime}
                                onChange={(e) => save('memoriesNotify.time', { memories_notify_time: e.target.value })}
                                // Natively disabled, not aria-disabled: a held native select would
                                // still open and seem to take a pick. Its reason is the inline line.
                                disabled={memoriesTimeHeld !== null}
                                aria-describedby={joinIds(
                                    memoriesTimeDescId,
                                    memoriesTimeHeld === 'notificationsOff' && memoriesHeldId,
                                    memoriesTimeHeld === 'idle' && memoriesTimeHeldId,
                                    rowError('memoriesNotify.time') && memoriesTimeErrorId,
                                )}
                                className="w-auto"
                            >
                                {memoriesTimeOptions(memoriesTime).map((hhmm) => (
                                    <option key={hhmm} value={hhmm}>{hhmm}</option>
                                ))}
                            </Select>
                        }
                    >
                        {memoriesTimeHeld === 'idle' && <p id={memoriesTimeHeldId} className="max-w-md text-small text-muted">{t('settings.memoriesNotify.timeIdleHeld')}</p>}
                    </SettingRow>

                    {MEMORIES_NOTIFY_KINDS.map(({ id, key, fallback }) => (
                        <SettingRow
                            key={id}
                            label={t(`settings.memoriesNotify.${id}`)}
                            error={rowError(`memoriesNotify.${id}`)}
                            description={t(`settings.memoriesNotify.${id}Desc`)}
                            control={
                                <Switch
                                    checked={appSettings[key] ?? fallback}
                                    onCheckedChange={(v) => save(`memoriesNotify.${id}`, { [key]: v })}
                                    disabledReason={notificationsEnabled ? undefined : notificationsOffHeld}
                                    reasonId={memoriesHeldId}
                                    logTarget="notify_memories"
                                    aria-label={t(`settings.memoriesNotify.${id}`)}
                                />
                            }
                        />
                    ))}
                </>)}

                {activeTab === 'privacy' && usageStatus && <PrivacyTab status={usageStatus} />}

                {activeTab === 'sync' && (<>
                    <SettingRow
                        label={t('settings.syncMode')}
                        error={rowError('syncMode')}
                        labelId={syncModeLabelId}
                        description={
                            syncMode === 'off'
                                ? t('settings.syncCurrentOff')
                                : syncMode === 'smart'
                                    ? t('settings.syncCurrentSmart')
                                    : t('settings.syncCurrentFixed', { minutes: appSettings.sync_interval_minutes })
                        }
                    >
                        <div role="radiogroup" aria-labelledby={syncModeLabelId} className="flex flex-col gap-1">
                            <label className={RADIO_ROW}>
                                <input
                                    type="radio"
                                    name="syncMode"
                                    checked={syncMode === 'off'}
                                    onChange={() => save('syncMode', { auto_sync_enabled: false, adaptive_sync_enabled: false })}
                                    className="h-4 w-4 accent-accent"
                                />
                                <div>
                                    <span className="text-body text-primary">{t('settings.syncOff')}</span>
                                    <p className="text-small text-muted">{t('settings.syncOffDesc')}</p>
                                </div>
                            </label>

                            <label className={RADIO_ROW}>
                                <input
                                    type="radio"
                                    name="syncMode"
                                    checked={syncMode === 'fixed'}
                                    onChange={() => save('syncMode', { auto_sync_enabled: true, adaptive_sync_enabled: false })}
                                    className="h-4 w-4 accent-accent"
                                />
                                <div>
                                    <span className="text-body text-primary">{t('settings.syncFixed')}</span>
                                    <p className="text-small text-muted">{t('settings.syncFixedDesc')}</p>
                                </div>
                            </label>
                            {syncMode === 'fixed' && (
                                <div className="ml-8 flex items-center gap-2">
                                    <span className="text-small text-secondary">{t('settings.syncEvery')}</span>
                                    <Select
                                        aria-label={t('settings.syncEvery')}
                                        value={appSettings.sync_interval_minutes}
                                        onChange={(e) => save('syncMode', { sync_interval_minutes: parseInt(e.target.value) })}
                                        className="w-auto"
                                    >
                                        {syncIntervalOptions(appSettings.sync_interval_minutes).map((minutes) => (
                                            <option key={minutes} value={minutes}>
                                                {minutes % 60 === 0 ? t('time.hour', { count: minutes / 60 }) : t('time.minute', { count: minutes })}
                                            </option>
                                        ))}
                                    </Select>
                                </div>
                            )}

                            <label className={RADIO_ROW}>
                                <input
                                    type="radio"
                                    name="syncMode"
                                    checked={syncMode === 'smart'}
                                    onChange={() => save('syncMode', { auto_sync_enabled: true, adaptive_sync_enabled: true })}
                                    className="h-4 w-4 accent-accent"
                                />
                                <div>
                                    <span className="text-body text-primary">{t('settings.syncSmart')}</span>
                                    <p className="text-small text-muted">{t('settings.smartTimingDesc')}</p>
                                </div>
                            </label>
                        </div>
                    </SettingRow>

                    <SettingRow
                        label={<>
                            {t('settings.blogFullBackup')}
                            {blogBackupRunning && (
                                <span className="flex items-center gap-1 text-caption font-normal text-secondary">
                                    <Spinner size="sm" tone="muted" decorative />
                                    {blogBackupStats
                                        ? t('settings.blogBackupProgress', { cached: blogBackupStats.cached, total: blogBackupStats.total })
                                        : t('settings.blogBackupWorking')}
                                </span>
                            )}
                        </>}
                        error={rowError('blogFullBackup') ?? (blogBackupEnabled && blogCleanFailed ? t('settings.cleanBlogFailed') : undefined)}
                        description={blogBackupEnabled ? t('settings.blogFullBackupOnDesc') : t('settings.blogFullBackupOffDesc')}
                        control={
                            <Switch
                                checked={!!blogBackupEnabled}
                                onCheckedChange={async (v) => {
                                    setBlogTogglePending(v);
                                    // Refused: show the saved position again, unless a newer toggle is pending.
                                    if (!await save('blogFullBackup', { blogs_full_backup: v })) {
                                        setBlogTogglePending(p => (p === v ? null : p));
                                    }
                                }}
                                aria-label={t('settings.blogFullBackup')}
                            />
                        }
                    >
                        {blogBackupEnabled && (
                            <div className="flex items-center justify-between gap-4">
                                <div className="flex items-center gap-1 text-small text-muted">
                                    {blogSizeLoading
                                        ? <><Spinner size="sm" tone="muted" decorative />{t('settings.blogBackupCalculating')}</>
                                        : blogCacheSize ? t('settings.blogCacheSize', { size: blogCacheSize }) : ''}
                                </div>
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    className={DANGER_GHOST}
                                    onClick={() => setConfirm('clean')}
                                    loading={isClearing}
                                    logTarget="settings_clean_blog_cache"
                                >
                                    {t('settings.cleanBlogCache')}
                                </Button>
                            </div>
                        )}
                    </SettingRow>

                    <SettingRow
                        label={<>
                            {t('settings.mediaCache')}
                            {mediaPreparing && (
                                // Paused: says so, with no spinner, so a line that is not moving never looks stuck.
                                <span className="flex items-center gap-1 text-caption font-normal text-secondary">
                                    {!mediaPreparing.paused && <Spinner size="sm" tone="muted" decorative />}
                                    {t(pregenLabelKey(mediaPreparing), { done: mediaPreparing.done, total: mediaPreparing.total })}
                                </span>
                            )}
                            {mediaStatus?.thumbs_full && (
                                <span data-testid="media-cache-full" className="text-caption font-normal text-secondary">
                                    {t('settings.mediaCacheFull')}
                                </span>
                            )}
                        </>}
                        error={mediaError === 'load'
                            ? t('settings.mediaCacheLoadFailed')
                            : mediaError === 'clear' ? t('settings.mediaCacheClearFailed') : undefined}
                        description={mediaLoadingShown
                            ? <span data-testid="media-cache-loading">
                                <Spinner size="sm" tone="muted" label={t('common.loading')} labelVisibility="always" />
                            </span>
                            : mediaStatus
                                ? t('settings.mediaCacheSize', { size: formatBytes(mediaStatus.cache.thumbs_bytes + mediaStatus.cache.posters_bytes) })
                                : undefined}
                        control={
                            <Button
                                variant="ghost"
                                size="sm"
                                className={DANGER_GHOST}
                                onClick={handleClearMediaCache}
                                disabled={mediaClearing}
                            >
                                {t('settings.mediaCacheClear')}
                            </Button>
                        }
                    >
                        {mediaToast && (
                            <div role="status" className="self-start rounded-pill bg-toast px-3 py-1 text-caption text-viewer animate-reveal motion-reduce:animate-none">
                                {mediaToast}
                            </div>
                        )}
                    </SettingRow>

                    <div data-testid="settings-group-rows" style={groupMarker} className="flex flex-col gap-6">
                        <SettingRow
                            label={<>{t('settings.verifyFixMedia')}<GroupChip serviceId={activeService} /></>}
                            description={t('settings.verifyFixMediaDesc')}
                            control={
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => {
                                        // Close settings so the verify progress/result
                                        // (shown in the sync modal) is in focus.
                                        onVerifyAndFix(activeService);
                                        onClose();
                                    }}
                                >
                                    {t('settings.verifyFixButton')}
                                </Button>
                            }
                        />

                        {/* Deep re-verify: full re-sync (re-paginates every member from
                            scratch, skipping already-downloaded assets). Catches gaps the
                            media-only check can't (e.g. entirely-missing messages). */}
                        <SettingRow
                            label={<>{t('settings.deepResync')}<GroupChip serviceId={activeService} /></>}
                            description={t('settings.deepResyncDesc')}
                            control={
                                <Button variant="ghost" size="sm" className="text-semantic-warning hover:bg-semantic-warning-subtle" onClick={() => setConfirm('deep')}>
                                    {t('settings.deepResyncButton')}
                                </Button>
                            }
                        />
                    </div>

                    <SettingRow
                        label={t('settings.syncReadToPhone')}
                        error={rowError('syncReadToPhone')}
                        description={t('settings.syncReadToPhoneDesc')}
                        control={<Switch checked={syncReadToPhone} onCheckedChange={(v) => save('syncReadToPhone', { sync_read_to_phone: v })} aria-label={t('settings.syncReadToPhone')} />}
                    />
                </>)}

                {activeTab === 'ai' && <AiTab key={aiTabKey} />}

                {activeTab === 'updates' && (
                    <UpdatesSection
                        autoDownload={appSettings.auto_download_updates ?? false}
                        onToggleAutoDownload={(val) => save('autoDownload', { auto_download_updates: val })}
                        saveError={rowError('autoDownload')}
                    />
                )}
            </div>
            <ConfirmDialog
                // The second delete step is a fresh dialog: focus starts on Cancel again.
                key={confirm === 'clean2' ? 'clean2' : 'confirm'}
                open={confirm !== null}
                title={confirm === 'reset' ? t('settings.resetDefaults') : confirm === 'deep' ? t('settings.deepResync') : t('settings.cleanBlogCache')}
                message={
                    confirm === 'reset' ? t('settings.resetConfirm')
                    : confirm === 'deep' ? t('settings.deepResyncConfirm')
                    : confirm === 'clean2' ? t('settings.cleanBlogCacheConfirm2')
                    : t('settings.cleanBlogCacheConfirm')
                }
                confirmLabel={confirm === 'deep' ? t('settings.deepResyncButton') : t('common.confirm')}
                variant={confirm === 'clean' || confirm === 'clean2' ? 'danger' : 'warning'}
                onCancel={() => setConfirm(null)}
                onConfirm={() => {
                    const kind = confirm;
                    if (kind === 'clean') { setConfirm('clean2'); return; } // second confirmation, as before
                    setConfirm(null);
                    if (kind === 'clean2') void handleCleanBlogCache();
                    if (kind === 'reset') void handleResetDefaults();
                    if (kind === 'deep') { onDeepResync(activeService); onClose(); }
                }}
            />
        </Modal>
    );
};


function UpdatesSection({ autoDownload, onToggleAutoDownload, saveError }: {
    autoDownload: boolean;
    onToggleAutoDownload: (val: boolean) => void;
    /** Inline failure of the last auto-download save. */
    saveError?: string;
}) {
    const { t } = useTranslation();
    const [checking, setChecking] = useState(false);
    const [result, setResult] = useState<string | null>(null);

    const checkVersion = useUpgradeStore((st) => st.checkVersion);

    const handleCheckNow = async () => {
        setChecking(true);
        setResult(null);
        // A manual check is always live (force) and goes through the shared upgrade
        // store, so the rail icon and the actions below update too.
        const data = await checkVersion(true);
        if (data) {
            logDialogLoad('settings_update_check', 'ok');
        } else {
            logDialogLoad('settings_update_check', 'error');
        }
        // When an update exists there is no line: UpdateActions below says so with its button.
        const key = updateCheckKey(data);
        setResult(key === null ? null : t(key));
        setChecking(false);
    };

    return (
        <SettingRow
            label={t('settings.autoDownloadUpdates')}
            description={t('settings.autoDownloadUpdatesDesc')}
            control={<Switch checked={autoDownload} onCheckedChange={onToggleAutoDownload} aria-label={t('settings.autoDownloadUpdates')} />}
            error={saveError}
        >
            <div className="mt-2 flex items-center gap-3">
                <Button variant="secondary" size="sm" onClick={handleCheckNow} loading={checking} logTarget="settings_check_updates">
                    <RefreshCw aria-hidden="true" className="h-4 w-4" />
                    {t('settings.checkForUpdates')}
                </Button>
                {/* Mounted empty so the result is announced when it arrives. */}
                <span role="status" className="text-small text-secondary">{result}</span>
            </div>
            <UpdateActions />
        </SettingRow>
    );
}

/** A change to the stored AI config: only the changed fields (`POST /api/translation/configure` leaves the others alone). */
interface AiConfigChange {
    provider?: string | null;
    model?: string | null;
    api_key?: string;
    target_language?: string | null;
}

interface AiProvider {
    label: string;
    /** Who receives the content, as the descriptions name it. */
    company: string;
    /** Shown as on trial: nobody has used it with a real key yet. */
    trial?: boolean;
    keyExample: string;
    /** What the provider does with the content, and its limits. */
    notes: readonly string[];
    /** The provider's own pages: the figures on them change without notice, so the app does not repeat them. */
    links: readonly { href: string; label: string }[];
}

/** The providers offered. The backend also has OpenAI, which has no free plan and is not offered. */
const AI_PROVIDERS: Record<string, AiProvider> = {
    gemini: {
        label: 'Google Gemini',
        company: 'Google',
        keyExample: 'AIza...',
        notes: ['translation.dataPolicy.geminiFree', 'translation.dataPolicy.geminiPaid'],
        links: [
            { href: 'https://aistudio.google.com/apikey', label: 'translation.settings.linkGetKey' },
            { href: 'https://aistudio.google.com/rate-limit', label: 'translation.settings.linkLimits' },
            { href: 'https://ai.google.dev/gemini-api/docs/pricing', label: 'translation.settings.linkPricing' },
        ],
    },
    groq: {
        label: 'Groq',
        company: 'Groq',
        trial: true,
        keyExample: 'gsk_...',
        notes: ['translation.dataPolicy.groqTrial', 'translation.dataPolicy.groqData', 'translation.dataPolicy.groqLimits'],
        links: [
            { href: 'https://console.groq.com/keys', label: 'translation.settings.linkGetKey' },
            { href: 'https://console.groq.com/docs/rate-limits', label: 'translation.settings.linkLimits' },
            { href: 'https://groq.com/pricing', label: 'translation.settings.linkPricing' },
        ],
    },
};

function AiTab() {
    const { t, i18n } = useTranslation();
    const transcriptionEnabled = useAppStore(s => s.transcriptionEnabled);
    const setTranscriptionEnabled = useAppStore(s => s.setTranscriptionEnabled);
    const translationEnabled = useAppStore(s => s.translationEnabled);
    const setTranslationEnabled = useAppStore(s => s.setTranslationEnabled);
    const setTranslationTargetLanguage = useAppStore(s => s.setTranslationTargetLanguage);
    const [testing, setTesting] = useState(false);
    const [testResult, setTestResult] = useState<string | null>(null);
    /** Counts tests and provider changes: an answer for an earlier provider is not shown. */
    const testRun = useRef(0);
    const [confirmClear, setConfirmClear] = useState(false);
    const fieldId = useId();

    // What this tab shows, from /api/translation/config (not from appSettings). Seeded from the
    // session cache so a reopen renders at once, then read again. Without a cache the target
    // language shows the store's value until the read ends.
    const [config, setConfig] = useState<StoredAiConfig>(() => getStoredAiConfig() ?? {
        provider: null, model: null, hasApiKey: false, apiKeyMasked: null,
        targetLang: useAppStore.getState().translationTargetLanguage ?? null,
    });
    const { provider, model, hasApiKey, apiKeyMasked, targetLang } = config;
    const [apiKeyInput, setApiKeyInput] = useState('');  // Raw input (empty = unchanged)
    // The stored values are shown only while they are known: the controls are held while they are
    // read, and give way to a line that says so when they could not be read.
    const [configState, setConfigState] = useState<'loading' | 'ready' | 'failed'>(() => (getStoredAiConfig() ? 'ready' : 'loading'));
    const configUnread = configState !== 'ready';
    const [configReads, setConfigReads] = useState(0);
    // The provider was just changed: whether a key is stored for it is known only once the change is saved and read back.
    const [keyUnknown, setKeyUnknown] = useState(false);
    /** The loading line appears after the 200 ms reveal and stays at least `minVisible`. */
    const configLoadingShown = useDelayedLoading(configState === 'loading');
    // Changes are saved one after another; only the newest one decides what the tab shows.
    const newestSave = useRef(0);

    useEffect(() => {
        let cancelled = false;
        const newestAtStart = newestSave.current;
        // A save may still be running from before the tab was closed and opened again.
        aiSavesSettled()
            .then(readAiConfig)
            .then(read => {
                // A closed tab, or a change saved meanwhile (it reads the config back itself).
                if (cancelled || newestSave.current !== newestAtStart) return;
                logDialogLoad('settings_ai_config', 'ok');
                setStoredAiConfig(read);
                setConfig(read);
                setKeyUnknown(false);
                setConfigState('ready');
                setTranslationTargetLanguage(read.targetLang);
            })
            .catch(() => {
                if (cancelled) return;
                logDialogLoad('settings_ai_config', 'error');
                // Values read earlier in this session stay on screen.
                setConfigState(state => (state === 'ready' ? state : 'failed'));
            });
        return () => { cancelled = true; };
    }, [setTranslationTargetLanguage, configReads]);

    const readConfigAgain = () => {
        setConfigState('loading');
        setConfigReads(n => n + 1);
    };

    // A typed key is for the provider it was typed for: it goes when the user changes the provider,
    // and when a change that could not be saved is taken back.
    useEffect(() => { setApiKeyInput(''); }, [provider]);

    const chosen = provider ? AI_PROVIDERS[provider] : undefined;
    const company = chosen?.company ?? t('translation.settings.chosenProvider');

    const [modelOptions, setModelOptions] = useState<AiModels>({});

    // The last known list shows at once; then an old one is read again from the provider.
    const refreshModels = useCallback(async (isCancelled: () => boolean = () => false) => {
        try {
            const models = await readAiModels(true);
            if (isCancelled()) return;
            setModelOptions(models);
            // The saved model is gone from the list: the backend has a replacement for it.
            const saved = getStoredAiConfig();
            if (saved?.provider && saved.model && models[saved.provider]?.every(m => m.id !== saved.model)) {
                setConfigReads(n => n + 1);
            }
        } catch {
            // The last known list stays on screen; the backend logs why the read failed.
        }
    }, []);

    useEffect(() => {
        let cancelled = false;
        readAiModels()
            .then(models => {
                logDialogLoad('settings_ai_models', 'ok');
                if (!cancelled) setModelOptions(models);
            })
            .catch(() => logDialogLoad('settings_ai_models', 'error'))
            .then(() => { if (!cancelled) void refreshModels(() => cancelled); });
        return () => { cancelled = true; };
    }, [refreshModels]);

    // Source content is Japanese, so Japanese is not offered as a target.
    const TARGET_LANGUAGES = [
        { value: 'en', label: 'English' },
        { value: 'zh-TW', label: '繁體中文' },
        { value: 'zh-CN', label: '简体中文' },
        { value: 'yue', label: '廣東話' },
    ];

    const handleTestConnection = async () => {
        if (!provider || !model || (!apiKeyInput && !hasApiKey)) return;
        const run = ++testRun.current;
        const isCurrent = () => testRun.current === run;
        setTesting(true);
        setTestResult(null);
        try {
            const res = await fetch('/api/translation/test-connection', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ provider, model, api_key: apiKeyInput || undefined }),
            });
            const data = await res.json();
            if (!isCurrent()) return;
            if (data.ok) {
                logDialogLoad('settings_ai_test', 'ok');
                setTestResult(t('translation.settings.testSuccess'));
            } else {
                // Map the backend's reason code to a localized message instead of
                // showing its English `detail`; the breadcrumb carries only the code.
                const byCode: Record<string, { key: string; reason: DialogLoadReason }> = {
                    auth: { key: 'translation.settings.testErrorAuth', reason: 'auth' },
                    unreachable: { key: 'translation.settings.testErrorUnreachable', reason: 'unreachable' },
                    no_key: { key: 'translation.settings.testErrorNoKey', reason: 'no_key' },
                };
                const known = typeof data.code === 'string' && Object.prototype.hasOwnProperty.call(byCode, data.code) ? byCode[data.code] : null;
                const { key, reason } = known ?? { key: 'translation.settings.testFailed', reason: 'failed' as const };
                logDialogLoad('settings_ai_test', 'error', undefined, reason);
                setTestResult(t(key));
            }
        } catch {
            if (!isCurrent()) return;
            logDialogLoad('settings_ai_test', 'error', undefined, 'unreachable');
            setTestResult(t('translation.settings.testErrorUnreachable'));
        } finally {
            if (isCurrent()) setTesting(false);
        }
    };

    const handleClearCache = async () => {
        try {
            await clearTranslationCache();
        } catch {
            logDialogLoad('settings_ai_cache_clear', 'error');
            setTestResult(t('translation.settings.cacheClearFailed'));
            return;
        }
        logDialogLoad('settings_ai_cache_clear', 'ok');
        setTestResult(t('translation.settings.cacheClearedMsg'));
    };

    // Runs after the in-app confirm (the ConfirmDialog at the end of this tab).
    const handleClearApiKey = async () => {
        await aiSavesSettled();  // a key still being saved is saved first, then removed
        try {
            const res = await fetch('/api/translation/clear-api-key', { method: 'POST' });
            if (!res.ok) throw new Error('clear refused');
        } catch {
            // The key is still stored: keep showing it as saved and say the clear failed.
            logDialogLoad('settings_ai_key_clear', 'error');
            setTestResult(t('translation.settings.clearApiKeyFailed'));
            return;
        }
        logDialogLoad('settings_ai_key_clear', 'ok');
        setApiKeyInput('');
        setConfig(shown => ({ ...shown, hasApiKey: false, apiKeyMasked: null }));
        setTestResult(null);
        const stored = getStoredAiConfig();
        if (stored) setStoredAiConfig({ ...stored, hasApiKey: false, apiKeyMasked: null });
    };

    /** Show the stored config, and use its target language for new translations. */
    const showStored = (stored: StoredAiConfig) => {
        setConfig(stored);
        setKeyUnknown(false);
        setConfigState('ready');
        setTranslationTargetLanguage(stored.targetLang);
    };

    // Shows the change at once, saves it, then reads back what the backend has stored and shows
    // that: after a refused save too, since a save whose answer was lost may have been stored.
    const saveConfig = (change: AiConfigChange) => {
        const save = ++newestSave.current;
        const isNewest = () => newestSave.current === save;
        // The last read is out of date from here on: a tab opened meanwhile reads for itself.
        setStoredAiConfig(null);
        setConfig(shown => ({
            ...shown,
            ...(change.provider !== undefined ? { provider: change.provider } : {}),
            ...(change.model !== undefined ? { model: change.model } : {}),
            ...(change.target_language !== undefined ? { targetLang: change.target_language } : {}),
        }));
        if (change.provider !== undefined) setKeyUnknown(true);
        if (change.target_language !== undefined) setTranslationTargetLanguage(change.target_language);

        const failedMsg = t('translation.settings.saveFailed');
        // The failure of an earlier change goes when the user changes something again; a change
        // queued behind it does not remove it.
        setTestResult(prev => (prev === failedMsg ? null : prev));
        queueAiSave(async () => {
            try {
                const res = await fetch('/api/translation/configure', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(change),
                    signal: aiRequestLimit(),
                });
                if (!res.ok) throw new Error('configure refused');
                logDialogLoad('settings_ai_save', 'ok');
                if (change.api_key || change.provider) void refreshModels();
            } catch {
                logDialogLoad('settings_ai_save', 'error');
                setTestResult(failedMsg);
            }
            try {
                const read = await readAiConfig();
                setStoredAiConfig(read);
                if (isNewest()) showStored(read);
            } catch {
                logDialogLoad('settings_ai_config', 'error');
                setStoredAiConfig(null);
                if (isNewest()) setConfigState('failed');
            }
        });
    };

    // The backend stores a key for the provider it has saved. While a provider change is not confirmed
    // yet, it can still fail, so the key names its provider itself.
    const saveKey = () => saveConfig({
        ...(keyUnknown && provider ? { provider, ...(model ? { model } : {}) } : {}),
        api_key: apiKeyInput,
    });

    const handleProviderChange = (value: string | null) => {
        const newModels = modelOptions[value ?? ''] ?? [];
        const newModel = newModels[0]?.id ?? null;
        // A test answer belongs to the provider it was made for.
        testRun.current++;
        setTesting(false);
        setTestResult(null);
        saveConfig({ provider: value, model: newModel });
    };

    const showProvider = transcriptionEnabled || translationEnabled;
    const configFailed = configState === 'failed';
    // With no target chosen, translations are made in this language; a Japanese interface has none.
    const defaultTarget = defaultTranslationTarget(i18n.language);
    const defaultTargetLabel = TARGET_LANGUAGES.find(l => l.value === defaultTarget)?.label;
    // Nothing chosen and no language in force: the Translate button is not shown, and the row says
    // so. Only once the stored choice is known.
    const noTarget = !configUnread && !targetLang && !defaultTarget;
    const noTargetId = `${fieldId}-target-none`;
    const keyStatus = configUnread || keyUnknown ? 'none' : apiKeyStatus({ provider, hasApiKey, hasInput: !!apiKeyInput });

    return (
        <>
            <SettingRow
                label={t('settings.transcriptionDevice')}
                description={t('settings.transcriptionDeviceDesc', { company })}
                control={<Switch checked={transcriptionEnabled} onCheckedChange={setTranscriptionEnabled} aria-label={t('settings.transcriptionDevice')} />}
            />

            <SettingRow
                label={t('translation.settings.title')}
                description={t('translation.settings.titleDesc', { company })}
                control={<Switch checked={translationEnabled} onCheckedChange={setTranslationEnabled} aria-label={t('translation.settings.title')} />}
            >
                {translationEnabled && (
                    <div className="flex flex-col gap-3">
                        {!configFailed && (
                            <div className="flex flex-col gap-1">
                                <label htmlFor={`${fieldId}-target`} className={FIELD_LABEL}>{t('translation.settings.targetLanguage')}</label>
                                <Select
                                    id={`${fieldId}-target`}
                                    value={targetLang ?? ''}
                                    onChange={(e) => saveConfig({ target_language: e.target.value || null })}
                                    disabled={configUnread}
                                    aria-describedby={noTarget ? noTargetId : undefined}
                                    className="w-auto"
                                >
                                    {/* None chosen: the language in force stands beside the dash, the dash alone when there is none. */}
                                    <option value="">{defaultTargetLabel ? `— (${defaultTargetLabel})` : '—'}</option>
                                    {TARGET_LANGUAGES.map(l => (
                                        <option key={l.value} value={l.value}>{l.label}</option>
                                    ))}
                                </Select>
                                {noTarget && <p id={noTargetId} className="max-w-md text-small text-muted">{t('translation.settings.targetNotChosen')}</p>}
                            </div>
                        )}
                        <Button variant="secondary" size="sm" className="self-start" onClick={handleClearCache}>
                            {t('translation.settings.clearCache')}
                        </Button>
                    </div>
                )}
            </SettingRow>

            {/* Shared AI provider — used by both Transcription and Translation */}
            {showProvider && (
                <SettingRow label={t('settings.aiProvider')}>
                    <div className="flex flex-col gap-3">
                        {configLoadingShown && (
                            <Spinner size="sm" tone="muted" label={t('common.loading')} labelVisibility="always" />
                        )}
                        {configFailed && (
                            <div className="flex flex-wrap items-center gap-2">
                                <p role="status" className="text-small text-secondary">{t('translation.settings.readFailed')}</p>
                                <Button variant="ghost" size="sm" onClick={readConfigAgain}>{t('loading.retry')}</Button>
                            </div>
                        )}
                        {!configFailed && <div className="flex flex-col gap-1">
                            <label htmlFor={`${fieldId}-provider`} className={FIELD_LABEL}>{t('translation.settings.provider')}</label>
                            <Select
                                id={`${fieldId}-provider`}
                                value={provider ?? ''}
                                onChange={(e) => handleProviderChange(e.target.value || null)}
                                disabled={configUnread}
                            >
                                <option value="">—</option>
                                {Object.entries(AI_PROVIDERS).map(([id, p]) => (
                                    <option key={id} value={id}>{p.trial ? t('translation.settings.providerTrial', { name: p.label }) : p.label}</option>
                                ))}
                            </Select>
                            {chosen && (
                                <div className="mt-2 flex flex-col gap-1 text-caption text-muted">
                                    {chosen.notes.map(note => <p key={note}>{t(note)}</p>)}
                                    <p className="flex flex-wrap gap-x-4 gap-y-1">
                                        {chosen.links.map(link => (
                                            <a key={link.href} href={link.href} target="_blank" rel="noopener noreferrer" className="rounded-md text-accent-strong underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
                                                {t(link.label)}
                                            </a>
                                        ))}
                                    </p>
                                </div>
                            )}
                        </div>}

                        {!configFailed && provider && modelOptions[provider] && (
                            <div className="flex flex-col gap-1">
                                <label htmlFor={`${fieldId}-model`} className={FIELD_LABEL}>{t('translation.settings.model')}</label>
                                <Select
                                    id={`${fieldId}-model`}
                                    value={model ?? ''}
                                    onChange={(e) => saveConfig({ model: e.target.value || null })}
                                    disabled={configUnread}
                                >
                                    {modelOptions[provider].map(m => (
                                        <option key={m.id} value={m.id}>
                                            {m.id === AUTO_MODEL ? t('translation.settings.modelAuto', { model: m.label }) : m.label}
                                        </option>
                                    ))}
                                </Select>
                            </div>
                        )}

                        {!configFailed && provider && (
                            <div className="flex flex-col gap-1">
                                <label htmlFor={`${fieldId}-key`} className={FIELD_LABEL}>{t('translation.settings.apiKey')}</label>
                                <div className="flex items-center gap-2">
                                    <Input
                                        id={`${fieldId}-key`}
                                        type="password"
                                        value={apiKeyInput}
                                        onChange={(e) => setApiKeyInput(e.target.value)}
                                        onBlur={() => { if (apiKeyInput) saveKey(); }}
                                        disabled={configUnread}
                                        className="flex-1"
                                        placeholder={hasApiKey && apiKeyMasked && !keyUnknown ? apiKeyMasked : chosen?.keyExample}
                                    />
                                    <Button
                                        variant="secondary"
                                        size="sm"
                                        onClick={handleTestConnection}
                                        loading={testing}
                                        disabledReason={!apiKeyInput && !hasApiKey ? t('translation.settings.testErrorNoKey') : undefined}
                                        logTarget="translation_test"
                                    >
                                        {t('translation.settings.testConnection')}
                                    </Button>
                                </div>
                                {keyStatus === 'saved' && (
                                    <div className="mt-1 flex items-center justify-between gap-4">
                                        <p className="text-caption text-status-success">{t('translation.settings.savedSecurely')}</p>
                                        <Button variant="ghost" size="sm" className={DANGER_GHOST} onClick={() => setConfirmClear(true)}>
                                            {t('translation.settings.clearApiKey')}
                                        </Button>
                                    </div>
                                )}
                                {keyStatus === 'missing' && (
                                    <p className="mt-1 text-caption text-status-warning">{t('translation.settings.keyMissing')}</p>
                                )}
                            </div>
                        )}
                        {/* Test, cache and save results; mounted empty so each one is announced. */}
                        <p role="status" className="text-small text-secondary">{testResult}</p>
                    </div>
                </SettingRow>
            )}

            <ConfirmDialog
                open={confirmClear}
                title={t('translation.settings.clearApiKey')}
                message={t('translation.settings.clearApiKeyConfirm')}
                confirmLabel={t('common.confirm')}
                variant="danger"
                onCancel={() => setConfirmClear(false)}
                onConfirm={() => {
                    setConfirmClear(false);
                    void handleClearApiKey();
                }}
            />
        </>
    );
}
