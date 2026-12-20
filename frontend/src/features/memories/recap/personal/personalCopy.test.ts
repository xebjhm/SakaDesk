import { describe, it, expect, beforeEach } from 'vitest';
import i18n from '../../../../i18n';
import type { PersonalEntry, RecapPersonal } from './api';
import { fill, personalCopy, personalTitle, plain, signature } from './personalCopy';
import { PERSONAL_VARIANTS, PERSONAL_VARIANT_SERVICE } from './personalVariants';

const HIKARI = { member_id: '58', name: '空野 ひかり' };
const SHIZUKU = { member_id: '64', name: '海辺 しずく' };
const MINORI = { member_id: '66', name: '月丘 みのり' };

function entry(over: Partial<PersonalEntry>): PersonalEntry {
    return { date: '2026-05-05', month_only: false, kind: 'began', key: 'began', n: null, members: [HIKARI], note: null, ...over };
}

function year(entries: PersonalEntry[], over: Partial<RecapPersonal> = {}): RecapPersonal {
    return { year: 2026, phase: 'final', offered: true, people: 3, single: null, entries, footer: { people: 3, letters: 42, oyasumi: 120 }, ...over };
}

describe('personalTitle: the slope only for the 坂 groups', () => {
    beforeEach(async () => { await i18n.changeLanguage('zh-TW'); });

    it('a 坂 group: the same slope, by count or by name', () => {
        expect(personalTitle(i18n.t, 'hinatazaka46', 3, null).map(plain)).toEqual(['和 3 個人，', '走在同一條坡道上的一年']);
        const one = personalTitle(i18n.t, 'sakurazaka46', 1, HIKARI);
        expect(one.map(plain)).toEqual(['和 空野 ひかり，', '走在同一條坡道上的一年']);
        expect(one[0].find((p) => p.name)?.text).toBe('空野 ひかり');
    });

    it('any other group: a year walked together, by count or by name', () => {
        expect(personalTitle(i18n.t, 'yodel', 3, null).map(plain)).toEqual(['和 3 個人，', '一起走過的一年']);
        expect(personalTitle(i18n.t, 'yodel', 1, HIKARI).map(plain)).toEqual(['和 空野 ひかり，', '一起走過的一年']);
    });

    it('the poster\'s copy uses the same title', () => {
        expect(personalCopy(year([entry({})]), i18n.t, 'yodel').title).toEqual(personalTitle(i18n.t, 'yodel', 3, null));
        expect(personalCopy(year([entry({})]), i18n.t, 'nogizaka46').title).toEqual(personalTitle(i18n.t, 'nogizaka46', 3, null));
    });
});

describe('personalCopy (zh-TW)', () => {
    beforeEach(async () => { await i18n.changeLanguage('zh-TW'); });

    it('keeps a name apart from the line, in the translator\'s order', () => {
        const copy = personalCopy(year([entry({})]), i18n.t, 'hinatazaka46');
        expect(copy.entries[0].line).toEqual([{ text: '空野 ひかり', name: true }, { text: ' 的訊息，從這一天開始' }]);
        expect(copy.entries[0].date).toBe('5.5');
    });

    it('names two members and counts three or more', () => {
        const two = personalCopy(year([entry({ kind: 'voice_hour', key: 'voice_hour', members: [HIKARI, SHIZUKU] })]), i18n.t, 'hinatazaka46');
        expect(plain(two.entries[0].line)).toBe('空野 ひかり、海辺 しずく 的聲音，累計滿一小時');
        expect(two.entries[0].line.filter((p) => p.name).map((p) => p.text)).toEqual(['空野 ひかり', '海辺 しずく']);
        const three = personalCopy(year([entry({ kind: 'anniv', key: 'anniv.years', n: 1, members: [HIKARI, SHIZUKU, MINORI] })]), i18n.t, 'hinatazaka46');
        // The space beside a name keeps a Japanese name apart; after "3 個人" it is a stray gap.
        expect(plain(three.entries[0].line)).toBe('和 3 個人的 1 週年');
        expect(three.entries[0].line.some((p) => p.name)).toBe(false);
    });

    it('sets no stray space after the people count in yue, and keeps the English word space', async () => {
        const many = (key: string, kind: 'anniv' | 'count') => year([entry({ kind, key, n: 2, members: [HIKARI, SHIZUKU, MINORI] })]);
        await i18n.changeLanguage('yue');
        expect(plain(personalCopy(many('anniv.years', 'anniv'), i18n.t, 'hinatazaka46').entries[0].line)).toBe('同 3 個人嘅 2 週年');
        expect(plain(personalCopy(many('count.messages', 'count'), i18n.t, 'hinatazaka46').entries[0].line)).toBe('3 個人嘅第 2 則訊息');
        await i18n.changeLanguage('zh-CN');
        expect(plain(personalCopy(many('count.messages', 'count'), i18n.t, 'hinatazaka46').entries[0].line)).toBe('3 个人的第 2 条消息');
        await i18n.changeLanguage('en');
        expect(plain(personalCopy(many('count.messages', 'count'), i18n.t, 'hinatazaka46').entries[0].line)).toBe('Message 2 from 3 people');
        expect(plain(personalCopy(many('count.nicknames', 'count'), i18n.t, 'hinatazaka46').entries[0].line)).toMatch(/^3 people /);
    });

    it('writes counted from under a merged anniversary', () => {
        const copy = personalCopy(year([entry({ kind: 'anniv', key: 'anniv.days', n: 1000, members: [HIKARI, SHIZUKU], note: { key: 'counted_from', date: '2023-09-14' } })]), i18n.t, 'hinatazaka46');
        expect(plain(copy.entries[0].line)).toBe('和 空野 ひかり、海辺 しずく 的第 1,000 天');
        expect(plain(copy.entries[0].note!)).toBe('從 2023.9.14 算起');
    });

    it('draws letter_month on its month only, with its note', () => {
        const copy = personalCopy(year([entry({ kind: 'letter_month', key: 'letter_month', n: 12, members: [], month_only: true, date: '2026-09-01', note: { key: 'letter_month' } })]), i18n.t, 'hinatazaka46');
        expect(copy.entries[0].date).toBe('9月');
        expect(plain(copy.entries[0].line)).toBe('這個月寫了 12 封信');
        expect(plain(copy.entries[0].note!)).toBe('這一年寫得最多的一個月');
    });

    it('puts the name of the longest letter in its note', () => {
        const copy = personalCopy(year([entry({ kind: 'letter_longest', key: 'letter_longest', n: 1234, note: { key: 'letter_longest' } })]), i18n.t, 'hinatazaka46');
        expect(plain(copy.entries[0].line)).toBe('寫了這一年最長的一封信');
        expect(copy.entries[0].note).toEqual([{ text: '1,234 個字，給 ' }, { text: '空野 ひかり', name: true }]);
    });

    it('drops an entry whose key it does not know, and counts it', () => {
        const copy = personalCopy(year([entry({}), entry({ key: 'record.longest' })]), i18n.t, 'hinatazaka46');
        expect(copy.entries).toHaveLength(1);
        expect(copy.dropped).toBe(1);
    });

    it('writes the footnote from the parts above zero, people only from two', () => {
        expect(personalCopy(year([]), i18n.t, 'hinatazaka46').foot).toBe('這一年 ・ 和 3 個人 ・ 寫了 42 封信 ・ 收到 120 次晚安');
        const one = personalCopy(year([], { people: 1, single: HIKARI, footer: { people: 1, letters: 0, oyasumi: 5 } }), i18n.t, 'hinatazaka46');
        expect(one.foot).toBe('這一年 ・ 收到 5 次晚安');
        const none = personalCopy(year([], { people: 1, single: HIKARI, footer: { people: 1, letters: 0, oyasumi: 0 } }), i18n.t, 'hinatazaka46');
        expect(none.foot).toBeNull();
    });

    it('signs with the nickname, or without it', () => {
        expect(signature(i18n.t, 2026, 'hinatazaka46', 'ゆき')).toBe('2026 ・ 日向坂46 ・ ゆき');
        expect(signature(i18n.t, 2026, 'hinatazaka46', null)).toBe('2026 ・ 日向坂46');
    });
});

describe('personalCopy (en)', () => {
    beforeEach(async () => { await i18n.changeLanguage('en'); });

    it('speaks in the first person: the fan is "me", never "you"', () => {
        const copy = personalCopy(year([entry({ kind: 'count', key: 'count.nicknames', n: 100, members: [HIKARI] })]), i18n.t, 'hinatazaka46');
        expect(plain(copy.entries[0].line)).toBe('空野 ひかり called me by name 100 times');
        const strings = (node: unknown): string[] => (typeof node === 'string' ? [node] : Object.values(node as object).flatMap(strings));
        for (const text of strings(i18n.getResourceBundle('en', 'translation').recap.personal)) expect(text).not.toMatch(/\byou(r|rs)?\b/i);
    });

    it('uses short month names and plurals, and the group\'s title', () => {
        const copy = personalCopy(year([
            entry({ kind: 'anniv', key: 'anniv.years', n: 1, date: '2026-03-14' }),
            entry({ kind: 'anniv', key: 'anniv.years', n: 2, date: '2026-04-14' }),
            entry({ kind: 'letter_month', key: 'letter_month', n: 12, members: [], month_only: true, date: '2026-09-01', note: { key: 'letter_month' } }),
        ]), i18n.t, 'yodel');
        expect(copy.entries.map((e) => e.date)).toEqual(['Mar 14', 'Apr 14', 'Sep']);
        expect(plain(copy.entries[0].line)).toBe('A year with 空野 ひかり');
        expect(plain(copy.entries[1].line)).toBe('2 years with 空野 ひかり');
        expect(copy.title.map(plain)).toEqual(['With 3 people,', 'a year walked together']);
    });
});

describe('fill', () => {
    it('splits on the sentinels and keeps the rest as text', () => {
        expect(fill('a\u0001b\u0002c', ['X', 'Y'])).toEqual([{ text: 'a' }, { text: 'X', name: true }, { text: 'b' }, { text: 'Y', name: true }, { text: 'c' }]);
        expect(fill('plain', [])).toEqual([{ text: 'plain' }]);
    });
});

/** An untranslated key, an unfilled parameter or a name sentinel left in the text (built from char codes: a control character in a regex literal trips no-control-regex). */
const unfilled = (text: string): boolean =>
    /recap\.personal|\{\{|NaN/.test(text) || [1, 2].some((c) => text.includes(String.fromCharCode(c)));

describe('every variant has copy in every locale', () => {
    it.each(['zh-TW', 'en', 'ja', 'zh-CN', 'yue'])('%s', async (lang) => {
        await i18n.changeLanguage(lang);
        for (const [name, make] of Object.entries(PERSONAL_VARIANTS)) {
            const copy = personalCopy(make(), i18n.t, PERSONAL_VARIANT_SERVICE[name as keyof typeof PERSONAL_VARIANTS] ?? 'hinatazaka46');
            const drawn: string[] = [copy.eyebrow, ...copy.title.map(plain)];
            if (copy.foot) drawn.push(copy.foot);
            for (const e of copy.entries) drawn.push(e.date, plain(e.line), ...(e.note ? [plain(e.note)] : []));
            for (const text of drawn) expect(unfilled(text), `${lang} ${name}: "${text}"`).toBe(false);
        }
    });
});
