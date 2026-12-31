/** The app usage requests to `/api/usage-notes` (`backend/api/usage_notes.py`). Nothing here logs. */

/** An unanswered request is given up after this long. */
export const USAGE_TIMEOUT_MS = 15_000;

export interface UsageStatus {
    /** Whether notes exist at all in this build; without it nothing about them is shown. */
    available: boolean;
    on: boolean;
    /** The invitation is due and unanswered. */
    invite: boolean;
    /** Notes sent earlier are still to be deleted. */
    forgetWaiting: boolean;
    /** The stored choice could not be read: it counts as off. */
    unreadable: boolean;
}

/** One note, in the fields the page reads out. */
export interface UsageNote {
    schema: number;
    /** An ISO week in UTC, `2026-W53`. */
    week: string;
    /** `null` until the note is made. */
    id: string | null;
    version: string;
    windows: string;
    language: string;
    features: string[];
    problems: string[];
    /** The whole note as the backend gave it, laid out for reading: also a field this page does not know. */
    json: string;
}

/** What a page can say it used. The switches (blog backup and so on) are read by the backend itself. */
export type UsageFeature = 'chats' | 'blogs' | 'search' | 'memories' | 'recap' | 'translation' | 'transcription';
export type UsageEntry = { feature: UsageFeature } | { problem: 'page_crash' };

/** `unavailable`: the build has no receiver (any more). `failed`: refused, or an answer that is not understood. */
export type UsageFailure = 'timeout' | 'unreachable' | 'unavailable' | 'failed';
export type UsageResult<T> =
    | { outcome: 'ok'; value: T }
    | { outcome: 'failed'; reason: UsageFailure }
    | { outcome: 'cancelled' };

const isObject = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value);
const isStrings = (value: unknown): value is string[] =>
    Array.isArray(value) && value.every((item) => typeof item === 'string');

function readStatus(answer: Record<string, unknown>): UsageStatus | null {
    const { available, on, invite, forget_waiting: forgetWaiting, unreadable } = answer;
    if (typeof available !== 'boolean' || typeof on !== 'boolean' || typeof invite !== 'boolean'
        || typeof forgetWaiting !== 'boolean' || typeof unreadable !== 'boolean') return null;
    return { available, on, invite, forgetWaiting, unreadable };
}

function readNote(value: unknown): UsageNote | null {
    if (!isObject(value)) return null;
    const { schema, week, id, version, windows, language, features, problems } = value;
    if (typeof schema !== 'number' || typeof week !== 'string' || (id !== null && typeof id !== 'string')
        || typeof version !== 'string' || typeof windows !== 'string' || typeof language !== 'string'
        || !isStrings(features) || !isStrings(problems)) return null;
    return { schema, week, id, version, windows, language, features, problems, json: JSON.stringify(value, null, 2) };
}

/** A list with one note that cannot be read is refused whole: the page never shows a part as all. */
function readSent(answer: Record<string, unknown>): UsageNote[] | null {
    if (!Array.isArray(answer.notes)) return null;
    const notes = answer.notes.map(readNote);
    return notes.every((note): note is UsageNote => note !== null) ? notes : null;
}

/** Runs one request to the end of its body, given up on `cancel` or after {@link USAGE_TIMEOUT_MS}. */
async function request<T>(
    path: string,
    read: (answer: Record<string, unknown>) => T | null,
    { body, cancel }: { body?: unknown; cancel?: AbortSignal } = {},
): Promise<UsageResult<T>> {
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (cancel?.aborted) abort();
    cancel?.addEventListener('abort', abort);
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; abort(); }, USAGE_TIMEOUT_MS);
    try {
        const res = await fetch(`/api/usage-notes/${path}`, {
            ...(body === undefined ? {} : {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            }),
            signal: controller.signal,
        });
        const answer: unknown = await res.json().catch((e: unknown) => {
            // Given up while the body was read: not an answer without JSON.
            if (controller.signal.aborted) throw e;
            return null;
        });
        if (cancel?.aborted) return { outcome: 'cancelled' };
        if (!res.ok) {
            const unavailable = res.status === 409 && isObject(answer)
                && (answer.code === 'unavailable' || answer.detail === 'unavailable');
            return { outcome: 'failed', reason: unavailable ? 'unavailable' : 'failed' };
        }
        const value = isObject(answer) ? read(answer) : null;
        return value === null ? { outcome: 'failed', reason: 'failed' } : { outcome: 'ok', value };
    } catch {
        if (cancel?.aborted) return { outcome: 'cancelled' };
        return { outcome: 'failed', reason: timedOut ? 'timeout' : 'unreachable' };
    } finally {
        clearTimeout(timer);
        cancel?.removeEventListener('abort', abort);
    }
}

export const fetchUsageStatus = () => request('status', readStatus);

/** This week's note so far, as it would be sent. */
export const fetchUsagePreview = (cancel: AbortSignal) => request('preview', (answer) => readNote(answer.note), { cancel });

/** The notes sent that can still exist on the receiver, newest first. */
export const fetchUsageSent = (cancel: AbortSignal) => request('sent', readSent, { cancel });

/** `schema`: the one of the note that was on screen when the person turned this on. */
export const postUsageOn = (schema: number) => request('switch', readStatus, { body: { on: true, schema } });
export const postUsageOff = () => request('switch', readStatus, { body: { on: false } });
export const postUsageDelete = () => request('delete', readStatus, { body: {} });
export const postInviteLater = () => request('invite', readStatus, { body: { answer: 'later' } });

/** Tells the backend that something was used or happened. A failure is ignored: nothing depends on it. */
export async function postUsageUse(entry: UsageEntry): Promise<void> {
    // The answer has no body, so it counts as `failed`; nobody reads the result.
    await request('use', () => null, { body: entry });
}
