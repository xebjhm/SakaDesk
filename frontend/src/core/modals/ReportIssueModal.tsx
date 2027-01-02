import { useEffect, useId, useRef, useState } from 'react';
import { Bug } from 'lucide-react';
import i18n, { SUPPORTED_LANGUAGES, useTranslation } from '../../i18n';
import { Modal, Button, Input, Select, Textarea } from '../../design/primitives';
import { logReport } from '../../design/dialog/dialogLog';
import { openDownloadUrl } from '../../utils/download';
import { openExternal } from '../../utils/openExternal';
import { cn } from '../../utils/classnames';
import { joinIds } from '../../design/primitives/joinIds';
import { checkReportFile, reportFileUrl, requestPreview, sendReport, type PreviewRefusal, type ReportPreview } from './reportApi';
import { attachByDefault, endLeftSend, forgetDraft, keepDraft, leaveSend, readDraft, watchLeftSend, REPORT_AREAS, REPORT_KINDS, type LeftSend, type ReportArea, type ReportDraft } from './reportDraft';

/** The backend's limits (`report_payload.MAX_TEXT_CHARS`, `MAX_CONTACT_CHARS`), in code points. */
const TEXT_MAX = 4000;
const CONTACT_MAX = 200;
/** A clipboard that has not answered after this long counts as a failed copy. */
const COPY_TIMEOUT_MS = 5_000;

interface ReportIssueModalProps {
    isOpen: boolean;
    onClose: () => void;
    /** The crash screen's error text: the starting text of the report. */
    crashError?: string;
}

const codePoints = (text: string) => Array.from(text).length;

/** The refusal the backend would give for this draft, when it can be told without asking. */
function refusalOf(draft: ReportDraft): PreviewRefusal | null {
    const text = draft.text.trim();
    if (!text) return 'text_required';
    if (codePoints(text) > TEXT_MAX) return 'text_too_long';
    if (codePoints(draft.contact) > CONTACT_MAX) return 'contact_too_long';
    return null;
}

/** The refusals the person can do something about: the field each belongs to, and its line. */
const FIELD_REFUSALS: Partial<Record<PreviewRefusal, { field: 'text' | 'contact'; messageKey: string }>> = {
    text_required: { field: 'text', messageKey: 'reportFlow.textRequired' },
    text_too_long: { field: 'text', messageKey: 'reportFlow.textTooLong' },
    too_large: { field: 'text', messageKey: 'reportFlow.textTooLong' },
    contact_too_long: { field: 'contact', messageKey: 'reportFlow.contactTooLong' },
};

type FocusTarget = 'heading' | 'text' | 'contact';

/**
 * "Report a problem or idea", in two steps: the person writes, then reads the whole report before anything
 * is done with it. It can be copied, saved as a file, or posted on GitHub by the person, and sent
 * from here when the backend says it can (`can_send`); without that there is no Send at all.
 *
 * - Step two shows `text` as the backend rendered it from the kept report, the same words Copy and
 *   the saved file hold. The dialog composes no version of its own.
 * - The diagnostics are attached when the person leaves that choice on: on for a problem, off for an
 *   idea, set again each time the kind changes. Step two says whether they are there, how many older
 *   lines were left out, and what they hold; when they could not be prepared, the report goes without.
 *   GitHub never gets them.
 * - A refused preview shows nothing to copy or save: the person stays at step one, with a line under
 *   the field when it can be changed there, else one line without a cause.
 * - The draft (text and contact included) outlives closing the dialog, until the report is sent or
 *   the app is closed. The preview does not: it is gone when the dialog closes.
 * - One thing at a time: while a preview is built the fields are held, and while step two sends,
 *   copies or checks the file its other actions are.
 * - Send posts the id of the shown report, once per press. After `later` the same report can be tried
 *   again; after `way_out` Send is gone. The sentence of either stays as long as that holds, with the
 *   result of another action beside it.
 * - Closing the dialog does not stop a send. The next opening says once what became of it: the
 *   reference when the report arrived, else that it may not have gone through. While it has no answer
 *   yet, that opening says so and takes the answer when it comes, as lines beside what the person is
 *   doing: nothing is held, and neither the step nor what is written changes.
 * - "Post on GitHub instead" first shows a notice; only its Continue opens the backend's address, through
 *   `openExternal`. If that refuses, step two says so and the report stays.
 * - The clipboard is written only by a press on Copy.
 * - Logs `report_flow` with phase and reason codes, never anything typed, shown or identifying.
 */
export function ReportIssueModal({ isOpen, ...rest }: ReportIssueModalProps) {
    return isOpen ? <OpenReport {...rest} /> : null;
}

function OpenReport({ onClose, crashError }: Omit<ReportIssueModalProps, 'isOpen'>) {
    const { t } = useTranslation();
    const [draft, setDraft] = useState(() => readDraft(crashError));
    const [preview, setPreview] = useState<ReportPreview | null>(null);
    const [busy, setBusy] = useState<'preview' | 'copy' | 'save' | 'send' | null>(null);
    /** The last send of this report: worth another try, or not possible from here. */
    const [unsent, setUnsent] = useState<'later' | 'way_out' | null>(null);
    const [sent, setSent] = useState<{ ref: string } | null>(null);
    /** What there is to tell of a send whose dialog was closed. An end stays until the next send. */
    const [recall, setRecall] = useState<LeftSend | null>(null);
    /** The notice before GitHub, over step two. */
    const [notice, setNotice] = useState(false);
    const [refusal, setRefusal] = useState<PreviewRefusal | null>(null);
    /** Keys of the passing lines in the status region: what the last action did. */
    const [status, setStatus] = useState<readonly string[]>([]);
    /** A new object each time, so that asking for the same place twice moves focus twice. */
    const [focusRequest, setFocusRequest] = useState<{ to: FocusTarget } | null>(null);
    const headingRef = useRef<HTMLHeadingElement>(null);
    const textRef = useRef<HTMLTextAreaElement>(null);
    const contactRef = useRef<HTMLInputElement>(null);
    const closingRef = useRef(new AbortController());
    const fieldId = useId();

    useEffect(() => {
        const closing = new AbortController();
        closingRef.current = closing;
        return () => closing.abort();
    }, []);

    useEffect(() => {
        if (!focusRequest) return;
        const target = { heading: headingRef, text: textRef, contact: contactRef }[focusRequest.to];
        target.current?.focus();
    }, [focusRequest]);

    useEffect(() => {
        let opening = true;
        const stop = watchLeftSend((left) => {
            logReport('send_recalled', left.outcome);
            if (!opening || left.outcome !== 'sent') {
                setRecall(left);
                return;
            }
            setSent({ ref: left.ref });
            setStatus(['reportFlow.sent']);
            setFocusRequest({ to: 'heading' });
        }, crashError);
        opening = false;
        return stop;
    }, [crashError]);

    const change = (part: Partial<ReportDraft>) => {
        const next = { ...draft, ...part };
        keepDraft(next, crashError);
        setDraft(next);
        setRefusal(null);
    };

    const showStep = (next: ReportPreview | null, ...lines: string[]) => {
        setPreview(next);
        setNotice(false);
        setUnsent(null);
        setStatus(lines);
        setFocusRequest({ to: 'heading' });
    };

    const refuse = (reason: PreviewRefusal) => {
        logReport('preview_refused', reason);
        const inField = FIELD_REFUSALS[reason];
        if (!inField) {
            setStatus(['reportFlow.unavailable']);
            return;
        }
        setRefusal(reason);
        setFocusRequest({ to: inField.field });
    };

    const next = async () => {
        setStatus([]);
        setRefusal(null);
        const known = refusalOf(draft);
        if (known) {
            refuse(known);
            return;
        }
        setBusy('preview');
        setStatus(['sync.pleaseWait']);
        // The language on screen: anything else i18next was given falls back to English.
        const locale = i18n.language in SUPPORTED_LANGUAGES ? i18n.language : 'en';
        const result = await requestPreview(draft, locale, closingRef.current.signal);
        if (result.outcome === 'cancelled') {
            logReport('dropped', 'preview');
            return;
        }
        setBusy(null);
        setStatus([]);
        if (result.outcome === 'refused') {
            refuse(result.reason);
            return;
        }
        logReport('preview_built');
        showStep(result.preview);
    };

    const back = () => {
        logReport('back');
        showStep(null);
    };

    /** Said with the result of Copy and Save, as both hold the contact. The backend drops a blank one. */
    const contactLine = draft.contact.trim() ? ['reportFlow.includesContact'] : [];

    const copy = async (shown: ReportPreview) => {
        // Emptied first: the same line set again would not be announced again.
        setStatus([]);
        setBusy('copy');
        let outcome: 'copied' | 'failed' | 'timeout';
        let timer: ReturnType<typeof setTimeout> | undefined;
        const limit = new Promise<'timeout'>((resolve) => { timer = setTimeout(() => resolve('timeout'), COPY_TIMEOUT_MS); });
        try {
            outcome = await Promise.race([navigator.clipboard.writeText(shown.text).then(() => 'copied' as const), limit]);
        } catch {
            outcome = 'failed';
        }
        clearTimeout(timer);
        const copied = outcome === 'copied';
        if (copied) logReport('copied');
        else logReport('copy_failed', outcome === 'timeout' ? outcome : undefined);
        setBusy(null);
        setStatus(copied ? ['reportFlow.copied', ...contactLine] : ['reportFlow.copyFailed']);
    };

    /**
     * After a try without a known arrival the report may be gone because it did arrive: the backend
     * drops it then.
     */
    const expiredLine = unsent === 'later' ? 'reportFlow.expiredAfterSend' : 'reportFlow.expired';

    const save = async (shown: ReportPreview) => {
        setStatus([]);
        setBusy('save');
        const result = await checkReportFile(shown.id, closingRef.current.signal);
        if (result.outcome === 'cancelled') {
            logReport('dropped', 'save');
            return;
        }
        setBusy(null);
        if (result.outcome === 'expired') {
            logReport('preview_expired', 'save');
            showStep(null, expiredLine);
            return;
        }
        if (result.outcome === 'failed') {
            logReport('save_failed', result.reason);
            setStatus(['reportFlow.saveFailed']);
            return;
        }
        openDownloadUrl(reportFileUrl(shown.id));
        // The webview does not say whether the person keeps the file.
        logReport('save_opened');
        setStatus(['reportFlow.saveOpened', ...contactLine]);
    };

    const send = async (shown: ReportPreview) => {
        setStatus(['reportFlow.sending']);
        setRecall((now) => (now?.outcome === 'pending' ? now : null));
        setBusy('send');
        const closing = closingRef.current.signal;
        const leave = () => {
            logReport('send_dropped');
            leaveSend(crashError);
        };
        closing.addEventListener('abort', leave);
        const result = await sendReport(shown.id);
        closing.removeEventListener('abort', leave);
        setBusy(null);
        if (result.outcome === 'sent') {
            logReport('sent');
            forgetDraft(draft, crashError);
            if (closing.aborted) {
                endLeftSend(result, crashError);
                return;
            }
            setSent({ ref: result.ref });
            showStep(null, 'reportFlow.sent');
            return;
        }
        if (result.outcome === 'expired') logReport('preview_expired', 'send');
        else logReport('not_sent', result.outcome === 'failed' ? result.reason : result.outcome);
        if (closing.aborted) {
            endLeftSend({ outcome: 'unknown' }, crashError);
            return;
        }
        if (result.outcome === 'expired') {
            showStep(null, expiredLine);
            return;
        }
        setStatus([]);
        if (result.outcome === 'way_out') {
            setUnsent('way_out');
            // The Send button that had focus is gone.
            setFocusRequest({ to: 'heading' });
            return;
        }
        setUnsent('later');
    };

    const openNotice = () => {
        logReport('github_notice');
        setNotice(true);
        setStatus([]);
        setFocusRequest({ to: 'heading' });
    };

    const leaveNotice = (...lines: string[]) => {
        setNotice(false);
        setStatus(lines);
        setFocusRequest({ to: 'heading' });
    };

    const continueToGithub = (shown: ReportPreview) => {
        const opened = openExternal(shown.githubUrl, 'report') === 'opened';
        logReport(opened ? 'github_opened' : 'github_blocked');
        leaveNotice(opened ? 'reportFlow.githubOpened' : 'reportFlow.githubBlocked');
    };

    const inField = refusal ? FIELD_REFUSALS[refusal] : undefined;
    const textError = inField?.field === 'text' ? t(inField.messageKey) : undefined;
    const contactError = inField?.field === 'contact' ? t(inField.messageKey) : undefined;

    const view = sent ? 'sent' : !preview ? 'write' : notice ? 'github' : 'check';
    const canSend = !!preview?.canSend && unsent !== 'way_out';
    /** Why an action of step two waits, when another one is on its way; `own` is the action's own work. */
    const heldBy = (own?: typeof busy) =>
        (busy && busy !== own ? t(busy === 'send' ? 'reportFlow.sending' : 'sync.pleaseWait') : undefined);
    const building = busy === 'preview';
    /** What the last try to send left: gone while the next one is on its way, so that it is announced again. */
    const standing = unsent && busy !== 'send' ? (unsent === 'later' ? 'reportFlow.notSent' : 'reportFlow.wayOut') : null;
    const statusId = `${fieldId}-status`;
    const headingId = `${fieldId}-heading`;
    const aboutId = `${fieldId}-about`;
    const githubHintId = `${fieldId}-github-hint`;
    const attached = preview?.attachment === 'attached';
    const headingKey = {
        write: 'reportFlow.writeHeading',
        check: canSend ? 'reportFlow.sendHeading' : 'reportFlow.checkHeading',
        github: 'reportFlow.githubHeading',
        sent: 'reportFlow.sentHeading',
    }[view];

    return (
        <Modal scope="brand" icon={<Bug />} isOpen onClose={onClose} title={t('reportFlow.title')} closeLabel={t('common.close')} logId="report_issue" className="max-w-lg"
            bodyClassName="flex flex-col gap-6"
            footer={
                <div className="flex w-full flex-col">
                    {/* Always there, in both steps: a live region must exist before its text does. */}
                    <div id={statusId} role="status" aria-atomic="false" className={cn('flex flex-col gap-1 text-small text-secondary', (recall || standing || status.length > 0) && 'mb-3')}>
                        {recall?.outcome === 'pending' && <p key="recall-pending">{t('reportFlow.recalledPending')}</p>}
                        {recall?.outcome === 'unknown' && <p key="recall-unknown">{t('reportFlow.recalledNotSent')}</p>}
                        {recall?.outcome === 'sent' && (
                            <p key="recall-sent">
                                {t('reportFlow.sent')} {t('reportFlow.refLabel')}{' '}
                                <span data-testid="report-earlier-ref" className="select-text font-semibold text-primary">{recall.ref}</span>
                            </p>
                        )}
                        {standing && <p key={standing} className="text-primary">{t(standing)}</p>}
                        {status.map((line) => <p key={line}>{t(line)}</p>)}
                    </div>
                    {/* Keyed: a button of one step must not become a button of the other under a double press. */}
                    {view === 'check' && preview && (
                        <div key="check" className="flex flex-col gap-3">
                            <div className="flex flex-wrap items-center justify-end gap-2">
                                <Button variant="ghost" size="sm" disabledReason={heldBy()} aria-describedby={attached ? githubHintId : undefined} logTarget="report_github" onClick={openNotice}>{t('reportFlow.github')}</Button>
                                <Button variant="secondary" size="sm" disabledReason={heldBy('save')} logTarget="report_save" loading={busy === 'save'} onClick={() => void save(preview)}>{t('reportFlow.save')}</Button>
                                <Button variant={canSend ? 'secondary' : 'primary'} size="sm" disabledReason={heldBy('copy')} logTarget="report_copy" loading={busy === 'copy'} onClick={() => void copy(preview)}>{t('reportFlow.copy')}</Button>
                            </div>
                            {attached && <p id={githubHintId} className="text-right text-caption text-muted">{t('reportFlow.githubNoAttachment')}</p>}
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <Button variant="ghost" disabledReason={heldBy()} logTarget="report_back" onClick={back}>{t('reportFlow.back')}</Button>
                                {canSend && (
                                    <Button variant="primary" disabledReason={heldBy('send')} loading={busy === 'send'} logTarget="report_send" onClick={() => void send(preview)}>
                                        {t(unsent === 'later' ? 'reportFlow.tryAgain' : 'reportFlow.send')}
                                    </Button>
                                )}
                            </div>
                        </div>
                    )}
                    {view === 'github' && preview && (
                        <div key="github" className="flex flex-wrap items-center justify-end gap-2">
                            <Button variant="ghost" onClick={() => { logReport('back'); leaveNotice(); }}>{t('common.cancel')}</Button>
                            <Button variant="primary" onClick={() => continueToGithub(preview)}>{t('reportFlow.githubContinue')}</Button>
                        </div>
                    )}
                    {view === 'write' && (
                        <div key="write" className="flex flex-wrap items-center justify-end gap-2">
                            <Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
                            <Button variant="primary" loading={building} logTarget="report_next" onClick={() => void next()}>{t('reportFlow.next')}</Button>
                        </div>
                    )}
                    {view === 'sent' && (
                        <div key="sent" className="flex justify-end">
                            <Button variant="primary" onClick={onClose}>{t('common.close')}</Button>
                        </div>
                    )}
                </div>
            }
        >
            <h3 ref={headingRef} id={headingId} tabIndex={-1} aria-describedby={view === 'write' ? undefined : aboutId} className="text-title font-semibold text-primary outline-none">
                {t(headingKey)}
            </h3>
            {view === 'check' && preview && (
                <>
                    <div id={aboutId} className="flex flex-col gap-1 text-small text-secondary">
                        {/* After `way_out` neither line holds: the standing line says what is left. */}
                        {unsent !== 'way_out' && <p>{t(canSend ? 'reportFlow.sendNote' : 'reportFlow.notSentHere')}</p>}
                        {attached && <p>{preview.omitted > 0 ? t('reportFlow.attachedOmitted', { count: preview.omitted }) : t('reportFlow.attached')}</p>}
                        {preview.attachment === 'unavailable' && <p>{t('reportFlow.attachUnavailable')}</p>}
                        {/* A crash report starts from a text the app put in, with or without the diagnostics. */}
                        {crashError && <p>{t('reportFlow.crashAdded')}</p>}
                        {attached && <p>{t('reportFlow.whatIsAdded')}</p>}
                        {!crashError && !attached && <p>{t('reportFlow.nothingAdded')}</p>}
                    </div>
                    <div
                        data-testid="report-preview"
                        role="region"
                        aria-labelledby={headingId}
                        // A Tab stop, so that the arrow keys scroll the dialog's body with a long report.
                        tabIndex={0}
                        className="select-text whitespace-pre-wrap break-words rounded-lg border border-subtle bg-sunken p-4 text-small text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                    >
                        {preview.text}
                    </div>
                </>
            )}
            {view === 'github' && (
                <div id={aboutId} className="flex flex-col gap-3 text-body text-secondary">
                    <p>{t('reportFlow.githubNotice')}</p>
                    <p>{t('reportFlow.githubContent')}</p>
                    {crashError && <p>{t('reportFlow.crashAdded')}</p>}
                </div>
            )}
            {sent && (
                <div id={aboutId} className="flex flex-col gap-1">
                    <p className="text-small font-semibold text-secondary">{t('reportFlow.refLabel')}</p>
                    <p data-testid="report-ref" className="select-text text-heading font-semibold text-primary">{sent.ref}</p>
                    <p className="text-small text-secondary">{t('reportFlow.refHint')}</p>
                </div>
            )}
            {view === 'write' && (
                <>
                    <div className="flex flex-col gap-1">
                        <span id={`${fieldId}-kind`} className="text-small font-semibold text-secondary">{t('reportFlow.kindLabel')}</span>
                        <div role="radiogroup" aria-labelledby={`${fieldId}-kind`} aria-describedby={building ? statusId : undefined} className="flex flex-wrap gap-x-6 gap-y-2">
                            {REPORT_KINDS.map((kind) => (
                                <label key={kind} className="flex cursor-pointer items-center gap-2">
                                    <input
                                        type="radio"
                                        name={`${fieldId}-kind`}
                                        checked={draft.kind === kind}
                                        disabled={building}
                                        onChange={() => change({ kind, attach: attachByDefault(kind) })}
                                        className="h-4 w-4 accent-accent"
                                    />
                                    {t(`reportFlow.kind.${kind}`)}
                                </label>
                            ))}
                        </div>
                    </div>
                    <div className="flex flex-col gap-1">
                        <label htmlFor={`${fieldId}-area`} className="text-small font-semibold text-secondary">{t('reportFlow.areaLabel')}</label>
                        <Select id={`${fieldId}-area`} value={draft.area} disabled={building} aria-describedby={building ? statusId : undefined} onChange={(e) => change({ area: e.target.value as ReportArea })}>
                            {REPORT_AREAS.map((area) => <option key={area} value={area}>{t(`reportFlow.area.${area}`)}</option>)}
                        </Select>
                    </div>
                    <Textarea
                        ref={textRef}
                        label={t(draft.kind === 'idea' ? 'reportFlow.ideaLabel' : 'reportFlow.textLabel')}
                        value={draft.text}
                        onChange={(e) => change({ text: e.target.value })}
                        hint={t('reportFlow.textHint')}
                        error={textError}
                        countMax={TEXT_MAX}
                        countedText={draft.text.trim()}
                        disabled={building}
                        aria-describedby={building ? statusId : undefined}
                        autoComplete="off"
                        aria-required
                    />
                    <div className="flex flex-col gap-1">
                        <label htmlFor={`${fieldId}-contact`} className="text-small font-semibold text-secondary">{t('reportFlow.contactLabel')}</label>
                        <Input
                            ref={contactRef}
                            id={`${fieldId}-contact`}
                            value={draft.contact}
                            onChange={(e) => change({ contact: e.target.value })}
                            autoComplete="off"
                            aria-invalid={contactError ? true : undefined}
                            disabled={building}
                            aria-describedby={joinIds(building && statusId, contactError && `${fieldId}-contact-error`, `${fieldId}-contact-hint`)}
                            className={contactError && 'border border-semantic-danger'}
                        />
                        {contactError && <p id={`${fieldId}-contact-error`} className="text-small text-semantic-danger">{contactError}</p>}
                        <p id={`${fieldId}-contact-hint`} className="text-caption text-muted">{t('reportFlow.contactHint')}</p>
                    </div>
                    <div className="flex flex-col gap-1">
                        <label className="flex cursor-pointer items-center gap-2">
                            <input
                                type="checkbox"
                                checked={draft.attach}
                                disabled={building}
                                onChange={(e) => change({ attach: e.target.checked })}
                                aria-describedby={joinIds(building && statusId, `${fieldId}-attach-hint`)}
                                className="h-4 w-4 accent-accent"
                            />
                            {t('reportFlow.attach')}
                        </label>
                        <p id={`${fieldId}-attach-hint`} className="text-caption text-muted">{t('reportFlow.attachHint')}</p>
                    </div>
                </>
            )}
        </Modal>
    );
}
