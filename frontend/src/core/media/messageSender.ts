import type { Message } from '../../types';

/** Who wrote a message, as shown beside it. */
export interface MessageSender {
    name: string;
    avatar?: string;
}

/** Resolves a message's own sender (a group room has several). */
export type GetMessageSender = (message: Message) => MessageSender;
