import { clientLog, breadcrumbCode } from '../../utils/clientLog';

/** Where a text copy was asked for; logged, never the text itself. */
export type CopyTextSurface = 'message' | 'translation' | 'marked_text';

export interface CopyTextRequest {
    text: string;
    surface: CopyTextSurface;
    /** True when the text is the user's selection, false when it is the whole message. */
    selection: boolean;
}

type Listener = (request: CopyTextRequest) => void;
let listener: Listener | null = null;

/**
 * The one way to copy message text. Any surface asks here; the app's `MessageTextMenuHost`
 * (mounted once, by the shell) writes the clipboard and shows the result toast, so there is one
 * clipboard write and one toast for text. Without a host (a test, a detached view) the request is
 * dropped with a `media_playback` breadcrumb (`phase: 'copy'`, `kind: 'text'`).
 */
export function requestCopyText(request: CopyTextRequest): void {
    if (!request.text) return;
    if (!listener) {
        clientLog('media_playback', { phase: 'copy', kind: 'text', surface: request.surface, outcome: 'no_host' });
        return;
    }
    listener(request);
}

/** The host registers itself; returns the unregister function. */
export function onCopyTextRequest(next: Listener): () => void {
    listener = next;
    return () => { if (listener === next) listener = null; };
}

/** Writes `text` to the clipboard; resolves to whether it worked. Logs codes only. */
export async function writeTextToClipboard(request: CopyTextRequest): Promise<boolean> {
    const kind = request.selection ? 'text_selection' : 'text';
    try {
        await navigator.clipboard.writeText(request.text);
        clientLog('media_playback', { phase: 'copy', kind, surface: request.surface, outcome: 'copied' });
        return true;
    } catch (err: unknown) {
        clientLog('media_playback', { phase: 'copy', kind, surface: request.surface, outcome: 'failed', error_type: breadcrumbCode(err) });
        return false;
    }
}

/**
 * What "Copy text" copies for `holder`: the user's selection when it touches the holder, else
 * `whole` (by default the holder's text as shown, so with the nickname already filled in).
 */
export function textToCopy(holder: Element | null, whole?: string): { text: string; selection: boolean } {
    const picked = window.getSelection();
    if (holder && picked && !picked.isCollapsed && picked.rangeCount > 0 && picked.getRangeAt(0).intersectsNode(holder)) {
        const text = picked.toString();
        if (text.trim()) return { text, selection: true };
    }
    return { text: (whole ?? shownText(holder)).trim(), selection: false };
}

const MARKED = '[data-message-text]';
const GROUP = '[data-message-text-group]';
const textOf = (el: Element) => (el instanceof HTMLElement && el.innerText !== undefined ? el.innerText : el.textContent ?? '');

/** The marked message text under `target` (what a right-click there is about), or null. */
export function markedTextAt(target: EventTarget | null): Element | null {
    return target instanceof Element ? target.closest(MARKED) : null;
}

/** A holder's text as shown; for a piece of a group (a transcript line), every piece, one per line. */
function shownText(holder: Element | null): string {
    if (!holder) return '';
    const group = holder.closest(GROUP);
    return group ? [...group.querySelectorAll(MARKED)].map(textOf).join('\n') : textOf(holder);
}
