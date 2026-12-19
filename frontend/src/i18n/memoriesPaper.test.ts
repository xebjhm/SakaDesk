import { describe, it, expect } from 'vitest';
import en from './locales/en.json';
import ja from './locales/ja.json';
import zhTW from './locales/zh-TW.json';
import zhCN from './locales/zh-CN.json';
import yue from './locales/yue.json';

type Tree = Record<string, unknown>;
const LOCALES: Record<string, Tree> = { en, ja, 'zh-TW': zhTW, 'zh-CN': zhCN, yue };
const lookup = (tree: Tree, key: string): unknown => key.split('.').reduce<unknown>((node, part) => (node as Tree | undefined)?.[part], tree);
const params = (s: string) => Array.from(s.matchAll(/\{\{\s*(\w+)/g), (m) => m[1]).sort();

/** The paper uplift's strings (plan "Copy"). Tasks 2–4 append their keys here. */
export const MEMORIES_PAPER_KEYS = [
    'memories.paper.eyebrow', 'memories.paper.dot', 'memories.paper.railProgress', 'memories.paper.monthHeading',
    'memories.paper.recapEyebrow', 'memories.paper.recapPeople', 'memories.paper.recapPeopleAll', 'memories.paper.recapStart',
    'memories.paper.myYear', 'memories.paper.stampYearsAgo', 'memories.paper.openDay', 'memories.paper.countdownDays',
    'memories.paper.countdownBirthday', 'memories.paper.countdownAnniversary', 'memories.paper.descAlbum',
    'memories.paper.descMemoir', 'memories.paper.descFavorites', 'memories.paper.descRadio', 'memories.paper.descCalendar',
    'memories.paper.descGacha', 'memories.paper.memoirSubtitle', 'memories.paper.memoirViews', 'memories.paper.togetherDays',
    'memories.paper.daysToGo', 'memories.paper.calendarLine', 'memories.paper.calendarToday', 'memories.paper.albumSubtitle',
] as const;
/** Keys with an English `_other` plural. */
export const MEMORIES_PAPER_EN_PLURALS: readonly string[] = [
    'memories.paper.recapPeople', 'memories.paper.recapPeopleAll', 'memories.paper.stampYearsAgo', 'memories.paper.countdownDays',
    'memories.paper.memoirSubtitle', 'memories.paper.togetherDays', 'memories.paper.daysToGo',
    'memories.paper.calendarLine', 'memories.paper.albumSubtitle',
];

describe('memories paper copy', () => {
    it.each(Object.keys(LOCALES))('%s has every key as a non-empty string', (lang) => {
        for (const key of MEMORIES_PAPER_KEYS) {
            const value = lookup(LOCALES[lang], key);
            expect(typeof value === 'string' && value.length > 0, `${lang} ${key}`).toBe(true);
        }
    });

    it('English plurals have their _other form with the same parameters', () => {
        for (const key of MEMORIES_PAPER_EN_PLURALS) {
            const other = lookup(en, `${key}_other`);
            expect(typeof other, key).toBe('string');
            expect(params(other as string)).toEqual(params(lookup(en, key) as string));
        }
    });

    it('every locale uses the parameters of zh-TW (en may add monthName)', () => {
        for (const key of MEMORIES_PAPER_KEYS) {
            const ref = params(lookup(zhTW, key) as string);
            for (const lang of ['ja', 'zh-CN', 'yue']) expect(params(lookup(LOCALES[lang], key) as string), `${lang} ${key}`).toEqual(ref);
        }
    });

    it('no exclamation mark anywhere, and ja never says 彼女', () => {
        for (const [lang, tree] of Object.entries(LOCALES)) {
            for (const key of MEMORIES_PAPER_KEYS) {
                const value = String(lookup(tree, key));
                expect(value, `${lang} ${key}`).not.toMatch(/[!！]/);
                if (lang === 'ja') expect(value, key).not.toContain('彼女');
            }
        }
    });

    it('pins the ja reference strings', () => {
        expect(lookup(ja, 'memories.paper.eyebrow')).toBe('{{group}} ・ MEMORIES');
        expect(lookup(ja, 'memories.paper.monthHeading')).toBe('{{month}}月 {{year}}');
        expect(lookup(ja, 'memories.paper.recapStart')).toBe('振り返りをはじめる');
        expect(lookup(ja, 'memories.paper.openDay')).toBe('この日をひらく');
        expect(lookup(ja, 'memories.paper.recapPeople')).toBe('{{count, number}} 人と ・ いまのところ');
        expect(lookup(ja, 'memories.paper.togetherDays')).toBe('一緒に歩いて {{count, number}} 日');
        expect(lookup(ja, 'memories.paper.daysToGo')).toBe('あと {{count, number}} 日');
        expect(lookup(ja, 'memories.paper.memoirViews')).toBe('生写真帳とタイムライン');
        expect(lookup(ja, 'memories.paper.calendarLine')).toBe('今月は {{count, number}} 日、写真が残っています');
        expect(lookup(ja, 'memories.paper.calendarToday')).toBe('今日 {{date}}');
        expect(lookup(ja, 'memories.paper.albumSubtitle')).toBe('{{count, number}} 枚 ・ 月ごとにめくれます');
    });
});
