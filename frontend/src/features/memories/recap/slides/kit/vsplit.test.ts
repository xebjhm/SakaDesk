import { describe, it, expect } from 'vitest';
import { dlen } from './text';
import { KEEP_TOGETHER, uprightDigits, verticalSize, vsplit } from './vsplit';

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

    it.each([
        [10, 2], [20, 2], [21, 3], [34, 3], [35, 4], [50, 4], [51, 5], [80, 5],
    ])('a text %i widths wide takes %i columns', (n, cols) => {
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
        // After 」 (cum 7) and before お (cum 5) are both 1/6 off; the one inside the hiragana run costs.
        expect(vsplit('「あいうえお」かきくけこ', '').lines).toEqual(['「あいうえお」', 'かきくけこ']);
        expect(vsplit('かきくけこ「あいうえおさ', '').lines).toEqual(['かきくけこ', '「あいうえおさ']);
    });

    it('takes the first allowed cut past the target when none is within the deviation limit', () => {
        expect(vsplit(`あ${'っ'.repeat(10)}い`, '').lines).toEqual([`あ${'っ'.repeat(10)}`, 'い']);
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
        const flags = '🇯🇵🇫🇷🇩🇪🇮🇹🇪🇸🇬🇧🇺🇸🇨🇦🇧🇷🇰🇷🇹🇼';
        // Eleven flags: 22 indicators of .5 = 11 widths -> 2 columns.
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
        // 22 widths, 3 columns: the word start before 一 (rule 3) wins the first cut, the 、 the second.
        expect(lines).toEqual(['きょうも', '一日おつかれさま、', 'ゆっくり休んでね🌙']);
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
        // Inside a hiragana run は earns nothing: the cut goes to the even point.
        expect(vsplit('あいうえはおかきくけこさ', '').lines).toEqual(['あいうえはお', 'かきくけこさ']);
        expect(vsplit('あいうカはおかきくけこさ', '').lines).toEqual(['あいうカは', 'おかきくけこさ']);
    });

    it('rule 5: no cut inside a keep-together word, longest match first', () => {
        expect(vsplit('あいうえおやすみかきくけ', '').lines).toEqual(['あいうえ', 'おやすみかきくけ']);
        // おつかれ alone would allow おつかれ|さま (cum 8 of target 8.5).
        expect(vsplit('あいうえおつかれさまかきくけこさし', '').lines)
            .toEqual(['あいうえおつかれさま', 'かきくけこさし']);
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
        // The even cut あ|い costs; after the kanji (cum 5, dev 1/6) has no reason but no cost.
        expect(vsplit('一二三四五あいうえおかき', '').lines).toEqual(['一二三四五', 'あいうえおかき']);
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
