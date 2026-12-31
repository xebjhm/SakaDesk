/**
 * Cross-layer contract: real backend payloads (v8) against the TS types in `api.ts`, and the
 * personal year poster's payload against `personal/api.ts`.
 *
 * `__fixtures__/contract/recap_v8.json` is written by the backend test
 * `test_contract_fixture_for_the_frontend` (`backend/tests/test_memories_recap.py`) from real
 * `build_member_recap` / `build_members_overview` / `recap_years` output on synthetic archives;
 * `__fixtures__/contract/personal_v1.json` by `test_personal_contract_fixture_for_the_frontend`
 * (`backend/tests/test_memories_recap_personal.py`) from real `build_personal_poster` output.
 * So a payload change on either side fails here or there. The backend tests never rewrite the
 * files on their own: after a reviewed payload change, regenerate them with
 * `SAKADESK_UPDATE_CONTRACT=1 uv run python -m pytest backend/tests/test_memories_recap.py backend/tests/test_memories_recap_personal.py -k contract_fixture`
 * and commit them (see `backend/tests/contract_fixture.py`).
 *
 * Each shape below is typed `satisfies Shape<T>`, so `tsc` fails when a TS type gains or loses
 * a field the validator does not list; at run time every object must carry exactly the listed
 * keys with the listed types and nullness. Mode- and kind-specific fields are unions in the
 * types, so each variant has its own exact shape here.
 */
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { createElement } from 'react';
import { cleanup, render } from '@testing-library/react';
import i18n from '../../../i18n';
import fixture from './__fixtures__/contract/recap_v8.json';
import personalFixture from './__fixtures__/contract/personal_v1.json';
import type { PersonalEntry, PersonalKind, PersonalMember, PersonalNote, RecapPersonal } from './personal/api';
import type {
    CoverData, FirstWordsData, ForYouData, HerDayData, LetterData, MonthsData, RecapOverview, RecapOverviewMember,
    RecapDatedText, RecapPayload, RecapPeriod, RecapPhoto, RecapPhrase, RecapPoster, RecapPosterChosen, RecapPosterFact, RecapPosterFactKey, RecapSentence, RecapSlideKey,
    RecapYears,
    RemindersData, SentenceData, StarsData, VoiceData, YearMapData, YearMapPin, YouBubble, YouData,
} from './api';
import { RECAP_POSTER_STYLES, hasRecap } from './api';
import { SLIDE_KEYS, SLIDE_REGISTRY, entryOf, showDurationMs } from './slideRegistry';
import { RecapStage } from './RecapStage';
import { GALLERY_VARIANTS, GALLERY_VARIANT_NAMES } from './__fixtures__/galleryVariants';
import { RECAP_CASES, recapCase, slideOf } from './__fixtures__/v8';

// The slides leave breadcrumbs; none may reach the network from a test.
vi.mock('../../../utils/clientLog', () => ({ clientLog: vi.fn() }));

type Check = (value: unknown, path: string, errors: string[]) => void;
/** One check per key of `T`. */
type Shape<T> = { [K in keyof Required<T>]: Check };

const fail = (errors: string[], path: string, what: string, value: unknown) =>
    errors.push(`${path}: expected ${what}, got ${JSON.stringify(value)}`);

const str: Check = (v, p, e) => { if (typeof v !== 'string') fail(e, p, 'string', v); };
const int: Check = (v, p, e) => { if (!Number.isInteger(v)) fail(e, p, 'integer', v); };
const num: Check = (v, p, e) => { if (typeof v !== 'number' || !Number.isFinite(v)) fail(e, p, 'number', v); };
const bool: Check = (v, p, e) => { if (typeof v !== 'boolean') fail(e, p, 'boolean', v); };
const utc: Check = (v, p, e) => {
    if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(v)) fail(e, p, 'UTC ISO timestamp', v);
};
const day: Check = (v, p, e) => { if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) fail(e, p, 'YYYY-MM-DD', v); };
const clock: Check = (v, p, e) => { if (typeof v !== 'string' || !/^\d{2}:\d{2}$/.test(v)) fail(e, p, 'HH:MM', v); };
const oneOf = (...allowed: readonly unknown[]): Check => (v, p, e) => {
    if (!allowed.includes(v)) fail(e, p, `one of ${JSON.stringify(allowed)}`, v);
};
const nullable = (check: Check): Check => (v, p, e) => { if (v !== null) check(v, p, e); };
const isNull: Check = (v, p, e) => { if (v !== null) fail(e, p, 'null', v); };
const arrayOf = (check: Check, length?: number): Check => (v, p, e) => {
    if (!Array.isArray(v)) return fail(e, p, 'array', v);
    if (length !== undefined && v.length !== length) fail(e, p, `${length} items`, v.length);
    v.forEach((item, i) => check(item, `${p}[${i}]`, e));
};
/** A map from a key matching `key` to values passing `check`. */
const recordOf = (key: Check, check: Check): Check => (v, p, e) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return fail(e, p, 'object', v);
    for (const [k, x] of Object.entries(v)) {
        key(k, `${p} key`, e);
        check(x, `${p}.${k}`, e);
    }
};
function obj<T>(shape: Shape<T>): Check {
    return (v, p, e) => {
        if (typeof v !== 'object' || v === null || Array.isArray(v)) return fail(e, p, 'object', v);
        const record = v as Record<string, unknown>;
        for (const key of Object.keys(record)) {
            if (!(key in shape)) e.push(`${p}.${key}: not in the TS type`);
        }
        for (const [key, check] of Object.entries(shape) as [string, Check][]) {
            if (key in record) check(record[key], `${p}.${key}`, e);
            else e.push(`${p}.${key}: missing`);
        }
    };
}
/** Picks the variant's check by the value of its tag field. */
const tagged = (tag: string, variants: Record<string, Check>): Check => (v, p, e) => {
    const value = (v as Record<string, unknown> | null)?.[tag];
    const check = typeof value === 'string' ? variants[value] : undefined;
    if (!check) return fail(e, `${p}.${tag}`, `one of ${JSON.stringify(Object.keys(variants))}`, value);
    check(v, p, e);
};

const MESSAGE_TYPES = ['text', 'picture', 'video', 'voice'] as const;
const TIERS = ['full', 'standard', 'short', 'none'] as const;
const PHASES = ['partial', 'final'] as const;

const member = obj<RecapPayload['member']>({
    id: str, name: str, avatar_url: nullable(str), graduated: bool,
} satisfies Shape<RecapPayload['member']>);

const period = obj<RecapPeriod>({
    start: day, end: day, ended: bool, open_to: day, days_subscribed: int, days_with_messages: int, messages: int,
} satisfies Shape<RecapPeriod>);

const photo = obj<RecapPhoto>({
    message_id: int, member_path: str, media_url: str, date: day, w: nullable(int), h: nullable(int),
    face: nullable(obj<NonNullable<RecapPhoto['face']>>({ x: num, y: num, w: num, h: num })),
    is_her: nullable(bool), favorited: bool,
} satisfies Shape<RecapPhoto>);

const sentence = obj<RecapSentence>({
    text: str, date: day, message_id: int, member_path: str, favorited: bool,
} satisfies Shape<RecapSentence>);
const phrase = obj<RecapPhrase>({
    text: str, date: isNull, message_id: isNull, member_path: isNull, favorited: oneOf(false),
} satisfies Shape<RecapPhrase>);
/** A poster sentence is either one of her lines or (phrase mode) her signature phrase. */
const sentenceOrPhrase: Check = (v, p, e) =>
    ((v as { message_id?: unknown } | null)?.message_id === null ? phrase : sentence)(v, p, e);
const dated = obj<RecapDatedText>({ text: str, date: day, message_id: int, member_path: str } satisfies Shape<RecapDatedText>);

type Pin<K extends YearMapPin['kind']> = Extract<YearMapPin, { kind: K }>;
const pin = tagged('kind', {
    top_day: obj<Pin<'top_day'>>({ date: day, kind: str, quote: nullable(str), n: int, message_id: nullable(int), member_path: nullable(str) } satisfies Shape<Pin<'top_day'>>),
    latest: obj<Pin<'latest'>>({ date: day, kind: str, quote: nullable(str), time: clock, message_id: int, member_path: str } satisfies Shape<Pin<'latest'>>),
    letter: obj<Pin<'letter'>>({ date: day, kind: str, quote: isNull, chars: int, message_id: int, member_path: str } satisfies Shape<Pin<'letter'>>),
    thousandth: obj<Pin<'thousandth'>>({ date: day, kind: str, quote: nullable(str), message_id: int, member_path: str } satisfies Shape<Pin<'thousandth'>>),
    birthday: obj<Pin<'birthday'>>({ date: day, kind: str, quote: nullable(str), message_id: nullable(int), member_path: nullable(str) } satisfies Shape<Pin<'birthday'>>),
    quiet: obj<Pin<'quiet'>>({ date: day, kind: str, quote: isNull, message_id: isNull, member_path: isNull } satisfies Shape<Pin<'quiet'>>),
    first: obj<Pin<'first'>>({ date: day, kind: str, quote: isNull, message_id: int, member_path: str } satisfies Shape<Pin<'first'>>),
});

const bubble = tagged('kind', {
    form: obj<Extract<YouBubble, { kind: 'form' }>>({ text: str, date: day, kind: str, form: str, message_id: int, member_path: str }),
    ask: obj<Extract<YouBubble, { kind: 'ask' | 'note' }>>({ text: str, date: day, kind: str, form: isNull, message_id: int, member_path: str }),
    note: obj<Extract<YouBubble, { kind: 'ask' | 'note' }>>({ text: str, date: day, kind: str, form: isNull, message_id: int, member_path: str }),
});
const ASK_TOPICS = ['eat', 'day', 'doing', 'sleep', 'watch', 'like'] as const;
const CARE_TOPICS = ['umbrella', 'warm', 'water', 'sleep', 'easy', 'monday', 'side', 'health'] as const;
const youCommon = {
    forms: arrayOf(str), form_counts: arrayOf(int), nickname_count: int, you_sentences: int,
    asks: nullable(obj<NonNullable<YouData['asks']>>({
        n: int,
        topics: arrayOf(obj<NonNullable<YouData['asks']>['topics'][number]>({ key: oneOf(...ASK_TOPICS), n: int })),
    })),
    only_name: nullable(obj<NonNullable<YouData['only_name']>>({ n: int, text: nullable(str), date: nullable(day), message_id: nullable(int), member_path: nullable(str) })),
    bubbles: arrayOf(bubble),
};
type YouShift = Extract<YouData, { mode: 'shift' }>;
type YouPlain = Exclude<YouData, { mode: 'shift' }>;
const youPlain = obj<YouPlain>({ mode: str, ...youCommon } satisfies Shape<YouPlain>);
const you = tagged('mode', {
    nickname: youPlain, pronoun: youPlain, two: youPlain,
    shift: obj<YouShift>({ mode: str, shift_month: int, ...youCommon } satisfies Shape<YouShift>),
});

type LetterMode<M extends LetterData['mode']> = Extract<LetterData, { mode: M }>;
type SentenceMode<M extends SentenceData['mode']> = Extract<SentenceData, { mode: M }>;

const SLIDE_DATA: Record<RecapSlideKey, Check> = {
    cover: obj<CoverData>({
        photo: nullable(photo),
        video: nullable(obj<NonNullable<CoverData['video']>>({
            media_url: str, start: num, end: num,
            focus: obj<NonNullable<CoverData['video']>['focus']>({ x: num, y: num }), message_id: int, member_path: str,
        })),
        film: arrayOf(obj<CoverData['film'][number]>({ month: int, photo })),
    } satisfies Shape<CoverData>),
    first_words: obj<FirstWordsData>({
        text: str, date: day, time: clock, new_year: bool, count_from: int, message_id: int, member_path: str,
    } satisfies Shape<FirstWordsData>),
    her_day: obj<HerDayData>({
        hours: arrayOf(int, 24), peak_hour: int, first_median_min: nullable(int), last_median_min: nullable(int),
        ohayo_days: nullable(int), oyasumi_days: nullable(int), mata_ashita_days: nullable(int),
        phrases: arrayOf(obj<HerDayData['phrases'][number]>({ text: str, count: int, hour: int })),
    } satisfies Shape<HerDayData>),
    year_map: obj<YearMapData>({
        month_from: int, month_to: int, counts: recordOf(day, int), quartiles: arrayOf(int, 3),
        off: arrayOf(day), star_days: arrayOf(day), pins: arrayOf(pin),
    } satisfies Shape<YearMapData>),
    months: obj<MonthsData>({
        cells: arrayOf(obj<MonthsData['cells'][number]>({ month: int, photo: nullable(photo), line: nullable(sentence) })),
    } satisfies Shape<MonthsData>),
    you,
    reminders: obj<RemindersData>({
        cards: arrayOf(obj<RemindersData['cards'][number]>({ topic: oneOf(...CARE_TOPICS), n: int, text: str, date: day, message_id: int, member_path: str })),
    } satisfies Shape<RemindersData>),
    for_you: obj<ForYouData>({
        items: arrayOf(obj<ForYouData['items'][number]>({ photo, caption: str, date: day })), total: int,
    } satisfies Shape<ForYouData>),
    voice: obj<VoiceData>({
        count: int, minutes: int, night_count: nullable(int),
        longest: obj<VoiceData['longest']>({ date: day, time: clock, seconds: int }),
        pick: obj<VoiceData['pick']>({
            message_id: int, member_path: str, media_url: str, date: day, time: clock, seconds: int,
            why: oneOf('star', 'longest'),
        }),
    } satisfies Shape<VoiceData>),
    letter: tagged('mode', {
        letter: obj<LetterMode<'letter'>>({
            mode: str, text: str, date: day, chars: int, highlights: arrayOf(arrayOf(int, 2)), favorited: bool,
            photo: nullable(photo), message_id: int, member_path: str,
        } satisfies Shape<LetterMode<'letter'>>),
        notes: obj<LetterMode<'notes'>>({ mode: str, notes: arrayOf(dated) } satisfies Shape<LetterMode<'notes'>>),
    }),
    stars: obj<StarsData>({
        total: int, by_type: recordOf(oneOf(...MESSAGE_TYPES), int), photos: arrayOf(photo), texts: arrayOf(dated),
    } satisfies Shape<StarsData>),
    sentence: tagged('mode', {
        sentence: obj<SentenceMode<'sentence'>>({
            mode: str, sentence, photo, chosen_by_fan: bool,
        } satisfies Shape<SentenceMode<'sentence'>>),
        phrase: obj<SentenceMode<'phrase'>>({
            mode: str, sentence: phrase, phrase_count: int, photo, chosen_by_fan: bool,
        } satisfies Shape<SentenceMode<'phrase'>>),
    }),
};

const slide: Check = (v, p, e) => {
    const s = v as { key?: unknown; data?: unknown } | null;
    if (typeof s !== 'object' || s === null) return fail(e, p, 'slide', v);
    const extra = Object.keys(s).filter((k) => !['key', 'data'].includes(k));
    if (extra.length) e.push(`${p}: unknown slide keys ${extra.join(',')}`);
    oneOf(...SLIDE_KEYS)(s.key, `${p}.key`, e);
    const data = SLIDE_DATA[s.key as RecapSlideKey];
    if (data) data(s.data, `${p}.data(${String(s.key)})`, e);
};

type CountFact = Exclude<RecapPosterFact, { key: 'voice' }>;
type VoiceFact = Extract<RecapPosterFact, { key: 'voice' }>;
const countFact = obj<CountFact>({ key: str, n: int } satisfies Shape<CountFact>);
const fact = tagged('key', {
    nickname: countFact, oyasumi: countFact, letters: countFact, stars: countFact, photos: countFact, messages: countFact,
    voice: obj<VoiceFact>({ key: str, n: int, m: int } satisfies Shape<VoiceFact>),
} satisfies Record<RecapPosterFactKey, Check>);

const poster = obj<RecapPoster>({
    sentences: arrayOf(sentenceOrPhrase), photos: arrayOf(photo), weekly: arrayOf(int, 53),
    chosen: obj<RecapPosterChosen>({ sentence: bool, photo: bool } satisfies Shape<RecapPosterChosen>),
    facts: arrayOf(fact), phrase: nullable(str), styles: arrayOf(oneOf(...RECAP_POSTER_STYLES)),
    counts: obj<RecapPoster['counts']>({ messages: int, photos: int }),
} satisfies Shape<RecapPoster>);

const payload = obj<RecapPayload>({
    year: int, phase: oneOf(...PHASES), tier: oneOf(...TIERS), version: oneOf(8), member,
    period: nullable(period), faces: oneOf('ready', 'partial', 'unavailable'),
    slides: arrayOf(slide), poster: nullable(poster),
} satisfies Shape<RecapPayload>);

const TITLE_KEYS = ['morning', 'nickname', 'longest', 'voice', 'night', 'photos', 'first'].map((k) => `recap.titles.${k}`);
const overview = obj<RecapOverview>({
    year: int, phase: oneOf(...PHASES),
    members: arrayOf(obj<RecapOverviewMember>({
        member_path: str, member_id: str, name: str, tier: oneOf(...TIERS), oshi: bool,
        title_key: nullable(oneOf(...TITLE_KEYS)),
    } satisfies Shape<RecapOverviewMember>)),
    opening: obj<RecapOverview['opening']>({
        star_order: arrayOf(str),
        first_message: nullable(obj<NonNullable<RecapOverview['opening']['first_message']>>({ member_id: str, ts: utc })),
        oyasumi_total: nullable(int),
    }),
} satisfies Shape<RecapOverview>);

const years = obj<RecapYears>({ years: arrayOf(int) } satisfies Shape<RecapYears>);

const PERSONAL_KINDS = [
    'first_of_year', 'began', 'anniv', 'letter_first', 'letter_n', 'letter_longest', 'letter_month',
    'voice_hour', 'count', 'birthday', 'moment',
] as const satisfies readonly PersonalKind[];
const personalMember = obj<PersonalMember>({ member_id: str, name: str } satisfies Shape<PersonalMember>);
type FixedNote = { key: Exclude<PersonalNote['key'], 'counted_from'> };
const fixedNote = obj<FixedNote>({ key: str } satisfies Shape<FixedNote>);
const personalNote = tagged('key', {
    counted_from: obj<Required<PersonalNote>>({ key: str, date: day } satisfies Shape<Required<PersonalNote>>),
    letter_longest: fixedNote, letter_month: fixedNote, birthday: fixedNote,
} satisfies Record<PersonalNote['key'], Check>);
const personalEntry = obj<PersonalEntry>({
    date: day, month_only: bool, kind: oneOf(...PERSONAL_KINDS), key: str, n: nullable(int),
    members: arrayOf(personalMember), note: nullable(personalNote),
} satisfies Shape<PersonalEntry>);
const personal = obj<RecapPersonal>({
    year: int, phase: oneOf(...PHASES), offered: bool, people: int, single: nullable(personalMember),
    entries: arrayOf(personalEntry),
    footer: obj<RecapPersonal['footer']>({ people: int, letters: int, oyasumi: int }),
} satisfies Shape<RecapPersonal>);

const validate = (check: Check, value: unknown, path: string): string[] => {
    const errors: string[] = [];
    check(value, path, errors);
    return errors;
};

const recaps = Object.entries(fixture.member_recaps as Record<string, unknown>);
const typed = recaps.map(([name, p]) => [name, p as RecapPayload] as const);
const slidesOf = <K extends RecapSlideKey>(key: K) =>
    typed.flatMap(([, r]) => r.slides.filter((s): s is Extract<RecapPayload['slides'][number], { key: K }> => s.key === key));

describe('backend recap payloads (v8) match the frontend types', () => {
    it.each(recaps)('member recap %s', (name, value) => {
        expect(validate(payload, value, name)).toEqual([]);
    });

    // The gallery's named variants (dev only) must stay payloads the backend could serve.
    it.each(GALLERY_VARIANT_NAMES)('gallery variant %s', (name) => {
        expect(validate(payload, GALLERY_VARIANTS[name](), name)).toEqual([]);
    });

    it('members overview', () => {
        expect(validate(overview, fixture.overview, 'overview')).toEqual([]);
    });

    it('years shelf', () => {
        expect(validate(years, fixture.years, 'years')).toEqual([]);
    });

    it('every slide key appears, and each case lists its slides in slide order', () => {
        const seen = new Set(typed.flatMap(([, r]) => r.slides.map((s) => s.key)));
        expect([...seen].sort()).toEqual([...SLIDE_KEYS].sort());
        for (const [name, r] of typed) {
            const order = r.slides.map((s) => SLIDE_KEYS.indexOf(s.key));
            expect(order, name).toEqual([...order].sort((a, b) => a - b));
        }
    });

    it('holds the variants the slides depend on', () => {
        expect(new Set(slidesOf('you').map((s) => s.data.mode))).toEqual(new Set(['nickname', 'pronoun', 'two', 'shift']));
        expect(new Set(slidesOf('year_map').flatMap((s) => s.data.pins.map((p) => p.kind)))).toEqual(
            new Set(['top_day', 'latest', 'letter', 'thousandth', 'birthday', 'quiet', 'first']),
        );
        expect(new Set(slidesOf('letter').map((s) => s.data.mode))).toEqual(new Set(['letter', 'notes']));
        expect(new Set(slidesOf('sentence').map((s) => s.data.mode))).toEqual(new Set(['sentence', 'phrase']));
        expect(slidesOf('you').some((s) => s.data.only_name !== null && s.data.only_name.text === null)).toBe(true);
        expect(slidesOf('cover').some((s) => s.data.photo === null)).toBe(true);
        expect(typed.some(([, r]) => r.phase === 'final' && r.period !== null && !r.period.ended && r.slides.length > 0)).toBe(true);
        const tiers = typed.map(([, r]) => r.tier);
        expect(tiers).toContain('short');
        expect(tiers).toContain('none');
    });

    it('a member has slides exactly when she has a recap (full / standard), and no poster without slides', () => {
        // Both directions: every full / standard case has slides, every short / none case has none.
        expect(typed.some(([, r]) => hasRecap(r)) && typed.some(([, r]) => !hasRecap(r))).toBe(true);
        for (const [name, r] of typed) {
            expect(r.slides.length > 0, name).toBe(hasRecap(r));
            if (r.slides.length === 0) expect(r.poster, name).toBeNull();
        }
    });

    it('marks the chosen parts on the poster and the slide together (full_chosen)', () => {
        const r = recapCase('full_chosen');
        expect(r.poster?.chosen).toEqual({ sentence: true, photo: true });
        expect(slideOf(r, 'sentence').chosen_by_fan).toBe(true);
        for (const name of RECAP_CASES) {
            const c = recapCase(name);
            if (c.poster && c.poster.styles.includes('sentence')) {
                expect(slideOf(c, 'sentence').chosen_by_fan, name).toBe(c.poster.chosen.sentence || c.poster.chosen.photo);
            }
        }
    });

    it('serves the styles in picker order, never empty, each by its rule', () => {
        const seen = new Set<string>();
        for (const [name, r] of typed) {
            if (!r.poster) continue;
            const { styles, facts, photos, phrase } = r.poster;
            styles.forEach((s) => seen.add(s));
            expect(styles.length, name).toBeGreaterThan(0);
            expect(styles, name).toEqual(RECAP_POSTER_STYLES.filter((s) => styles.includes(s)));
            expect(styles.includes('sentence'), name).toBe(r.slides.some((s) => s.key === 'sentence'));
            expect(styles.includes('year_map'), name).toBe(r.slides.some((s) => s.key === 'year_map'));
            if (styles.includes('title_page')) expect(photos.length > 0 && facts.length >= 2, name).toBe(true);
            const film = r.slides.find((s) => s.key === 'cover');
            if (styles.includes('twelve_months') && film?.key === 'cover') expect(film.data.film.length, name).toBeGreaterThanOrEqual(6);
            expect(facts.length, name).toBeLessThanOrEqual(3);
            expect(facts[facts.length - 1]?.key === 'messages' || facts.length === 3, name).toBe(true);
            if (phrase !== null) expect(phrase.length, name).toBeGreaterThan(0);
        }
        expect([...seen].sort()).toEqual([...RECAP_POSTER_STYLES].sort());
        expect(typed.some(([, r]) => r.poster?.styles.join() === 'year_map')).toBe(true);
    });
});

describe('backend personal poster payloads match the frontend types', () => {
    const posters = Object.entries(personalFixture as Record<string, unknown>);
    const typedPosters = posters.map(([name, p]) => [name, p as RecapPersonal] as const);

    it.each(posters)('personal poster %s', (name, value) => {
        expect(validate(personal, value, name)).toEqual([]);
    });

    it('holds the variants the poster depends on', () => {
        const byName = Object.fromEntries(typedPosters);
        expect(Object.keys(byName).sort()).toEqual(['not_offered', 'single', 'two_final', 'two_merged', 'two_partial']);
        expect(byName.two_partial.phase).toBe('partial');
        expect(byName.single.single).not.toBeNull();
        expect(byName.two_final.single).toBeNull();
        expect(byName.not_offered).toMatchObject({ offered: false, entries: [] });
        const entries = typedPosters.flatMap(([, p]) => p.entries);
        expect(entries.some((e) => e.note?.key === 'counted_from' && e.members.length >= 2)).toBe(true);
        expect(entries.some((e) => e.month_only && e.members.length === 0)).toBe(true);
    });

    it('an offered poster has four or more entries in date order; members by ascending id', () => {
        for (const [name, p] of typedPosters) {
            if (!p.offered) continue;
            expect(p.entries.length, name).toBeGreaterThanOrEqual(4);
            const dates = p.entries.map((e) => e.date);
            expect(dates, name).toEqual([...dates].sort());
            for (const e of p.entries) {
                const ids = e.members.map((m) => Number(m.member_id));
                expect(ids, name).toEqual([...ids].sort((a, b) => a - b));
            }
        }
    });
});

describe('the slide registry', () => {
    it('registers every slide key, and only those', () => {
        expect(Object.keys(SLIDE_REGISTRY).sort()).toEqual([...SLIDE_KEYS].sort());
        for (const key of SLIDE_KEYS) expect(SLIDE_REGISTRY[key]?.component, key).toBeTruthy();
    });

    it('has one gate, the cover, played first', () => {
        expect(SLIDE_KEYS.filter((key) => SLIDE_REGISTRY[key]?.gate)).toEqual(['cover']);
        expect(SLIDE_KEYS[0]).toBe('cover');
    });
});

describe('every fixture case renders every one of its slides', () => {
    beforeAll(async () => { await i18n.changeLanguage('zh-TW'); });
    afterEach(() => { cleanup(); vi.restoreAllMocks(); });

    const shown = typed.flatMap(([name, r]) => r.slides.map((s) => [name, s.key] as const));

    it('the fixture has slides to render', () => {
        expect(shown.length).toBeGreaterThan(SLIDE_KEYS.length);
    });

    // Through RecapStage at scale 1 (jsdom has no ResizeObserver), with the props the player hands each kind of slide.
    it.each(shown)('%s: %s, without a console error or warning', (name, key) => {
        const errors = vi.spyOn(console, 'error');
        const warnings = vi.spyOn(console, 'warn');
        const recap = typed.find(([n]) => n === name)![1];
        const slide = recap.slides.find((s) => s.key === key)!;
        const entry = entryOf(slide, SLIDE_REGISTRY)!;
        const callbacks = entry.gate
            ? { onStart: () => {}, showMs: showDurationMs(recap.slides, SLIDE_REGISTRY) }
            : { onHoldForMedia: () => {}, onMediaEnd: () => {} };
        const { container } = render(createElement(RecapStage, {
            slideKey: key, paused: false, reducedMotion: false,
            children: createElement(entry.component, {
                data: slide.data, recap, nickname: 'ゆき', serviceId: 'hinatazaka46',
                reducedMotion: false, paused: false, still: false, ...callbacks,
            }),
        }));
        expect(container.querySelector(`[data-slide-key="${key}"]`)).not.toBeNull();
        expect(errors).not.toHaveBeenCalled();
        expect(warnings).not.toHaveBeenCalled();
    });
});
