import { useCallback, useEffect, useRef } from 'react';
import { useAppStore } from '../../store/appStore';
import { useTranslation } from '../../i18n';
import { useFeatureActive } from '../../design/featureActive';
import { copyImageToClipboard, copyVideoToClipboard } from '../../utils/clipboard';
import { clientLog, breadcrumbCode } from '../../utils/clientLog';
import { isShortcutLetter } from '../../utils/shortcutKey';
import { useInlineToast } from '../common/useInlineToast';

/** The kinds of media that can be copied. */
export type CopyableMediaType = 'picture' | 'video' | 'voice';

/**
 * Whether Ctrl+C copies: `true` / `false`, or a function asked at each key press (an inline chat
 * video copies only while it fills the window or the screen).
 */
export type CopyShortcutGate = boolean | (() => boolean);

/**
 * The one copy of media to the clipboard: `copy()`, its result toast, and the window-level Ctrl+C
 * listener. `useMediaActions` builds on it; a viewer that only needs the shortcut uses it directly.
 *
 * A picture is written to the clipboard as PNG by the page; a video or voice file is put there by
 * the backend. Either result shows a toast (`toastMessage`, drawn by `MediaActionToast`); a failure
 * also leaves a `media_playback` breadcrumb (`phase: 'copy'`, the kind and the error's class).
 *
 * `copy()` does nothing unless golden finger is on and a media item is given. The listener is on
 * `window`, so the shortcut works whichever child has focus (player controls, buttons). It acts only
 * while the feature that owns the viewer is shown (a kept-mounted Messages hidden behind Blogs or
 * Memories must not copy its hidden picture), while `shortcut` allows it, and while no text is
 * selected (Ctrl+C then copies that text as usual).
 */
export function useClipboardShortcut(
    mediaSrc: string | undefined,
    mediaType: CopyableMediaType | undefined,
    shortcut: CopyShortcutGate = true,
) {
    const goldenFingerActive = useAppStore(s => s.goldenFingerActive);
    const featureActive = useFeatureActive();
    const { t } = useTranslation();
    const { message: toastMessage, show: showToast } = useInlineToast();

    const copy = useCallback(() => {
        if (!goldenFingerActive || !mediaSrc || !mediaType) return;
        const copied = mediaType === 'picture' ? copyImageToClipboard(mediaSrc) : copyVideoToClipboard(mediaSrc);
        copied
            .then(() => showToast(t('about.goldenFingerCopied')))
            .catch((err: unknown) => {
                // Keep the reason (proxy 403/502, clipboard permission…) for diagnostics.
                console.warn(`[clipboard] ${mediaType} copy failed`, { error: String(err) });
                clientLog('media_playback', { phase: 'copy', kind: mediaType, outcome: 'failed', error_type: breadcrumbCode(err) });
                showToast(t('about.goldenFingerCopyFailed'));
            });
    }, [goldenFingerActive, mediaSrc, mediaType, showToast, t]);

    // The latest gate, read at each key press.
    const gateRef = useRef(shortcut);
    useEffect(() => { gateRef.current = shortcut; }, [shortcut]);
    const listening = shortcut !== false;

    // Window-level Ctrl+C listener
    useEffect(() => {
        if (!listening || !featureActive || !goldenFingerActive || !mediaSrc || !mediaType) return;

        const handleKeyDown = (e: KeyboardEvent) => {
            if (!e.ctrlKey || e.shiftKey || e.altKey || !isShortcutLetter(e, 'c')) return;
            const gate = gateRef.current;
            if (typeof gate === 'function' && !gate()) return;
            if (window.getSelection()?.isCollapsed === false) {
                clientLog('media_playback', { phase: 'copy', kind: mediaType, outcome: 'left_to_selection' });
                return;
            }
            e.preventDefault();
            copy();
        };

        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [listening, featureActive, goldenFingerActive, mediaSrc, mediaType, copy]);

    return { toastMessage, copy };
}
