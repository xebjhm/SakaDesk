import { useEffect } from 'react';
import { useMediaActionsActive } from '../media/useMediaActions';

/**
 * Spread on an element that holds message text (a chat bubble's text, her words in Memories, a
 * favourite's text, a letter, a blog post's body). The page's text cannot be selected
 * (`body { user-select: none }`); while golden finger is on, `index.css` lets the text of the
 * marked elements be selected, so it can be copied. Never spread on a button, a card or a page.
 */
export const MESSAGE_TEXT = { 'data-message-text': '' } as const;

/** The root attribute `index.css` reads (`:root[data-copy-text] [data-message-text]`). */
export const COPY_TEXT_ROOT_ATTR = 'data-copy-text';

/**
 * Keeps `COPY_TEXT_ROOT_ATTR` on `<html>` while golden finger is on, and off otherwise (and
 * after unmount). Called once, by the app shell.
 */
export function useSelectableMessageText(): void {
    const active = useMediaActionsActive();
    useEffect(() => {
        const root = document.documentElement;
        if (active) root.setAttribute(COPY_TEXT_ROOT_ATTR, '');
        else root.removeAttribute(COPY_TEXT_ROOT_ATTR);
        return () => root.removeAttribute(COPY_TEXT_ROOT_ATTR);
    }, [active]);
}
