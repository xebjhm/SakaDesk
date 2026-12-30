/**
 * Display-width helpers for fitting her words on the stage (slide reference, "Shared text
 * helpers"). Pure. A placeholder is measured as the name that will be drawn in its place
 * (`shownNickname`: the nickname, or the mask when it is blank), so callers pass the raw nickname
 * and measurement never differs from what `HerText` / `HerVertical` draw.
 */
import { isNicknamePlaceholder, splitNickname } from '../../../../messages/utils/nickname';
import { shownNickname } from '../../../shared/nicknameMask';

/** Regional indicator symbols: two make one flag. */
export function isRegionalIndicator(cp: number): boolean {
    return cp >= 0x1f1e6 && cp <= 0x1f1ff;
}

/**
 * Code points that draw nothing of their own: they modify the one before them. U+FE0F (emoji
 * presentation), U+200D (joiner), the skin tones, U+20E3 (keycap), the tag characters of a
 * subdivision flag (U+E0020–U+E007F) and every other combining mark (Mn, Me: the parts of a kaomoji
 * such as ¨̮, a combining dakuten).
 */
export function isModifier(cp: number): boolean {
    return cp === 0xfe0f || cp === 0x200d || cp === 0x20e3
        || (cp >= 0x1f3fb && cp <= 0x1f3ff) || (cp >= 0xe0020 && cp <= 0xe007f)
        || (cp >= 0x300 && /^[\p{Mn}\p{Me}]$/u.test(String.fromCodePoint(cp)));
}

/** The width of one code point in ems: ASCII .55, a modifier 0, a regional indicator .5 (a flag 1), else 1. */
export function codePointWidth(ch: string): number {
    const cp = ch.codePointAt(0) ?? 0;
    if (isModifier(cp)) return 0;
    if (isRegionalIndicator(cp)) return 0.5;
    return cp < 0x80 ? 0.55 : 1;
}

function plainWidth(text: string): number {
    let w = 0;
    for (const ch of text) w += codePointWidth(ch);
    return w;
}

/**
 * Display width of `text` in ems (see {@link codePointWidth}); a nickname placeholder
 * (`%%%` / `％％％`) counts as the width of the name drawn for it (`shownNickname(nickname)`).
 */
export function dlen(text: string, nickname: string): number {
    const nick = plainWidth(shownNickname(nickname));
    let w = 0;
    for (const part of splitNickname(text)) w += part.placeholder ? nick : plainWidth(part.text);
    return w;
}

/** `text` as code points, a nickname placeholder of either form (as written) kept as one token. */
export function tokens(text: string): string[] {
    return splitNickname(text).flatMap((part) => (part.placeholder ? [part.text] : Array.from(part.text)));
}

/** The width of one token from {@link tokens}: a placeholder counts as the drawn name. */
export function tokenWidth(token: string, nickname: string): number {
    return isNicknamePlaceholder(token) ? plainWidth(shownNickname(nickname)) : codePointWidth(token);
}
