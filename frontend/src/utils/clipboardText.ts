/** A clipboard that has not answered after this long counts as a failed copy. */
export const CLIPBOARD_TIMEOUT_MS = 5_000;

export type ClipboardTextOutcome = 'copied' | 'failed' | 'timeout';

/**
 * Writes `text` to the clipboard and says what became of it: `copied`, `failed` (refused, or no
 * clipboard at all) or `timeout` (no answer within `CLIPBOARD_TIMEOUT_MS`; a later answer is
 * ignored). Never throws and logs nothing: the caller says and logs the outcome.
 */
export async function writeClipboardText(text: string): Promise<ClipboardTextOutcome> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<'timeout'>((resolve) => { timer = setTimeout(() => resolve('timeout'), CLIPBOARD_TIMEOUT_MS); });
    try {
        return await Promise.race([navigator.clipboard.writeText(text).then(() => 'copied' as const), limit]);
    } catch {
        return 'failed';
    } finally {
        clearTimeout(timer);
    }
}
