import { describe, it, expect } from 'vitest';
import { dlen } from './text';
import { ATTACHED, KEEP_TOGETHER, uprightDigits, VERTICAL_SIZES, verticalSize, vsplit } from './vsplit';
import { sentenceBlock } from '../../recapCopy';
import { SENTENCE_INSET, STAGE_W } from './stage';
import { TEXT_SIDES } from './textSide';

const SKIN = /^[\u{1F3FB}-\u{1F3FF}]/u;
const NO_BREAK_BEFORE = '、。！？!?」』）)]〜~ー…‥っゃゅょぁぃぅぇぉッャュョァィゥェォ♡♥☆★♪・.,，\uFE0F\u200D';

/** The rules every split keeps, whatever the text. */
function expectCleanBreaks(lines: string[]) {
    for (let k = 1; k < lines.length; k += 1) {
        const before = Array.from(lines[k - 1]);
        const first = Array.from(lines[k])[0];
        const last = before[before.length - 1];
        expect(NO_BREAK_BEFORE.includes(first), `line ${k} starts with ${first}`).toBe(false);
        expect(SKIN.test(lines[k]), `line ${k} starts with a skin tone`).toBe(false);
        expect('「『（(['.includes(last) || last === '\u200D', `line ${k - 1} ends with ${last}`).toBe(false);
    }
}

describe('vsplit (Ref §B.11.2)', () => {
    it('keeps a text of up to 9 widths in one column at 46', () => {
        expect(vsplit('おはよう', '')).toEqual({ lines: ['おはよう'], size: 46 });
        expect(vsplit('あ'.repeat(9), '')).toEqual({ lines: ['あ'.repeat(9)], size: 46 });
    });

    // A run of あ has no reason to cut anywhere (follow-up 2, rule 3): at 10, 21 and 35 widths one
    // column fewer sets it at the same size, so it is taken; elsewhere the size would drop. From 51
    // to 60, five columns are capped at 38 by the side rule's zone, so four (at 42, then 38) are taken.
    it.each([
        [10, 1], [20, 2], [21, 2], [34, 3], [35, 3], [50, 4], [51, 4], [60, 4], [61, 5], [80, 5],
    ])('a run of あ %i widths wide takes %i columns', (n, cols) => {
        expect(vsplit('あ'.repeat(n), '').lines).toHaveLength(cols);
    });

    it('cuts two columns after 、 rather than at the exact middle', () => {
        // 16 widths, target 8: after 、 (cum 10, dev .25) scores 3.5 - 1 = 2.5, after と (cum 8) 1.6.
        expect(vsplit('きょうはありがとう、またあしたね', '')).toEqual({
            lines: ['きょうはありがとう、', 'またあしたね'], size: 46,
        });
    });

    it('prefers a cut after a particle to an even cut elsewhere', () => {
        // 12 widths, target 6: after 日は (cum 5, dev 1/6) scores 1.6 - .67 = .93; the even cut
        // (お|か, inside a hiragana run) costs the run's penalty.
        expect(vsplit('あいう日はおかきくけこさ', '').lines).toEqual(['あいう日は', 'おかきくけこさ']);
    });

    it('never breaks before a small kana or a closing bracket, nor after an opening one', () => {
        // The even cut (6) would put ょ / 」 at the top of a column; the first equal neighbour (5) wins.
        expect(vsplit('あいうえおきょうかくけこ', '').lines).toEqual(['あいうえお', 'きょうかくけこ']);
        // 18 widths, target 9 (one column would be smaller, so two stay). After 」 (cum 10) and
        // before く (cum 8) are both 1/9 off; the one inside the hiragana run costs; before 」 never.
        expect(vsplit('「あいうえおかきく」けこさしすせそた', '').lines).toEqual(['「あいうえおかきく」', 'けこさしすせそた']);
        // Before 「 (cum 8, 1/9 off) wins; after 「 (cum 9, the even point) is never allowed.
        expect(vsplit('かきくけこさしす「あいうえおかきくけ', '').lines).toEqual(['かきくけこさしす', '「あいうえおかきくけ']);
    });

    it('takes the first allowed cut past the target when none is within the deviation limit', () => {
        // One column would be smaller (42), so the short second column stays.
        expect(vsplit(`あ${'っ'.repeat(10)}いう`, '')).toEqual({ lines: [`あ${'っ'.repeat(10)}`, 'いう'], size: 46 });
    });

    it('lays out one column fewer when a column is a stub and the size does not drop', () => {
        // い alone is under .45 of the even width; one column is 46 too.
        expect(vsplit(`あ${'っ'.repeat(10)}い`, '')).toEqual({ lines: [`あ${'っ'.repeat(10)}い`], size: 46 });
    });

    it('skips a cut it cannot make', () => {
        expect(vsplit(`あ${'っ'.repeat(10)}`, '').lines).toEqual([`あ${'っ'.repeat(10)}`]);
    });

    it('never cuts inside an ASCII word', () => {
        const text = 'Good morning everyone, see you tomorrow at the hall';
        const { lines } = vsplit(text, '');
        expect(lines.length).toBeGreaterThan(1);
        expect(lines.join(' ')).toBe(text);
        expectCleanBreaks(lines);
    });

    it('keeps the placeholder whole and as written, and measures it at the nickname\'s width', () => {
        const { lines } = vsplit('％％％、きょうもおつかれさま。ゆっくりやすんでね', 'ゆきのん');
        expect(lines.join('')).toBe('％％％、きょうもおつかれさま。ゆっくりやすんでね');
        expect(lines[0].startsWith('％％％')).toBe(true);
        // 25 widths (4 + 21) -> 3 columns.
        expect(lines).toHaveLength(3);
        expect(vsplit('%%%、おやすみ', 'ゆき').lines).toEqual(['%%%、おやすみ']);
    });

    it.each([
        ['100%％％％へ', '100%', 'へ'],
        ['％％％%へ', '', '%へ'],
        ['1%%%%へ', '1', '%へ'],
        ['へ%%%%', 'へ', '%'],
    ])('leaves a literal %% beside a placeholder where it was: %s', (text, before, after) => {
        const { lines } = vsplit(text, 'ゆき');
        expect(lines.join('')).toBe(text);
        // The placeholder the line holds is the one the text holds (leftmost match, as replaceNickname reads it).
        expect(lines.join('').replace(/%%%|％％％/, '[N]')).toBe(`${before}[N]${after}`);
    });

    it('measures a blank nickname as the mask that is drawn', () => {
        // 『＊＊＊』 is 5 wide: with it the text is 10 wide (2 columns); at width 0 it would be 5 (1 column).
        expect(vsplit('%%%、おやすみ', '').lines).toHaveLength(2);
        expect(vsplit('%%%、おやすみ', '  ').lines).toHaveLength(2);
    });

    it('splits a run of flags only between flags', () => {
        // Twenty-two flags: 44 indicators of .5 = 22 widths -> 3 columns, then 2 (the cuts between
        // flags have no reason and two columns are as large: follow-up 2, rule 3).
        const flags = '🇯🇵🇫🇷🇩🇪🇮🇹🇪🇸🇬🇧🇺🇸🇨🇦🇧🇷🇰🇷🇹🇼'.repeat(2);
        const { lines } = vsplit(flags, '');
        expect(lines).toHaveLength(2);
        expect(lines.join('')).toBe(flags);
        for (const line of lines) expect(Array.from(line).length % 2, line).toBe(0);
    });

    it('keeps a keycap and a subdivision flag whole', () => {
        const keycap = '1\u{FE0F}\u{20E3}';
        const subdivision = '\u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}';
        for (const text of [`あいうえお${keycap}かきくけこ`, `あいうえおか${subdivision}きくけこ`, `あいうえお${keycap}${subdivision}${keycap}かきくけこさし`]) {
            const { lines } = vsplit(text, '');
            expect(lines.join('')).toBe(text);
            for (const line of lines.slice(1)) {
                const first = line.codePointAt(0) ?? 0;
                expect(first === 0x20e3 || first === 0xfe0f || (first >= 0xe0020 && first <= 0xe007f), line).toBe(false);
            }
            for (const line of lines.slice(0, -1)) {
                expect(line.endsWith('1') || line.endsWith('\u{1F3F4}'), line).toBe(false);
            }
        }
    });

    it('never separates an emoji from its joiner, selector or skin tone', () => {
        const text = 'みんなで👨‍👩‍👧おでかけしたよ❤️👍🏻たのしかったね🌸また行こうね';
        const { lines } = vsplit(text, '');
        expect(lines.join('')).toBe(text);
        expectCleanBreaks(lines);
    });

    it('collapses whitespace runs and trims each line', () => {
        // U+3000 is whitespace too (as in the reference's Python).
        expect(vsplit('  おは\n\nまた　ね  ', '').lines).toEqual(['おは また ね']);
    });

    it('keeps the rules on longer real-looking texts', () => {
        for (const text of [
            '今日はライブありがとうございました！みんなの声がちゃんと届いてたよ。また会える日まで、元気でいてね🌙',
            '「おはよう」って言える朝が、いちばん好き。きょうも一日、がんばろうね☀️',
            'ねえ%%%、きいてきいて！さっきね、空にすごく大きな虹が出てたの🌈 写真とったから見てね',
        ]) {
            const { lines, size } = vsplit(text, 'ひかり✨');
            expectCleanBreaks(lines);
            expect([25, 30, 34, 38, 42, 46]).toContain(size);
            const widest = Math.max(...lines.map((l) => dlen(l, 'ひかり✨')));
            expect(size).toBe(verticalSize(widest, lines.length));
        }
    });
});

describe('vsplit keeps words whole (Ref §B.11.2, as built)', () => {
    it('reported: a greeting after a particle stays whole', () => {
        // 13 widths, target 6.5: after 今日も (cum 3, dev .54) is a particle after a kanji, within
        // the ±.6 a cut with a reason may stray; おつかれさま is kept together.
        expect(vsplit('今日もおつかれさまでした🌙', '').lines).toEqual(['今日も', 'おつかれさまでした🌙']);
    });

    it('reported: no stranded お before つかれさま', () => {
        const { lines } = vsplit('きょうも一日おつかれさま、ゆっくり休んでね🌙', '');
        // 22 widths, 3 columns: a cut before a listed word is a word start, so the first cut falls
        // before おつかれさま (never inside it), the 、 the second.
        expect(lines).toEqual(['きょうも一日', 'おつかれさま、', 'ゆっくり休んでね🌙']);
    });

    it('reported: her own space is the cut', () => {
        const { lines } = vsplit('%%%、きょうも来てくれてありがとう♡ また明日ね。', 'ゆき');
        expect(lines[lines.length - 1]).toBe('また明日ね。');
        expect(lines[lines.length - 2].endsWith('ありがとう♡')).toBe(true);
    });

    it('reported: no cut inside いつも or となり', () => {
        const { lines } = vsplit('%%%、いつもとなりで笑ってくれてありがとう、来年もよろしくね', '');
        expect(lines.join('/')).not.toMatch(/いつもと\/なり|いつ\/も/);
    });

    it('rule 1: a space is a strong pause, dropped at the column edge', () => {
        expect(vsplit('あいう えおかきくけこさし', '').lines).toEqual(['あいう', 'えおかきくけこさし']);
    });

    it('rule 2: the end of a run of marks or emoji is a strong pause; the mark stays above', () => {
        expect(vsplit('あいう♡えおかきくけこさし', '').lines).toEqual(['あいう♡', 'えおかきくけこさし']);
        expect(vsplit('あいう🌸✨えおかきくけこさ', '').lines).toEqual(['あいう🌸✨', 'えおかきくけこさ']);
    });

    it('rule 3: a kanji or katakana after hiragana starts a word', () => {
        expect(vsplit('あいうえ漢字おかきくけこ', '').lines).toEqual(['あいうえ', '漢字おかきくけこ']);
        expect(vsplit('あいうえカタおかきくけこ', '').lines).toEqual(['あいうえ', 'カタおかきくけこ']);
    });

    it('rule 4: a particle counts only after a kanji or katakana', () => {
        // Inside a hiragana run は earns nothing: the cut goes to the even point (cum 9), not after は
        // (cum 8). 18 widths, so one column would be smaller and two stay.
        expect(vsplit('あいうえおかきはくけこさしすせそたち', '').lines).toEqual(['あいうえおかきはく', 'けこさしすせそたち']);
        expect(vsplit('あいうカはおかきくけこさ', '').lines).toEqual(['あいうカは', 'おかきくけこさ']);
    });

    it('rule 5: no cut inside a keep-together word, longest match first', () => {
        expect(vsplit('あいうえおやすみかきくけ', '').lines).toEqual(['あいうえ', 'おやすみかきくけ']);
        // おつかれ alone would allow おつかれ|さま (cum 8 of target 8.5); the cut before the whole
        // word is a word start.
        expect(vsplit('あいうえおつかれさまかきくけこさし', '').lines)
            .toEqual(['あいうえ', 'おつかれさまかきくけこさし']);
        for (const word of [
            'おつかれさま', 'おつかれ', 'ありがとう', 'おやすみ', 'おはよう', 'こんにちは', 'こんばんは',
            'だいすき', 'がんばろう', 'がんばって', 'がんばる', 'がんばれ', 'よろしく', 'うれしい',
            'たのしい', 'しあわせ', 'ごめんね', 'またね', 'ただいま', 'おかえり', 'いつも', 'これから',
            'みんな', 'ずっと', 'きょう', 'あした', 'きのう', 'いっしょ', 'ほんとう', 'ほんとに',
            'たくさん', 'だいじょうぶ', 'わたし', 'あなた', 'きみ',
        ]) expect(KEEP_TOGETHER, word).toContain(word);
    });

    it('rule 6: no cut right after an honorific お or ご that begins a word', () => {
        // お|仕 would be a word start (rule 3) at the even point; お begins a word after 字.
        expect(vsplit('かきくけ字お仕事あいうえ', '').lines).toEqual(['かきくけ', '字お仕事あいうえ']);
        expect(vsplit('かきくけ字ご仕事あいうえ', '').lines).toEqual(['かきくけ', '字ご仕事あいうえ']);
    });

    it('rule 7: a reasonless cut inside a hiragana run costs more than a little balance', () => {
        // 18 widths, target 9: the even cut あ|い costs (run), 八|あ costs more (glue); between two
        // kanji (七|八, 2/9 off) has no reason and no cost, so it wins.
        expect(vsplit('一二三四五六七八あいうえおかきくけこ', '').lines).toEqual(['一二三四五六七', '八あいうえおかきくけこ']);
    });

    it('rule 7: a cut with a reason may stray up to .6 of a column', () => {
        // After 一日も (cum 3 of target 6, dev .5): past the plain .45, within .6.
        expect(vsplit('一日もあいうえおかきくけ', '').lines).toEqual(['一日も', 'あいうえおかきくけ']);
    });
});

describe('verticalSize', () => {
    it.each([
        [4, 1, 46], // min(46, 146, 291)
        [13, 3, 42], // floor(640 / 14.17) = 45
        [14, 3, 38], // floor(640 / 15.26) = 41
        [17, 4, 34], // floor(640 / 18.53) = 34
        [20, 4, 25], // 29 -> the lowest step
        [30, 5, 25], // 19 -> floor 24 -> the lowest step
    ])('widest %f over %i columns -> %i', (widest, cols, size) => {
        expect(verticalSize(widest, cols)).toBe(size);
    });
});

describe('verticalSize keeps the sentence inside the side rule\'s zone (Ref §B.11, kit/textSide.ts)', () => {
    const width = (ncols: number, size: number) => sentenceBlock(Array.from({ length: ncols }, () => 'あ'), size, '').width;

    it('five balanced columns set at 38 (361 px), four stay at 46', () => {
        // Short columns: only the zone limits the size.
        expect(verticalSize(10, 5)).toBe(38);
        expect(width(5, 38)).toBeCloseTo(361, 5);
        expect(verticalSize(10, 4)).toBe(46);
    });

    it('for every column count and every size it returns, the block stays inside the zone on both sides', () => {
        const leftEnd = TEXT_SIDES.left.zone[1] * STAGE_W;
        const rightStart = TEXT_SIDES.right.zone[0] * STAGE_W;
        const seen = new Set<number>();
        for (let ncols = 1; ncols <= 5; ncols += 1) {
            for (let widest = 0.5; widest <= 70; widest += 0.25) {
                const size = verticalSize(widest, ncols);
                seen.add(size);
                const w = width(ncols, size);
                expect({ ncols, widest, left: SENTENCE_INSET + w <= leftEnd }).toEqual({ ncols, widest, left: true });
                expect({ ncols, widest, right: STAGE_W - SENTENCE_INSET - w >= rightStart }).toEqual({ ncols, widest, right: true });
            }
        }
        expect([...seen].sort((a, b) => b - a)).toEqual([...VERTICAL_SIZES]);
    });
});

describe('uprightDigits', () => {
    it('wraps 1–2 digit runs that do not touch letters or digits', () => {
        expect(uprightDigits('あと12日')).toEqual(['あと', { tcy: '12' }, '日']);
        expect(uprightDigits('5時と7時')).toEqual([{ tcy: '5' }, '時と', { tcy: '7' }, '時']);
        expect(uprightDigits('%%%3')).toEqual(['%%%', { tcy: '3' }]);
    });

    it('leaves longer numbers and alphanumeric runs alone', () => {
        expect(uprightDigits('2026年')).toEqual(['2026年']);
        expect(uprightDigits('A1とB22')).toEqual(['A1とB22']);
        expect(uprightDigits('')).toEqual([]);
    });
});

// Invented sentences only (never a real message). Nickname stand-ins 1, 2 and 5 wide.
const WIDTHS = { 1: 'あ', 2: 'あい', 5: 'あ(アイ)' } as const;
type Width = keyof typeof WIDTHS;
const at = (text: string, w: Width) => vsplit(text, WIDTHS[w]);

const SET = {
    honorific: 'これからもみなさんとのご縁を大事にしていきたいとおもうよ！',
    kanjiShi: 'きょうは%%%に話したいことがたくさんあったんだけどなー、思い出せないなー',
    kudasaru: 'いつも応援してくださるみなさんがいて、%%%はずっと見まもっていてくれて、とても心強いです。',
    address: '%%%へまいにちそばでわらってくれてありがとう。',
    okage: 'こうして楽しい毎日をすごせるのも%%%のおかげだよ、ほんとにありがとう',
    jikan: 'まいにちのできごとをゆっくりお話しできるじかんがだいすきです',
    addressSan: '%%%さんへ いつも見ていてくれることがなによりのちからになっています！',
} as const;

describe('vsplit keeps words whole on her closing sentences (Ref §B.11.2, final round)', () => {
    it('rule 7: an honorific ご before a kanji is never cut from it', () => {
        expect(at(SET.honorific, 1)).toEqual({ size: 38, lines: ['これからもみなさんとのご縁を', '大事にしていきたいと', 'おもうよ！'] });
    });

    it.each([1, 2, 5] as const)('rules 2 and 8: a kanji + し is a verb, not a particle (width %i)', (w) => {
        expect(at(SET.kanjiShi, w)).toEqual({
            size: 38, lines: ['きょうは%%%に', '話したいことが', 'たくさんあったんだけどなー、', '思い出せないなー'],
        });
    });

    it.each([1, 2, 5] as const)('rule 3: an attached word (くださ, くれ) never starts a column (width %i)', (w) => {
        const { lines } = at(SET.kudasaru, w);
        expect(lines.join('')).toBe(SET.kudasaru);
        expect(lines.some((l) => l.startsWith('くださ') || l.startsWith('くれ') || l.startsWith('てくださ'))).toBe(false);
    });

    it.each([1, 2, 5] as const)('rules 3 and 5: the nickname is a word start (width %i)', (w) => {
        expect(at(SET.kudasaru, w)).toEqual({
            size: 30, lines: ['いつも応援してくださるみなさんがいて、', '%%%はずっと', '見まもっていてくれて、', 'とても心強いです。'],
        });
    });

    it.each([[1, 46], [2, 46]] as const)('rule 6: the address %%%へ is a pause; そば is one word (width %i)', (w, size) => {
        expect(at(SET.address, w)).toEqual({ size, lines: ['%%%へまいにち', 'そばでわらってくれて', 'ありがとう。'] });
    });

    it('rule 6: a wide nickname stands alone with its へ, at a pause', () => {
        expect(at(SET.address, 5)).toEqual({ size: 42, lines: ['%%%へ', 'まいにちそばで', 'わらってくれてありがとう。'] });
    });

    it.each([1, 2] as const)('rules 3 and 5: こうして and おかげ stay whole (width %i)', (w) => {
        expect(at(SET.okage, w)).toEqual({ size: 38, lines: ['こうして楽しい毎日を', 'すごせるのも%%%のおかげだよ、', 'ほんとにありがとう'] });
    });

    it('rule 5: before the nickname after a hiragana is a word start (width 5)', () => {
        expect(at(SET.okage, 5)).toEqual({ size: 46, lines: ['こうして楽しい毎日を', 'すごせるのも', '%%%のおかげだよ、', 'ほんとにありがとう'] });
    });

    it('rules 1 and 8: no column starts with ん, and a kana after a kanji leans on it', () => {
        expect(at(SET.jikan, 1)).toEqual({ size: 38, lines: ['まいにちのできごとを', 'ゆっくりお話しできるじかんが', 'だいすきです'] });
    });

    it('rule 9: a pause may stray further from the even width', () => {
        expect(at(SET.addressSan, 1)).toEqual({ size: 34, lines: ['%%%さんへ', 'いつも見ていてくれることが', 'なによりのちからになっています！'] });
        for (const w of [2, 5] as const) {
            expect(at(SET.addressSan, w)).toEqual({ size: 42, lines: ['%%%さんへ', 'いつも見ていてくれることが', 'なによりのちからに', 'なっています！'] });
        }
    });

    it('rule 1: を and ん never start a column', () => {
        for (const text of ['あいうえおかきくけこを見た', 'あいうえおかきくけさんぽ']) {
            for (const line of vsplit(text, '').lines.slice(1)) expect(line[0]).not.toMatch(/[んを]/);
        }
    });

    it.each([1, 2, 5] as const)('over the set: no column starts with ん, を, a small kana or an attached word; no listed word split (width %i)', (w) => {
        for (const text of Object.values(SET)) {
            const { lines } = at(text, w);
            expect(lines.join('')).toBe(text.replace(/\s+/g, ''));
            expectCleanBreaks(lines);
            for (const line of lines.slice(1)) {
                expect(line[0], line).not.toMatch(/[んをっゃゅょぁぃぅぇぉ]/);
                for (const word of ATTACHED) expect(line.startsWith(word), `${line} / ${word}`).toBe(false);
            }
            for (let k = 1; k < lines.length; k += 1) {
                const seam = `${lines[k - 1]}|${lines[k]}`;
                for (const word of [...KEEP_TOGETHER, ...ATTACHED]) {
                    for (let cut = 1; cut < word.length; cut += 1) {
                        expect(seam.includes(`${word.slice(0, cut)}|${word.slice(cut)}`), `${seam} splits ${word}`).toBe(false);
                    }
                }
            }
        }
    });
});

// Invented sentences only. Emoji written as escapes so the sequences are exact.
const FAMILY = '\u{1F468}‍\u{1F469}‍\u{1F467}';
const FLAG_JP = '\u{1F1EF}\u{1F1F5}';
const KEYCAP = '#️⃣';
const SMILE = '☺️';
const FOLLOW = {
    star: '%%%、いつも見つけてくれてありがとう\u{1F31F}',
    fireworks: `%%%と見た花火${SMILE}、家族みんな${FAMILY}で${FLAG_JP}の夏を楽しんだよ${KEYCAP}`,
    live: 'ライブ\u{1F3A4}が楽しみだね、%%%も来てくれるかな',
    seasons: '夏\u{1F33B}も冬⛄も%%%といっしょがいいな',
    thinking: 'ねぇ、%%%のことをずっと考えていたよ',
    cold: '今日は寒いね\u{1F60A}でも心はあったかいよ',
    love: 'だいすきだよ\u{1F497}はやく会いたいな',
    farPause: 'あしたもいっしょにいきたいんだけどなー、%%%はどうかな',
    thanks: 'みんな\u{1F495}のおかげで今日もがんばれたよ',
} as const;

describe('vsplit: a far pause is a fallback, a particle leans on its emoji run, no stub column (Ref §B.11.2, follow-up)', () => {
    it.each([
        [FOLLOW.star, 1, 46, ['%%%、いつも見つけてくれて', 'ありがとう\u{1F31F}']],
        [FOLLOW.star, 2, 42, ['%%%、いつも', '見つけてくれてありがとう\u{1F31F}']],
        [FOLLOW.star, 5, 46, ['%%%、', 'いつも見つけてくれて', 'ありがとう\u{1F31F}']],
        ...([1, 2, 5] as const).map((w) => [FOLLOW.fireworks, w, 46, [`%%%と見た花火${SMILE}、`, `家族みんな${FAMILY}で${FLAG_JP}の`, `夏を楽しんだよ${KEYCAP}`]] as const),
        [FOLLOW.live, 1, 46, ['ライブ\u{1F3A4}が楽しみだね、', '%%%も来てくれるかな']],
        [FOLLOW.live, 2, 46, ['ライブ\u{1F3A4}が楽しみだね、', '%%%も来てくれるかな']],
        [FOLLOW.live, 5, 46, ['ライブ\u{1F3A4}が楽しみだね、', '%%%も', '来てくれるかな']],
        ...([1, 2, 5] as const).map((w) => [FOLLOW.seasons, w, 46, ['夏\u{1F33B}も冬⛄も%%%と', 'いっしょがいいな']] as const),
        [FOLLOW.thinking, 5, 46, ['ねぇ、%%%のことを', 'ずっと考えていたよ']],
        ...([1, 2, 5] as const).map((w) => [FOLLOW.cold, w, 46, ['今日は寒いね\u{1F60A}', 'でも心はあったかいよ']] as const),
        ...([1, 2, 5] as const).map((w) => [FOLLOW.love, w, 46, ['だいすきだよ\u{1F497}', 'はやく会いたいな']] as const),
        ...([1, 2, 5] as const).map((w) => [FOLLOW.farPause, w, 46, ['あしたもいっしょに', 'いきたいんだけどなー、', '%%%はどうかな']] as const),
        ...([1, 2, 5] as const).map((w) => [FOLLOW.thanks, w, 46, ['みんな\u{1F495}のおかげで', '今日もがんばれたよ']] as const),
    ] as const)('%s at width %i: [%i] %j', (text, w, size, lines) => {
        expect(at(text, w as Width)).toEqual({ size, lines: [...lines] });
    });

    it('no column starts with の after a run of emoji', () => {
        for (const w of [1, 2, 5] as const) {
            for (const text of Object.values(FOLLOW)) {
                for (const line of at(text, w).lines.slice(1)) expect(line[0], line).not.toBe('の');
            }
        }
    });
});

// Invented sentences only.
describe('vsplit: きみ ends like the pronoun, a real address, no reasonless cut, a trailing emoji run (Ref §B.11.2, follow-up 2)', () => {
    it.each([
        ['あたらしい曲が好きみたいでよかった、またきいてね', 46, ['あたらしい曲が', '好きみたいでよかった、', 'またきいてね']],
        ['この話の続きみたいな夢をみたんだ、ふしぎだね', 46, ['この話の続きみたいな', '夢をみたんだ、', 'ふしぎだね']],
        ['今日きみに会えてほんとうにうれしかったよ', 46, ['今日きみに会えて', 'ほんとうにうれしかったよ']],
        ['きみたちのおかげで今日もしあわせだよ', 46, ['きみたちのおかげで', '今日もしあわせだよ']],
    ] as const)('G1: %s', (text, size, lines) => {
        for (const w of [1, 2, 5] as const) expect(at(text, w)).toEqual({ size, lines: [...lines] });
    });

    const SAN_NO = '%%%さんへのありがとうをいっぱいこめてうたいました';
    const HE_NO = '%%%へのプレゼントをえらぶのがたのしくてしかたないよ';
    const HE_MO = '%%%へもみんなへもありがとうを伝えたいな';
    const SAN_SPACE = '%%%さんへ いつも応援してくれてありがとう';
    const HE_COMMA = '%%%へ、今日もおつかれさまでした';
    const CHAN_FLOWER = '%%%ちゃんへ\u{1F338}きょうもいちにちがんばったね';

    it.each([
        [SAN_NO, 2, 42, ['%%%さんへの', 'ありがとうを', 'いっぱいこめてうたいました']],
        [SAN_NO, 5, 42, ['%%%さんへの', 'ありがとうを', 'いっぱいこめてうたいました']],
        [HE_NO, 5, 46, ['%%%への', 'プレゼントをえらぶのが', 'たのしくてしかたないよ']],
        [HE_MO, 5, 46, ['%%%へも', 'みんなへも', 'ありがとうを伝えたいな']],
        [HE_MO, 1, 46, ['%%%へもみんなへも', 'ありがとうを伝えたいな']],
        [HE_MO, 2, 46, ['%%%へもみんなへも', 'ありがとうを伝えたいな']],
        [SAN_SPACE, 2, 46, ['%%%さんへ', 'いつも応援してくれて', 'ありがとう']],
        [SAN_SPACE, 5, 46, ['%%%さんへ', 'いつも応援してくれて', 'ありがとう']],
        [SAN_SPACE, 1, 38, ['%%%さんへ', 'いつも応援してくれてありがとう']],
        [HE_COMMA, 2, 46, ['%%%へ、', '今日もおつかれさまでした']],
        [HE_COMMA, 5, 46, ['%%%へ、', '今日もおつかれさまでした']],
        [CHAN_FLOWER, 2, 46, ['%%%ちゃんへ\u{1F338}', 'きょうも', 'いちにちがんばったね']],
        [CHAN_FLOWER, 1, 38, ['%%%ちゃんへ\u{1F338}', 'きょうもいちにちがんばったね']],
    ] as const)('G2–G4: %s at width %i: [%i] %j', (text, w, size, lines) => {
        expect(at(text, w)).toEqual({ size, lines: [...lines] });
    });

    it.each([
        [SAN_NO, 1, '%%%さんへの', 46],
        [HE_NO, 1, '%%%へのプレゼントを', 46],
        [HE_NO, 2, '%%%へのプレゼントを', 46],
    ] as const)('G2: %s at width %i opens with %s', (text, w, first, size) => {
        const got = at(text, w);
        expect(got.lines[0]).toBe(first);
        expect(got.size).toBe(size);
    });
});

// Invented sentences only.
describe('vsplit: one column fewer over a reasonless cut, no column opens on a trailing emoji run (Ref §B.11.2, follow-up 2)', () => {
    it.each([1, 2, 5] as const)('G3: a reasonless cut asks for one column fewer (width %i)', (w) => {
        expect(at('ずっと前から好きみたいで、いまもときどききいてるよ', w)).toEqual({
            size: 42, lines: ['ずっと前から好きみたいで、', 'いまもときどききいてるよ'],
        });
    });

    it('G4: an emoji run that trails her words stays with them', () => {
        expect(at('%%%ちゃんへ\u{1F338}きょうもいちにちがんばったね', 5)).toEqual({
            size: 46, lines: ['%%%ちゃんへ\u{1F338}', 'きょうも', 'いちにちがんばったね'],
        });
    });

    it('G4: a cut inside a long emoji run stays allowed', () => {
        const run = '\u{1F338}'.repeat(30);
        const { lines } = vsplit(run, '');
        expect(lines.join('')).toBe(run);
        expect(lines.length).toBeGreaterThan(1);
    });
});

// Invented sentences only.
describe('vsplit: a two-kana particle is one particle (Ref §B.11.2, follow-up 3)', () => {
    const NONE = [1, 2, 5] as const;
    it.each([
        ['%%%へのおてがみをかいたよ', [2, 5], 46, ['%%%への', 'おてがみをかいたよ']],
        ['%%%へのおてがみをかいたよ', [1], 46, ['%%%へのおてがみを', 'かいたよ']],
        ['%%%とのおもいでがたくさんできたね', [1, 2, 5], 46, ['%%%とのおもいでが', 'たくさんできたね']],
        ['%%%でのおもいでをたいせつにするね', [2, 5], 42, ['%%%での', 'おもいでをたいせつにするね']],
        ['みんなにもきいてほしいうたができたよ', NONE, 42, ['みんなにも', 'きいてほしいうたができたよ']],
        ['%%%にはかんしゃしかないよ、ありがとう', [5], 46, ['%%%には', 'かんしゃしかないよ、', 'ありがとう']],
        ['%%%にもうれしいおしらせがあるよ、まっててね', [2, 5], 42, ['%%%にも', 'うれしいおしらせがあるよ、', 'まっててね']],
        ['%%%にもっとあいたいな、まっててね', [1, 2], 46, ['%%%にもっとあいたいな、', 'まっててね']],
        ['%%%にもっとあいたいな、まっててね', [5], 38, ['%%%にもっとあいたいな、', 'まっててね']],
        ['%%%とのんびりすごしたいな、いつか', [5], 38, ['%%%と', 'のんびりすごしたいな、いつか']],
        ['%%%にはじめてあえた日をおぼえてるよ', [5], 46, ['%%%に', 'はじめてあえた', '日をおぼえてるよ']],
        ['%%%にもらったおてがみ、たからものだよ', [5], 46, ['%%%に', 'もらったおてがみ、', 'たからものだよ']],
        ['ライブではじめてうたったうた、おぼえてる？', NONE, 46, ['ライブで', 'はじめてうたったうた、', 'おぼえてる？']],
        ['みんなともだちだよ、これからもよろしくね', NONE, 46, ['みんなともだちだよ、', 'これからもよろしくね']],
        ['%%%とはなせてうれしかった、またね', [1], 42, ['%%%とはなせてうれしかった、', 'またね']],
    ] as const)('%s at widths %j: [%i] %j', (text, widths, size, lines) => {
        for (const w of widths) expect(at(text, w as Width), `width ${w}`).toEqual({ size, lines: [...lines] });
    });
});

describe('vsplit keeps a kaomoji whole', () => {
    const SAKAI = 'いち早く%%%さんだけにグラビアチャンピオンさんVOL.10のオフショット送っちゃいます\uA4B0 \u00A8\u032E \uA4B1\u2E1D';
    it.each([
        // Two real closing sentences whose face was cut after its opening bracket.
        ['a face with spaces inside', 'そんな時は私が味方だってことを思い出してくれたら嬉しいな( \u00A8\u032E ) 頑張る%%%のことを、ずっとみているからね~！🫶🏻', '( \u00A8\u032E )'],
        ['Yi brackets and the arm after them', SAKAI, '\uA4B0 \u00A8\u032E \uA4B1\u2E1D'],
        ['full-width brackets', 'きょうもいちにちがんばったね（　´ω｀　）あしたもがんばろうね', '（ ´ω｀ ）'],
        ['a face with no brackets', 'あしたもはやいからもうねるね\u02D8\u0348\u1D55\u02D8\u0348みんなもゆっくりやすんでね', '\u02D8\u0348\u1D55\u02D8\u0348'],
        ['ASCII and letters of other scripts', 'きょうもいちにちがんばったね(\u02F6\'\u1D55\'\u02F6)あしたもがんばろうね', '(\u02F6\'\u1D55\'\u02F6)'],
        ['only ASCII, with a space', 'きょうもいちにちがんばったね( ^_^ )あしたもがんばろうね', '( ^_^ )'],
    ])('%s', (_name, text, face) => {
        for (const nickname of ['', 'ゆき', '浩(ハオ)', 'ひかりちゃん']) {
            const { lines } = vsplit(text, nickname);
            expect(lines.length).toBeGreaterThan(1);
            expect(lines.filter((line) => line.includes(face)), lines.join(' / ')).toHaveLength(1);
        }
    });

    it('never cuts a mark from its base, wherever the pair stands', () => {
        for (let n = 1; n < 24; n += 1) {
            const text = `${'あ'.repeat(n)}に\u0741${'い'.repeat(24 - n)}`;
            for (const line of vsplit(text, '').lines) expect(line).not.toMatch(/^\p{M}/u);
        }
    });

    it('still cuts inside brackets that hold her words', () => {
        const { lines } = vsplit('あした(ほんとうは今日もなんだけどね、みんなとゆっくりお話ししたいな！)まってるね', '');
        expect(lines.length).toBeGreaterThan(1);
        expect(lines.some((line) => line.includes('(') && !line.includes(')'))).toBe(true);
    });

    it('leaves a sentence with no face as it was', () => {
        expect(vsplit('きょうはありがとう(笑) またあしたね', '').lines).toEqual(['きょうはありがとう(笑)', 'またあしたね']);
    });
});
