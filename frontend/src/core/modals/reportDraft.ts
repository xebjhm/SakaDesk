/** What the person is writing in the report dialog, kept in memory for this run of the app. */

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

/** Forgets one draft: its report was sent. */
export function forgetDraft(crashError = ''): void {
    drafts.delete(crashError);
}

/** Forgets every draft. */
export function clearDrafts(): void {
    drafts.clear();
}
