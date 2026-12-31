import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { announce } from '../../../design/primitives';
import { useFeatureActive } from '../../../design/featureActive';
import { Z_INDEX } from '../../../constants/zIndex';
import { useTranslation } from '../../../i18n';

/** How long the toast stays (ms), as the clipboard toasts. */
export const FAVORITE_TOAST_MS = 2000;

/** The outcome of one ★ change. A new object per change, so the same outcome again shows again. */
export interface FavoriteNotice { outcome: 'added' | 'removed' | 'failed' }

const TEXT_KEY = {
    added: 'favorites.added',
    removed: 'favorites.removed',
    failed: 'favorites.saveFailed',
} as const;

interface FavoriteToastProps {
    notice: FavoriteNotice | null;
    /** Called once the toast's time is over: clear `notice`. */
    onDone: () => void;
}

/**
 * The short toast after a favourite was added, removed or could not be saved: the dark inline toast
 * (`bg-toast`), below the chat header. It is portaled to <body> on the toast layer, so it also shows
 * over the Favourites dialog; it takes no pointer and is announced through the one announcer. Nothing
 * shows while Messages is hidden behind another feature.
 */
export const FavoriteToast: React.FC<FavoriteToastProps> = ({ notice, onDone }) => {
    const { t } = useTranslation();
    const active = useFeatureActive();
    useEffect(() => {
        if (!notice) return;
        const timer = setTimeout(onDone, FAVORITE_TOAST_MS);
        return () => clearTimeout(timer);
    }, [notice, onDone]);
    const text = notice && active ? t(TEXT_KEY[notice.outcome]) : '';
    // By notice, not by text: the same outcome twice in a row is announced twice.
    useEffect(() => {
        if (notice && text) announce(text);
    }, [notice, text]);
    if (!text) return null;
    return createPortal(
        <div
            data-testid="favorite-toast"
            aria-hidden="true"
            style={{ zIndex: Z_INDEX.TOAST }}
            className="pointer-events-none fixed inset-x-0 top-20 flex justify-center px-4"
        >
            <span className="rounded-pill bg-toast px-4 py-2 text-small text-viewer animate-reveal motion-reduce:animate-none">{text}</span>
        </div>,
        document.body,
    );
};
