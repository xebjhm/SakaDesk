/**
 * Her one sentence set vertically (slide reference §B.11.2, ported step for step): the column
 * count from the text's width, cuts near even widths that prefer a pause (、。！？) or a particle
 * and never land inside a word, a kana pair, a bracket or an emoji sequence (a joined or modified
 * emoji, a flag, a keycap, a tag sequence); then the largest
 * ladder size at which the widest column fits.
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
/** How far a cut may stray from its even width, as a share of one column. */
const MAX_DEVIATION = 0.45;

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

    /** May a column start at token `i`? */
    const ok = (i: number): boolean => {
        const cur = tok[i];
        const prev = tok[i - 1];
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
            const dev = Math.abs(cum[i] - want) / target;
            if (dev > MAX_DEVIATION) continue;
            const prev = tok[i - 1];
            const q = (STRONG.has(prev) ? 3.5 : PARTICLES.has(prev) ? 1.6 : 0) - 4 * dev;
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
