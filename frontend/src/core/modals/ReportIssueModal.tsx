import { useEffect, useId, useRef, useState } from 'react';
import { Bug } from 'lucide-react';
import i18n, { SUPPORTED_LANGUAGES, useTranslation } from '../../i18n';
import { Modal, Button, Input, Select, Textarea } from '../../design/primitives';
import { logReport } from '../../design/dialog/dialogLog';
import { openDownloadUrl } from '../../utils/download';
import { cn } from '../../utils/classnames';
import { checkReportFile, reportFileUrl, requestPreview, type PreviewRefusal, type ReportPreview } from './reportApi';
import { keepDraft, readDraft, REPORT_AREAS, REPORT_KINDS, type ReportArea, type ReportDraft } from './reportDraft';

/** The backend's limits (`report_payload.MAX_TEXT_CHARS`, `MAX_CONTACT_CHARS`), in code points. */
const TEXT_MAX = 4000;
const CONTACT_MAX = 200;

interface ReportIssueModalProps {
    isOpen: boolean;
    onClose: () => void;
    /** Not read: the report does not say which screen was open. */
    currentScreen?: string;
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
 * "Report a problem", in two steps: the person writes, then reads the whole report before anything
 * is done with it. Nothing is sent from here: the report can be copied or saved as a file.
 *
 * - Step two shows `text` as the backend rendered it from the kept report, the same words Copy and
 *   the saved file hold. The dialog composes no version of its own.
 * - A refused preview shows nothing to copy or save: the person stays at step one, with a line under
 *   the field when it can be changed there, else one line without a cause.
 * - The draft (text and contact included) outlives closing the dialog, until the app is closed.
 *   The preview does not: each opening starts at step one.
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
    const [busy, setBusy] = useState<'preview' | 'save' | null>(null);
    const [refusal, setRefusal] = useState<PreviewRefusal | null>(null);
    /** Key of the line in the status region. */
    const [status, setStatus] = useState<string | null>(null);
    /** A new object each time, so that asking for the same place twice moves focus twice. */
    const [focusRequest, setFocusRequest] = useState<{ to: FocusTarget } | null>(null);
    const headingRef = useRef<HTMLHeadingElement>(null);
    const textRef = useRef<HTMLTextAreaElement>(null);
    const contactRef = useRef<HTMLInputElement>(null);
    /** The report on screen, for work that finishes after the person has left step two. */
    const shownRef = useRef<ReportPreview | null>(null);
    shownRef.current = preview;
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

    const change = (part: Partial<ReportDraft>) => {
        const next = { ...draft, ...part };
        keepDraft(next, crashError);
        setDraft(next);
        setRefusal(null);
    };

    const showStep = (next: ReportPreview | null, line: string | null = null) => {
        setPreview(next);
        setStatus(line);
        setFocusRequest({ to: 'heading' });
    };

    const refuse = (reason: PreviewRefusal) => {
        logReport('preview_refused', reason);
        const inField = FIELD_REFUSALS[reason];
        if (!inField) {
            setStatus('reportFlow.unavailable');
            return;
        }
        setRefusal(reason);
        setFocusRequest({ to: inField.field });
    };

    const next = async () => {
        if (busy) return;
        setStatus(null);
        setRefusal(null);
        const known = refusalOf(draft);
        if (known) {
            refuse(known);
            return;
        }
        setBusy('preview');
        // The language on screen: anything else i18next was given falls back to English.
        const locale = i18n.language in SUPPORTED_LANGUAGES ? i18n.language : 'en';
        const result = await requestPreview(draft, locale, closingRef.current.signal);
        if (result.outcome === 'cancelled') {
            logReport('dropped', 'preview');
            return;
        }
        setBusy(null);
        if (result.outcome === 'refused') {
            refuse(result.reason);
            return;
        }
        logReport('preview_built');
        showStep(result.preview);
    };

    const back = () => {
        logReport('back');
        // A save still on its way is dropped when it answers; it must not hold step one.
        setBusy(null);
        showStep(null);
    };

    const copy = async (shown: ReportPreview) => {
        // Emptied first: the same line set again would not be announced again.
        setStatus(null);
        let copied = true;
        try {
            await navigator.clipboard.writeText(shown.text);
        } catch {
            copied = false;
        }
        logReport(copied ? 'copied' : 'copy_failed');
        if (shownRef.current === shown) setStatus(copied ? 'reportFlow.copied' : 'reportFlow.copyFailed');
    };

    const save = async (shown: ReportPreview) => {
        if (busy) return;
        setStatus(null);
        setBusy('save');
        const result = await checkReportFile(shown.id, closingRef.current.signal);
        if (result.outcome !== 'cancelled') setBusy((now) => (now === 'save' ? null : now));
        if (result.outcome === 'cancelled' || shownRef.current !== shown) {
            logReport('dropped', 'save');
            return;
        }
        if (result.outcome === 'expired') {
            logReport('preview_expired', 'save');
            showStep(null, 'reportFlow.expired');
            return;
        }
        if (result.outcome === 'failed') {
            logReport('save_failed', result.reason);
            setStatus('reportFlow.saveFailed');
            return;
        }
        openDownloadUrl(reportFileUrl(shown.id));
        // The webview does not say whether the person keeps the file.
        logReport('save_opened');
        setStatus('reportFlow.saveOpened');
    };

    const inField = refusal ? FIELD_REFUSALS[refusal] : undefined;
    const textError = inField?.field === 'text' ? t(inField.messageKey) : undefined;
    const contactError = inField?.field === 'contact' ? t(inField.messageKey) : undefined;

    return (
        <Modal scope="brand" icon={<Bug />} isOpen onClose={onClose} title={t('reportFlow.title')} closeLabel={t('common.close')} logId="report_issue" className="max-w-lg"
            bodyClassName="flex flex-col gap-6"
            footer={
                <div className="flex w-full flex-col">
                    {/* Always there, in both steps: a live region must exist before its text does. */}
                    <p role="status" className={cn('text-small text-secondary', status && 'mb-3')}>{status && t(status)}</p>
                    {/* Keyed: a button of one step must not become a button of the other under a double press. */}
                    {preview ? (
                        <div key="check" className="flex flex-wrap items-center justify-end gap-2">
                            <Button variant="ghost" className="mr-auto" onClick={back}>{t('reportFlow.back')}</Button>
                            <Button variant="secondary" loading={busy === 'save'} onClick={() => void save(preview)}>{t('reportFlow.save')}</Button>
                            <Button variant="primary" onClick={() => void copy(preview)}>{t('reportFlow.copy')}</Button>
                        </div>
                    ) : (
                        <div key="write" className="flex flex-wrap items-center justify-end gap-2">
                            <Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
                            <Button variant="primary" loading={busy === 'preview'} onClick={() => void next()}>{t('reportFlow.next')}</Button>
                        </div>
                    )}
                </div>
            }
        >
            <h3 ref={headingRef} tabIndex={-1} className="text-title font-semibold text-primary outline-none">
                {t(preview ? 'reportFlow.checkHeading' : 'reportFlow.writeHeading')}
            </h3>
            {preview ? (
                <>
                    <div className="flex flex-col gap-1 text-small text-secondary">
                        <p>{t('reportFlow.notSentHere')}</p>
                        {/* Not said of a crash report: the app did put the crash text in that one. */}
                        {!crashError && <p>{t('reportFlow.nothingAdded')}</p>}
                    </div>
                    <div data-testid="report-preview" className="whitespace-pre-wrap break-words rounded-lg border border-subtle bg-sunken p-4 text-small text-primary">
                        {preview.text}
                    </div>
                </>
            ) : (
                <>
                    <div className="flex flex-col gap-1">
                        <span id={`${fieldId}-kind`} className="text-small font-semibold text-secondary">{t('reportFlow.kindLabel')}</span>
                        <div role="radiogroup" aria-labelledby={`${fieldId}-kind`} className="flex flex-wrap gap-x-6 gap-y-2">
                            {REPORT_KINDS.map((kind) => (
                                <label key={kind} className="flex cursor-pointer items-center gap-2">
                                    <input
                                        type="radio"
                                        name={`${fieldId}-kind`}
                                        checked={draft.kind === kind}
                                        onChange={() => change({ kind })}
                                        className="h-4 w-4 accent-accent"
                                    />
                                    {t(`reportFlow.kind.${kind}`)}
                                </label>
                            ))}
                        </div>
                    </div>
                    <div className="flex flex-col gap-1">
                        <label htmlFor={`${fieldId}-area`} className="text-small font-semibold text-secondary">{t('reportFlow.areaLabel')}</label>
                        <Select id={`${fieldId}-area`} value={draft.area} onChange={(e) => change({ area: e.target.value as ReportArea })}>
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
                            aria-describedby={contactError ? `${fieldId}-contact-error ${fieldId}-contact-hint` : `${fieldId}-contact-hint`}
                            className={contactError && 'border border-semantic-danger'}
                        />
                        {contactError && <p id={`${fieldId}-contact-error`} className="text-small text-semantic-danger">{contactError}</p>}
                        <p id={`${fieldId}-contact-hint`} className="text-caption text-muted">{t('reportFlow.contactHint')}</p>
                    </div>
                </>
            )}
        </Modal>
    );
}
