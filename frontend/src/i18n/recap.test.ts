import { describe, it, expect } from 'vitest';
import en from './locales/en.json';
import ja from './locales/ja.json';
import zhCN from './locales/zh-CN.json';
import zhTW from './locales/zh-TW.json';
import yue from './locales/yue.json';

const locales = { en, ja, 'zh-CN': zhCN, 'zh-TW': zhTW, yue } as const;

/** The formatters' shared strings (`recapCopy.ts`). */
const COMMON_KEYS: readonly string[] = [
    'recap.common.monthDay',
    ...['midnight', 'lateNight', 'morning', 'noon', 'afternoon', 'evening'].map((p) => `recap.common.hour.${p}`),
];

/** The cover's and the first-words slide's narration (Ref §B.0, §B.1). */
const COVER_KEYS: readonly string[] = [
    'eyebrow', 'year', 'title', 'period', 'periodSubscribed', 'tailEnded', 'tailOngoing', 'play', 'hint', 'filmMonth',
    'live', 'videoPause', 'videoPlay', 'videoUnavailable',
].map((k) => `recap.cover.${k}`);
const FIRST_WORDS_KEYS: readonly string[] = [
    'eyebrow', 'date', 'titleNewYear', 'title', 'sub', 'stamp',
].map((k) => `recap.firstWords.${k}`);
/** The her_day and year_map narration (Ref §B.2, §B.3). */
const HER_DAY_KEYS: readonly string[] = [
    'eyebrow', 'title', 'range', 'around', 'greetBoth', 'greetMorningOnly', 'greetNightOnly', 'mataAshita', 'noPhrase', 'phraseCount',
].map((k) => `recap.herDay.${k}`);
const YEAR_MAP_KEYS: readonly string[] = [
    'eyebrow', 'title', 'foot', 'footSubscribed', 'month', 'legend', 'legendNone', 'legendOff', 'legendStar', 'legendFuture', 'legendOutside',
    ...['topDay', 'topDayCount', 'birthday', 'letter', 'latest', 'quiet', 'quietNote', 'thousandth', 'first', 'join'].map((k) => `pin.${k}`),
].map((k) => `recap.yearMap.${k}`);
/** The months slide's narration (Ref §B.4). */
const MONTHS_KEYS: readonly string[] = [
    'eyebrow', 'eyebrowCount', 'title', 'label', 'summary',
].map((k) => `recap.months.${k}`);
/** The you and reminders narration (Ref §B.5, §B.6). */
const YOU_KEYS: readonly string[] = [
    'eyebrow', 'call.one', 'call.two', 'call.shift', 'titleHonorific', 'titleNickname', 'titleName', 'titleShift',
    'titleTwoNone', 'titleTwoRare', 'titlePronounNone', 'titlePronounRare', 'shiftMonth', 'asks', 'subNickname',
    'subSentences', 'onlyName', 'titlePlain', 'topicCount',
    ...['eat', 'doing', 'sleep', 'like', 'watch', 'day'].map((k) => `topic.${k}`),
].map((k) => `recap.you.${k}`);
const REMINDERS_KEYS: readonly string[] = [
    'eyebrow', 'title', 'sub', 'count',
    ...['umbrella', 'water', 'warm', 'monday', 'easy', 'sleep', 'health', 'side'].map((k) => `topic.${k}`),
].map((k) => `recap.reminders.${k}`);
/** The for_you and stars narration (Ref §B.7, §B.10). */
const FOR_YOU_KEYS: readonly string[] = ['eyebrow', 'title'].map((k) => `recap.forYou.${k}`);
const STARS_KEYS: readonly string[] = [
    'eyebrow', 'title', 'starLabel', ...['picture', 'video', 'voice', 'text'].map((k) => `kind.${k}`),
].map((k) => `recap.stars.${k}`);
/** The voice slide's narration, labels and duration parts (Ref §B.8). */
const VOICE_KEYS: readonly string[] = [
    'eyebrow', 'minutesUnit', 'title', 'night', 'nightAll', 'longest', 'status', 'statusNoTime', 'statusNoDuration', 'statusDateOnly',
    'hintStar', 'hintLongest', 'hintPlain', 'hintPlaying', 'hintPaused', 'hintEnded', 'hintUnavailable',
    'answer', 'pause', 'resume', 'decline', 'reject', 'reasonPaused',
    ...['hours', 'minutes', 'seconds', 'join'].map((k) => `duration.${k}`),
    ...['hours', 'minutes', 'seconds'].map((k) => `durationShort.${k}`),
].map((k) => `recap.voice.${k}`);
/** The letter slide's narration and labels, both modes (Ref §B.9). */
const LETTER_KEYS: readonly string[] = [
    'eyebrow', 'notesEyebrow', 'date', 'title', 'titlePlain', 'starred', 'starLabel', 'polaroid', 'notesTitle', 'elided', 'scrollLabel',
].map((k) => `recap.letter.${k}`);
/** The sentence slide's meta lines and label (Ref §B.11). */
const SENTENCE_KEYS: readonly string[] = [
    'date', 'times', 'timesPlain', 'starred',
].map((k) => `recap.sentence.${k}`);
/**
 * The year poster (R4, R6): its foot (the year and group, "with" the nickname, her phrase's count, the
 * two taglines) and the poster page around it (heading, the style picker and the four styles' names,
 * the Title page's eyebrow and facts, the Year map's footnote parts, layout switch, swaps, counter,
 * notes, toggles, Save and its failures (one per kind of photo refusal), Reset, Watch again, Back,
 * the waits for a photo and a soft bitmap, and why the controls are held during a save or Watch again's wait).
 */
const POSTER_KEYS: readonly string[] = [
    'footYear', 'withNickname', 'saidTimes', 'tagline', 'taglineTogether', 'titleEyebrow',
    'styleLabel', 'style.sentence', 'style.titlePage', 'style.yearMap', 'style.twelveMonths',
    'fact.nickname', 'fact.voice', 'fact.oyasumi', 'fact.letters', 'fact.stars', 'fact.photos', 'fact.messages', 'mapMessages', 'mapPhotos',
    'heading', 'previewLabel', 'layoutLabel', 'layoutFull', 'layoutFullCaption', 'layoutPaper', 'layoutPaperCaption',
    'anotherSentence', 'anotherPhoto', 'pick', 'noOtherSentence', 'noOtherPhoto',
    'counter', 'counterPhoto', 'counterPhotoPick', 'counterSentence', 'counterSentencePick',
    'noteHorizontal', 'noteCoversFace', 'usePaper', 'paperTooLong', 'soft', 'showNickname', 'originalNotice', 'save', 'reset', 'watchAgain', 'backToList', 'preparingPhoto', 'preparingSoft',
    'softUnavailable', 'saveOpened', 'saveFailedRender', 'saveFailedChanged', 'saveFailedWrite', 'saveFailedPhoto', 'saveFailedPhotoFixed', 'choiceFailed', 'choiceUnconfirmed', 'photoUnshown', 'heldSaving', 'heldStoring',
].map((k) => `recap.poster.${k}`);
/** The poster's "Pick…" dialog (R4 Task 8): its title, tabs, Load more, filter, states and labels. */
const PICKER_KEYS: readonly string[] = [
    'title', 'tabPhotos', 'tabSentences', 'loadMore', 'filter', 'empty', 'emptySentences', 'emptyPhotos', 'starred', 'photoLabel', 'loadFailed',
].map((k) => `recap.picker.${k}`);
/** Keys that take a `count`: English needs their `_other` form. */
const COUNTED_KEYS: readonly string[] = [
    'recap.cover.period', 'recap.cover.periodSubscribed', 'recap.cover.hint', 'recap.firstWords.sub', 'recap.poster.saidTimes',
    'recap.poster.fact.nickname', 'recap.poster.fact.voice', 'recap.poster.fact.oyasumi', 'recap.poster.fact.letters', 'recap.poster.fact.stars',
    'recap.poster.fact.photos', 'recap.poster.fact.messages', 'recap.poster.mapMessages', 'recap.poster.mapPhotos',
];
const DAY_MAP_COUNTED_KEYS: readonly string[] = [
    'recap.herDay.greetMorningOnly', 'recap.herDay.greetNightOnly', 'recap.herDay.mataAshita', 'recap.herDay.phraseCount',
    'recap.yearMap.foot', 'recap.yearMap.footSubscribed', 'recap.yearMap.pin.topDayCount', 'recap.yearMap.pin.letter',
];

/** The personal year poster's strings (`recap.personal.*`). */
const PERSONAL_KEYS: readonly string[] = [
    'recap.personal.cardTitle',
    'recap.personal.open',
    'recap.personal.heading',
    'recap.personal.previewLabel',
    'recap.personal.eyebrow',
    'recap.personal.title1',
    'recap.personal.titleMany',
    'recap.personal.titleTogether1',
    'recap.personal.titleTogetherMany',
    'recap.personal.who2',
    'recap.personal.whoMany',
    'recap.personal.monthOnly',
    'recap.personal.dateDay',
    'recap.personal.countedDate',
    'recap.personal.line.firstNewyear',
    'recap.personal.line.firstPlain',
    'recap.personal.line.began',
    'recap.personal.line.annivYears',
    'recap.personal.line.annivDays',
    'recap.personal.line.letterFirst',
    'recap.personal.line.letterN',
    'recap.personal.line.letterLongest',
    'recap.personal.line.letterMonth',
    'recap.personal.line.voiceHour',
    'recap.personal.line.countMessages',
    'recap.personal.line.countNicknames',
    'recap.personal.line.countPictures',
    'recap.personal.line.birthday',
    'recap.personal.line.oyasumi',
    'recap.personal.line.daisuki',
    'recap.personal.note.countedFrom',
    'recap.personal.note.letterLongest',
    'recap.personal.note.letterMonth',
    'recap.personal.note.birthday',
    'recap.personal.foot',
    'recap.personal.footSep',
    'recap.personal.footPeople',
    'recap.personal.footLetters',
    'recap.personal.footOyasumi',
    'recap.personal.signature',
    'recap.personal.signatureBare',
];

/** Every recap string (recap 2.0 tasks append theirs). */
const RECAP_KEYS: readonly string[] = [
    'recap.entry.heading', 'recap.entry.headingTogether', 'recap.entry.year', 'recap.entry.olderYear', 'recap.entry.newerYear', 'recap.entry.back',
    'recap.entry.choose', 'recap.entry.partial', 'recap.entry.loadFailed', 'recap.entry.cannotOpen', 'recap.entry.oshi',
    'recap.entry.emptyTitle', 'recap.entry.emptyTitlePast', 'recap.entry.emptyBody',
    'recap.entry.preparing', 'recap.entry.preparingSlow', 'recap.entry.preparingVerySlow',
    'recap.titles.morning', 'recap.titles.nickname', 'recap.titles.longest', 'recap.titles.voice',
    'recap.titles.night', 'recap.titles.photos', 'recap.titles.first',
    'recap.opening.label', 'recap.opening.starsTitle', 'recap.opening.starsNarration', 'recap.opening.starsLabel',
    'recap.opening.firstChip', 'recap.opening.titlesTitle', 'recap.opening.titlesNarration',
    'memories.home.recapCard', 'memories.home.opensOn',
    'recap.player.label', 'recap.player.prev', 'recap.player.next', 'recap.player.pause', 'recap.player.play',
    'recap.player.progress',
    ...COMMON_KEYS, ...COVER_KEYS, ...FIRST_WORDS_KEYS, ...HER_DAY_KEYS, ...YEAR_MAP_KEYS, ...MONTHS_KEYS,
    ...YOU_KEYS, ...REMINDERS_KEYS, ...FOR_YOU_KEYS, ...STARS_KEYS, ...VOICE_KEYS, ...LETTER_KEYS, ...SENTENCE_KEYS,
    ...POSTER_KEYS, 'recap.cover.poster', ...PICKER_KEYS, ...PERSONAL_KEYS,
];

const lookup = (data: unknown, dotted: string): unknown =>
    dotted.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], data);

describe('recap strings', () => {
    it.each(Object.entries(locales))('%s has every recap key', (_code, data) => {
        for (const dotted of RECAP_KEYS) expect(lookup(data, dotted), dotted).toBeTruthy();
    });

    it('the shared formatter strings take every number as a parameter', () => {
        for (const [code, data] of Object.entries(locales)) {
            for (const dotted of COMMON_KEYS) {
                const text = String(lookup(data, dotted));
                expect(text, `${code} ${dotted}`).toMatch(/\{\{/);
                expect(text.replace(/\{\{[^}]*\}\}/g, ''), `${code} ${dotted}`).not.toMatch(/[0-9!！]/);
            }
        }
    });

    it('year copy takes the year as a parameter, never a hard-coded year', () => {
        for (const data of Object.values(locales)) {
            expect(JSON.stringify(lookup(data, 'recap'))).not.toMatch(/20\d\d/);
        }
    });

    it('the empty-state body looks forward and never describes thin data or an absence', () => {
        const ABSENCE = /まだ|少し|only a few|still|few|一點|一点|少少|還只|还只|仲係/i;
        for (const [code, data] of Object.entries(locales)) {
            expect(String(lookup(data, 'recap.entry.emptyBody')), code).not.toMatch(ABSENCE);
        }
    });

    it('role titles and the opening never invent a meeting, a rank, a number or "every day"', () => {
        // `first` is the fan's subscription start: never "met". The opening shows no ranks or counts (spec §9.6).
        const MET = /出会|出逢|巡り会|めぐりあ|邂逅|\bmet\b|\bmeet|encounter|遇見|遇见|相遇|相識|相识|認識|认识|識咗|识咗|結識|结识/i;
        const RANK = /\d|第一名|冠軍|冠军|一位|ランキング|順位|rank|#|No\.|名次|排名/i;
        const EVERY_DAY = /每天|每日|天天|日日|毎日(?!つづいた)|毎日そば|every ?day|each day|daily|all year|一年中|一整年|成年/i;
        const TITLE_KEYS = ['morning', 'nickname', 'longest', 'voice', 'night', 'photos', 'first'].map((k) => `recap.titles.${k}`);
        const OPENING_KEYS = ['label', 'starsNarration', 'starsLabel', 'firstChip', 'titlesTitle', 'titlesNarration'].map((k) => `recap.opening.${k}`);
        for (const [code, data] of Object.entries(locales)) {
            for (const dotted of [...TITLE_KEYS, ...OPENING_KEYS, 'recap.opening.starsTitle']) {
                const text = String(lookup(data, dotted));
                expect(text, `${code} ${dotted}`).not.toMatch(MET);
            }
            for (const dotted of [...TITLE_KEYS, ...OPENING_KEYS]) {
                expect(String(lookup(data, dotted)), `${code} ${dotted}`).not.toMatch(RANK);
                // no title or opening line knows that she wrote "every day" of the year
                expect(String(lookup(data, dotted)), `${code} ${dotted}`).not.toMatch(EVERY_DAY);
            }
            // The stars slide's only parameter is the year it names.
            expect(String(lookup(data, 'recap.opening.starsTitle')).replace('{{year}}', ''), code).not.toMatch(/\d|\{\{/);
        }
    });

    it('every role title is distinct within a locale', () => {
        for (const [code, data] of Object.entries(locales)) {
            const titles = Object.values(lookup(data, 'recap.titles') as Record<string, string>);
            expect(new Set(titles).size, code).toBe(titles.length);
        }
    });

    it('the wait says only that photos are being chosen, never that faces were found', () => {
        for (const [code, data] of Object.entries(locales)) {
            for (const leaf of ['preparing', 'preparingSlow', 'preparingVerySlow']) {
                const text = String(lookup(data, `recap.entry.${leaf}`));
                expect(text, `${code} ${leaf}`).not.toMatch(/face|顔|臉|脸|認識|认识|辨識|识别|!|！/i);
            }
        }
    });

    it('the very-slow wait promises no outcome and names the way back with the button\'s own word', () => {
        // The 30 s timeout card can follow it, so it never says the recap will appear (review I1).
        // en, zh-TW, zh-CN, ja, then Cantonese (就會出嚟 / 即刻顯示).
        const PROMISE = /as soon as|will appear|appears|就會顯示|就会显示|すぐに表示|就會出嚟|即刻顯示/i;
        for (const [code, data] of Object.entries(locales)) {
            const text = String(lookup(data, 'recap.entry.preparingVerySlow'));
            expect(text, code).not.toMatch(PROMISE);
            const back = String(lookup(data, 'recap.entry.back'));
            expect(text.toLowerCase(), code).toContain((back === '戻る' ? '戻' : back).toLowerCase());
        }
    });

    it('the past-year quiet title never speaks of "next year"', () => {
        const NEXT = /来年|next year|明年|下一年|出年/i;
        for (const [code, data] of Object.entries(locales)) {
            expect(String(lookup(data, 'recap.entry.emptyTitlePast')), code).not.toMatch(NEXT);
        }
    });

    it('the Japanese hub card uses a Japanese term, not the Chinese 年度回顧', () => {
        expect(lookup(ja, 'memories.home.recapCard')).toBe('一年の振り返り');
    });

    it('no recap string, nor the recap notification setting, speaks of Christmas (recap 2.0 has none)', () => {
        const CHRISTMAS = /クリスマス|christmas|聖誕|圣诞|12\/25|12月25日/i;
        for (const [code, data] of Object.entries(locales)) {
            expect(JSON.stringify(lookup(data, 'recap')), code).not.toMatch(CHRISTMAS);
            expect(String(lookup(data, 'settings.memoriesNotify.recapDesc')), code).not.toMatch(CHRISTMAS);
        }
    });

    describe('cover and first-words narration', () => {
        const SLIDE_KEYS = [...COVER_KEYS, ...FIRST_WORDS_KEYS];
        const MET = /出会|出逢|巡り会|めぐりあ|邂逅|\bmet\b|\bmeet|encounter|遇見|遇见|相遇|相識|相识|認識|认识|識咗|识咗|結識|结识/i;
        const EVERY_DAY = /每天|每日|天天|日日|毎日|every ?day|each day|daily|all year|一年中|一整年|成年/i;
        const RANK = /第一名|冠軍|冠军|一位|ランキング|順位|\brank|No\.|名次|排名|most|最多/i;
        const SEEN = /she (saw|read|knows|noticed|remember)|看到你|看見你|看见你|見てくれ|知って|記得|记得|記住|记住|留意/i;

        it.each(Object.entries(locales))('%s: every number is a parameter, and no exclamation mark is added', (code, data) => {
            for (const dotted of SLIDE_KEYS) {
                const text = String(lookup(data, dotted));
                expect(text.replace(/\{\{[^}]*\}\}/g, ''), `${code} ${dotted}`).not.toMatch(/[0-9０-９!！]/);
            }
        });

        it.each(Object.entries(locales))('%s: never a meeting, a rank, "every day", or her noticing the fan', (code, data) => {
            for (const dotted of SLIDE_KEYS) {
                const text = String(lookup(data, dotted));
                expect(text, `${code} ${dotted}`).not.toMatch(MET);
                expect(text, `${code} ${dotted}`).not.toMatch(EVERY_DAY);
                expect(text, `${code} ${dotted}`).not.toMatch(RANK);
                expect(text, `${code} ${dotted}`).not.toMatch(SEEN);
            }
        });

        it.each(Object.entries(locales))('%s: the year and the counts are parameters', (code, data) => {
            expect(String(lookup(data, 'recap.cover.year')), code).toBe('{{year}}');
            expect(String(lookup(data, 'recap.firstWords.titleNewYear')), code).toContain('{{year}}');
            for (const dotted of COUNTED_KEYS) expect(String(lookup(data, dotted)), `${code} ${dotted}`).toMatch(/\{\{count/);
        });

        it('English has the plural form of every counted key', () => {
            for (const dotted of COUNTED_KEYS) expect(lookup(en, `${dotted}_other`), dotted).toBeTruthy();
        });

        it('the cover\'s title places her name with an empty <name></name> tag, never a {{name}} value', () => {
            // Her name is drawn by the slide as a lang="ja" span (Cover.tsx): never parsed as markup.
            for (const [code, data] of Object.entries(locales)) {
                const text = String(lookup(data, 'recap.cover.title'));
                expect(text.match(/<name><\/name>/g), code).toHaveLength(1);
                expect(text, code).not.toContain('{{name}}');
            }
        });

        it('the cover\'s title and the first-words title break lines with \\n, never HTML', () => {
            for (const [code, data] of Object.entries(locales)) {
                for (const dotted of ['recap.cover.title', 'recap.firstWords.title', 'recap.firstWords.titleNewYear', 'recap.firstWords.sub']) {
                    const text = String(lookup(data, dotted));
                    expect(text, `${code} ${dotted}`).toContain('\n');
                    expect(text, `${code} ${dotted}`).not.toMatch(/<br/i);
                }
            }
        });
    });
    describe('her_day and year_map narration', () => {
        const SLIDE_KEYS = [...HER_DAY_KEYS, ...YEAR_MAP_KEYS];
        const EVERY_DAY = /每天|每日|天天|日日|毎日|every ?day|each day|daily|all year|always|總是|总是|成日|いつも|一年中|一整年|成年/i;
        const RANK = /第一名|冠軍|冠军|一位|ランキング|順位|\brank|No\.|名次|排名|most|最多|最常|いちばん|一番/i;
        const SEEN = /she (saw|read|knows|noticed|remember)|看到你|看見你|看见你|見てくれ|知って|記得|记得|記住|记住|留意/i;
        const ABSENCE = /まだ|只有|只是|僅|仅|淨係|\bonly\b|\bstill\b|not yet|還只|还只|仲係/i;
        // A superlative stands only where its field is one: the peak hour, the top day, the latest message.
        const RANKED = new Set(['recap.herDay.title', 'recap.yearMap.pin.topDay', 'recap.yearMap.pin.latest']);
        // "Yet to come" names the days after a running period's end (a state on the map, not a thin field).
        const FUTURE = 'recap.yearMap.legendFuture';
        // The chapter's name "the usual day" is an idiom, not a claim that she writes every day.
        const USUAL_DAY = { key: 'recap.herDay.eyebrow', idiom: 'いつもの一日' } as const;
        // Her greetings are parameters inside a <ja> tag, never written (or translated) into the copy.
        const GREETING_KEYS = ['greetBoth', 'greetMorningOnly', 'greetNightOnly', 'mataAshita'].map((k) => `recap.herDay.${k}`);

        it.each(Object.entries(locales))('%s: every number is a parameter, and no exclamation mark is added', (code, data) => {
            for (const dotted of SLIDE_KEYS) {
                const text = String(lookup(data, dotted));
                expect(text.replace(/\{\{[^}]*\}\}/g, ''), `${code} ${dotted}`).not.toMatch(/[0-9０-９!！]/);
            }
        });

        it.each(Object.entries(locales))('%s: no "every day", no rank but the served ones, no "only / still", nothing she noticed', (code, data) => {
            for (const dotted of SLIDE_KEYS) {
                const text = String(lookup(data, dotted));
                const claimed = dotted === USUAL_DAY.key ? text.replace(USUAL_DAY.idiom, '') : text;
                expect(claimed, `${code} ${dotted}`).not.toMatch(EVERY_DAY);
                expect(text, `${code} ${dotted}`).not.toMatch(SEEN);
                if (!RANKED.has(dotted)) expect(text, `${code} ${dotted}`).not.toMatch(RANK);
                if (dotted !== FUTURE) expect(text, `${code} ${dotted}`).not.toMatch(ABSENCE);
            }
        });

        it.each(Object.entries(locales))('%s: her greetings are parameters in a <ja> tag, never translated', (code, data) => {
            for (const dotted of GREETING_KEYS) {
                const text = String(lookup(data, dotted));
                expect(text, `${code} ${dotted}`).toMatch(/<ja>\{\{(ohayo|oyasumi|phrase)\}\}<\/ja>/);
                expect(text.replace(/<ja>\{\{[a-z]+\}\}<\/ja>/g, ''), `${code} ${dotted}`).not.toMatch(/おはよう|おやすみ|また明日|早安|晚安|早晨|good (morning|night)/i);
            }
            expect(String(lookup(data, 'recap.herDay.greetBoth')), code).toMatch(/\{\{morning\}\}[\s\S]*\{\{night\}\}|\{\{ohayo\}\}[\s\S]*\{\{oyasumi\}\}/);
        });

        it.each(Object.entries(locales))('%s: the counts are parameters', (code, data) => {
            for (const dotted of DAY_MAP_COUNTED_KEYS) expect(String(lookup(data, dotted)), `${code} ${dotted}`).toMatch(/\{\{count/);
            expect(String(lookup(data, 'recap.yearMap.pin.thousandth')), code).toContain('{{n, number}}');
            for (const dotted of ['recap.yearMap.foot', 'recap.yearMap.footSubscribed']) {
                const text = String(lookup(data, dotted));
                expect(text, `${code} ${dotted}`).toContain('{{days, number}}');
                expect(text, `${code} ${dotted}`).toContain('{{present, number}}');
                expect(text, `${code} ${dotted}`).toContain('\n');
            }
        });

        it.each(Object.entries(locales))('%s: the quiet day\'s note names no cause, no one in particular, and no custom', (code, data) => {
            // Revised 2026-12-18 (Japanese-sensibility pass): the note says only that words were held back.
            // The rule behind the pin guarantees that she sent nothing and that a few other members were
            // also silent, so it names neither a cause nor an "everyone", and carries no tag or parameter.
            const note = String(lookup(data, 'recap.yearMap.pin.quietNote'));
            expect(note, code).toMatch(code === 'ja' ? /^※/ : code === 'en' ? /^\* / : /^＊/);
            expect(note, code).not.toMatch(/<|>|\{\{/);
            expect(note, code).not.toMatch(/災害|灾害|地震|事件|事故|出来事|incident|disaster|earthquake/i);
            expect(note, code).not.toMatch(/大家|みんな|全員|皆|everyone|all of them|所有人/i);
            expect(note, code).not.toMatch(/自肅|自肃|自粛|jishuku/i);
            expect(note, code).not.toMatch(/成員|成员|メンバー|member/i);
            expect(note, code).not.toMatch(/[0-9０-９!！]/);
            expect(note, code).not.toMatch(/隔天|之後|之后|第一則|第一条|第一則|次の|次に|最初の|next|first|again/i);
        });

        it('English has the plural form of every counted key', () => {
            for (const dotted of DAY_MAP_COUNTED_KEYS) expect(lookup(en, `${dotted}_other`), dotted).toBeTruthy();
        });

        it('the her_day title breaks its line with \\n, never HTML', () => {
            for (const [code, data] of Object.entries(locales)) {
                const text = String(lookup(data, 'recap.herDay.title'));
                expect(text, code).toContain('\n');
                expect(text, code).not.toMatch(/<br/i);
            }
        });
    });

    describe('months narration', () => {
        const COUNTED = ['recap.months.eyebrowCount', 'recap.months.summary'];
        // Nothing ranks a month or calls one the best; a month without a line or a photo gets no word at all.
        const RANK = /第一名|冠軍|冠军|一位|ランキング|順位|\brank|No\.|名次|排名|most|最多|最常|いちばん|一番|最好|最棒|最愛|最爱|最高|\bbest\b|favou?rite/i;
        const SORRY = /抱歉|對不起|对不起|唔好意思|ごめん|すみません|残念|可惜|sorry|unfortunately|missing|沒有|没有|冇|ない|\bno\b|\bnot\b|まだ|只有|僅|仅|\bonly\b|\bstill\b/i;
        const EVERY_DAY = /每天|每日|天天|日日|毎日|every ?day|each day|daily|all year|always|總是|总是|成日|いつも/i;

        it.each(Object.entries(locales))('%s: every number is a parameter, and no exclamation mark is added', (code, data) => {
            for (const dotted of MONTHS_KEYS) {
                const text = String(lookup(data, dotted));
                expect(text.replace(/\{\{[^}]*\}\}/g, ''), `${code} ${dotted}`).not.toMatch(/[0-9０-９!！]/);
            }
        });

        it.each(Object.entries(locales))('%s: no month ranked, no apology for a month without words, no "every day"', (code, data) => {
            for (const dotted of MONTHS_KEYS) {
                const text = String(lookup(data, dotted));
                expect(text, `${code} ${dotted}`).not.toMatch(RANK);
                expect(text, `${code} ${dotted}`).not.toMatch(SORRY);
                expect(text, `${code} ${dotted}`).not.toMatch(EVERY_DAY);
            }
        });

        it.each(Object.entries(locales))('%s: the month and the counts are parameters', (code, data) => {
            // A month's label is the month as a parameter: its number with a small <small> word in
            // the CJK locales, its name alone in English (never a number beside a name: "4 Apr" reads as a date).
            const label = String(lookup(data, 'recap.months.label'));
            if (code === 'en') expect(label).toBe('{{date, datetime}}');
            else expect(label, code).toMatch(/^\{\{month\}\}<small>[^<{}]+<\/small>$/);
            for (const dotted of COUNTED) expect(String(lookup(data, dotted)), `${code} ${dotted}`).toContain('{{count, number}}');
            expect(String(lookup(data, 'recap.months.summary')), code).toContain('{{months}}');
        });

        it('English has the plural form of every counted key', () => {
            for (const dotted of COUNTED) expect(lookup(en, `${dotted}_other`), dotted).toBeTruthy();
        });
    });
    describe('you and reminders narration', () => {
        const SLIDE_KEYS = [...YOU_KEYS, ...REMINDERS_KEYS];
        const COUNTED = [
            'recap.you.titleHonorific', 'recap.you.titleNickname', 'recap.you.titleName', 'recap.you.asks',
            'recap.you.subSentences', 'recap.you.onlyName', 'recap.you.topicCount', 'recap.reminders.count',
        ];
        /** Her forms are tags the slide fills with her words (`<f1>` / `<f2>`), never written into the copy. */
        const FORM_KEYS: Record<string, string[]> = {
            'recap.you.call.one': ['f1'], 'recap.you.call.two': ['f1', 'f2'], 'recap.you.call.shift': ['f1', 'f2'],
            'recap.you.titleShift': ['f1', 'f2'], 'recap.you.titleTwoNone': ['f1', 'f2'], 'recap.you.titleTwoRare': ['f1', 'f2'],
            'recap.you.titlePronounNone': ['f1'], 'recap.you.titlePronounRare': ['f1'],
        };
        const MET = /出会|出逢|巡り会|めぐりあ|邂逅|\bmet\b|\bmeet|encounter|遇見|遇见|相遇|相識|相识|認識|认识|識咗|识咗|結識|结识/i;
        // A count of a form is never "always", "every day" or a rank: it is how many times, said as such.
        const ALWAYS = /每天|每日|天天|日日|毎日|every ?day|each day|daily|all year|always|總是|总是|成日|いつも|一年中|一整年|成年|never|從不|从不|從來|从来|永遠|永远|決して|一度も|rarely|seldom|很少|めったに|ほとんど/i;
        const RANK = /第一名|冠軍|冠军|一位|ランキング|順位|\brank|No\.|名次|排名|most|最多|最常|いちばん|一番/i;
        const SEEN = /she (saw|read|knows|noticed|remember)|看到你|看見你|看见你|見てくれ|知って|記得|记得|記住|记住|留意/i;
        // "Of these": the asks are not a part of the form count, and nothing relates the two.
        const OF_THESE = /其中|當中|当中|之中|of these|of them|うち/i;

        // 記得 here asks the fan to remember the umbrella; it is not her remembering anything.
        const FAN_REMEMBERS = 'recap.reminders.topic.umbrella';

        it.each(Object.entries(locales))('%s: every number is a parameter, and no exclamation mark is added', (code, data) => {
            for (const dotted of SLIDE_KEYS) {
                const text = String(lookup(data, dotted)).replace(/<\/?(f1|f2|arrow|b|small|c|t)>/g, '');
                expect(text.replace(/\{\{[^}]*\}\}/g, ''), `${code} ${dotted}`).not.toMatch(/[0-9０-９!！]/);
            }
        });

        it.each(Object.entries(locales))('%s: no meeting, no "always" / "never" / "rarely", no rank, nothing she noticed, no "of these"', (code, data) => {
            for (const dotted of SLIDE_KEYS) {
                const text = String(lookup(data, dotted));
                expect(text, `${code} ${dotted}`).not.toMatch(MET);
                expect(text, `${code} ${dotted}`).not.toMatch(ALWAYS);
                expect(text, `${code} ${dotted}`).not.toMatch(RANK);
                if (dotted !== FAN_REMEMBERS) expect(text, `${code} ${dotted}`).not.toMatch(SEEN);
                expect(text, `${code} ${dotted}`).not.toMatch(OF_THESE);
            }
        });

        it.each(Object.entries(locales))('%s: her forms are <f1> / <f2> tags, never written into the copy', (code, data) => {
            for (const [dotted, tags] of Object.entries(FORM_KEYS)) {
                const text = String(lookup(data, dotted));
                for (const tag of tags) expect(text, `${code} ${dotted}`).toContain(`<${tag}></${tag}>`);
                // The clause (`<c>`) and tight-bracket (`<t>`) wrappers carry the copy's own words only.
                const bare = text.replace(/<(f1|f2|arrow)><\/\1>/g, '').replace(/<\/?(c|t)>/g, '');
                expect(bare, `${code} ${dotted}`).not.toMatch(/<|きみ|あなた|君|%%%|％％％/);
            }
            expect(String(lookup(data, 'recap.you.call.shift')), code).toContain('<arrow></arrow>');
            // The titles that name no form carry no tag.
            for (const dotted of ['titleHonorific', 'titleNickname', 'titleName', 'titlePlain'].map((k) => `recap.you.${k}`)) {
                expect(String(lookup(data, dotted)), `${code} ${dotted}`).not.toMatch(/<f[12]>/);
            }
        });

        it.each(Object.entries(locales))('%s: the counts and the month are parameters', (code, data) => {
            for (const dotted of COUNTED) expect(String(lookup(data, dotted)), `${code} ${dotted}`).toContain('{{count, number}}');
            expect(String(lookup(data, 'recap.you.titleShift')), code).toContain('{{month}}');
            expect(String(lookup(data, 'recap.you.shiftMonth')), code).toMatch(code === 'en' ? /^\{\{date, datetime\}\}$/ : /^\{\{month\}\} ?月$/);
            // The counts the slide stresses are in <b>; the reminder's small word in <small>.
            for (const dotted of ['recap.you.asks', 'recap.you.onlyName']) {
                expect(String(lookup(data, dotted)), `${code} ${dotted}`).toMatch(/<b>[^<]*\{\{count, number\}\}[^<]*<\/b>/);
            }
            for (const dotted of ['recap.reminders.count', 'recap.you.topicCount']) {
                expect(String(lookup(data, dotted)), `${code} ${dotted}`).toMatch(/^\{\{count, number\}\}<small>[^<{}]+<\/small>$/);
            }
            // The plain title states no count.
            expect(String(lookup(data, 'recap.you.titlePlain')), code).not.toMatch(/\{\{/);
        });

        it.each(Object.entries(locales))('%s: the shift, two-form and pronoun titles are made of whole clauses', (code, data) => {
            for (const dotted of ['titleShift', 'titleTwoNone', 'titleTwoRare', 'titlePronounNone', 'titlePronounRare'].map((k) => `recap.you.${k}`)) {
                const text = String(lookup(data, dotted));
                const clauses = text.match(/<c>[\s\S]*?<\/c>/g) ?? [];
                // Every word is inside a clause; between clauses only a line break or a space.
                expect(text.replace(/<c>[\s\S]*?<\/c>/g, ''), `${code} ${dotted}`).toMatch(/^[ \n]*$/);
                expect(clauses.length, `${code} ${dotted}`).toBeGreaterThanOrEqual(2);
                for (const clause of clauses) expect(clause.slice(3, -4), `${code} ${dotted}`).not.toMatch(/<\/?c>|\n/);
            }
            // The shift call trims the brackets beside its arrow.
            expect(String(lookup(data, 'recap.you.call.shift')), code).toBe('「<f1></f1><t>」</t><arrow></arrow><t>「</t><f2></f2>」');
        });

        it('English joins two forms without a comma before "and"', () => {
            for (const dotted of ['titleTwoNone', 'titleTwoRare'].map((k) => `recap.you.${k}`)) {
                expect(String(lookup(en, dotted)), dotted).not.toMatch(/,\s*(<\/c>\s*<c>)?and/);
                expect(String(lookup(en, dotted)), dotted).toMatch(/and “<f2><\/f2>”/);
            }
        });

        it('Japanese never calls the member 彼女', () => {
            for (const dotted of SLIDE_KEYS) expect(String(lookup(ja, dotted)), dotted).not.toMatch(/彼女/);
        });

        it('English has the plural form of every counted key', () => {
            for (const dotted of COUNTED) expect(lookup(en, `${dotted}_other`), dotted).toBeTruthy();
        });

        it('the two-line titles break with \\n, never HTML', () => {
            const TWO_LINE = ['titleShift', 'titleTwoNone', 'titleTwoRare', 'titlePronounNone', 'titlePronounRare'].map((k) => `recap.you.${k}`);
            for (const [code, data] of Object.entries(locales)) {
                for (const dotted of [...TWO_LINE, 'recap.reminders.sub']) {
                    const text = String(lookup(data, dotted));
                    expect(text, `${code} ${dotted}`).toContain('\n');
                    expect(text, `${code} ${dotted}`).not.toMatch(/<br/i);
                }
            }
        });
    });

    describe('for_you and stars narration', () => {
        const SLIDE_KEYS = [...FOR_YOU_KEYS, ...STARS_KEYS];
        const COUNTED = ['recap.stars.title', ...['picture', 'video', 'voice', 'text'].map((k) => `recap.stars.kind.${k}`)];
        // The photos are hers by the caption rule only: no motive, no feeling, nothing "best"; the ★ are
        // the reader's own: nothing she saw or meant, no rank, and the tiles are never "all" of them.
        const CLAIM = /最好|最棒|最愛|最爱|最喜歡|最喜欢|いちばん|一番|最高|\bbest\b|favou?rite|特別|特别|special|為了你|为了你|為咗你|ために|because|因為|因为|想讓|想让|想要|wanted|気持ち|心意|feel/i;
        const RANK = /第一名|冠軍|冠军|一位|ランキング|順位|\brank|No\.|名次|排名|\bmost\b|最多|最常/i;
        const SEEN = /she (saw|read|knows|noticed|remember)|看到你|看見你|看见你|見てくれ|知って|記得|记得|記住|记住|留意|覚えて/i;
        const ALL = /全部|所有|すべて|全て|\ball\b|every/i;

        it.each(Object.entries(locales))('%s: every number is a parameter, and no exclamation mark is added', (code, data) => {
            for (const dotted of SLIDE_KEYS) {
                const text = String(lookup(data, dotted)).replace(/<\/?(star)>/g, '');
                expect(text.replace(/\{\{[^}]*\}\}/g, ''), `${code} ${dotted}`).not.toMatch(/[0-9０-９!！]/);
            }
        });

        it.each(Object.entries(locales))('%s: no motive, no best, no rank, nothing she saw, never "all" of them', (code, data) => {
            for (const dotted of SLIDE_KEYS) {
                const text = String(lookup(data, dotted));
                expect(text, `${code} ${dotted}`).not.toMatch(CLAIM);
                expect(text, `${code} ${dotted}`).not.toMatch(RANK);
                expect(text, `${code} ${dotted}`).not.toMatch(SEEN);
                expect(text, `${code} ${dotted}`).not.toMatch(ALL);
            }
        });

        it.each(Object.entries(locales))('%s: the counts are parameters, and the ★ is a tag the slide draws in the star colour', (code, data) => {
            for (const dotted of COUNTED) expect(String(lookup(data, dotted)), `${code} ${dotted}`).toContain('{{count, number}}');
            expect(String(lookup(data, 'recap.stars.title')), code).toContain('\n');
            expect(String(lookup(data, 'recap.stars.eyebrow')), code).toMatch(/<star><\/star>$/);
            for (const dotted of SLIDE_KEYS) expect(String(lookup(data, dotted)), `${code} ${dotted}`).not.toMatch(/★|☆/);
        });

        it('Japanese never calls the member 彼女', () => {
            for (const dotted of SLIDE_KEYS) expect(String(lookup(ja, dotted)), dotted).not.toMatch(/彼女/);
        });

        it('English has the plural form of every counted key', () => {
            for (const dotted of COUNTED) expect(lookup(en, `${dotted}_other`), dotted).toBeTruthy();
        });
    });

    describe('voice narration', () => {
        const COUNTED = [
            'recap.voice.minutesUnit', 'recap.voice.title', 'recap.voice.night',
            ...['hours', 'minutes', 'seconds'].flatMap((k) => [`recap.voice.duration.${k}`, `recap.voice.durationShort.${k}`]),
        ];
        // Her calls are facts the payload counts: no feeling, no motive, nothing she knows of the reader.
        const CLAIM = /想你|想念|寂しい|miss(ed)? you|because|因為|因为|ために|為了你|为了你|為咗你|気持ち|心意|feel|特別|特别|special|最愛|最爱|(?<!from your )favou?rite/i;
        const SEEN = /she (saw|read|knows|noticed|remember)|看到你|看見你|看见你|見てくれ|知って|記得|记得|記住|记住|留意|覚えて/i;
        // The hint names the action, never a colour (high contrast and colour-blind readers).
        const COLOUR = /綠|绿|緑|\bgreen\b|紅|红|赤|\bred\b/i;

        it.each(Object.entries(locales))('%s: every number is a parameter, and no exclamation mark is added', (code, data) => {
            for (const dotted of VOICE_KEYS) {
                const text = String(lookup(data, dotted)).replace(/<\/?c>/g, '');
                expect(text.replace(/\{\{[^}]*\}\}/g, ''), `${code} ${dotted}`).not.toMatch(/[0-9０-９!！]/);
            }
        });

        it('the claim guard lets only the list name through: "from your favorites"', () => {
            expect('your favorite call').toMatch(CLAIM);
            expect('her favourites').toMatch(CLAIM);
            expect('A call from your favorites').not.toMatch(CLAIM);
        });

        it.each(Object.entries(locales))('%s: no feeling or motive, nothing she saw, and the hints name no colour', (code, data) => {
            for (const dotted of VOICE_KEYS) {
                const text = String(lookup(data, dotted));
                expect(text, `${code} ${dotted}`).not.toMatch(CLAIM);
                expect(text, `${code} ${dotted}`).not.toMatch(SEEN);
                expect(text, `${code} ${dotted}`).not.toMatch(COLOUR);
            }
        });

        it.each(Object.entries(locales))('%s: the counts and the night span are parameters; the title is two clauses', (code, data) => {
            for (const dotted of ['recap.voice.title', 'recap.voice.night']) {
                expect(String(lookup(data, dotted)), `${code} ${dotted}`).toContain('{{count, number}}');
            }
            for (const dotted of ['recap.voice.night', 'recap.voice.nightAll']) {
                expect(String(lookup(data, dotted)), `${code} ${dotted}`).toMatch(/\{\{from\}\}[\s\S]*\{\{to\}\}/);
            }
            // Durations in words are plain numbers (no timer padding): every part is a counted number.
            for (const k of ['hours', 'minutes', 'seconds']) {
                for (const form of ['duration', 'durationShort']) {
                    expect(String(lookup(data, `recap.voice.${form}.${k}`)), `${code} ${form}.${k}`).toContain('{{count, number}}');
                }
            }
            const title = String(lookup(data, 'recap.voice.title'));
            expect(title.replace(/<c>[\s\S]*?<\/c>/g, ''), code).toMatch(/^ ?$/);
            expect(title.match(/<c>/g), code).toHaveLength(2);
            for (const dotted of ['status', 'statusNoTime', 'statusNoDuration', 'statusDateOnly'].map((k) => `recap.voice.${k}`)) {
                expect(String(lookup(data, dotted)), `${code} ${dotted}`).toContain('{{date}}');
            }
        });

        it('Japanese never calls the member 彼女', () => {
            for (const dotted of VOICE_KEYS) expect(String(lookup(ja, dotted)), dotted).not.toMatch(/彼女/);
        });

        it('English has the plural form of every counted key', () => {
            for (const dotted of COUNTED) expect(lookup(en, `${dotted}_other`), dotted).toBeTruthy();
        });
    });

    describe('letter narration', () => {
        // The letter is the best-scored long message, not the longest; its marks are phrases a word
        // list matched. No string ranks or reads them, claims a feeling, or says she never writes long.
        const CLAIM = /最長|最长|longest|いちばん|一番|最も|\bmost\b|最多|最好|最棒|真心|本音|heartfelt|sincere|気持ち|心意|特別|特别|special|because|因為|因为|ために/i;
        const NEVER_LONG = /不寫長|不写长|唔寫長|書かない|doesn't write|does not write|never writes|no long/i;
        const SEEN = /she (saw|read|knows|noticed|remember)|看到你|看見你|看见你|見てくれ|知って|記得|记得|記住|记住|留意|覚えて/i;
        const CLAUSED = ['recap.letter.title', 'recap.letter.titlePlain', 'recap.letter.notesTitle'];

        it.each(Object.entries(locales))('%s: every number is a parameter, and no exclamation mark is added', (code, data) => {
            for (const dotted of LETTER_KEYS) {
                const text = String(lookup(data, dotted)).replace(/<\/?(c|small|star)>/g, '');
                expect(text.replace(/\{\{[^}]*\}\}/g, ''), `${code} ${dotted}`).not.toMatch(/[0-9０-９!！]/);
            }
        });

        it.each(Object.entries(locales))('%s: no rank, no feeling or motive, no "never writes long", nothing she saw', (code, data) => {
            for (const dotted of LETTER_KEYS) {
                const text = String(lookup(data, dotted));
                expect(text, `${code} ${dotted}`).not.toMatch(CLAIM);
                expect(text, `${code} ${dotted}`).not.toMatch(NEVER_LONG);
                expect(text, `${code} ${dotted}`).not.toMatch(SEEN);
                expect(text, `${code} ${dotted}`).not.toMatch(/★|☆|%%%|％％％/);
            }
        });

        it.each(Object.entries(locales))('%s: the count, the day and the month are parameters; the titles are whole clauses', (code, data) => {
            expect(String(lookup(data, 'recap.letter.title')), code).toContain('{{count, number}}');
            expect(String(lookup(data, 'recap.letter.titlePlain')), code).not.toMatch(/\{\{/);
            expect(String(lookup(data, 'recap.letter.starred')), code).toContain('<star></star>');
            const date = String(lookup(data, 'recap.letter.date'));
            const polaroid = String(lookup(data, 'recap.letter.polaroid'));
            if (code === 'en') {
                expect(date).toBe('{{date, datetime}}');
                expect(polaroid).toBe('{{date, datetime}}');
            } else {
                expect(date, code).toBe('{{month}}<small>月</small>{{day}}<small>日</small>');
                expect(polaroid, code).toMatch(/^\{\{year\}\}[^{}]*\{\{month\}\}[^{}<]*$/);
            }
            for (const dotted of CLAUSED) {
                const text = String(lookup(data, dotted));
                expect(text.replace(/<c>[\s\S]*?<\/c>/g, ''), `${code} ${dotted}`).toMatch(/^ ?$/);
                expect(text.match(/<c>/g), `${code} ${dotted}`).toHaveLength(2);
            }
        });

        it('Japanese never calls the member 彼女', () => {
            for (const dotted of LETTER_KEYS) expect(String(lookup(ja, dotted)), dotted).not.toMatch(/彼女/);
        });

        it('English has the plural form of the counted title', () => {
            expect(lookup(en, 'recap.letter.title_other')).toBeTruthy();
        });
    });
    describe('sentence narration', () => {
        // phrase_count counts her sentences of the year with the phrase's key (recap_text._read_message);
        // nothing says they were to the fan, that she said them aloud, or ranks the phrase.
        const TO_YOU = /對你|对你|同你|to you|あなたに|君に|きみに/i;
        const CLAIM = /最|most|一番|いちばん|every ?day|毎日|每天|每日|特別|特别|special|真心|本音/i;
        const STARRED_LINE = /你收藏的一句|你收藏嘅一句|you starred this (one|line)|お気に入りの一文/i;

        it.each(Object.entries(locales))('%s: numbers are parameters, no exclamation mark, no ★ glyph', (code, data) => {
            for (const dotted of SENTENCE_KEYS) {
                const text = String(lookup(data, dotted));
                expect(text.replace(/\{\{[^}]*\}\}/g, ''), `${code} ${dotted}`).not.toMatch(/[0-9０-９!！]/);
                expect(text, `${code} ${dotted}`).not.toMatch(/★|☆|%%%|％％％/);
            }
        });

        it.each(Object.entries(locales))('%s: the count line says only how often she wrote it over the year', (code, data) => {
            const times = String(lookup(data, 'recap.sentence.times'));
            expect(times, code).toContain('{{count, number}}');
            for (const dotted of ['recap.sentence.times', 'recap.sentence.timesPlain']) {
                const text = String(lookup(data, dotted));
                expect(text, `${code} ${dotted}`).not.toMatch(TO_YOU);
                expect(text, `${code} ${dotted}`).not.toMatch(CLAIM);
            }
            expect(String(lookup(data, 'recap.sentence.timesPlain')), code).not.toMatch(/\{\{/);
            // The ★ is on the message, not on the line: never "the line you starred".
            expect(String(lookup(data, 'recap.sentence.starred')), code).not.toMatch(STARRED_LINE);
        });

        it.each(Object.entries(locales))('%s: the date is the year and the served month and day as parameters', (code, data) => {
            const date = String(lookup(data, 'recap.sentence.date'));
            if (code === 'en') expect(date).toBe('{{date, datetime}}');
            else expect(date, code).toBe('{{year}} . {{mm}} . {{dd}}');
        });

        it('Japanese never calls the member 彼女; English has the plural count', () => {
            for (const dotted of SENTENCE_KEYS) expect(String(lookup(ja, dotted)), dotted).not.toMatch(/彼女/);
            expect(lookup(en, 'recap.sentence.times_other')).toBeTruthy();
        });

        it('English names the line once, in both plural forms', () => {
            expect(lookup(en, 'recap.sentence.times')).toBe('She wrote this line {{count, number}} time over the year');
            expect(lookup(en, 'recap.sentence.times_other')).toBe('She wrote this line {{count, number}} times over the year');
        });

        it.each(Object.entries(locales))('%s: the ★ beside the label is decorative, so it has no name', (code, data) => {
            expect(lookup(data, 'recap.sentence.starLabel'), code).toBeUndefined();
        });
    });

    describe('five-locale parity', () => {
        /** Every `recap.` string of a locale, flattened to dotted keys. */
        const flat = (node: unknown, prefix: string): [string, unknown][] =>
            node !== null && typeof node === 'object'
                ? Object.entries(node as Record<string, unknown>).flatMap(([k, v]) => flat(v, `${prefix}.${k}`))
                : [[prefix, node]];
        const strings = (data: unknown) => flat(lookup(data, 'recap'), 'recap');
        /** A plural variant (`_zero` … `_other`) is the same key; the recap strings have no context variants. */
        const base = (dotted: string) => dotted.replace(/_(zero|one|two|few|many|other)$/, '');
        const keysOf = (data: unknown) => [...new Set(strings(data).map(([k]) => base(k)))].sort();

        it.each(Object.entries(locales))('%s has exactly the zh-TW key set under recap.', (_code, data) => {
            expect(keysOf(data)).toEqual(keysOf(zhTW));
        });

        it('the key list above names every recap string, so none is left unchecked', () => {
            expect(keysOf(zhTW)).toEqual([...RECAP_KEYS].filter((k) => k.startsWith('recap.')).sort());
        });

        it.each(Object.entries(locales))('%s: no value is empty, and none carries an exclamation mark', (_code, data) => {
            for (const [dotted, value] of strings(data)) {
                expect(typeof value, dotted).toBe('string');
                expect(String(value).trim(), dotted).not.toBe('');
                expect(String(value), dotted).not.toMatch(/[!！]/);
            }
        });

        it('no Japanese recap string calls the member 彼女', () => {
            const found = strings(ja).filter(([, v]) => String(v).includes('彼女')).map(([k]) => base(k));
            expect([...new Set(found)].sort()).toEqual([]);
        });

        describe('the personal poster', () => {
            const P = (k: string) => `recap.personal.${k}`;
            const ALL = [...RECAP_KEYS].filter((k) => k.startsWith('recap.personal.'));
            const MET = /出会|出逢|巡り会|めぐりあ|邂逅|\bmet\b|\bmeet|encounter|遇見|遇见|相遇|相識|相识|認識|认识|識咗|识咗|結識|结识/i;
            const MOST = /most|最多|最長|最长|いちばん|一番/i;
            const SLOPE = /坡|坂|斜路|slope/i;
            it.each(Object.entries(locales))('%s: every number is a parameter', (code, data) => {
                for (const dotted of ALL) {
                    const text = String(lookup(data, dotted)).replace(/\{\{[^}]*\}\}/g, '');
                    expect(text, `${code} ${dotted}`).not.toMatch(/[0-9０-９!！]/);
                }
            });
            it.each(Object.entries(locales))('%s: never speaks of meeting; "most" only about the fan\'s letters', (code, data) => {
                for (const dotted of ALL) {
                    const text = String(lookup(data, dotted));
                    expect(text, `${code} ${dotted}`).not.toMatch(MET);
                    if (![P('line.letterLongest'), P('note.letterMonth')].includes(dotted)) expect(text, `${code} ${dotted}`).not.toMatch(MOST);
                }
            });
            it.each(Object.entries(locales))('%s: only the 坂 titles speak of a slope', (code, data) => {
                for (const dotted of ALL) {
                    const text = String(lookup(data, dotted));
                    if ([P('title1'), P('titleMany')].includes(dotted)) expect(text, `${code} ${dotted}`).toMatch(SLOPE);
                    else expect(text, `${code} ${dotted}`).not.toMatch(SLOPE);
                }
            });
            it('her words stay hers: 「大好き」 in every locale', () => {
                for (const [code, data] of Object.entries(locales)) expect(String(lookup(data, P('line.daisuki'))), code).toMatch(/大好き/);
            });
        });

        // The Japanese-sensibility pass (owner-directed, 2026-12-18): the recap says what she did, never
        // what she did not, counts her messages in 通, and names no cause for a quiet day.
        const PASS: Record<string, Partial<Record<keyof typeof locales, string>>> = {
            'recap.yearMap.pin.quietNote': {
                'zh-TW': '＊這一天的安靜，是一種默契。', ja: '※この日は、そっと言葉を控えていました。', 'zh-CN': '＊这一天的安静，是一种默契。',
                yue: '＊呢一日嘅安靜，係一種默契。', en: '* A day when words were quietly held back.',
            },
            'recap.titles.longest': {
                'zh-TW': '寫下最長一則訊息的筆跡', ja: 'いちばん長いメッセージを綴った筆跡', 'zh-CN': '写下最长一条消息的笔迹',
                yue: '寫低最長一則訊息嘅筆跡', en: 'The hand that wrote the longest message',
            },
            'recap.opening.label': { ja: '一年の振り返り・オープニング' },
            'recap.player.label': { ja: '一年の振り返り' },
            'recap.firstWords.sub': { ja: 'このひとことから{{end}}まで、\n届いたメッセージは{{count, number}}通。' },
            'recap.herDay.mataAshita': { ja: '「<ja>{{phrase}}</ja>」が届いた夜は、{{count}}回ありました。' },
            'recap.yearMap.foot': { ja: '{{days, number}}日のうち、メッセージが届いたのは{{present, number}}日\nあわせて{{count, number}}通' },
            'recap.yearMap.footSubscribed': { ja: '購読していた{{days, number}}日のうち、メッセージが届いたのは{{present, number}}日\nあわせて{{count, number}}通' },
            'recap.yearMap.pin.thousandth': { ja: '{{n, number}}通目のメッセージ' },
            'recap.you.titleTwoNone': {
                'zh-TW': '<c>這一年，</c>\n<c>她叫你「<f1></f1>」，</c><c>也叫你「<f2></f2>」。</c>',
                ja: '<c>この一年は、</c>\n<c>「<f1></f1>」とも</c><c>「<f2></f2>」とも呼んでくれました。</c>',
                'zh-CN': '<c>这一年，</c>\n<c>她叫你「<f1></f1>」，</c><c>也叫你「<f2></f2>」。</c>',
                yue: '<c>呢一年，</c>\n<c>佢叫你「<f1></f1>」，</c><c>又叫你「<f2></f2>」。</c>',
                en: '<c>Over the year,</c>\n<c>she called you “<f1></f1>”</c> <c>and “<f2></f2>”.</c>',
            },
            'recap.you.titlePronounNone': {
                'zh-TW': '<c>這一年，</c>\n<c>她叫你「<f1></f1>」。</c>',
                ja: '<c>この一年は、</c>\n<c>「<f1></f1>」と呼んでくれました。</c>',
                'zh-CN': '<c>这一年，</c>\n<c>她叫你「<f1></f1>」。</c>',
                yue: '<c>呢一年，</c>\n<c>佢叫你「<f1></f1>」。</c>',
                en: '<c>Over the year,</c>\n<c>she called you “<f1></f1>”.</c>',
            },
            'recap.you.asks': { ja: 'あなたのことを尋ねてくれたのは、<b>{{count, number}}回</b>でした。' },
            'recap.you.titleHonorific': { ja: '敬称をつけて、{{count, number}}回こう呼んでくれました。' },
            'recap.you.titleNickname': { ja: '{{count, number}}回、こう呼んでくれました。' },
            'recap.you.titleName': { ja: '名前をそのまま、{{count, number}}回呼んでくれました。' },
            'recap.you.titleShift': { ja: '<c>はじめは「<f1></f1>」、</c>\n<c>{{month}}からは</c><c>「<f2></f2>」と呼んでくれました。</c>' },
            'recap.you.titleTwoRare': { ja: '<c>「<f1></f1>」とも</c><c>「<f2></f2>」とも呼んでくれました。</c>\n<c>ニックネームで</c><c>呼んでくれたこともあります。</c>' },
            'recap.you.titlePronounRare': { ja: '<c>「<f1></f1>」と呼んでくれました。</c>\n<c>ニックネームで</c><c>呼んでくれたこともあります。</c>' },
            'recap.you.titlePlain': { ja: 'こう呼んでくれました。' },
            'recap.poster.saidTimes': { ja: '{{count, number}}回書かれたことば' },
            'recap.poster.heading': { ja: '一年のポスター' },
            'recap.voice.longest': { ja: 'いちばん長い電話は{{date}}、{{duration}}でした。' },
            'recap.voice.hintLongest': { ja: '応答ボタンで、いちばん長い電話をもう一度' },
            'recap.cover.tailOngoing': { yue: '到 {{yearEnd}}嘅早唞為止，呢份回顧會繼續慢慢大。' },
        };
        it.each(Object.entries(PASS))('%s keeps its revised wording', (dotted, byLocale) => {
            for (const [code, value] of Object.entries(byLocale)) {
                expect(lookup(locales[code as keyof typeof locales], dotted), `${code} ${dotted}`).toBe(value);
            }
        });

        it('no locale states in a title that she did not use the nickname, and ja thanks the fan for the form (呼んでくれ), never 呼ばれ', () => {
            for (const [code, data] of Object.entries(locales)) {
                for (const k of ['titleTwoNone', 'titlePronounNone']) {
                    expect(String(lookup(data, `recap.you.${k}`)), `${code} ${k}`).not.toMatch(/沒有叫過|没有叫过|冇叫過|did not use|ニックネームでは/);
                }
            }
            for (const [dotted, value] of strings(ja)) if (dotted.startsWith('recap.you.title')) expect(String(value), dotted).not.toMatch(/呼ばれ/);
        });

        it('English names the ★ list as the rest of the app does: favorites, never "starred"', () => {
            const found = strings(en).filter(([, v]) => /starred/i.test(String(v))).map(([k]) => base(k));
            expect(found).toEqual([]);
        });

        it('the six things she asks are six questions in Japanese', () => {
            for (const topic of ['eat', 'sleep', 'doing', 'watch', 'like', 'day']) {
                expect(String(lookup(ja, `recap.you.topic.${topic}`)), topic).toMatch(/？$/);
            }
        });

        it('the Japanese reminders title keeps its zero-width break', () => {
            expect(lookup(ja, 'recap.reminders.title')).toBe('気にかけて\u200bくれたこと。');
        });

        it('a choice that could not be confirmed never says it was not saved', () => {
            const DENIES = /沒能記住|没能记住|記唔低|保存できませんでした|could not be saved/i;
            for (const [code, data] of [['zh-TW', zhTW], ['ja', ja], ['zh-CN', zhCN], ['yue', yue], ['en', en]] as const) {
                const text = String(lookup(data, 'recap.poster.choiceUnconfirmed'));
                expect(text, code).not.toBe('undefined');
                expect(text, code).not.toMatch(DENIES);
            }
        });

        it('a stored photo that cannot be shown yet never says the choice was lost', () => {
            const DENIES = /沒能記住|没能记住|記唔低|保存できませんでした|could not be saved|失敗|failed/i;
            for (const [code, data] of [['zh-TW', zhTW], ['ja', ja], ['zh-CN', zhCN], ['yue', yue], ['en', en]] as const) {
                const text = String(lookup(data, 'recap.poster.photoUnshown'));
                expect(text, code).not.toBe('undefined');
                expect(text, code).not.toMatch(DENIES);
            }
        });

        it('a photo whose file cannot be read is not answered with "try again"', () => {
            const RETRY = /再試一次|再试一次|もう一度お試し|try again/i;
            for (const [code, data] of [['zh-TW', zhTW], ['ja', ja], ['zh-CN', zhCN], ['yue', yue], ['en', en]] as const) {
                for (const key of ['recap.poster.saveFailedPhoto', 'recap.poster.saveFailedPhotoFixed']) {
                    const text = String(lookup(data, key));
                    expect(text, `${code} ${key}`).not.toBe('undefined');
                    expect(text, `${code} ${key}`).not.toMatch(RETRY);
                }
            }
        });

        it('no recap string names the app: Reset says what comes back', () => {
            for (const [code, data] of [['zh-TW', zhTW], ['ja', ja], ['zh-CN', zhCN], ['yue', yue]] as const) {
                const found = strings(data).filter(([, v]) => /App|アプリ/.test(String(v))).map(([k]) => base(k));
                expect(found, code).toEqual([]);
            }
            expect(String(lookup(en, 'recap.poster.reset'))).not.toMatch(/\bapp\b/i);
        });

        /** The parameters a string uses (`{{count}}`, `{{date, datetime}}` → count, date). */
        const params = (value: unknown) => [...String(value).matchAll(/\{\{\s*(\w+)/g)].map((m) => m[1]);
        /**
         * A locale may name the whole `date` through i18next's datetime formatter (English names the
         * month) where another spells it from its parts; the selector passes both. Only on such a
         * key, where exactly one side formats the date and the other spells it from parts, does the
         * formatted `date` stand for those parts; every other parameter is still compared. Wherever
         * both sides take `date` (formatted or as a ready string), it is compared like any other.
         */
        const DATE_PARTS = new Set(['date', 'year', 'month', 'day', 'mm', 'dd']);
        /** A whole date through i18next's datetime formatter (`{{date, datetime}}`). */
        const FORMATTED_DATE = /\{\{\s*date\s*,\s*datetime/;
        const paramsOf = (data: unknown) => {
            const out = new Map<string, Set<string>>();
            for (const [dotted, value] of strings(data)) {
                const set = out.get(base(dotted)) ?? new Set<string>();
                for (const p of params(value)) set.add(p);
                out.set(base(dotted), set);
            }
            return out;
        };

        /** The keys (plural variants folded) on which a locale formats a whole date. */
        const formattingKeys = (data: unknown) =>
            new Set(strings(data).filter(([, v]) => FORMATTED_DATE.test(String(v))).map(([k]) => base(k)));
        /** The keys of `data` whose parameters differ from zh-TW's (`code key`), under the rule above. */
        const paramMismatches = (code: string, data: unknown): string[] => {
            const ref = paramsOf(zhTW);
            const own = paramsOf(data);
            const refFormats = formattingKeys(zhTW);
            const ownFormats = formattingKeys(data);
            /** Spells the date from its parts: no `date` of its own, at least one part. */
            const spells = (set: Set<string>) => !set.has('date') && [...set].some((p) => DATE_PARTS.has(p));
            const out: string[] = [];
            for (const [key, refSet] of ref) {
                const mine = own.get(key) ?? new Set<string>();
                const standsFor = (ownFormats.has(key) && !refFormats.has(key) && spells(refSet))
                    || (refFormats.has(key) && !ownFormats.has(key) && spells(mine));
                const keep = (set: Set<string>) => [...set].filter((p) => !(standsFor && DATE_PARTS.has(p))).sort();
                if (keep(mine).join() !== keep(refSet).join()) out.push(`${code} ${key}`);
            }
            return out;
        };

        it.each(Object.entries(locales))('%s uses the same parameters as zh-TW in every key', (code, data) => {
            expect(paramMismatches(code, data)).toEqual([]);
        });

        /** A copy of `data` with one recap string replaced (the real files are never edited). */
        const altered = (data: unknown, dotted: string, value: string) => {
            const copy = structuredClone(data) as Record<string, unknown>;
            const parts = dotted.split('.');
            const leaf = parts.pop()!;
            (parts.reduce<unknown>((node, part) => (node as Record<string, unknown>)[part], copy) as Record<string, unknown>)[leaf] = value;
            return copy;
        };

        it.each([
            ['drops {{date}} from the call status', 'recap.voice.status', '着信 ・ {{time}} ・ {{duration}}'],
            ['drops {{date}} from the first-words stamp', 'recap.firstWords.stamp', '{{time}}'],
            ['drops {{count}} from a counted line', 'recap.cover.hint', '約数分 ・ いつでも一時停止できます'],
            ['renames a parameter that is no date', 'recap.voice.status', '着信 ・ {{date}} {{clock}} ・ {{duration}}'],
        ])('catches a locale that %s', (_what, dotted, value) => {
            expect(paramMismatches('ja', altered(ja, dotted, value))).toEqual([`ja ${dotted}`]);
        });

        it('lets a whole formatted date stand for the parts only where one side formats it', () => {
            // English names the month through the datetime formatter where zh-TW spells the parts.
            const formatted = strings(en).filter(([, v]) => FORMATTED_DATE.test(String(v))).map(([k]) => base(k));
            expect([...new Set(formatted)].sort()).toEqual([
                'recap.common.monthDay', 'recap.cover.filmMonth', 'recap.firstWords.date', 'recap.letter.date',
                'recap.letter.polaroid', 'recap.months.label', 'recap.personal.countedDate', 'recap.personal.dateDay',
                'recap.personal.monthOnly', 'recap.sentence.date', 'recap.yearMap.month', 'recap.you.shiftMonth',
            ]);
            expect(paramMismatches('en', en)).toEqual([]);
        });
    });
});

describe('year poster strings', () => {
    it('English keeps the stars fact as "kept as a favorite"', () => {
        expect(lookup(locales.en, 'recap.poster.fact.stars')).toBe('You kept {{count, number}} as a favorite');
        expect(lookup(locales.en, 'recap.poster.fact.stars_other')).toBe('You kept {{count, number}} as favorites');
    });

    it('the facts and the footnote take every number as a parameter, and ja never ranks or says 彼女', () => {
        const keys = ['fact.nickname', 'fact.voice', 'fact.oyasumi', 'fact.letters', 'fact.stars', 'fact.photos', 'fact.messages', 'mapMessages', 'mapPhotos'];
        for (const [code, data] of Object.entries(locales)) {
            for (const k of keys) {
                const text = String(lookup(data, `recap.poster.${k}`));
                expect(text, `${code} ${k}`).toMatch(/\{\{count, number\}\}/);
                expect(text.replace(/\{\{[^}]*\}\}/g, ''), `${code} ${k}`).not.toMatch(/[0-9!！]/);
            }
            expect(String(lookup(data, 'recap.poster.fact.voice')), code).toMatch(/\{\{minutes, number\}\}/);
            expect(String(lookup(data, 'recap.poster.titleEyebrow')), code).toMatch(/\{\{group\}\}.*MEMORIES/);
        }
        const ja = JSON.stringify(lookup(locales.ja, 'recap.poster'));
        expect(ja).not.toContain('彼女');
        expect(ja).not.toMatch(/いちばん|最も|一番/);
    });

    it('names no share version and no blur any more', () => {
        for (const [code, data] of Object.entries(locales)) {
            const poster = lookup(data, 'recap.poster') as Record<string, unknown>;
            for (const gone of ['blur', 'shareVersion', 'shareVersionHint', 'shareVersionHintBlurOnly', 'preparingBlur', 'blurUnavailable']) {
                expect(poster[gone], `${code} ${gone}`).toBeUndefined();
            }
        }
    });

    it('the paper layout\'s length reason names the layout with the pill\'s own word, in five locales', () => {
        expect(lookup(locales['zh-TW'], 'recap.poster.paperTooLong')).toBe('這句話比較長，留白版放不下');
        for (const [code, data] of Object.entries(locales)) {
            const reason = String(lookup(data, 'recap.poster.paperTooLong'));
            const pill = String(lookup(data, 'recap.poster.layoutPaper'));
            expect(reason.toLowerCase(), code).toContain(pill.toLowerCase());
            expect(reason, code).not.toMatch(/[。.]$/);
        }
        const ja = String(lookup(locales.ja, 'recap.poster.paperTooLong'));
        expect(ja).toMatch(/ません$/);
        expect(ja).toContain('ひとこと');
        expect(String(lookup(locales.yue, 'recap.poster.paperTooLong'))).toMatch(/[呢唔]/);
    });

    it.each(Object.entries(locales))('%s: no poster string has an exclamation mark', (code, data) => {
        for (const dotted of [...POSTER_KEYS, 'recap.cover.poster', ...PICKER_KEYS]) {
            expect(String(lookup(data, dotted)), `${code} ${dotted}`).not.toMatch(/[!！]/);
        }
    });

    it.each(Object.entries(locales))('%s: the picker\'s photo label takes the date once, and "Pick…" ends with an ellipsis', (code, data) => {
        expect(String(lookup(data, 'recap.picker.photoLabel')).match(/\{\{date\}\}/g), code).toHaveLength(1);
        expect(String(lookup(data, 'recap.poster.pick')), code).toMatch(/…$/);
    });

    it.each(Object.entries(locales))('%s: the counter joins its two parts, each part taking its numbers', (code, data) => {
        expect(String(lookup(data, 'recap.poster.counter')), code).toMatch(/^\{\{photo\}\} . \{\{sentence\}\}$/);
        for (const key of ['counterPhoto', 'counterSentence']) {
            expect(String(lookup(data, `recap.poster.${key}`)), `${code} ${key}`).toMatch(/\{\{index\}\} \/ \{\{total\}\}/);
        }
    });

    it.each(Object.entries(locales))('%s: the tagline is the one Japanese line, the foot takes its values as parameters', (code, data) => {
        // Amendment 1: the tagline is part of the artwork, Japanese in every locale.
        expect(lookup(data, 'recap.poster.tagline'), code).toBe('同じ坂道を歩いた一年');
        expect(lookup(data, 'recap.poster.taglineTogether'), code).toBe('一緒に歩いた一年');
        expect(String(lookup(data, 'recap.poster.withNickname')).match(/\{\{nickname\}\}/g), code).toHaveLength(1);
        // One separator glyph per locale, carried by the strings (the foot adds none): en "·", the others "・".
        const sep = code === 'en' ? '·' : '・';
        expect(String(lookup(data, 'recap.poster.footYear')), code).toBe(`{{year}} ${sep} {{group}}`);
        expect(String(lookup(data, 'recap.poster.withNickname')).startsWith(`${sep} `), code).toBe(true);
    });
});
