import { useCallback, useEffect, type RefObject } from 'react';
import { useAppStore } from '../../store/appStore';
import { useFeatureActive } from '../../design/featureActive';
import { topDialog } from '../../design/dialog/dialogStack';
import { formatDownloadFilename } from '../../utils/classnames';
import { downloadMedia } from '../../utils/download';
import { isShortcutLetter } from '../../utils/shortcutKey';
import { leavesKeyToField } from './playerKeys';
import { useClipboardShortcut, type CopyableMediaType, type CopyShortcutGate } from './useClipboardShortcut';

/** True while golden finger is on: the copy and download actions are offered. */
export function useMediaActionsActive(): boolean {
    return useAppStore(s => s.goldenFingerActive);
}

/** Save `src` under its dated name (`formatDownloadFilename`: the message's date, then the file's own name). */
export function saveMedia(src: string, timestamp?: string): void {
    downloadMedia(src, formatDownloadFilename(src, timestamp));
}

/** The media the actions act on. */
export interface MediaActionTarget {
    src: string;
    type: CopyableMediaType;
    /** Raw ISO timestamp of the message, for the download filename's date prefix. */
    timestamp?: string;
}

export interface MediaActionOptions {
    /** Ctrl+C copies the media (see `CopyShortcutGate`). Default: no shortcut. */
    copyKey?: CopyShortcutGate;
    /** D downloads the media. Default: no shortcut. */
    downloadKey?: boolean;
    /**
     * The element the media is shown in, for the D key's guards: the player's own sliders keep
     * their keys, and a dialog the element is not in owns the key.
     */
    box?: RefObject<Element | null>;
}

export interface MediaActions {
    /** Golden finger is on: show the Download / Copy controls. */
    active: boolean;
    /** Save the media under its dated name; nothing without a media item. */
    download: () => void;
    /** Copy the media to the clipboard and show the result; nothing while golden finger is off. */
    copy: () => void;
    /** The copy result's toast, or null (draw it with `MediaActionToast`). */
    toastMessage: string | null;
}

/**
 * The copy and download actions of one media item, shared by every viewer and player: whether
 * they are offered (golden finger), `download()`, `copy()` with its toast and failure breadcrumb
 * (`useClipboardShortcut`), and the optional shortcuts.
 *
 * The D key (`downloadKey`) acts only while golden finger is on and the owning feature is shown. It
 * is left alone when Ctrl, Alt or Meta is held, when another handler took the key, when it is typed
 * in a field or menu (`leavesKeyToField`), and when a dialog that does not hold `box` owns the keys.
 */
export function useMediaActions(media: MediaActionTarget | null | undefined, options: MediaActionOptions = {}): MediaActions {
    const { copyKey = false, downloadKey = false, box } = options;
    const active = useMediaActionsActive();
    const featureActive = useFeatureActive();
    const src = media?.src;
    const timestamp = media?.timestamp;
    const { toastMessage, copy } = useClipboardShortcut(src, media?.type, copyKey);

    const download = useCallback(() => {
        if (src) saveMedia(src, timestamp);
    }, [src, timestamp]);

    useEffect(() => {
        if (!downloadKey || !active || !featureActive || !src) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey || !isShortcutLetter(e, 'd')) return;
            const el = e.target instanceof Element ? e.target : null;
            const boxEl = box?.current ?? null;
            if (leavesKeyToField(el, e.key, boxEl)) return;
            if (boxEl) {
                // A dialog the media is not in owns the keys: one the key was typed in, or the top one.
                const host = el?.closest('[role="dialog"], [aria-modal="true"]');
                const top = topDialog()?.node();
                if ((host && !host.contains(boxEl)) || (top && !top.contains(boxEl))) return;
            }
            e.preventDefault();
            download();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [downloadKey, active, featureActive, src, box, download]);

    return { active, download, copy, toastMessage };
}
