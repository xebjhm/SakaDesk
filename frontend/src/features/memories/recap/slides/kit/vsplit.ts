/**
 * Her one sentence set vertically (slide reference §B.11.2, as built): the column count from the
 * text's width, then one cut per column boundary near its even width, then the largest ladder size
 * at which the widest column fits.
 *
 * A cut is never allowed before a small kana, a closing bracket or a mark, after an opening
 * bracket, inside an emoji sequence (a joined or modified emoji, a flag, a keycap, a tag
 * sequence), between two ASCII letters, inside a word of {@link KEEP_TOGETHER}, or right after an
 * honorific お / ご that begins a word. Among the allowed cuts the score prefers a pause (、。！？,
 * her own space, the end of a run of emoji or ♡ ♥ ☆ ★ ♪), then a word start (a kanji or katakana
 * after hiragana), then a particle that follows a kanji, katakana or the nickname; a cut with none
 * of these inside a hiragana run costs. A cut with a reason may stray ±.6 of a column from its
 * even width, any other ±.45. These are rules, not a dictionary: a cut can still land inside a
 * word the rules cannot see (a hiragana word missing from the list, a kanji compound).
 */
import { isNicknamePlaceholder } from '../../../../messages/utils/nickname';
import { dlen, isModifier, isRegionalIndicator, tokenWidth, tokens } from './text';

/** The sizes the vertical sentence may take (Decisions §2), largest first. */
export const VERTICAL_SIZES = [46, 42, 38, 34, 30, 25] as const;
export type VerticalSize = (typeof VERTICAL_SIZES)[number];

// The modifiers (U+FE0F, U+200D, skin tones, keycap, tags) are kept off a column's top by `isModifier`.
const NO_BREAK_BEFORE = new Set(Array.from('、。！？!?」』）)]〜~ー…‥っゃゅょぁぃぅぇぉッャュョァィゥェォ♡♥☆★♪・.,，'));
const NO_BREAK_AFTER = new Set(Array.from('「『（(['));
const STRONG = new Set(Array.from('、。！？!?'));
const PARTICLES = new Set(Array.from('はがをにでともへてしや'));
/** Marks that end a phrase like an emoji does. */
const MARKS = new Set(Array.from('♡♥☆★♪'));
const HONORIFICS = new Set(Array.from('おご'));
/** How far a cut may stray from its even width, as a share of one column: with a reason, without. */
const MAX_DEVIATION = { reason: 0.6, plain: 0.45 } as const;
/** Scores of a cut's reason; a reasonless cut inside a hiragana run pays `run`. */
const SCORE = { pause: 3.5, wordStart: 2, particle: 1.6, run: -1.5 } as const;
/** Score lost per share of a column the cut strays from its even width. */
const BALANCE = 4;

/**
 * Common kana words of her messages that no column may split (longest match first). The rules
 * cannot tell a hiragana word's inside from a boundary; this list names the words where a split
 * was seen or is most likely. It grows only from real cases, a word at a time, never as a
 * dictionary.
 */
export const KEEP_TOGETHER: readonly string[] = [
    'おつかれさま', 'おつかれ', 'ありがとう', 'おやすみ', 'おはよう', 'こんにちは', 'こんばんは',
    'だいすき', 'がんばろう', 'がんばって', 'がんばる', 'がんばれ', 'よろしく', 'うれしい',
    'たのしい', 'しあわせ', 'ごめんね', 'またね', 'ただいま', 'おかえり', 'いつも', 'これから',
    'みんな', 'ずっと', 'きょう', 'あした', 'きのう', 'いっしょ', 'ほんとう', 'ほんとに',
    'たくさん', 'だいじょうぶ', 'わたし', 'あなた', 'きみ',
].sort((a, b) => b.length - a.length);

const isHiragana = (t: string | undefined) => t !== undefined && /^[\u3041-\u309f]$/u.test(t);
const isKanjiOrKatakana = (t: string | undefined) =>
    t !== undefined && /^[\u30a0-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3005]$/u.test(t);
const isPictograph = (t: string | undefined) =>
    t !== undefined && (MARKS.has(t) || /^\p{Extended_Pictographic}$/u.test(t));

const cpOf = (t: string | undefined) => (t === undefined ? -1 : t.codePointAt(0) ?? -1);
const isAsciiChar = (t: string) => !isNicknamePlaceholder(t) && t.length === 1 && t.charCodeAt(0) < 0x80;

/** The ladder size for columns of `widest` ems, `ncols` of them, in a 640 × 540 px block. */
export function verticalSize(widest: number, ncols: number): VerticalSize {
    const px = Math.max(24, Math.min(46, Math.floor(640 / (widest * 1.09)), Math.floor(540 / (ncols * 1.85))));
    // Floored to the ladder; below its lowest step (24 px) the lowest step is taken.
    return VERTICAL_SIZES.find((s) => s <= px) ?? VERTICAL_SIZES[VERTICAL_SIZES.length - 1];
}

/**
 * `text` (her words, placeholder kept) cut into vertical columns, first column first, and the
 * ladder size to set them at. Lines keep the placeholder as written (`%%%` or `％％％`).
 */
export function vsplit(text: string, nickname: string): { lines: string[]; size: VerticalSize } {
    // The placeholder stays as she wrote it (either form): `tokens` keeps it whole.
    const tok = tokens(text.replace(/\s+/g, ' ').trim());

    const cum = [0];
    for (const t of tok) cum.push(cum[cum.length - 1] + tokenWidth(t, nickname));
    const total = cum[tok.length];
    const ncols = total <= 9 ? 1 : total <= 20 ? 2 : total <= 34 ? 3 : total <= 50 ? 4 : 5;
    const target = total / ncols;

    /** Regional indicators in the run that ends just before token `i` (flags pair from the run's start). */
    const indicatorsBefore = (i: number): number => {
        let n = 0;
        for (let j = i - 1; j >= 0 && isRegionalIndicator(cpOf(tok[j])); j -= 1) n += 1;
        return n;
    };

    /** Cuts that fall inside a word of KEEP_TOGETHER (longest match first, left to right). */
    const inside = new Set<number>();
    for (let i = 0; i < tok.length;) {
        const word = KEEP_TOGETHER.find((w) => tok.slice(i, i + w.length).join('') === w);
        if (!word) {
            i += 1;
            continue;
        }
        for (let j = i + 1; j < i + word.length; j += 1) inside.add(j);
        i += word.length;
    }

    /** Does a run of emoji or marks (with its joiners and modifiers) end just before token `i`? */
    const marksEnd = (i: number): boolean => {
        const cur = tok[i];
        if (isPictograph(cur) || isModifier(cpOf(cur)) || isRegionalIndicator(cpOf(cur))) return false;
        let j = i - 1;
        while (j >= 0 && (isModifier(cpOf(tok[j])) || tok[j] === '\u{200D}')) j -= 1;
        return j >= 0 && (isPictograph(tok[j]) || isRegionalIndicator(cpOf(tok[j])));
    };
    /** Is token `i` a particle that surely is one (after a kanji, katakana or the nickname)? */
    const particle = (i: number): boolean =>
        PARTICLES.has(tok[i]) && (isKanjiOrKatakana(tok[i - 1]) || isNicknamePlaceholder(tok[i - 1] ?? ''));
    /** Does a phrase end just before token `i` (a pause, her space, a run of marks)? */
    const pause = (i: number): boolean => STRONG.has(tok[i - 1]) || tok[i - 1] === ' ' || marksEnd(i);
    /** Is token `i` an honorific お / ご that begins a word? */
    const honorific = (i: number): boolean =>
        HONORIFICS.has(tok[i]) && (i === 0 || isKanjiOrKatakana(tok[i - 1]) || pause(i) || particle(i - 1));

    /** The reason score of a cut before token `i`, or null when it has none. */
    const reason = (i: number): number | null => {
        if (pause(i)) return SCORE.pause;
        if (isKanjiOrKatakana(tok[i]) && isHiragana(tok[i - 1])) return SCORE.wordStart;
        if (particle(i - 1)) return SCORE.particle;
        return null;
    };

    /** May a column start at token `i`? */
    const ok = (i: number): boolean => {
        const cur = tok[i];
        const prev = tok[i - 1];
        if (inside.has(i) || honorific(i - 1)) return false;
        if (NO_BREAK_BEFORE.has(cur) || isModifier(cpOf(cur))) return false;
        if (prev === '\u{200D}' || NO_BREAK_AFTER.has(prev)) return false;
        if (isRegionalIndicator(cpOf(cur)) && indicatorsBefore(i) % 2 === 1) return false;
        if (isAsciiChar(prev) && isAsciiChar(cur) && prev !== ' ' && cur !== ' ') return false;
        return true;
    };

    const cuts: number[] = [];
    let last = 0;
    for (let k = 1; k < ncols; k += 1) {
        const want = k * target;
        let best = -1;
        let bestQ = -Infinity;
        // A cut at the very end would leave an empty column, so cuts run up to the last token.
        for (let i = last + 1; i < tok.length; i += 1) {
            if (!ok(i)) continue;
            // Off its even point, or off an even column from the last cut, whichever is worse:
            // a cut near its point that leaves the column before it long loses to a nearer one.
            const dev = Math.max(Math.abs(cum[i] - want), Math.abs(cum[i] - cum[last] - target)) / target;
            const why = reason(i);
            if (dev > (why === null ? MAX_DEVIATION.plain : MAX_DEVIATION.reason)) continue;
            const run = why === null && isHiragana(tok[i - 1]) && isHiragana(tok[i]);
            const q = (why ?? (run ? SCORE.run : 0)) - BALANCE * dev;
            if (q > bestQ) {
                bestQ = q;
                best = i;
            }
        }
        if (best < 0) {
            for (let i = last + 1; i < tok.length; i += 1) {
                if (ok(i) && cum[i] >= want) {
                    best = i;
                    break;
                }
            }
        }
        if (best <= last) continue;
        cuts.push(best);
        last = best;
    }

    const bounds = [0, ...cuts, tok.length];
    const lines = bounds.slice(1)
        .map((end, n) => tok.slice(bounds[n], end).join('').trim())
        .filter((line) => line !== '');
    const widest = Math.max(0, ...lines.map((line) => dlen(line, nickname)));
    return { lines, size: verticalSize(widest || 1, ncols) };
}

/** A line of vertical text with its 1–2 digit numbers marked to stand upright (`text-combine-upright`). */
export function uprightDigits(line: string): Array<string | { tcy: string }> {
    const out: Array<string | { tcy: string }> = [];
    const re = /(?<![0-9A-Za-z])([0-9]{1,2})(?![0-9A-Za-z])/g;
    let at = 0;
    for (let m = re.exec(line); m; m = re.exec(line)) {
        if (m.index > at) out.push(line.slice(at, m.index));
        out.push({ tcy: m[1] });
        at = m.index + m[0].length;
    }
    if (at < line.length) out.push(line.slice(at));
    return out;
}
