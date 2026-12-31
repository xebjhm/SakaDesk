/**
 * Her one sentence set vertically (slide reference §B.11.2, as built): the column count from the
 * text's width, then one cut per column boundary near its even width, then the largest ladder size
 * at which the widest column fits.
 *
 * A cut is never allowed before a small kana, ん, を, a closing bracket or a mark, after an opening
 * bracket, inside an emoji sequence (a joined or modified emoji, a flag, a keycap, a tag sequence),
 * between a character and its combining marks, inside a kaomoji (`kaomoji.ts`; a space in it is no pause),
 * between two ASCII characters neither of which is a space, inside a listed word
 * ({@link KEEP_TOGETHER} or {@link ATTACHED}, longest match first over both), before an attached word
 * unless a pause comes before it, or between an honorific お / ご and what it honours (a kanji right
 * after it, or a word it begins), or before a particle that leans on the word before a run of emoji
 * (の always; は が を に で と も へ や when no hiragana follows it: 花火😊の夏).
 *
 * Among the allowed cuts the score prefers a pause (、。！？, her own space, the end of a run of
 * emoji or ♡ ♥ ☆ ★ ♪ unless a leaning particle follows it, or the へ of an opening address: the nickname, さん / ちゃん / くん, へ),
 * then a word start (a kanji or katakana after hiragana, a listed independent word, or the
 * nickname after hiragana), then a particle after a word the rules can see (a kanji, a katakana,
 * the nickname or the end of a listed word; を is a particle wherever it stands; し and て are not
 * particles: after a kanji they are a verb's kana). A reasonless cut before a hiragana that leans
 * on what comes before (a word the rules can see, or a kanji's single kana that is not a particle:
 * 話し|たい) costs most (`glue`); one inside any other hiragana run costs (`run`). A cut's stray
 * is the worse of its distance from its even point and its column's distance from the even width,
 * as a share of a column: a cut with a reason (a pause or another) may stray .6, one without .45;
 * only when no cut with a reason lies within that reach may a pause stray up to .85 (a far pause is
 * a fallback). With no cut within reach at all, the first allowed cut at or past the even point is
 * taken (a last-resort cut, counted as reasonless). When a column comes out narrower than .45 of
 * the even width (a stub), the sentence is laid out again with one column fewer, taken when its
 * ladder size is not smaller.
 *
 * Further rules:
 * 1. きみ is a listed word only where the pronoun ends (the backend's `_YOU_END`): 好きみたい and
 *    続きみたい hold no きみ, so no cut is drawn between the kanji and its kana.
 * 2. The opening address needs a real stop after へ: before の or a particle (%%%への…, %%%へも…)
 *    the へ is a plain particle and the cut after it is no pause.
 * 3. One column fewer when a cut has no reason: a layout with a plain or last-resort cut (and no
 *    stub) is laid out again with one column fewer, taken when its size is not smaller and it has
 *    fewer reasonless cuts and no stub of its own. The stub rule above applies as well.
 * 4. An emoji run that trails her words starts no column: no cut right before a pictograph or a
 *    regional indicator unless what precedes it (past joiners and modifiers) is itself emoji, a
 *    pause mark (、。！？!?) or a space. A cut inside a long emoji run stays allowed.
 * 5. A two-kana particle is one particle (への, との, での, では, にも, には; not とも, とは, へも, へは:
 *    ともだち, と + はなす): after a particle the rules are sure of, its second kana starts no column
 *    and the cut after it has the particle reason, unless a listed word starts there (はじめて,
 *    もらって) or the next kana only continues a word (にもっと, とのんびり). Known limit: an
 *    unlisted kana word that begins with the second kana is read as the particle (に + もみじ,
 *    と + のりもの), because the particle is far the commoner reading after the nickname.
 *
 * These are rules, not a dictionary: a cut can still land inside a word the rules cannot see (a
 * hiragana word missing from the lists, a kanji compound). The lists grow only from cases seen on
 * real sentences, a word at a time.
 */
import { isNicknamePlaceholder } from '../../../../messages/utils/nickname';
import { insideKaomoji } from './kaomoji';
import { dlen, isModifier, isRegionalIndicator, tokenWidth, tokens } from './text';
import { SENTENCE_INSET, SENTENCE_PITCH, STAGE_W } from './stage';
import { TEXT_SIDES } from './textSide';

/** The sizes the vertical sentence may take (Decisions §2), largest first. */
export const VERTICAL_SIZES = [46, 42, 38, 34, 30, 25] as const;
export type VerticalSize = (typeof VERTICAL_SIZES)[number];

// The modifiers (U+FE0F, U+200D, skin tones, keycap, tags, combining marks) are kept off a column's top by `isModifier`.
const NO_BREAK_BEFORE = new Set(Array.from('、。！？!?」』）)]〜~ー…‥っゃゅょぁぃぅぇぉッャュョァィゥェォ♡♥☆★♪・.,，んを'));
const NO_BREAK_AFTER = new Set(Array.from('「『（(['));
const STRONG = new Set(Array.from('、。！？!?'));
const PARTICLES = new Set(Array.from('はがをにでともへや'));
/**
 * Two-kana particles read as one (への, との, での, では, にも, には): the first kana and the kana
 * that may follow it. とも, とは, へも and へは are left out on purpose: ともだち, と + はなす.
 */
const COMPOUND: Readonly<Record<string, string>> = { へ: 'の', と: 'の', で: 'のは', に: 'もは' };
/** A kana that only continues a word (a small kana, ん, ー): the kana before it is no particle's end. */
const WORD_INNER = new Set(Array.from('っゃゅょぁぃぅぇぉんー'));
/** Marks that end a phrase like an emoji does. */
const MARKS = new Set(Array.from('♡♥☆★♪'));
const HONORIFICS = new Set(Array.from('おご'));
/** How far a cut may stray from its even width, as a share of one column: at a pause, with another reason, without. */
const MAX_DEVIATION = { pause: 0.85, reason: 0.6, plain: 0.45 } as const;
/** Scores of a cut's reason; a reasonless cut pays `glue` before a leaning hiragana, else `run` inside a hiragana run. */
const SCORE = { pause: 3.5, wordStart: 2, particle: 1.6, run: -1.5, glue: -3 } as const;
/** Score lost per share of a column the cut strays from its even width. */
const BALANCE = 4;
/** A column narrower than this share of the even width is a stub: one column fewer is tried. */
const STUB = 0.45;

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
    'たくさん', 'だいじょうぶ', 'わたし', 'あなた', 'きみ', 'そば', 'やっぱり', 'こうして', 'こうやって',
    'はじめて', 'もらって', 'もらった',
].sort((a, b) => b.length - a.length);
/**
 * Words that lean on the word before them (a verb's helper, an ending, a bound noun): never split,
 * and never the start of a column unless a pause comes before. Grows like `KEEP_TOGETHER`.
 */
export const ATTACHED: readonly string[] = [
    'くれ', 'くださ', 'だけど', 'けど', 'こと', 'よう', 'おかげ', 'から', 'ので', 'です', 'ます', 'でした', 'ました', 'たい', 'ない',
].sort((a, b) => b.length - a.length);
/**
 * きみ is a listed word only where the pronoun ends, mirroring the backend's `_YOU_END`
 * (`recap_lexicon.py`): before one of these particles, one of these endings, a character that is
 * not hiragana, katakana or kanji, or the end of the text. So 好きみたい / 続きみたい hold no きみ.
 */
const KIMI_PARTICLES = new Set(Array.from('はがをにのもへとでや'));
const KIMI_ENDINGS: readonly string[] = [
    'って', 'たち', 'だけ', 'こそ', 'より', 'から', 'しか', 'じゃ', 'なら', 'だよ', 'だね', 'だか', 'だっ', 'です', 'さえ', 'まで', 'とか', 'なの',
];
/** Both lists, longest match first. */
const LEXICON = [...KEEP_TOGETHER.map((w) => ({ w, attached: false })), ...ATTACHED.map((w) => ({ w, attached: true }))]
    .sort((a, b) => b.w.length - a.w.length);

const isHiragana = (t: string | undefined) => t !== undefined && /^[\u3041-\u309f]$/u.test(t);
const isKanjiOrKatakana = (t: string | undefined) =>
    t !== undefined && /^[\u30a0-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3005]$/u.test(t);
const isPictograph = (t: string | undefined) =>
    t !== undefined && (MARKS.has(t) || /^\p{Extended_Pictographic}$/u.test(t));

const cpOf = (t: string | undefined) => (t === undefined ? -1 : t.codePointAt(0) ?? -1);
const isAsciiChar = (t: string) => !isNicknamePlaceholder(t) && t.length === 1 && t.charCodeAt(0) < 0x80;

/**
 * The widest the sentence block may be: the side rule's text zone (`TEXT_SIDES`, 36 % of the
 * stage) less the text's inset, so the text stays where the rule measured it, on either side.
 */
const ZONE_W = TEXT_SIDES.left.zone[1] * STAGE_W - SENTENCE_INSET;

/**
 * The ladder size for columns of `widest` ems, `ncols` of them, in a 640 × 540 px block, and no
 * wider than the side rule's zone (`ZONE_W`, one `SENTENCE_PITCH` per column): five columns set
 * at 38 at most.
 */
export function verticalSize(widest: number, ncols: number): VerticalSize {
    const px = Math.max(
        24,
        Math.min(46, Math.floor(640 / (widest * 1.09)), Math.floor(540 / (ncols * 1.85)), Math.floor(ZONE_W / (ncols * SENTENCE_PITCH))),
    );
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

    /** Regional indicators in the run that ends just before token `i` (flags pair from the run's start). */
    const indicatorsBefore = (i: number): number => {
        let n = 0;
        for (let j = i - 1; j >= 0 && isRegionalIndicator(cpOf(tok[j])); j -= 1) n += 1;
        return n;
    };

    /** Does the pronoun きみ end just before token `i` (the backend's `_YOU_END`, see `KIMI_ENDINGS`)? */
    const kimiEnds = (i: number): boolean => {
        const next = tok[i];
        if (next === undefined || KIMI_PARTICLES.has(next)) return true;
        if (!isHiragana(next) && !isKanjiOrKatakana(next)) return true;
        return KIMI_ENDINGS.includes(tok.slice(i, i + 2).join(''));
    };
    /** The listed words found left to right (longest match first): cuts inside them, their starts and ends. */
    const inside = new Set<number>();
    const startsWord = new Set<number>(); // an independent word (KEEP_TOGETHER) starts at this token
    const startsAttached = new Set<number>(); // an ATTACHED word starts at this token
    const endsWord = new Set<number>(); // a listed word ends just before this token
    for (let i = 0; i < tok.length;) {
        const hit = LEXICON.find(({ w }) => tok.slice(i, i + w.length).join('') === w && (w !== 'きみ' || kimiEnds(i + w.length)));
        if (!hit) {
            i += 1;
            continue;
        }
        for (let j = i + 1; j < i + hit.w.length; j += 1) inside.add(j);
        (hit.attached ? startsAttached : startsWord).add(i);
        endsWord.add(i + hit.w.length);
        i += hit.w.length;
    }
    /** The tokens that continue a kaomoji. */
    const inFace = insideKaomoji(tok);
    /** Does a word the rules can see end just before token `i`? */
    const knownEnd = (i: number): boolean =>
        isKanjiOrKatakana(tok[i - 1]) || isNicknamePlaceholder(tok[i - 1] ?? '') || endsWord.has(i);

    /** Does a run of emoji or marks (with its joiners and modifiers) end just before token `i`? */
    const marksEnd = (i: number): boolean => {
        const cur = tok[i];
        if (isPictograph(cur) || isModifier(cpOf(cur)) || isRegionalIndicator(cpOf(cur))) return false;
        let j = i - 1;
        while (j >= 0 && (isModifier(cpOf(tok[j])) || tok[j] === '\u{200D}')) j -= 1;
        return j >= 0 && (isPictograph(tok[j]) || isRegionalIndicator(cpOf(tok[j])));
    };
    /**
     * Does a run of emoji or marks start at token `i` right after her words (no pause, space or
     * other emoji before it, skipping joiners and modifiers)? It trails them: no column starts there.
     */
    const marksStart = (i: number): boolean => {
        const cur = tok[i];
        if (!(isPictograph(cur) || isRegionalIndicator(cpOf(cur)))) return false;
        let j = i - 1;
        while (j >= 0 && (isModifier(cpOf(tok[j])) || tok[j] === '\u{200D}')) j -= 1;
        if (j < 0) return false;
        return !(isPictograph(tok[j]) || isRegionalIndicator(cpOf(tok[j])) || STRONG.has(tok[j]) || tok[j] === ' ');
    };
    /** Is token `i` a particle that surely is one (を anywhere; another after a word the rules can see)? */
    const particle = (i: number): boolean => i >= 0 && (tok[i] === 'を' || (PARTICLES.has(tok[i]) && knownEnd(i)));
    /**
     * Is token `i` the second kana of a two-kana particle (%%%への, みんなにも)? Only after a
     * particle the rules are sure of, not where a listed word starts, and not when the kana after
     * it only continues a word (にもっと, とのんびり).
     */
    const compound = (i: number): boolean =>
        i >= 1 && particle(i - 1) && (COMPOUND[tok[i - 1]] ?? '').includes(tok[i])
        && !WORD_INNER.has(tok[i + 1]) && !startsWord.has(i) && !startsAttached.has(i);
    /** Does the sentence open by addressing the reader (the nickname, さん / ちゃん / くん, then へ)? */
    const address = (i: number): boolean => {
        if (tok[i - 1] !== 'へ' || !isNicknamePlaceholder(tok[0] ?? '')) return false;
        // %%%への… / %%%へも…: へ is a plain particle there, not the end of an address.
        if (tok[i] === 'の' || PARTICLES.has(tok[i])) return false;
        const mid = tok.slice(1, i - 1).join('');
        return mid === '' || mid === 'さん' || mid === 'ちゃん' || mid === 'くん';
    };
    /**
     * Is token `i` a particle that leans on the word before a run of emoji (花火😊の夏): の always,
     * another (はがをにでともへや) when no hiragana follows it. It starts no column, and the end of
     * the run is no pause there.
     */
    const leans = (i: number): boolean => {
        if (!marksEnd(i)) return false;
        if (tok[i] === 'の') return true;
        return PARTICLES.has(tok[i]) && !isHiragana(tok[i + 1]);
    };
    /** Does a phrase end just before token `i` (a pause, her space, a run of marks not leant on)? */
    const pause = (i: number): boolean => STRONG.has(tok[i - 1]) || tok[i - 1] === ' ' || (marksEnd(i) && !leans(i));
    /** Is token `i` an honorific お / ご that begins a word (before a kanji, whatever precedes it)? */
    const honorific = (i: number): boolean =>
        HONORIFICS.has(tok[i]) && (isKanjiOrKatakana(tok[i + 1]) || i === 0 || isKanjiOrKatakana(tok[i - 1]) || pause(i) || particle(i - 1));

    /** The reason score of a cut before token `i`, or null when it has none. */
    const reason = (i: number): number | null => {
        if (pause(i) || address(i)) return SCORE.pause;
        if (isKanjiOrKatakana(tok[i]) && isHiragana(tok[i - 1])) return SCORE.wordStart;
        if (startsWord.has(i) || (isNicknamePlaceholder(tok[i] ?? '') && isHiragana(tok[i - 1]))) return SCORE.wordStart;
        if (particle(i - 1) || compound(i - 1)) return SCORE.particle;
        return null;
    };

    /** May a column start at token `i`? */
    const ok = (i: number): boolean => {
        const cur = tok[i];
        const prev = tok[i - 1];
        if (inside.has(i) || inFace.has(i) || honorific(i - 1) || leans(i) || marksStart(i) || compound(i)) return false;
        if (startsAttached.has(i) && !pause(i)) return false;
        if (NO_BREAK_BEFORE.has(cur) || isModifier(cpOf(cur)) || /^\p{M}$/u.test(cur)) return false;
        if (prev === '\u{200D}' || NO_BREAK_AFTER.has(prev)) return false;
        if (isRegionalIndicator(cpOf(cur)) && indicatorsBefore(i) % 2 === 1) return false;
        if (isAsciiChar(prev) && isAsciiChar(cur) && prev !== ' ' && cur !== ' ') return false;
        return true;
    };

    /**
     * The best cut after `last` for the boundary at `want` (columns `target` wide), or -1. With
     * `far` false a pause or another reason may stray `MAX_DEVIATION.reason`, a reasonless cut
     * `.plain`; with `far` true a pause may stray `.pause`. Returns the cut and whether it has a reason.
     */
    const bestCut = (last: number, want: number, target: number, far: boolean): { at: number; reasoned: boolean } => {
        let best = -1;
        let bestQ = -Infinity;
        let reasoned = false;
        // A cut at the very end would leave an empty column, so cuts run up to the last token.
        for (let i = last + 1; i < tok.length; i += 1) {
            if (!ok(i)) continue;
            // Off its even point, or off an even column from the last cut, whichever is worse:
            // a cut near its point that leaves the column before it long loses to a nearer one.
            const dev = Math.max(Math.abs(cum[i] - want), Math.abs(cum[i] - cum[last] - target)) / target;
            const why = reason(i);
            const reach = why === null ? MAX_DEVIATION.plain : why === SCORE.pause && far ? MAX_DEVIATION.pause : MAX_DEVIATION.reason;
            if (dev > reach) continue;
            const run = why === null && isHiragana(tok[i - 1]) && isHiragana(tok[i]);
            // A hiragana right after a word the rules can see, or after a kanji's one kana, leans on it.
            const glue = why === null && isHiragana(tok[i]) && (knownEnd(i)
                || (isKanjiOrKatakana(tok[i - 2]) && isHiragana(tok[i - 1]) && !PARTICLES.has(tok[i - 1])));
            const q = (why ?? (glue ? SCORE.glue : run ? SCORE.run : 0)) - BALANCE * dev;
            if (q > bestQ) {
                bestQ = q;
                best = i;
                reasoned = why !== null;
            }
        }
        return { at: best, reasoned };
    };

    /**
     * The sentence laid out in `ncols` columns: its lines, ladder size, narrowest column (share of
     * the even width) and how many of its cuts have no reason (plain or last-resort cuts).
     */
    const layout = (ncols: number): { lines: string[]; size: VerticalSize; narrowest: number; plain: number } => {
        const target = total / ncols;
        const cuts: number[] = [];
        let plain = 0;
        let last = 0;
        for (let k = 1; k < ncols; k += 1) {
            const want = k * target;
            // A far pause is a fallback: only when no cut with a reason lies within the ordinary reach.
            let cut = bestCut(last, want, target, false);
            if (!cut.reasoned) {
                const far = bestCut(last, want, target, true);
                if (far.at >= 0 && far.reasoned) cut = far;
            }
            let best = cut.at;
            if (best < 0) {
                for (let i = last + 1; i < tok.length; i += 1) {
                    if (ok(i) && cum[i] >= want) {
                        best = i;
                        break;
                    }
                }
            }
            if (best <= last) continue;
            if (!cut.reasoned || cut.at < 0) plain += 1;
            cuts.push(best);
            last = best;
        }

        const bounds = [0, ...cuts, tok.length];
        const lines = bounds.slice(1)
            .map((end, n) => tok.slice(bounds[n], end).join('').trim())
            .filter((line) => line !== '');
        const widths = lines.map((line) => dlen(line, nickname));
        const widest = Math.max(0, ...widths);
        return { lines, size: verticalSize(widest || 1, ncols), narrowest: Math.min(...widths) / target, plain };
    };

    const ncols = total <= 9 ? 1 : total <= 20 ? 2 : total <= 34 ? 3 : total <= 50 ? 4 : 5;
    const chosen = layout(ncols);
    // No stub column: a column under .45 of the even width asks for one column fewer, taken when
    // its ladder size is not smaller. A cut without a reason asks too, and one column fewer is then
    // taken when its size is not smaller, it has fewer reasonless cuts and no stub of its own.
    const stub = chosen.narrowest < STUB;
    if (ncols > 1 && chosen.lines.length > 1 && (stub || chosen.plain > 0)) {
        const fewer = layout(ncols - 1);
        const better = fewer.size >= chosen.size && (stub || (fewer.plain < chosen.plain && fewer.narrowest >= STUB));
        if (better) return { lines: fewer.lines, size: fewer.size };
    }
    return { lines: chosen.lines, size: chosen.size };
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
