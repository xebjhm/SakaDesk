/**
 * True when the pressed key is the letter `letter` (lower case) of a shortcut.
 *
 * The typed character decides, in either case, so Caps Lock does not matter and a rearranged Latin
 * layout (Dvorak, AZERTY) keeps its own letter. Only when the layout types no ASCII character there
 * (Russian, Greek, Zhuyin) does the physical key (`code`) decide. A named key (`Process` from an
 * IME, `Enter`) never matches.
 */
export function isShortcutLetter(e: Pick<KeyboardEvent, 'key' | 'code'>, letter: string): boolean {
    if (e.key.toLowerCase() === letter) return true;
    return e.key.length === 1 && e.key > '\u007f' && e.code === `Key${letter.toUpperCase()}`;
}
