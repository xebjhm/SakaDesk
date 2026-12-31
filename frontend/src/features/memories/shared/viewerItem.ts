import type { MediaViewerItem } from '../../../core/media/PhotoDetailModal';
import type { MemoriesView } from '../memoriesLog';
import type { MemoryMessage } from '../types';
import { jumpToChat } from './jumpToChat';
import { viewerSrc } from './mediaSrc';

interface MemoryViewerItemOptions {
    /** Her display name: shown by the viewer and used for the chat the link opens. */
    name: string;
    /** The source link's label (`memories.common.jumpToChat`). */
    sourceLabel: string;
    /** The view the jump is logged for (`memories_jump` `target`). */
    from: MemoriesView;
    /** Runs before the jump (closes the viewer). */
    onBeforeJump?: () => void;
    /** Runs after the jump (a dialog around the list closes itself). */
    onAfterJump?: () => void;
}

/**
 * The media viewer's item for one viewable picture or video of Memories (`isViewableMedia`): the
 * full file, her name, and a source link that opens her chat at that message (`jumpToChat`).
 * Shared by every Memories viewer (`useDayMediaViewer`, `albumViewerItems`).
 */
export function memoryViewerItem(
    m: MemoryMessage,
    { name, sourceLabel, from, onBeforeJump, onAfterJump }: MemoryViewerItemOptions,
): MediaViewerItem {
    return {
        src: viewerSrc(m),
        type: m.type as 'picture' | 'video',
        timestamp: m.ts,
        memberName: name,
        sourceLabel,
        onSourceJump: () => {
            onBeforeJump?.();
            jumpToChat(m, name, from);
            onAfterJump?.();
        },
        messageId: m.id,
        service: m.service,
    };
}
