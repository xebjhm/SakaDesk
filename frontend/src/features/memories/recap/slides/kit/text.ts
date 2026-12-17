/**
 * Display-width helpers for fitting her words on the stage (slide reference, "Shared text
 * helpers"). Pure; the nickname is measured as it will be shown, so a text is fitted after the
 * placeholder is substituted, without substituting it here.
 */
import { splitNickname } from '../../../../messages/utils/nickname';

/** U+FE0F, U+200D and the skin tones draw nothing of their own: they modify the emoji before them. */
function isZeroWidth(cp: number): boolean {
    return cp === 0xfe0f || cp === 0x200d || (cp >= 0x1f3fb && cp <= 0x1f3ff);
}

/** The width of one code point in ems: ASCII .55, a modifier 0, anything else 1. */
export function codePointWidth(ch: string): number {
    const cp = ch.codePointAt(0) ?? 0;
    if (isZeroWidth(cp)) return 0;
    return cp < 0x80 ? 0.55 : 1;
}

function plainWidth(text: string): number {
    let w = 0;
    for (const ch of text) w += codePointWidth(ch);
    return w;
}

/**
 * Display width of `text` in ems: ASCII 0.55, U+FE0F / U+200D / U+1F3FB–1F3FF 0, any other code
 * point 1; a nickname placeholder (`%%%` / `％％％`) counts as the nickname's own width.
 */
export function dlen(text: string, nickname: string): number {
    const nick = plainWidth(nickname);
    let w = 0;
    for (const part of splitNickname(text)) w += part.placeholder ? nick : plainWidth(part.text);
    return w;
}

/** `text` as code points, a nickname placeholder of either form (as written) kept as one token. */
export function tokens(text: string): string[] {
    return splitNickname(text).flatMap((part) => (part.placeholder ? [part.text] : Array.from(part.text)));
}
