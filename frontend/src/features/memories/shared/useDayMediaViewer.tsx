import React, { useMemo, useState } from 'react';
import { MediaViewerModal, type MediaViewerItem } from '../../../core/media/PhotoDetailModal';
import { useTranslation } from '../../../i18n';
import type { MemoriesView } from '../memoriesLog';
import type { MemoryMessage } from '../types';
import { isViewableMedia } from './mediaSrc';
import { memoryViewerItem } from './viewerItem';

interface DayMediaViewerOptions<M extends MemoryMessage> {
    /** Her name, for the viewer and the jump to her chat. */
    nameOf: (m: M) => string;
    /** The view logged by the viewer's jump (`memories_jump` `target`); default `day`. */
    from?: MemoriesView;
    /** Called after the viewer's link jumped to the chat (a dialog around the list closes itself). */
    onJump?: () => void;
}

/**
 * The media viewer over a list's pictures and videos (`messages` in time order), shared by the day
 * page's three views, the film strip, the gacha card and the memoir's word slots (a list of one,
 * kept stable by the caller). `opener(m)` is the click handler that opens it on `m`, or
 * undefined when `m` is not a picture or video with a file; render `viewer` once beside the list.
 * The viewer shows the full files, and its source link closes it and opens her chat at the message.
 */
export function useDayMediaViewer<M extends MemoryMessage>(messages: M[], { nameOf, from = 'day', onJump }: DayMediaViewerOptions<M>): {
    opener: (m: M) => (() => void) | undefined;
    viewer: React.ReactNode;
} {
    const { t } = useTranslation();
    const [index, setIndex] = useState<number | null>(null);
    const media = useMemo(() => messages.filter(isViewableMedia), [messages]);
    const indexOf = useMemo(() => new Map(media.map((m, i) => [m, i])), [media]);

    const opener = (m: M) => {
        const at = indexOf.get(m);
        return at === undefined ? undefined : () => setIndex(at);
    };

    const itemOf = (m: M): MediaViewerItem => memoryViewerItem(m, {
        name: nameOf(m),
        sourceLabel: t('memories.common.jumpToChat'),
        from,
        onBeforeJump: () => setIndex(null),
        onAfterJump: onJump,
    });

    const viewer = index !== null && media[index] ? (
        <MediaViewerModal
            mediaItems={media.map(itemOf)}
            currentIndex={index}
            onClose={() => setIndex(null)}
            onNavigate={setIndex}
        />
    ) : null;
    return { opener, viewer };
}
