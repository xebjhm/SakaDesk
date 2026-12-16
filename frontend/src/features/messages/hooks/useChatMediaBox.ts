import { useLayoutEffect, useMemo, useState } from 'react';
import { CHAT_MEDIA_BOX, chatMediaBoxOfWidth, chatMediaBoxWidthFor, type ChatMediaBox } from '../mediaUrl';

/**
 * The box chat photos and videos are fitted into, for the chat column `column` (the list's
 * scroller): `chatMediaBoxFor` its width, kept current by a `ResizeObserver`. Only the box
 * width (16 px steps) is held in state, so resizing the window re-renders the chat when the box
 * changes, not on every pixel. The narrow 320 x 500 box until there is a column.
 *
 * The width is the column's border box, scrollbar included: measured inside it, a photo growing
 * past the chat's height would add a scrollbar, the narrower column would shrink the photo, the
 * scrollbar would go, and the photos would flicker between two sizes.
 */
export function useChatMediaBox(column: HTMLElement | null): ChatMediaBox {
    const [boxWidth, setBoxWidth] = useState(CHAT_MEDIA_BOX.width);
    useLayoutEffect(() => {
        if (!column) return undefined;
        setBoxWidth(chatMediaBoxWidthFor(column.offsetWidth));
        if (typeof ResizeObserver !== 'function') return undefined;
        const observer = new ResizeObserver((entries) => {
            const entry = entries[entries.length - 1];
            if (!entry) return;
            const width = entry.borderBoxSize?.[0]?.inlineSize ?? column.offsetWidth;
            setBoxWidth(chatMediaBoxWidthFor(width));
        });
        observer.observe(column, { box: 'border-box' });
        return () => observer.disconnect();
    }, [column]);
    return useMemo(() => chatMediaBoxOfWidth(boxWidth), [boxWidth]);
}
