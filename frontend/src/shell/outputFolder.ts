import { clientLog, breadcrumbCode } from '../utils/clientLog';

/**
 * The output (archive) folder is chosen only in the native folder picker the backend runs
 * (`POST /api/settings/select-folder`, security audit 2026-11-13): a page cannot name a
 * folder, so the field that shows it is read-only. These helpers call the picker and turn
 * the backend's reason codes into i18n keys (`settings.outputDirError.<code>`).
 */

/** Reasons the backend gives for a folder it refuses or a picker that failed. */
export const OUTPUT_DIR_ERROR_CODES = [
    'invalid', 'device', 'network', 'root', 'relative', 'profile', 'app_data', 'system',
    'not_writable', 'not_picked', 'unavailable', 'timeout', 'busy', 'cooldown', 'failed',
] as const;

export type OutputDirErrorCode = typeof OUTPUT_DIR_ERROR_CODES[number];

/** The i18n key of a backend reason code; an unknown or missing code is the generic picker failure. */
export function outputDirErrorKey(code: unknown): string {
    if (typeof code === 'string' && (OUTPUT_DIR_ERROR_CODES as readonly string[]).includes(code)) {
        return `settings.outputDirError.${code}`;
    }
    return 'settings.outputDirError.failed';
}

/** What the picker gave: the chosen folder, or the i18n key of why not (both null for a cancel). */
export interface FolderPick {
    path: string | null;
    errorKey: string | null;
}

/** Open the native folder picker; resolves when it closes. Never rejects. */
export async function pickOutputFolder(): Promise<FolderPick> {
    try {
        const res = await fetch('/api/settings/select-folder', { method: 'POST' });
        if (!res.ok) {
            clientLog('output_folder_pick_failed', { reason: `http_${res.status}` });
            return { path: null, errorKey: outputDirErrorKey('failed') };
        }
        const body = (await res.json()) as { path?: unknown; error?: unknown } | null;
        if (typeof body?.path === 'string' && body.path) return { path: body.path, errorKey: null };
        if (body?.error !== undefined && body?.error !== null) {
            return { path: null, errorKey: outputDirErrorKey(body.error) };
        }
        return { path: null, errorKey: null };
    } catch (error) {
        clientLog('output_folder_pick_failed', { error_type: breadcrumbCode(error) });
        return { path: null, errorKey: outputDirErrorKey('failed') };
    }
}

/**
 * The i18n key for a refused `POST /api/settings`: the reason when the backend refused the
 * output folder (`{"detail": {"code": "output_dir_rejected", "reason": ...}}`), else the
 * generic save failure.
 */
export async function saveErrorKey(res: { json: () => Promise<unknown> }): Promise<string> {
    try {
        const body = (await res.json()) as { detail?: unknown } | null;
        const detail = body?.detail as { code?: unknown; reason?: unknown } | undefined;
        if (detail && typeof detail === 'object' && detail.code === 'output_dir_rejected') {
            return outputDirErrorKey(detail.reason);
        }
    } catch {
        // Not JSON: the generic message below.
    }
    return 'settings.saveFailed';
}

/** The longest folder path a sentence shows in full. */
const PATH_SHOWN_MAX = 48;

/** A folder path for use inside a sentence: a long one loses its middle, so the drive and the folder's own name stay. */
export function shortenPath(path: string): string {
    const chars = Array.from(path);
    if (chars.length <= PATH_SHOWN_MAX) return path;
    const head = Math.floor((PATH_SHOWN_MAX - 1) / 2);
    return `${chars.slice(0, head).join('')}…${chars.slice(-(PATH_SHOWN_MAX - 1 - head)).join('')}`;
}

/**
 * The error that Setup and the missing-folder screen show: the folder's own, else a generic save failure (both
 * save only the folder, Setup together with the blog choice). Never another reason: an output-folder refusal already arrives as the
 * folder's own key.
 */
export function setupFolderErrorKey(folderErrorKey: string | null, settingsErrorKey: string | null): string | null {
    return folderErrorKey ?? (settingsErrorKey === 'settings.saveFailed' ? settingsErrorKey : null);
}

/** Picker problems whose Settings text names the Browse button, which the missing-folder screen does not have. */
const NAMES_BROWSE: readonly OutputDirErrorCode[] = ['not_picked', 'timeout', 'busy', 'cooldown'];

/** The key that screen shows instead: the same problem, with its own button (`{{button}}`). Any other key stays. */
export function missingFolderErrorKey(errorKey: string): string {
    const code = NAMES_BROWSE.find((c) => errorKey === outputDirErrorKey(c));
    return code ? `folderMissing.pickError.${code}` : errorKey;
}
