import { useLayoutEffect, useMemo, useState } from 'react';
import { CHAT_MEDIA_BOX, chatMediaBoxOfWidth, chatMediaBoxWidthFor, type ChatMediaBox } from '../mediaUrl';

/**
 * The box chat photos and videos are fitted into, for the chat column `column` (the list's
 * scroller): `chatMediaBoxFor` its width, kept current by a `ResizeObserver`. Only the box
 * width (16 px steps) is held in state, so resizing the window re-renders the chat when the box
 * changes, not on every pixel. The narrow 320 x 500 box until there is a column.
 */
export function useChatMediaBox(column: HTMLElement | null): ChatMediaBox {
    const [boxWidth, setBoxWidth] = useState(CHAT_MEDIA_BOX.width);
    useLayoutEffect(() => {
        if (!column) return undefined;
        setBoxWidth(chatMediaBoxWidthFor(column.clientWidth));
        if (typeof ResizeObserver !== 'function') return undefined;
        const observer = new ResizeObserver((entries) => {
            const entry = entries[entries.length - 1];
            if (entry) setBoxWidth(chatMediaBoxWidthFor(entry.contentRect.width));
        });
        observer.observe(column);
        return () => observer.disconnect();
    }, [column]);
    return useMemo(() => chatMediaBoxOfWidth(boxWidth), [boxWidth]);
}
