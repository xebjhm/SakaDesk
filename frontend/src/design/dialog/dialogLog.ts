import { clientLog } from '../../utils/clientLog';

/** `surface` of the `dialog` breadcrumb, one per dialog (docs/superpowers/specs/2026-11-05-d2c-dialogs-design.md, Breadcrumbs). */
export type DialogLogId =
    | 'calendar' | 'background' | 'favorites' | 'media_gallery' | 'media_viewer' | 'blog_gallery'
    | 'member_select' | 'member_timeline' | 'about' | 'report_issue' | 'diagnostics' | 'add_service'
    | 'confirm' | 'reveal_all' | 'settings' | 'search' | 'member_profile' | 'login' | 'sync' | 'setup'
    | 'sidebar' | 'tos' | 'sent_letters' | 'letter_viewer' | 'folder_missing';

/** `surface` of the `dialog_load` breadcrumb: a data load inside a dialog. */
export type DialogLoadSurface =
    | 'calendar' | 'diagnostics' | 'blog_gallery' | 'profile_images' | 'search'
    | 'settings_blog_cache' | 'settings_blog_backup' | 'settings_update_check' | 'settings_blog_clean'
    | 'settings_blog_stats' | 'settings_ai_config' | 'settings_ai_models' | 'settings_ai_key_clear' | 'settings_ai_save'
    | 'settings_ai_cache_clear' | 'settings_ai_test' | 'settings_app_save'
    | 'settings_usage_note' | 'settings_usage_sent' | 'settings_usage_switch' | 'settings_usage_delete'
    | 'settings_media_cache' | 'settings_media_clean' | 'media_gallery_pregen'
    | 'search_status' | 'search_backup_status' | 'search_more' | 'search_members'
    | 'background_upload' | 'setup_free_space'
    | 'login' | 'login_geo' | 'login_cancel';

/** `skipped`: nothing to do (no images, a rejected file); `cancelled`: aborted or superseded. */
export type DialogLoadOutcome = 'ok' | 'error' | 'partial' | 'cancelled' | 'skipped';
/**
 * Code for why a load failed or was skipped (the AI connection test's backend codes, `unavailable`
 * for app usage notes this build cannot send, the
 * background upload's rejections, an empty result, a login whose follow-up step failed), or,
 * with `not_stored`, what else is known about a login that worked: it is held for this run only.
 * Never message text.
 */
export type DialogLoadReason = 'auth' | 'unreachable' | 'no_key' | 'failed' | 'too_large' | 'not_image' | 'empty' | 'blocked'
    | 'after_login' | 'completed' | 'not_cancelled' | 'timeout' | 'not_stored' | 'unavailable';
export type CloseReason = 'escape' | 'backdrop' | 'button';

/** One `dialog` breadcrumb. Never pass names, ids, paths or text. */
export function logDialog(surface: DialogLogId, phase: 'open' | 'close', reason?: CloseReason | 'app'): void {
    clientLog('dialog', reason === undefined ? { surface, phase } : { surface, phase, reason });
}

/** One `dialog_load` breadcrumb. Never pass names, ids, paths, queries or error text. */
export function logDialogLoad(surface: DialogLoadSurface, outcome: DialogLoadOutcome, count?: number, reason?: DialogLoadReason): void {
    clientLog('dialog_load', {
        surface,
        outcome,
        ...(count === undefined ? {} : { count }),
        ...(reason === undefined ? {} : { reason }),
    });
}

/**
 * What happened in the report dialog (opening and closing it are `dialog` breadcrumbs of
 * `report_issue`). `dropped`: the dialog was closed before a preview or a file check was answered;
 * `send_dropped`: the dialog was closed while a send was on its way (its result follows in a line
 * of its own); `send_recalled`: a later opening told of that send, `reason` being `pending` (no
 * answer yet), `sent` or `unknown`; `copy_failed` with `timeout`: the clipboard did not answer;
 * `save_opened`: the file was handed to the webview, which does not say whether it was kept;
 * `github_opened`: the address was handed over to be opened in the browser; `github_blocked`: the
 * app refused to open it (`openExternal`, whose `external_link` breadcrumb has the reason).
 */
export type ReportLogPhase =
    | 'preview_built' | 'preview_refused' | 'preview_expired' | 'back' | 'dropped'
    | 'copied' | 'copy_failed' | 'save_opened' | 'save_failed'
    | 'sent' | 'not_sent' | 'send_dropped' | 'send_recalled' | 'github_notice' | 'github_opened' | 'github_blocked';

/** One `report_flow` breadcrumb. `reason` is a refusal, outcome or failure code, or the step (`preview`, `save`, `send`) it happened in. Never pass typed text, the contact, a length, an id, the reference or a URL. */
export function logReport(phase: ReportLogPhase, reason?: string): void {
    clientLog('report_flow', reason === undefined ? { phase } : { phase, reason });
}
