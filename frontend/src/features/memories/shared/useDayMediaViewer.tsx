import React, { useMemo, useState } from 'react';
import { MediaViewerModal, type MediaViewerItem } from '../../../core/media/PhotoDetailModal';
import { useTranslation } from '../../../i18n';
import type { MemoriesView } from '../memoriesLog';
import type { DayMessage } from '../types';
import { jumpToChat } from './jumpToChat';
import { isViewableMedia, viewerSrc } from './mediaSrc';

interface DayMediaViewerOptions {
    /** Her name, for the viewer and the jump to her chat. */
    nameOf: (m: DayMessage) => string;
    /** The view logged by the viewer's jump (`memories_jump` `target`); default `day`. */
    from?: MemoriesView;
    /** Called after the viewer's link jumped to the chat (a dialog around the list closes itself). */
    onJump?: () => void;
}

/**
 * The media viewer over a list's pictures and videos (`messages` in time order), shared by the day
 * page's three views and the film strip. `opener(m)` is the click handler that opens it on `m`, or
 * undefined when `m` is not a picture or video with a file; render `viewer` once beside the list.
 * The viewer shows the full files, and its source link closes it and opens her chat at the message.
 */
export function useDayMediaViewer(messages: DayMessage[], { nameOf, from = 'day', onJump }: DayMediaViewerOptions): {
    opener: (m: DayMessage) => (() => void) | undefined;
    viewer: React.ReactNode;
} {
    const { t } = useTranslation();
    const [index, setIndex] = useState<number | null>(null);
    const media = useMemo(() => messages.filter(isViewableMedia), [messages]);
    const indexOf = useMemo(() => new Map(media.map((m, i) => [m, i])), [media]);

    const opener = (m: DayMessage) => {
        const at = indexOf.get(m);
        return at === undefined ? undefined : () => setIndex(at);
    };

    const itemOf = (m: DayMessage): MediaViewerItem => ({
        src: viewerSrc(m),
        type: m.type as 'picture' | 'video',
        timestamp: m.ts,
        memberName: nameOf(m),
        sourceLabel: t('memories.common.jumpToChat'),
        onSourceJump: () => {
            setIndex(null);
            jumpToChat(m, nameOf(m), from);
            onJump?.();
        },
        messageId: m.id,
        service: m.service,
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
