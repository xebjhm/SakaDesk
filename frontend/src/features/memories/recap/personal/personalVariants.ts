/**
 * Invented personal posters for the gallery and the tests (names from the house list; the
 * 10-character names are built from them). Never real data.
 */
import type { PersonalEntry, PersonalMember, RecapPersonal } from './api';

const HIKARI: PersonalMember = { member_id: '58', name: '空野 ひかり' };
const SHIZUKU: PersonalMember = { member_id: '64', name: '海辺 しずく' };
const MINORI: PersonalMember = { member_id: '66', name: '月丘 みのり' };
const TSUBASA: PersonalMember = { member_id: '68', name: '雲井 つばさ' };
const TSUMUGI: PersonalMember = { member_id: '70', name: '森川 つむぎ' };
const LONG_A: PersonalMember = { member_id: '72', name: '空野ひかりのそらいろ' };
const LONG_B: PersonalMember = { member_id: '74', name: '海辺しずくのなみおと' };

const e = (date: string, key: string, kind: PersonalEntry['kind'], members: PersonalMember[], n: number | null = null, note: PersonalEntry['note'] = null): PersonalEntry =>
    ({ date, month_only: kind === 'letter_month', kind, key, n, members, note });

const base = (entries: PersonalEntry[], people: number, over: Partial<RecapPersonal> = {}): RecapPersonal => ({
    year: 2026, phase: 'final', offered: true, people, single: null, entries,
    footer: { people, letters: 42, oyasumi: 120 }, ...over,
});

export const PERSONAL_VARIANTS = {
    /** Two people, four entries, a final year. */
    'two-four': () => base([
        e('2026-01-01', 'first_of_year.newyear', 'first_of_year', [HIKARI]),
        e('2026-03-02', 'began', 'began', [SHIZUKU]),
        e('2026-05-05', 'letter_first', 'letter_first', [HIKARI], 1),
        e('2026-07-24', 'anniv.years', 'anniv', [HIKARI], 2),
    ], 2),
    /** Four people, nine entries, a partial year. */
    nine: () => base([
        e('2026-01-04', 'first_of_year.plain', 'first_of_year', [MINORI]),
        e('2026-02-14', 'birthday', 'birthday', [TSUBASA], null, { key: 'birthday' }),
        e('2026-03-02', 'began', 'began', [SHIZUKU]),
        e('2026-04-10', 'letter_longest', 'letter_longest', [HIKARI], 1234, { key: 'letter_longest' }),
        e('2026-05-01', 'letter_month', 'letter_month', [], 12, { key: 'letter_month' }),
        e('2026-06-08', 'anniv.days', 'anniv', [SHIZUKU, MINORI], 100, { key: 'counted_from', date: '2026-03-01' }),
        e('2026-07-24', 'anniv.years', 'anniv', [HIKARI], 2),
        e('2026-09-09', 'count.messages', 'count', [HIKARI, SHIZUKU, TSUBASA], 5000),
        e('2026-11-11', 'moment.oyasumi', 'moment', [MINORI], 100),
    ], 4, { phase: 'partial' }),
    /** One person: the title names her. */
    single: () => base([
        e('2026-01-01', 'first_of_year.newyear', 'first_of_year', [HIKARI]),
        e('2026-04-04', 'count.pictures', 'count', [HIKARI], 1000),
        e('2026-07-24', 'anniv.years', 'anniv', [HIKARI], 3),
        e('2026-10-10', 'voice_hour', 'voice_hour', [HIKARI]),
        e('2026-12-01', 'count.nicknames', 'count', [HIKARI], 100),
    ], 1, { single: HIKARI, footer: { people: 1, letters: 3, oyasumi: 40 } }),
    /** Ten-character names, the longest single-name line of each kind, nine entries. */
    'long-names': () => base([
        e('2026-01-01', 'first_of_year.newyear', 'first_of_year', [LONG_A]),
        e('2026-02-01', 'count.nicknames', 'count', [LONG_B], 100),
        e('2026-03-01', 'voice_hour', 'voice_hour', [LONG_A]),
        e('2026-04-01', 'letter_n', 'letter_n', [LONG_B], 50),
        e('2026-05-01', 'count.pictures', 'count', [LONG_A], 1000),
        e('2026-06-01', 'letter_longest', 'letter_longest', [LONG_B], 12345, { key: 'letter_longest' }),
        e('2026-07-01', 'count.messages', 'count', [LONG_A], 10000),
        e('2026-08-01', 'moment.oyasumi', 'moment', [LONG_B], 100),
        e('2026-09-01', 'moment.daisuki', 'moment', [LONG_A], 100),
    ], 2),
    /** Two ten-character names on the longest merged lines; the last sits at the top of the slope. */
    'long-merged': () => base([
        e('2026-01-02', 'first_of_year.plain', 'first_of_year', [LONG_A]),
        e('2026-03-03', 'birthday', 'birthday', [LONG_A, LONG_B], null, { key: 'birthday' }),
        e('2026-06-06', 'anniv.days', 'anniv', [LONG_A, LONG_B], 1000, { key: 'counted_from', date: '2023-09-11' }),
        e('2026-09-09', 'moment.daisuki', 'moment', [LONG_A, LONG_B], 100),
    ], 2),
    /** The widest line the rules can make (ja: about 40.3 em) at the top of the slope. */
    widest: () => base([
        e('2026-01-02', 'first_of_year.plain', 'first_of_year', [LONG_A]),
        e('2026-03-03', 'moment.daisuki', 'moment', [LONG_A, LONG_B], 100),
        e('2026-06-06', 'count.nicknames', 'count', [LONG_A, LONG_B], 100),
        e('2026-09-09', 'count.messages', 'count', [LONG_A, LONG_B], 10000),
    ], 2),
    /** One person with a long name: the title steps the poster down. */
    'single-long': () => base([
        e('2026-01-01', 'first_of_year.newyear', 'first_of_year', [LONG_A]),
        e('2026-04-04', 'count.pictures', 'count', [LONG_A], 1000),
        e('2026-07-24', 'anniv.years', 'anniv', [LONG_A], 3),
        e('2026-10-10', 'voice_hour', 'voice_hour', [LONG_A]),
    ], 1, { single: LONG_A }),
    /** A group that is not a 坂: "a year walked together" (drawn for `yodel`). */
    together: () => base([
        e('2026-01-03', 'first_of_year.plain', 'first_of_year', [TSUMUGI]),
        e('2026-04-01', 'began', 'began', [TSUBASA]),
        e('2026-06-12', 'letter_first', 'letter_first', [TSUMUGI], 1),
        e('2026-10-20', 'count.pictures', 'count', [TSUBASA], 1000),
    ], 2),
} satisfies Record<string, () => RecapPersonal>;

export type PersonalVariant = keyof typeof PERSONAL_VARIANTS;
export const PERSONAL_VARIANT_NAMES = Object.keys(PERSONAL_VARIANTS) as PersonalVariant[];

/** The service a variant is drawn for, when not the gallery's own group. */
export const PERSONAL_VARIANT_SERVICE: Partial<Record<PersonalVariant, string>> = { together: 'yodel' };
