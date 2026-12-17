import { describe, it, expect } from 'vitest';
import en from './locales/en.json';
import ja from './locales/ja.json';
import zhCN from './locales/zh-CN.json';
import zhTW from './locales/zh-TW.json';
import yue from './locales/yue.json';

const locales = { en, ja, 'zh-CN': zhCN, 'zh-TW': zhTW, yue } as const;

/** The formatters' shared strings (`recapCopy.ts`). */
const COMMON_KEYS: readonly string[] = [
    'recap.common.monthDay', 'recap.common.duration',
    ...['midnight', 'lateNight', 'morning', 'noon', 'afternoon', 'evening'].map((p) => `recap.common.hour.${p}`),
];

/** Every recap string (recap 2.0 tasks append theirs). */
const RECAP_KEYS: readonly string[] = [
    'recap.entry.heading', 'recap.entry.year', 'recap.entry.olderYear', 'recap.entry.newerYear', 'recap.entry.back',
    'recap.entry.choose', 'recap.entry.partial', 'recap.entry.loadFailed', 'recap.entry.oshi',
    'recap.entry.emptyTitle', 'recap.entry.emptyTitlePast', 'recap.entry.emptyBody',
    'recap.titles.morning', 'recap.titles.nickname', 'recap.titles.longest', 'recap.titles.voice',
    'recap.titles.night', 'recap.titles.photos', 'recap.titles.first',
    'recap.opening.label', 'recap.opening.starsTitle', 'recap.opening.starsNarration', 'recap.opening.starsLabel',
    'recap.opening.firstChip', 'recap.opening.titlesTitle', 'recap.opening.titlesNarration',
    'memories.home.recapCard', 'memories.home.opensOn',
    'recap.player.label', 'recap.player.prev', 'recap.player.next', 'recap.player.pause', 'recap.player.play',
    'recap.player.progress', 'recap.youFallback',
    ...COMMON_KEYS,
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
});
