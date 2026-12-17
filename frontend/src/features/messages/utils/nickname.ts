import type { Message } from '../../../types';

// ASCII %%% (U+0025) and fullwidth ％％％ (U+FF05) stand for the user's nickname.
const HAS_PLACEHOLDER = /%%%|％％％/;
const PLACEHOLDERS = /%%%|％％％/g;
// The same pattern as a capture group, so `split` keeps the matches.
const PLACEHOLDER_SPLIT = /(%%%|％％％)/;
const PLACEHOLDER_ONLY = /^(?:%%%|％％％)$/;

/** Replace every nickname placeholder in one string (inserted literally, no `$` patterns). */
export function replaceNickname(text: string, nickname: string): string {
    return text.replace(PLACEHOLDERS, () => nickname);
}

/**
 * A text cut at its nickname placeholders, in order: each placeholder (either form, as written)
 * is its own part with `placeholder: true`; empty parts are dropped. For views that render the
 * nickname as its own element (a mark, a width estimate).
 */
export function splitNickname(text: string): Array<{ text: string; placeholder: boolean }> {
    return text.split(PLACEHOLDER_SPLIT)
        .filter((part) => part !== '')
        .map((part) => ({ text: part, placeholder: PLACEHOLDER_ONLY.test(part) }));
}

/**
 * Replace the nickname placeholder in message text. Returns the same array when nothing
 * changes, so memoised consumers (the timeline) keep their identity.
 */
export function applyNickname(messages: Message[], nickname: string | undefined): Message[] {
    if (!nickname) return messages;
    let changed = false;
    const out = messages.map((msg) => {
        if (!msg.content || !HAS_PLACEHOLDER.test(msg.content)) return msg;
        changed = true;
        return { ...msg, content: replaceNickname(msg.content, nickname) };
    });
    return changed ? out : messages;
}
