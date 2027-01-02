// frontend/src/shell/components/SyncModal.tsx
import React from 'react';
import { AlertTriangle, Download, Image as ImageIcon, Mic, Video } from 'lucide-react';
import { useTranslation } from '../../i18n';
import { Button, Modal, ProgressBar } from '../../design/primitives';
import { useGroupMarker } from '../../design/useGroupMarker';
import { cn, formatDateTime } from '../../utils/classnames';
import { getServiceById } from '../../data/services';
import { getSyncTitle, getSyncUnitLabel, isSyncActive } from '../../utils/syncFormatters';
import { useLoadingStages } from '../../design/loading';
import { SyncProgressPanel } from '../../core/common/SyncProgressPanel';
import type { SyncProgress } from '../../features/messages/MessagesFeature';
import type { SequentialSyncInfo } from '../hooks/useSync';
import { SESSION_CODES, type FirstSyncScreen } from '../firstSyncScreen';
import { IDLE_PROGRESS, useSyncProgressStore } from '../syncProgressStore';
import { GateQuietRow, type QuitState } from './GateQuietRow';

/** The ways forward of the sync screen while the first-sync gate is locked. */
export interface SyncGateActions {
    onReport: () => void;
    onSignIn: () => void;
    onSignOut: () => void;
    onQuit: () => void;
    /** The group on show needs a new login: "sign in again" takes the place of "try again". */
    signInNeeded: boolean;
    /** No numbers to show just now: a run ended and its result is still being read, or the next group follows. */
    checking: boolean;
    quit: QuitState;
}

export interface SyncModalProps {
    syncProgress: SyncProgress;
    sequentialSyncInfo?: SequentialSyncInfo | null;
    onClose?: () => void;
    /** SD-FE-GAP-B-08: cancel a running sync so the user is never locked to a
        non-terminating spinner (e.g. a hung verify). */
    onCancel?: () => void;
    /** Start the failed sync or verify again; without it a failure offers Done only. */
    onRetry?: () => void;
    /** Nothing has been started yet: a quiet wait with no numbers, whatever `syncProgress` says. */
    waiting?: boolean;
    /** What `waiting` waits for is the group's sign-in (its token is being renewed): said once that takes more than a moment. */
    signInPending?: boolean;
    /** Gate mode: these actions replace Cancel and Done (`onClose` and `onCancel` are not used). */
    gate?: SyncGateActions;
}

/** What the dialog says for the code of a failed sync (`detail_code`); any other code gets the general line. */
const FAILURE_KEYS: Record<string, string> = {
    network: 'sync.failedNetwork',
    server_error: 'sync.failedServer',
    rate_limited: 'sync.failedBusy',
    storage: 'sync.failedStorage',
    not_configured: 'sync.failedNoFolder',
    start_failed: 'sync.failedToStart',
    lost_connection: 'sync.lostConnection',
    session_expired: 'sync.sessionExpired',
    refresh_failed: 'sync.refreshFailed',
};
/** Trying again changes nothing before the user signs in or chooses a folder. */
const NO_RETRY: ReadonlySet<string> = new Set(['not_configured', 'session_expired', 'refresh_failed']);

/** The end state carries counts of rooms or files left for the next sync (lines in `detail` / `detail_extra`). */
const hasLeftOut = (progress: SyncProgress): boolean =>
    (progress.detail_code === 'incomplete' || progress.detail_code === 'sequence_partial')
    && !!(progress.detail || progress.detail_extra);

/** How a sync that did not complete ended: stopped by the user, or failed, in one calm line. */
function endLine(progress: SyncProgress, t: (key: string, options?: Record<string, unknown>) => string): string {
    const code = progress.detail_code ?? '';
    if (code === 'cancelled') return t('sync.stoppedDetail');
    if (code === 'sequence_partial') return t(hasLeftOut(progress) ? 'sync.failedSomeGroupsLeftOut' : 'sync.failedSomeGroups', { failed: progress.failed, total: progress.total });
    return t(FAILURE_KEYS[code] ?? 'sync.failedGeneral');
}

/** One service's step in a sequential sync: a group marker (spec section 4 "rows are markers"; decision D5). */
const SyncStepBar: React.FC<{ serviceId: string; state: 'done' | 'current' | 'pending' }> = ({ serviceId, state }) => {
    const marker = useGroupMarker(serviceId, 'sync_row');
    return (
        <span
            data-testid={`sync-step-${serviceId}`}
            aria-hidden="true"
            style={marker}
            className={cn(
                'h-1 rounded-full transition-all duration-base ease-standard motion-reduce:transition-none',
                state === 'pending' ? 'w-6 bg-control-off' : state === 'current' ? 'w-10 bg-accent' : 'w-6 bg-accent',
            )}
        />
    );
};

/** The service being synced and its place in the sequence, in that group's colour. */
const SyncServiceChip: React.FC<{ serviceId: string; label: string }> = ({ serviceId, label }) => {
    const marker = useGroupMarker(serviceId, 'sync_row');
    return (
        <span data-testid="sync-service-chip" style={marker} className="ml-2 inline-flex items-center gap-1 text-caption font-semibold">
            <span aria-hidden="true" className="h-2 w-2 rounded-full bg-accent" />
            <span lang="ja" className="text-accent-strong">{label}</span>
        </span>
    );
};

/**
 * The footer in gate mode: the actions of this state, then the quiet row that is always there.
 * Everything wraps, so four actions fit a narrow or zoomed window.
 */
const GateFooter: React.FC<{ gate: SyncGateActions; primary?: React.ReactNode }> = ({ gate, primary }) => {
    const { t } = useTranslation();
    return (
        <div className="flex w-full flex-col gap-3">
            <div className="flex flex-wrap items-center justify-end gap-2">
                <Button variant="ghost" onClick={gate.onReport}>{t('reportFlow.menu')}</Button>
                {primary}
            </div>
            <GateQuietRow quit={gate.quit} onQuit={gate.onQuit} hint={t('sync.gate.quitHint')}>
                <Button variant="ghost" size="sm" onClick={gate.onSignOut}>{t('sync.gate.signOut')}</Button>
            </GateQuietRow>
        </div>
    );
};

/**
 * The blocking sync dialog: a brand dialog (spec section 4) whose sequential step row names each
 * group as a marker (decision D5). Not dismissible; Done or Cancel (D2d decisions 4, 6, 9-11, 17, 19).
 *
 * It ends in what happened (audit SYNC-2, SYNC-3): complete; synced with some rooms or files left
 * for the next sync (`detail_code` `incomplete`, counts only); stopped; or failed, with "try again".
 *
 * In gate mode (`gate`) there is neither Done nor Cancel. Report, sign out and quit are always
 * there. Failed or stopped: also "try again", or "sign in again" when only a login helps. A run that
 * ended without an error is no success here, as the group is still locked: it says that the first
 * sync is not finished, with the same actions, and until that is known (`checking`) it reads like a
 * wait.
 */
export const SyncModal: React.FC<SyncModalProps> = ({ syncProgress, sequentialSyncInfo, onClose, onCancel, onRetry, waiting = false, signInPending = false, gate }) => {
    const { t, i18n } = useTranslation();
    const { stage: signInStage } = useLoadingStages(waiting && signInPending, { surface: 'sync_sign_in' });
    const isComplete = syncProgress.phase === 'complete';
    const isError = syncProgress.state === 'error';
    const isStopped = isError && syncProgress.detail_code === 'cancelled';
    // Gate mode: nothing runs, nothing failed, and the group is still locked.
    const isEnded = !!gate && !isError && !isSyncActive(syncProgress);
    const isChecking = isEnded && gate.checking;
    const isIncomplete = isEnded ? !isChecking : isComplete && syncProgress.detail_code === 'incomplete';
    const title = isError
        ? t(isStopped ? 'sync.stoppedTitle' : 'sync.failedTitle')
        : isChecking
        ? t('sync.progress')
        : isIncomplete
        ? t(isEnded ? 'sync.gate.endedTitle' : 'sync.incompleteTitle')
        : isComplete
        ? t('sync.complete')
        : getSyncTitle(syncProgress, t);
    const subtitle = isError
        ? endLine(syncProgress, t)
        : isChecking
        ? t('sync.pleaseWait')
        : isIncomplete
        ? t(isEnded ? 'sync.gate.endedDetail' : 'sync.incompleteDetail')
        : isComplete
        ? t('sync.syncComplete')
        : syncProgress.total
            ? `${syncProgress.total.toLocaleString(i18n.language)} ${getSyncUnitLabel(syncProgress, t)}`
            : t('sync.pleaseWait');
    const serviceName = sequentialSyncInfo
        ? getServiceById(sequentialSyncInfo.currentService)?.displayName ?? sequentialSyncInfo.currentService
        : null;
    const result = syncProgress.state === 'complete' ? syncProgress.result : null;
    const unresolved = result?.unresolved ?? 0;
    const rejected = result?.rejected ?? 0;

    const canRetry = isError && !isStopped && !!onRetry && !NO_RETRY.has(syncProgress.detail_code ?? '');

    const signIn = !!gate && (gate.signInNeeded || (isError && SESSION_CODES.has(syncProgress.detail_code ?? '')));
    // The button goes once the run starts: the focus moves to the dialog, not to the page behind it.
    const retryInGate = (event: React.MouseEvent<HTMLButtonElement>) => {
        event.currentTarget.closest<HTMLElement>('[role="dialog"]')?.focus();
        onRetry?.();
    };
    const gateFooter = gate && (
        <GateFooter
            gate={gate}
            primary={waiting || isChecking || isSyncActive(syncProgress) ? undefined
                : signIn ? <Button variant="primary" onClick={gate.onSignIn}>{t('sync.gate.signIn')}</Button>
                : onRetry && <Button variant="primary" onClick={retryInGate}>{t('common.retry')}</Button>}
        />
    );

    // Done whenever nothing runs, `idle` included: outside gate mode the dialog has no other way out.
    const footer = gate ? gateFooter : !isSyncActive(syncProgress) && onClose
        ? (
            <>
                <Button variant="secondary" onClick={onClose}>{t('common.done')}</Button>
                {canRetry && <Button variant="primary" onClick={onRetry}>{t('common.retry')}</Button>}
            </>
        )
        // SD-FE-GAP-B-08: while running, offer a Cancel so the user is never trapped by a spinner.
        : isSyncActive(syncProgress) && onCancel
            ? <Button variant="secondary" onClick={onCancel}>{t('common.cancel')}</Button>
            : undefined;

    if (waiting) {
        return (
            <Modal isOpen onClose={() => {}} scope="brand" title={t('sync.preparing')} icon={<Download />} dismissible={false} logId="sync" className="max-w-lg" footer={gateFooter}>
                <div className="flex flex-col gap-5">
                    <p className="text-small text-secondary">{t('sync.pleaseWait')}</p>
                    <ProgressBar value={null} size="md" label={t('sync.progress')} />
                    {/* Always there, so a screen reader announces the text when it arrives; no gap while empty. */}
                    <div aria-live="polite" className="empty:-mt-5">
                        {(signInStage === 'slow' || signInStage === 'verySlow') && (
                            <p className="text-small text-secondary">{t('sync.gate.signInPending')}</p>
                        )}
                    </div>
                </div>
            </Modal>
        );
    }

    return (
        <Modal
            isOpen
            onClose={(!gate && onClose) || (() => {})}
            scope="brand"
            title={title}
            icon={<Download />}
            dismissible={false}
            logId="sync"
            className="max-w-lg"
            footer={footer}
        >
            <div className="flex flex-col gap-5">
                {!isError && sequentialSyncInfo && sequentialSyncInfo.total > 1 && (
                    <div className="flex items-center justify-center gap-2">
                        {sequentialSyncInfo.services.map((serviceId, i) => (
                            <SyncStepBar
                                key={serviceId}
                                serviceId={serviceId}
                                state={i < sequentialSyncInfo.currentIndex ? 'done' : i === sequentialSyncInfo.currentIndex ? 'current' : 'pending'}
                            />
                        ))}
                        <SyncServiceChip
                            serviceId={sequentialSyncInfo.currentService}
                            label={`${serviceName} (${sequentialSyncInfo.currentIndex + 1}/${sequentialSyncInfo.total})`}
                        />
                    </div>
                )}

                <p className="text-small text-secondary">{subtitle}</p>
                {hasLeftOut(syncProgress) && (
                    <div data-testid="sync-left-out" className="flex flex-col gap-1 text-small text-secondary">
                        {syncProgress.detail && <p>{syncProgress.detail}</p>}
                        {syncProgress.detail_extra && <p>{syncProgress.detail_extra}</p>}
                    </div>
                )}

                {result && (
                    <div className="flex flex-col gap-2 text-small text-secondary">
                        <p>
                            {result.missing === 0 && unresolved === 0 && rejected === 0
                                ? t('settings.verifyNoGaps')
                                : t('settings.verifySummary', {
                                    checked: result.checked,
                                    repaired: result.repaired,
                                    stillMissing: result.still_missing,
                                })}
                        </p>
                        {rejected > 0 && (
                            <p data-testid="sync-rejected" className="flex items-center gap-2 text-semantic-warning">
                                <AlertTriangle aria-hidden="true" className="h-4 w-4 shrink-0" />
                                {t('settings.verifyRejected', { count: rejected })}
                            </p>
                        )}
                        {/* e4e4118: warning-tinted border, heading bg and text, icons in the warning hue. */}
                        {unresolved > 0 && (
                            <div data-testid="sync-unresolved" className="flex flex-col overflow-hidden rounded-lg border border-semantic-warning">
                                <p className="flex items-center gap-2 bg-semantic-warning-subtle px-4 py-3 font-semibold text-semantic-warning">
                                    <AlertTriangle aria-hidden="true" className="h-4 w-4 shrink-0" />
                                    {t('settings.verifyUnresolved', { count: unresolved })}
                                </p>
                                {(result.unresolved_items?.length ?? 0) > 0 && (
                                    <ul className="flex max-h-44 flex-col divide-y divide-subtle overflow-y-auto">
                                        {result.unresolved_items!.map((it, i) => {
                                            const Icon = it.media_type === 'video' ? Video : it.media_type === 'voice' ? Mic : ImageIcon;
                                            return (
                                                <li key={i} className="flex items-center gap-2 px-4 py-2">
                                                    <Icon aria-hidden="true" className="h-4 w-4 shrink-0 text-semantic-warning" />
                                                    <span lang="ja" className="flex-1 truncate text-secondary">{it.member}</span>
                                                    <span className="shrink-0 tabular-nums text-muted">
                                                        {it.timestamp ? formatDateTime(it.timestamp) : ''}
                                                    </span>
                                                </li>
                                            );
                                        })}
                                    </ul>
                                )}
                            </div>
                        )}
                    </div>
                )}

                {/* Counts and phases of a run that is over say nothing: a failure has none, and a full bar would read as a full success. */}
                {isChecking
                    ? <ProgressBar value={null} size="md" label={t('sync.progress')} />
                    : !isError && !isIncomplete && <SyncProgressPanel progress={syncProgress} showExpectations={!!gate} canReport={!!gate} />}
            </div>
        </Modal>
    );
};

const SIGN_IN_ENDED: SyncProgress = { state: 'error', detail_code: 'session_expired' };
const LOST_TRACK: SyncProgress = { state: 'error', detail_code: 'lost_connection' };

/**
 * The sync dialog fed from the progress store: it, not App, re-renders on each tick.
 *
 * With `screen` (gate mode) it shows that group: while a sequence is followed the shown progress
 * (`active`), else the group's own. Without it, `active`.
 */
export const LiveSyncModal: React.FC<Omit<SyncModalProps, 'syncProgress' | 'waiting' | 'gate'> & {
    screen?: FirstSyncScreen | null;
    gate?: Omit<SyncGateActions, 'signInNeeded' | 'checking'>;
}> = ({ screen = null, gate, ...props }) => {
    const followed = !!props.sequentialSyncInfo;
    const progress = useSyncProgressStore((s) => {
        if (!screen) return s.active;
        const own = s.byService[screen.service];
        // A sequence that was just asked for has no step yet: `own` is then the end of an earlier run.
        return screen.state === 'running' && (followed || !own || !isSyncActive(own)) ? s.active : own ?? IDLE_PROGRESS;
    });
    if (!screen || !gate) return <SyncModal {...props} syncProgress={progress} />;
    const { state } = screen;
    const ofRun = state === 'sign_in'
        // Its own code when its run ended for that reason; else the login was lost in another way.
        ? SESSION_CODES.has(progress.detail_code ?? '') ? progress : SIGN_IN_ENDED
        : state === 'failed' && progress.state === 'idle' ? LOST_TRACK
        // Between two groups of a sequence `active` holds the end of the one before.
        : state === 'running' && !isSyncActive(progress) ? IDLE_PROGRESS
        : progress;
    return (
        <SyncModal
            {...props}
            syncProgress={ofRun}
            waiting={state === 'waiting'}
            gate={{ ...gate, signInNeeded: state === 'sign_in', checking: state === 'running' || state === 'checking' }}
        />
    );
};
