import { openChat } from '../../../shell/openChat';
import { logMemoriesJump, type MemoriesView } from '../memoriesLog';
import type { MemoryMessage } from '../types';

/** What a jump needs of a message: its room, its service and (to land on it) its id. */
export type JumpSource = Pick<MemoryMessage, 'service' | 'member_path'> & { id?: number };

/**
 * Open her 1:1 chat at `msg` (the chat scrolls to it) and log `memories_jump` with the source
 * view only: never the path or her name. Without an `id` the chat opens where it was
 * (`has_target` false).
 */
export function jumpToChat(msg: JumpSource, name: string, from: MemoriesView): void {
    const hasTarget = msg.id !== undefined;
    openChat({
        service: msg.service,
        path: msg.member_path,
        name,
        is_group_chat: false,
        ...(hasTarget ? { message_id: msg.id } : {}),
    });
    logMemoriesJump(from, hasTarget);
}
