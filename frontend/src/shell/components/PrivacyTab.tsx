import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { SUPPORTED_LANGUAGES, useTranslation } from '../../i18n';
import { Button, StatusBlock, Switch } from '../../design/primitives';
import { useDelayedLoading } from '../../design/loading';
import { logDialogLoad, type DialogLoadSurface } from '../../design/dialog/dialogLog';
import { cn } from '../../utils/classnames';
import { fetchUsagePreview, fetchUsageSent, type UsageNote, type UsageResult, type UsageStatus } from '../../core/usage/usageApi';
import {
    deleteUsageNotes, readUsageStatus, turnUsageOff, turnUsageOn, useUsageStore, type UsageChange,
} from '../../core/usage/usageStore';
import { isoWeekDays } from '../../core/usage/usageWeek';
import { ConfirmDialog } from './ConfirmDialog';
import { SettingRow } from './SettingRow';

const HEADING = 'text-body font-semibold text-primary';
/** Sentences: Japanese breaks between phrases, never inside a word. */
const SENTENCE = 'phrase-break text-pretty';
const NOTE_TEXT = `max-w-md text-small text-muted ${SENTENCE}`;

/** The features that are settings: what the note says of them is that they are on, not that they were used. */
const SWITCHES: ReadonlySet<string> = new Set(['blog_backup', 'incoming_call', 'notifications', 'tray', 'autostart']);

/** Each feature by the name the app itself gives it. */
const FEATURE_KEY: ReadonlyMap<string, string> = new Map([
    ['chats', 'features.messages'],
    ['blogs', 'features.blogs'],
    ['search', 'search.title'],
    ['memories', 'features.memories'],
    ['recap', 'memories.home.recapCard'],
    ['translation', 'translation.settings.title'],
    ['transcription', 'settings.transcriptionDevice'],
    ['blog_backup', 'settings.blogFullBackup'],
    ['incoming_call', 'settings.incomingCall'],
    ['notifications', 'settings.notifications'],
    ['tray', 'settings.closeToTray'],
    ['autostart', 'settings.autostart'],
]);

const PROBLEMS: ReadonlySet<string> = new Set([
    'page_crash', 'sync_failed', 'sign_in_lost', 'sign_in_not_kept', 'settings_unreadable', 'file_recovered', 'update_unfinished',
]);

type Load<T> = { state: 'loading' } | { state: 'failed' } | { state: 'ok'; value: T };

/**
 * One read of the tab: on opening, after every change (`revision`) and on Retry. What is shown stays
 * until the new answer is there. `read` must be stable.
 */
function useUsageLoad<T>(surface: DialogLoadSurface, read: (cancel: AbortSignal) => Promise<UsageResult<T>>): [Load<T>, () => void] {
    const revision = useUsageStore((s) => s.revision);
    const [attempt, setAttempt] = useState(0);
    const [load, setLoad] = useState<Load<T>>({ state: 'loading' });
    useEffect(() => {
        const closing = new AbortController();
        void read(closing.signal).then((result) => {
            if (closing.signal.aborted || result.outcome === 'cancelled') return;
            logDialogLoad(surface, result.outcome === 'ok' ? 'ok' : 'error', undefined, result.outcome === 'ok' ? undefined : result.reason);
            setLoad(result.outcome === 'ok' ? { state: 'ok', value: result.value } : { state: 'failed' });
        });
        return () => closing.abort();
    }, [surface, read, revision, attempt]);
    const again = useCallback(() => {
        setLoad({ state: 'loading' });
        setAttempt((n) => n + 1);
    }, []);
    return [load, again];
}

/** A text button that opens and closes what is under it. */
const Disclosure: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => {
    const [open, setOpen] = useState(false);
    const id = useId();
    return (
        <div className="flex flex-col gap-2">
            <Button variant="ghost" size="sm" className="self-start" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}>
                <ChevronDown aria-hidden="true" className={cn('h-4 w-4 transition-transform duration-fast ease-standard motion-reduce:transition-none', open && 'rotate-180')} />
                {label}
            </Button>
            {open && <div id={id}>{children}</div>}
        </div>
    );
};

const Line: React.FC<{ name: string; children: React.ReactNode }> = ({ name, children }) => (
    <div className="flex gap-4">
        <dt className="w-32 shrink-0 text-secondary">{name}</dt>
        <dd className="min-w-0 flex-1 break-words text-primary">{children}</dd>
    </div>
);

/** The names of a list's values, one under the other; a value without a name is shown as it is. */
const Names: React.FC<{ values: readonly string[]; keyOf: (value: string) => string | undefined }> = ({ values, keyOf }) => {
    const { t } = useTranslation();
    if (values.length === 0) return <>{t('usage.none')}</>;
    return (
        <ul className="flex flex-col">
            {values.map((value) => {
                const key = keyOf(value);
                return <li key={value}>{key ? t(key) : value}</li>;
            })}
        </ul>
    );
};

/** The week in days of the interface language, or as it is written in the note when it is not a week. */
function useWeekText(): (week: string) => string {
    const { t, i18n } = useTranslation();
    return (week) => {
        const days = isoWeekDays(week);
        if (!days) return week;
        const format = new Intl.DateTimeFormat(i18n.language, { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });
        return t('usage.weekRange', { from: format.format(days.monday), to: format.format(days.sunday) });
    };
}

/** A whole note: every field in a readable line, and the data itself behind a disclosure. */
const NoteView: React.FC<{ note: UsageNote }> = ({ note }) => {
    const { t } = useTranslation();
    const weekText = useWeekText();
    const featureKey = (value: string) => FEATURE_KEY.get(value);
    return (
        <div className="flex flex-col gap-3 rounded-lg bg-sunken p-4">
            <dl className="flex flex-col gap-2 text-small">
                <Line name={t('usage.week')}>{weekText(note.week)}</Line>
                <Line name={t('usage.appVersion')}>{note.version}</Line>
                <Line name={t('usage.windows')}>{note.windows === 'other' ? t('usage.windowsOther') : note.windows}</Line>
                <Line name={t('usage.language')}>
                    {Object.entries(SUPPORTED_LANGUAGES).find(([code]) => code === note.language)?.[1].nativeName ?? note.language}
                </Line>
                <Line name={t('usage.used')}><Names values={note.features.filter((value) => !SWITCHES.has(value))} keyOf={featureKey} /></Line>
                <Line name={t('usage.switchedOn')}><Names values={note.features.filter((value) => SWITCHES.has(value))} keyOf={featureKey} /></Line>
                <Line name={t('usage.problems')}>
                    <Names values={note.problems} keyOf={(value) => (PROBLEMS.has(value) ? `usage.problem.${value}` : undefined)} />
                </Line>
                <Line name={t('usage.number')}>{note.id ?? <span className={cn('block', SENTENCE)}>{t('usage.numberLater')}</span>}</Line>
            </dl>
            <Disclosure label={t('usage.raw')}>
                <pre data-testid="usage-raw" className="select-text whitespace-pre-wrap break-words rounded-sm bg-card p-3 font-mono text-caption text-secondary">{note.json}</pre>
            </Disclosure>
        </div>
    );
};

type Work = 'switch' | 'delete';

/**
 * Settings, Privacy: app usage notes. It exists only while the status says `available`
 * (`SettingsModal` decides that).
 *
 * - The switch shows the backend's choice, never a hoped-for one: a request that fails leaves it as it
 *   was and says so on the row. It cannot be turned on before this week's note is shown above it, and
 *   it sends the schema of that note. Turning off needs nothing.
 * - The switch ignores a press while a request of this tab runs. A confirmed delete is never dropped:
 *   `usageStore` sends it once the change before it has its answer.
 * - Leaving the tab does not stop a change; its answer still reaches the shared status.
 */
export const PrivacyTab: React.FC<{ status: UsageStatus }> = ({ status }) => {
    const { t } = useTranslation();
    const weekText = useWeekText();
    const [preview, readPreview] = useUsageLoad('settings_usage_note', fetchUsagePreview);
    const [sent, readSent] = useUsageLoad('settings_usage_sent', fetchUsageSent);
    const [work, setWork] = useState<Work | null>(null);
    const [failed, setFailed] = useState<Work | null>(null);
    const [deleted, setDeleted] = useState(false);
    const [confirming, setConfirming] = useState(false);
    // Set at the press itself: a second one can come before the next render.
    const pressed = useRef(new Set<Work>());
    // A quick answer never dims the controls.
    const waitShown = useDelayedLoading(work !== null);
    const heldId = useId();

    useEffect(() => { void readUsageStatus(); }, []);

    const run = async (kind: Work, send: () => Promise<UsageChange>) => {
        if (kind === 'switch' ? pressed.current.size > 0 : pressed.current.has(kind)) return;
        pressed.current.add(kind);
        setWork(kind);
        setFailed(null);
        setDeleted(false);
        const result = await send();
        pressed.current.delete(kind);
        const surface = kind === 'switch' ? 'settings_usage_switch' : 'settings_usage_delete';
        // A delete confirmed while the switch still ran shows its own wait.
        setWork((shown) => (shown === kind ? null : shown));
        if (result === 'ok') {
            logDialogLoad(surface, 'ok');
            if (kind === 'delete') setDeleted(true);
        } else if (result === 'superseded') {
            logDialogLoad(surface, 'cancelled');
        } else {
            logDialogLoad(surface, 'error', undefined, result);
            setFailed(kind);
        }
    };

    const toggle = (on: boolean) => {
        if (!on) void run('switch', turnUsageOff);
        else if (preview.state === 'ok') void run('switch', () => turnUsageOn(preview.value.schema));
    };

    const needsNote = !status.on && preview.state !== 'ok';
    const held = needsNote ? t('usage.noteFirst') : waitShown ? t('sync.pleaseWait') : undefined;

    return (
        <>
            <section className="flex flex-col gap-2">
                <h3 className={HEADING}>{t('usage.heading')}</h3>
                <p className={NOTE_TEXT}>{t('usage.purpose')}</p>
                <p className={NOTE_TEXT}>{t('usage.limits')}</p>
                {status.unreadable && <p className={cn('max-w-md text-small text-status-warning', SENTENCE)}>{t('usage.unreadable')}</p>}
            </section>

            <section className="flex flex-col gap-2">
                <h3 className={HEADING}>{t('usage.thisWeek')}</h3>
                <p className={NOTE_TEXT}>{t(status.on ? 'usage.thisWeekOn' : 'usage.thisWeekOff')}</p>
                {preview.state === 'loading' && <StatusBlock kind="loading" variant="inline" surface="settings_usage_note" />}
                {preview.state === 'failed' && (
                    <StatusBlock kind="error" variant="inline" surface="settings_usage_note" title={t('usage.noteFailed')} onRetry={readPreview} />
                )}
                {preview.state === 'ok' && <NoteView note={preview.value} />}
            </section>

            <SettingRow
                label={t('usage.label')}
                error={failed === 'switch' ? t('usage.switchFailed') : undefined}
                control={
                    <Switch
                        checked={status.on}
                        onCheckedChange={toggle}
                        disabledReason={held}
                        reasonId={needsNote ? heldId : undefined}
                        logTarget="usage_switch"
                        aria-label={t('usage.label')}
                    />
                }
            >
                {needsNote && <p id={heldId} className={NOTE_TEXT}>{t('usage.noteFirst')}</p>}
            </SettingRow>

            <section className="flex flex-col gap-2">
                <h3 className={HEADING}>{t('usage.sent')}</h3>
                <p className={NOTE_TEXT}>{t('usage.sentHint')}</p>
                {sent.state === 'loading' && <StatusBlock kind="loading" variant="inline" surface="settings_usage_sent" />}
                {sent.state === 'failed' && (
                    <StatusBlock kind="error" variant="inline" surface="settings_usage_sent" title={t('usage.sentFailed')} onRetry={readSent} />
                )}
                {sent.state === 'ok' && (sent.value.length === 0
                    ? <p className={cn('text-small text-secondary', SENTENCE)}>{t('usage.sentNone')}</p>
                    : (
                        <ul className="flex flex-col gap-1">
                            {sent.value.map((note) => (
                                <li key={note.id ?? note.week}>
                                    <Disclosure label={weekText(note.week)}><NoteView note={note} /></Disclosure>
                                </li>
                            ))}
                        </ul>
                    ))}
            </section>

            <SettingRow
                label={t('usage.delete')}
                description={<span className={cn('block', SENTENCE)}>{t('usage.deleteDesc')}</span>}
                error={failed === 'delete' ? t('usage.deleteFailed') : undefined}
                control={
                    <Button
                        variant="ghost"
                        size="sm"
                        className="text-status-danger hover:text-status-danger"
                        loading={work === 'delete'}
                        disabledReason={waitShown && work !== 'delete' ? t('sync.pleaseWait') : undefined}
                        logTarget="usage_delete"
                        onClick={() => setConfirming(true)}
                    >
                        {t('usage.delete')}
                    </Button>
                }
            >
                {/* Always there: a live region must exist before its text does. */}
                <div role="status" className={cn('max-w-md text-small text-secondary', SENTENCE)}>
                    {status.forgetWaiting ? <p>{t('usage.waiting')}</p> : deleted && !status.on && <p>{t('usage.deleted')}</p>}
                </div>
            </SettingRow>

            <ConfirmDialog
                open={confirming}
                title={t('usage.confirmTitle')}
                message={t('usage.confirmBody')}
                confirmLabel={t('usage.delete')}
                variant="danger"
                onCancel={() => setConfirming(false)}
                onConfirm={() => {
                    setConfirming(false);
                    void run('delete', deleteUsageNotes);
                }}
            />
        </>
    );
};
