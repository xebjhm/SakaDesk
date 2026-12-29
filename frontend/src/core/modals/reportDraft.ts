/**
 * What the report dialog keeps in memory for this run of the app: what the person is writing, and
 * what became of a report whose dialog was closed while it was being sent.
 */

/** `kind` and `area` codes of the report payload (`backend/services/report_payload.py`). */
export const REPORT_KINDS = ['problem', 'idea'] as const;
export const REPORT_AREAS = ['messages', 'blogs', 'memories', 'backup', 'sign_in', 'app', 'other'] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];
export type ReportArea = (typeof REPORT_AREAS)[number];

export interface ReportDraft {
    kind: ReportKind;
    area: ReportArea;
    text: string;
    contact: string;
}

/**
 * The drafts by crash text, `''` for the dialog opened from the menu: a crash report starts from
 * the crash text, and must not replace or join what the person wrote elsewhere.
 */
const drafts = new Map<string, ReportDraft>();

/** The kept draft, else a new one, whose text is the crash text (empty without a crash). */
export function readDraft(crashError = ''): ReportDraft {
    return drafts.get(crashError) ?? { kind: 'problem', area: 'other', text: crashError, contact: '' };
}

export function keepDraft(draft: ReportDraft, crashError = ''): void {
    drafts.set(crashError, draft);
}

/** Forgets `draft`, whose report was sent. One changed since then is another draft, and stays. */
export function forgetDraft(draft: ReportDraft, crashError = ''): void {
    if (drafts.get(crashError) === draft) drafts.delete(crashError);
}

/** `unknown`: no answer that says the report arrived, or none yet. */
export type LeftSend = { outcome: 'unknown' } | { outcome: 'sent'; ref: string };

/** The sends whose dialog was closed, by crash text as the drafts, until an opening has told of them. */
const leftSends = new Map<string, LeftSend>();

/** The dialog was closed while a send was on its way. An arrival nobody has seen yet is kept. */
export function leaveSend(crashError = ''): void {
    if (!leftSends.has(crashError)) leftSends.set(crashError, { outcome: 'unknown' });
}

/** A send arrived after its dialog was closed. */
export function arrivedAfterClose(ref: string, crashError = ''): void {
    leftSends.set(crashError, { outcome: 'sent', ref });
}

/** What the next opening tells of an earlier send; each is given once. */
export function takeLeftSend(crashError = ''): LeftSend | undefined {
    const left = leftSends.get(crashError);
    leftSends.delete(crashError);
    return left;
}

/** Forgets every draft and every left send. */
export function clearDrafts(): void {
    drafts.clear();
    leftSends.clear();
}
