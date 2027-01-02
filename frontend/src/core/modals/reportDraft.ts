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
    /** Whether the diagnostics go with the report. */
    attach: boolean;
}

/** What `attach` starts as, and becomes again each time another kind is chosen. */
export const attachByDefault = (kind: ReportKind): boolean => kind === 'problem';

/**
 * The drafts by crash text, `''` for the dialog opened from the menu: a crash report starts from
 * the crash text, and must not replace or join what the person wrote elsewhere.
 */
const drafts = new Map<string, ReportDraft>();

/**
 * The kept draft, else a new one: a problem, with the diagnostics, whose text is the crash text
 * (empty without a crash).
 */
export function readDraft(crashError = ''): ReportDraft {
    return drafts.get(crashError) ?? { kind: 'problem', area: 'other', text: crashError, contact: '', attach: attachByDefault('problem') };
}

export function keepDraft(draft: ReportDraft, crashError = ''): void {
    drafts.set(crashError, draft);
}

/** Forgets `draft`, whose report was sent. One changed since then is another draft, and stays. */
export function forgetDraft(draft: ReportDraft, crashError = ''): void {
    if (drafts.get(crashError) === draft) drafts.delete(crashError);
}

/** How a send ended. `unknown`: without an answer that says the report arrived. */
type SendEnd = { outcome: 'unknown' } | { outcome: 'sent'; ref: string };
/** A send whose dialog was closed. `pending`: it has no answer yet. */
export type LeftSend = SendEnd | { outcome: 'pending' };
type Tell = (left: LeftSend) => void;

/** The left sends nobody has been told the end of, by crash text as the drafts: one place each. */
const leftSends = new Map<string, LeftSend>();
/** The open dialogs, by crash text. */
const openings = new Map<string, Tell>();

/**
 * The dialog was closed while a send was on its way. Two sends left behind at one entry point share
 * one place (see {@link endLeftSend}).
 */
export function leaveSend(crashError = ''): void {
    if (!leftSends.has(crashError)) leftSends.set(crashError, { outcome: 'pending' });
}

/**
 * A left send ended: an open dialog of the same entry point is told now, else the next opening.
 * An arrival nobody has seen is kept: a second left send that fails after it is not told. That takes
 * a close, a reopening, an edit, a second send and a second close, and the second text is still kept
 * as the draft. A second arrival takes the place of the first.
 */
export function endLeftSend(end: SendEnd, crashError = ''): void {
    const tell = openings.get(crashError);
    if (tell) {
        leftSends.delete(crashError);
        tell(end);
        return;
    }
    if (end.outcome === 'unknown' && leftSends.get(crashError)?.outcome === 'sent') return;
    leftSends.set(crashError, end);
}

/**
 * For an opened dialog: tells at once of a left send, if there is one, and of its end when it comes.
 * An end is told once. The returned function stops it, when the dialog closes.
 */
export function watchLeftSend(tell: Tell, crashError = ''): () => void {
    openings.set(crashError, tell);
    const left = leftSends.get(crashError);
    if (left && left.outcome !== 'pending') leftSends.delete(crashError);
    if (left) tell(left);
    return () => {
        if (openings.get(crashError) === tell) openings.delete(crashError);
    };
}

/** Forgets every draft and every left send. */
export function clearDrafts(): void {
    drafts.clear();
    leftSends.clear();
}
