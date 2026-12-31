import { useCallback, useEffect, useRef, useState } from 'react';
import { announce } from '../../design/primitives';

/** How long an inline toast stays (ms). */
export const INLINE_TOAST_MS = 4000;

export interface InlineToastState {
    /** The message on screen, or null. */
    message: string | null;
    /** Show (and announce) a translated message for `INLINE_TOAST_MS`; a repeat starts the time over. */
    show: (message: string) => void;
    /** Drop the message now (the action is tried again, the dialog closes). */
    hide: () => void;
}

/** The timed message of one `InlineToast`. It is announced through the app's one live region. */
export function useInlineToast(): InlineToastState {
    const [message, setMessage] = useState<string | null>(null);
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const hide = useCallback(() => {
        clearTimeout(timer.current);
        setMessage(null);
    }, []);
    const show = useCallback((next: string) => {
        clearTimeout(timer.current);
        setMessage(next);
        announce(next);
        timer.current = setTimeout(() => setMessage(null), INLINE_TOAST_MS);
    }, []);
    useEffect(() => () => clearTimeout(timer.current), []);
    return { message, show, hide };
}
