import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, ArrowUpCircle, X, AlertCircle } from 'lucide-react';
import { cn } from '../../utils/classnames';
import { useTranslation } from '../../i18n';
import { Button, IconButton, LiveRegion, Spinner } from '../../design/primitives';
import { brandScopeStyle } from '../../design/brandScope';
import { useAnyDialogOpen } from '../../design/dialog/useAnyDialogOpen';
import { Z_INDEX } from '../../constants/zIndex';
import { ConfirmDialog } from '../../shell/components/ConfirmDialog';
import { useUpgradeStore, upgradeStage, upgradeErrorKey, openReleasePage } from '../upgrade/upgradeStore';
import { useAppSettings } from '../../shell/hooks/useSettings';

// SVG progress ring constants (hoisted to avoid recomputation on every render)
const RING_RADIUS = 18;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

/**
 * Says once, after a start, that the last update did not finish: a quiet card at the bottom right
 * that stays until the user closes it or picks one of its actions. It is on screen only while no
 * dialog is open, and tells the backend once the user could see it, so it does not come back. A window
 * started hidden in the tray ("Start with Windows") reports `visibilityState` `hidden` until it is opened.
 */
function UnfinishedUpdateNotice() {
    const { t } = useTranslation();
    const textId = useId();
    const notice = useUpgradeStore((st) => st.notice);
    const releaseUrl = useUpgradeStore((st) => st.versionInfo?.release_url);
    const { noticeSeen, closeNotice, startDownload } = useUpgradeStore.getState();
    const dialogOpen = useAnyDialogOpen();
    const shown = notice !== null && !dialogOpen;
    useEffect(() => {
        if (!shown) return;
        const reportOnceVisible = () => {
            if (document.visibilityState !== 'visible') return;
            document.removeEventListener('visibilitychange', reportOnceVisible);
            void noticeSeen();
        };
        document.addEventListener('visibilitychange', reportOnceVisible);
        reportOnceVisible();
        return () => document.removeEventListener('visibilitychange', reportOnceVisible);
    }, [shown, noticeSeen]);
    if (!notice || dialogOpen) return null;

    const text = t('update.unfinished', { version: notice.version });
    return createPortal(
        <div
            role="group"
            aria-labelledby={textId}
            data-testid="update-notice"
            data-scope="brand"
            style={{ ...brandScopeStyle(), zIndex: Z_INDEX.TOAST }}
            className="fixed bottom-4 right-4 flex max-w-sm items-start gap-3 rounded-card bg-card p-4 shadow-card animate-reveal motion-reduce:animate-none"
        >
            <LiveRegion message={text} />
            <div className="min-w-0 flex-1">
                <p id={textId} className="text-small text-primary">{text}</p>
                <div className="mt-3 flex flex-wrap gap-2">
                    <Button size="sm" onClick={() => { closeNotice(); void startDownload(); }}>{t('update.retry')}</Button>
                    {releaseUrl && (
                        <Button variant="ghost" size="sm" onClick={() => { closeNotice(); openReleasePage(releaseUrl); }}>
                            {t('update.openReleasePage')}
                        </Button>
                    )}
                </div>
            </div>
            <IconButton size="sm" variant="ghost" aria-label={t('common.close')} icon={<X />} onClick={closeNotice} />
        </div>,
        document.body,
    );
}

/**
 * Upgrade icon for the service rail (Zone A).
 *
 * - available: Download arrow + blue dot — click to start download
 * - ready: Restart arrow + green dot — click to install, after a dialog says that SakaDesk closes
 * - error: click for a dialog with the reason and Try again
 *
 * State lives in the shared upgrade store (also used by Settings → Updates).
 * When auto_download_updates is ON, Stage 1 is skipped (download starts silently). The
 * setting is read live from the app settings, so a change in Settings applies at once.
 * While downloading, clicking the ring does nothing; the small × cancels, and a
 * cancelled download is not restarted automatically until the next app start.
 * The × shows on hover and on keyboard focus of the icon or of itself, and is always in the tab order.
 */
function RailUpgradeIcon() {
    const { t } = useTranslation();
    const versionInfo = useUpgradeStore((st) => st.versionInfo);
    const upgradeStatus = useUpgradeStore((st) => st.status);
    const dismissed = useUpgradeStore((st) => st.dismissed);
    const autoDownloadTriggered = useUpgradeStore((st) => st.autoDownloadTriggered);
    const { checkVersion, resumeStatus, startDownload, install, cancel, retry, dismissError, skipVersion, markAutoDownloadTriggered } =
        useUpgradeStore.getState();
    const autoDownload = useAppSettings()?.auto_download_updates ?? false;

    const iconRef = useRef<HTMLButtonElement>(null);
    // The dialog for the ready or error stage is open.
    const [asking, setAsking] = useState(false);

    const stage = upgradeStage({ status: upgradeStatus, versionInfo, dismissed });

    // On mount, first take over what the backend already has (a page reload empties the store),
    // then check the version: in this order auto-download cannot repeat a finished download.
    // Check again hourly (the store is shared with Settings).
    useEffect(() => {
        let unmounted = false;
        void resumeStatus().then(() => { if (!unmounted) void checkVersion(); });
        const interval = setInterval(() => { void checkVersion(); }, 60 * 60 * 1000);
        return () => { unmounted = true; clearInterval(interval); };
    }, [resumeStatus, checkVersion]);

    // Auto-download when enabled and update is available (once per app session;
    // a user cancel also counts, so it is not restarted right away).
    useEffect(() => {
        if (autoDownload && stage === 'available' && versionInfo?.upgrade_supported && !autoDownloadTriggered) {
            markAutoDownloadTriggered();
            void startDownload();
        }
    }, [autoDownload, stage, versionInfo?.upgrade_supported, autoDownloadTriggered, markAutoDownloadTriggered, startDownload]);

    const handleDismiss = (e: React.MouseEvent) => {
        e.stopPropagation();
        // The × can go away with the stage: keep a keyboard user's place on the icon.
        iconRef.current?.focus();
        if (stage === 'available') skipVersion();
        if (stage === 'error') dismissError();
        if (stage === 'downloading') void cancel();
    };

    if (stage === 'hidden') return null;

    const progress = upgradeStatus?.progress ?? 0;
    const version = upgradeStatus?.version || versionInfo?.latest_version || '';

    // Compute ring offset from current progress
    const ringOffset = RING_CIRCUMFERENCE - (progress / 100) * RING_CIRCUMFERENCE;

    const tooltip = (() => {
        switch (stage) {
            case 'available': return t('update.updateAvailable') + ` v${version}`;
            case 'downloading': return `${t('update.downloading', { version })} ${Math.round(progress)}%`;
            case 'ready': return t('update.readyToInstall', { version });
            case 'launching': return t('update.installing');
            case 'error': return t(upgradeErrorKey(upgradeStatus?.error_code));
            default: return '';
        }
    })();

    const handleClick = () => {
        switch (stage) {
            case 'available':
                if (versionInfo?.upgrade_supported) {
                    void startDownload();
                } else {
                    openReleasePage(versionInfo?.release_url);
                }
                break;
            case 'downloading':
                // A click on the ring does nothing while downloading: cancelling
                // is the × only, so a stray click cannot restart the download.
                break;
            case 'ready':
            case 'error':
                setAsking(true);
                break;
        }
    };
    const handleConfirm = () => {
        setAsking(false);
        void (stage === 'ready' ? install() : retry());
    };
    const dismissLabel = stage === 'downloading' ? t('update.cancelDownload') : stage === 'error' ? t('common.cancel') : t('update.skipVersion');

    return (
        <div className="relative group">
            <button
                ref={iconRef}
                onClick={handleClick}
                onContextMenu={(e) => {
                    e.preventDefault();
                    if (stage === 'available') handleDismiss(e);
                }}
                className={cn(
                    'peer flex h-11 w-11 items-center justify-center rounded-full transition duration-fast ease-standard hover:brightness-94',
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
                    stage === 'error'
                        ? 'bg-semantic-danger-icon text-semantic-danger'
                        : stage === 'ready'
                        ? 'bg-semantic-success-icon text-semantic-success'
                        : 'bg-semantic-info-icon text-semantic-info',
                )}
                title={tooltip}
                aria-haspopup={stage === 'ready' || stage === 'error' ? 'dialog' : undefined}
            >
                {/* Progress ring for downloading state */}
                {stage === 'downloading' && (
                    <svg className="absolute inset-0 h-11 w-11 -rotate-90" viewBox="0 0 44 44">
                        <circle
                            cx="22" cy="22" r={RING_RADIUS}
                            fill="none" stroke="currentColor" strokeWidth="2.5"
                            strokeDasharray={RING_CIRCUMFERENCE}
                            strokeDashoffset={ringOffset}
                            className="text-accent transition-[stroke-dashoffset] duration-base ease-standard"
                            strokeLinecap="round"
                        />
                    </svg>
                )}

                {/* Icon */}
                {stage === 'error' ? (
                    <AlertCircle className="h-5 w-5" />
                ) : stage === 'launching' ? (
                    <Spinner size="sm" tone="current" decorative />
                ) : stage === 'ready' ? (
                    <ArrowUpCircle className="h-5 w-5" />
                ) : (
                    <Download className="h-5 w-5" />
                )}

                {/* Notification dot */}
                {(stage === 'available' || stage === 'ready') && (
                    <span className={cn(
                        'absolute right-0 top-0 h-3 w-3 rounded-full border-2 border-surface',
                        stage === 'available' ? 'bg-accent' : 'bg-status-success',
                    )} />
                )}
            </button>

            {/* The small ×: skip (available), close (error) or cancel the download. Transparent, not
                removed, until hover or keyboard focus, so Tab reaches it. */}
            {(stage === 'available' || stage === 'error' || stage === 'downloading') && (
                <button
                    onClick={handleDismiss}
                    aria-label={dismissLabel}
                    title={dismissLabel}
                    className={cn(
                        'absolute -right-1 -top-1 flex h-4 w-4 items-center justify-center rounded-full bg-control-off text-primary transition duration-fast ease-standard hover:brightness-94',
                        'pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 peer-focus-visible:opacity-100',
                        'focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
                    )}
                >
                    <X className="h-2.5 w-2.5" />
                </button>
            )}

            <ConfirmDialog
                open={asking && (stage === 'ready' || stage === 'error')}
                title={stage === 'error' ? t('update.errorTitle') : tooltip}
                message={stage === 'error' ? tooltip : t('update.installHint')}
                confirmLabel={stage === 'error' ? t('update.retry') : t('update.installNow')}
                onConfirm={handleConfirm}
                onCancel={() => setAsking(false)}
            />
        </div>
    );
}

/** The rail's update icon, and the notice after an update that did not finish (shown even when there is no icon). */
export function UpgradeIcon() {
    return (
        <>
            <UnfinishedUpdateNotice />
            <RailUpgradeIcon />
        </>
    );
}
