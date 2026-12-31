/**
 * Where a kaomoji stands in her words, so that no column cuts it (`vsplit`). Pure rules over the
 * tokens of `text.ts`, no list of faces. Two shapes are read:
 *
 * 1. A face in brackets ({@link BRACKETS}: `( ¨̮ )`, `（´ω｀）`, `꒰ ᐢ. .ᐢ ꒱`), at most
 *    {@link FACE_MAX} tokens inside. What tells it from words in brackets: it holds a character
 *    that is neither a word's nor ordinary punctuation, and nowhere two word characters side by
 *    side (`(笑)`, `(今日も！)` and `(ハオ)` are words). The signs that touch it outside, its arms
 *    (`꒱⸝`, `٩(`), belong to it.
 * 2. A face with no brackets (`˘͈ᵕ˘͈`): signs of its own kind, or ASCII beside one, in a run of at
 *    most {@link FACE_MAX} tokens; a space that carries a mark (` ̫`), and one right after it, are part of it. A longer run is
 *    left alone, so it can still be cut.
 *
 * Neither starts with a modifier: a selector or a skin tone belongs to the emoji before the face.
 */
import { isNicknamePlaceholder } from '../../../../messages/utils/nickname';
import { isModifier, isRegionalIndicator } from './text';

/** Each opening bracket a face is drawn with, and its closing one. */
const BRACKETS: Readonly<Record<string, string>> = { '(': ')', '（': '）', '\uA4B0': '\uA4B1', '\u208D': '\u208E', '\u0295': '\u0294' };
const CLOSING = new Set(Object.values(BRACKETS));
/** The most tokens a face holds (between its brackets, or in all when it has none). */
export const FACE_MAX = 16;

/** Punctuation and marks of ordinary sentences: they make no face by themselves. */
const ORDINARY = new Set(Array.from('、。！？!?.,，．…‥・ー〜~「」『』｢｣､【】[]〔〕〈〉《》♡♥☆★♪♫♬→←↑↓※％%＋+＝=：:／/＆&#＃’‘“”"—–-'));

const isWord = (t: string): boolean =>
    isNicknamePlaceholder(t) || /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}A-Za-z0-9０-９Ａ-Ｚａ-ｚ々]$/u.test(t);
const isEmoji = (t: string): boolean =>
    /^\p{Extended_Pictographic}$/u.test(t) || isRegionalIndicator(t.codePointAt(0) ?? 0);
const isAscii = (t: string): boolean => t !== ' ' && t.length === 1 && t.charCodeAt(0) < 0x80;

/** A sign only a face uses: no word, space, bracket, emoji or ordinary punctuation. An invisible format character is none. */
function isSign(t: string): boolean {
    return t !== ' ' && !isWord(t) && !isEmoji(t) && !/^\p{Cf}$/u.test(t) && !ORDINARY.has(t) && !(t in BRACKETS) && !CLOSING.has(t)
        && !isModifier(t.codePointAt(0) ?? 0);
}

/** Is what stands between two brackets a face rather than words? */
function isFace(inner: readonly string[]): boolean {
    if (inner.some((t, i) => i > 0 && isWord(t) && isWord(inner[i - 1]))) return false;
    // `・` is ordinary between words and an eye in a face; no two word characters touch here.
    return inner.some((t) => isSign(t) || t === '・');
}

/** The tokens of `tok` no column may start at because the one before belongs to the same kaomoji. */
export function insideKaomoji(tok: readonly string[]): Set<number> {
    const inside = new Set<number>();
    const keep = (from: number, end: number) => {
        for (let i = from + 1; i < end; i += 1) inside.add(i);
    };
    const isMod = (i: number) => i >= 0 && i < tok.length && isModifier(tok[i].codePointAt(0) ?? 0);
    const isArm = (i: number) => i >= 0 && i < tok.length && !isAscii(tok[i]) && (isSign(tok[i]) || isMod(i));

    let open = -1;
    for (let i = 0; i < tok.length; i += 1) {
        if (tok[i] in BRACKETS) {
            open = i;
            continue;
        }
        if (open < 0 || tok[i] !== BRACKETS[tok[open]]) continue;
        const inner = tok.slice(open + 1, i);
        if (inner.length <= FACE_MAX && isFace(inner)) {
            let from = open;
            let end = i + 1;
            while (isArm(from - 1) && open - from < FACE_MAX) from -= 1;
            while (isMod(from)) from += 1;
            while (isArm(end) && end - i <= FACE_MAX) end += 1;
            keep(from, end);
        }
        open = -1;
    }

    const isMouth = (i: number) => tok[i] === ' ' && isMod(i + 1);
    const inRun = (i: number) => isAscii(tok[i]) || isArm(i) || isMouth(i) || (tok[i] === ' ' && isMod(i - 1) && isMouth(i - 2));
    for (let i = 0; i < tok.length;) {
        if (isMod(i)) {
            i += 1;
            continue;
        }
        let end = i;
        while (end < tok.length && inRun(end)) end += 1;
        if (end - i <= FACE_MAX && tok.slice(i, end).some((t) => !isAscii(t) && isSign(t))) keep(i, end);
        i = Math.max(end, i + 1);
    }
    return inside;
}
