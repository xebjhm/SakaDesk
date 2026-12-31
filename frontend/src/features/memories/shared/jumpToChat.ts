import { openChat } from '../../../shell/openChat';
import { logMemoriesJump, type MemoriesView } from '../memoriesLog';
import type { MemoryMessage } from '../types';

/**
 * What a jump needs of a message: its room, its service and (to land on it) its id. A jump to the
 * fan's own sent letter carries `letter_id` instead (the letter's row in the chat).
 */
export type JumpSource = Pick<MemoryMessage, 'service' | 'member_path'> & { id?: number; letter_id?: number };

/**
 * Open her 1:1 chat at `msg` (the chat scrolls to it, or to the sent letter `letter_id`) and log
 * `memories_jump` with the source view only: never the path or her name. Without an `id` or a
 * `letter_id` the chat opens where it was (`has_target` false). The open is quiet: the fan came to
 * read something older, so the voice waiting unread in the room does not ring as a call.
 */
export function jumpToChat(msg: JumpSource, name: string, from: MemoriesView): void {
    const hasTarget = msg.id !== undefined || msg.letter_id !== undefined;
    openChat({
        service: msg.service,
        path: msg.member_path,
        name,
        is_group_chat: false,
        quiet: true,
        ...(msg.id !== undefined ? { message_id: msg.id } : {}),
        ...(msg.letter_id !== undefined ? { letter_id: msg.letter_id } : {}),
    });
    logMemoriesJump(from, hasTarget);
}
