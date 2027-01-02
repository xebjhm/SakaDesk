/** The report dialog's requests to `/api/report` (`backend/api/report.py`). Nothing here logs. */
import type { ReportDraft } from './reportDraft';

/** An unanswered request is given up after this long. */
export const REPORT_TIMEOUT_MS = 15_000;

/** The codes `POST /api/report/preview` refuses with. */
const REFUSAL_CODES = [
    'invalid_kind', 'invalid_area', 'invalid_locale', 'invalid_request',
    'text_required', 'text_too_long', 'contact_too_long', 'too_large', 'redaction_unavailable',
] as const;

/** Why a request brought nothing usable: no answer in time, no connection, or an answer that is not understood. */
type RequestFailure = 'timeout' | 'unreachable' | 'bad_answer';
export type PreviewRefusal = (typeof REFUSAL_CODES)[number] | RequestFailure;
export type FileFailure = RequestFailure;

/** Every address the backend gives for posting starts like this; anything else is not opened. */
const GITHUB = 'https://github.com/';

/** `attached`: the report holds the diagnostics; `none`: not asked for; `unavailable`: asked for, but left out. */
const ATTACHMENT_STATES = ['attached', 'none', 'unavailable'] as const;
export type AttachmentState = (typeof ATTACHMENT_STATES)[number];

/**
 * A kept report. `text` is the readable form of `body`, both exactly as the backend returned them.
 * `attachmentCause`: the backend's code for why the diagnostics are `unavailable`, else null.
 * `omitted`: how many older error entries and trail lines were left out of the diagnostics.
 */
export interface ReportPreview {
    id: string;
    body: string;
    text: string;
    canSend: boolean;
    githubUrl: string;
    attachment: AttachmentState;
    attachmentCause: string | null;
    omitted: number;
}

export type PreviewResult =
    | { outcome: 'ok'; preview: ReportPreview }
    | { outcome: 'refused'; reason: PreviewRefusal }
    | { outcome: 'cancelled' };

export type FileResult =
    | { outcome: 'ok' }
    | { outcome: 'expired' }
    | { outcome: 'failed'; reason: FileFailure }
    | { outcome: 'cancelled' };

/** `ref`: the reference as the backend returned it. */
export type SendResult =
    | { outcome: 'sent'; ref: string }
    | { outcome: 'later' | 'way_out' | 'expired' }
    | { outcome: 'failed'; reason: RequestFailure };

type Failure = { outcome: 'failed'; reason: 'timeout' | 'unreachable' } | { outcome: 'cancelled' };

/** Runs one request to the end of its body, given up on `cancel` or after {@link REPORT_TIMEOUT_MS}. */
async function request<T>(cancel: AbortSignal, run: (signal: AbortSignal) => Promise<T>): Promise<T | Failure> {
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (cancel.aborted) abort();
    cancel.addEventListener('abort', abort);
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; abort(); }, REPORT_TIMEOUT_MS);
    try {
        const result = await run(controller.signal);
        return cancel.aborted ? { outcome: 'cancelled' } : result;
    } catch {
        if (cancel.aborted) return { outcome: 'cancelled' };
        return { outcome: 'failed', reason: timedOut ? 'timeout' : 'unreachable' };
    } finally {
        clearTimeout(timer);
        cancel.removeEventListener('abort', abort);
    }
}

function parseObject(text: string): Record<string, unknown> {
    try {
        const value: unknown = JSON.parse(text);
        return value !== null && typeof value === 'object' ? value as Record<string, unknown> : {};
    } catch {
        return {};
    }
}

/** `POST /api/report/preview`. An answer without a whole report counts as a refusal. */
export async function requestPreview(draft: ReportDraft, locale: string, cancel: AbortSignal): Promise<PreviewResult> {
    const result = await request<PreviewResult>(cancel, async (signal) => {
        const res = await fetch('/api/report/preview', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...draft, locale }),
            signal,
        });
        const answer = parseObject(await res.text());
        if (!res.ok) {
            const reason = REFUSAL_CODES.find((code) => code === answer.code) ?? 'bad_answer';
            return { outcome: 'refused', reason };
        }
        const { id, body, text, can_send: canSend, github_url: githubUrl, attachment_cause: attachmentCause, omitted } = answer;
        const attachment = ATTACHMENT_STATES.find((state) => state === answer.attachment);
        if (typeof id !== 'string' || !id || typeof body !== 'string' || typeof text !== 'string' || !text
            || typeof canSend !== 'boolean' || typeof githubUrl !== 'string' || !githubUrl.startsWith(GITHUB)
            || !attachment || (attachmentCause !== null && typeof attachmentCause !== 'string') || typeof omitted !== 'number') {
            return { outcome: 'refused', reason: 'bad_answer' };
        }
        return { outcome: 'ok', preview: { id, body, text, canSend, githubUrl, attachment, attachmentCause, omitted } };
    });
    return result.outcome === 'failed' ? { outcome: 'refused', reason: result.reason } : result;
}

/** The address of the kept report as a `.txt` attachment. */
export const reportFileUrl = (id: string): string => `/api/report/file/${id}`;

/**
 * Whether the kept report can still be saved. The save itself opens {@link reportFileUrl} in a
 * hidden frame, whose failure nobody would see, so the file is asked for once before that.
 */
export async function checkReportFile(id: string, cancel: AbortSignal): Promise<FileResult> {
    return request<FileResult>(cancel, async (signal) => {
        const res = await fetch(reportFileUrl(id), { signal });
        // Read to the end: an unread body would hold the connection.
        const text = await res.text();
        if (res.ok) return { outcome: 'ok' };
        if (res.status === 404 && parseObject(text).code === 'expired') return { outcome: 'expired' };
        return { outcome: 'failed', reason: 'bad_answer' };
    });
}

/**
 * `POST /api/report/send`: the backend sends the bytes it kept under `id`. It cannot be cancelled:
 * the caller learns what became of it also after the dialog is gone. The backend gives up on its
 * receiver before {@link REPORT_TIMEOUT_MS}, so `failed` means that the app's own backend did not
 * answer usefully. `sent` without a reference is `way_out`: nothing shows that the report arrived.
 */
export async function sendReport(id: string): Promise<SendResult> {
    const result = await request<SendResult>(new AbortController().signal, async (signal) => {
        const res = await fetch('/api/report/send', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id }),
            signal,
        });
        const { outcome, ref } = parseObject(await res.text());
        if (res.ok) {
            if (outcome === 'sent') return typeof ref === 'string' && ref ? { outcome, ref } : { outcome: 'way_out' };
            if (outcome === 'later' || outcome === 'way_out' || outcome === 'expired') return { outcome };
        }
        return { outcome: 'failed', reason: 'bad_answer' };
    });
    // Its signal is never aborted; the type of `request` does not know that.
    return result.outcome === 'cancelled' ? { outcome: 'failed', reason: 'unreachable' } : result;
}
