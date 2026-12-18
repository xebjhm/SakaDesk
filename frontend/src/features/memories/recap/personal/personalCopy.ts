/**
 * The personal poster's words (spec §4.1-§4.2): the title, every line, note and date, the
 * footnote and the signature, in the UI language. Names never pass through the translation:
 * each line is translated with sentinel characters where the names go and split into parts, so
 * every name is drawn `lang="ja"` in the translator's word order. Pure.
 *
 * `personalTitle` is the one title function (the entry card, the opening's last slide, the
 * poster; the home page later): "…a year on the same slope" for the three 坂 groups, "…a year
 * walked together" for any other group (controller amendment, 2026-12-18).
 */
import { getServiceDisplayName } from '../../../../data/services';
import { walksTheSlope } from '../slopeGroups';
import type { PersonalEntry, PersonalMember, RecapPersonal } from './api';

/** `i18n.t` or the hook's `t`, as this module calls it. */
export type Tr = (key: string, options?: Record<string, unknown>) => string;

export interface Part {
    text: string;
    /** A member's name: drawn `lang="ja"`, never translated. */
    name?: true;
}

export interface EntryCopy {
    date: string;
    line: Part[];
    note: Part[] | null;
}

export interface PersonalCopy {
    eyebrow: string;
    /** The title's rows (two), each as parts. */
    title: Part[][];
    entries: EntryCopy[];
    /** Entries left out because no line is known for their key (logged by the page). */
    dropped: number;
    foot: string | null;
}

const SENT = ['\u0001', '\u0002'] as const;
/** Where the people count goes ("3 個人"): set after translation, see {@link spliceMany}. */
const MANY = '\u0003';
/** A CJK character or full-width form (the text the count runs straight into, with no space). */
const CJK_AFTER = /^[\u3000-\u9fff\uff00-\uffef]/;

/**
 * The count phrase in place of {@link MANY}. A line's space beside `{{who}}` keeps a Japanese name
 * apart from the Chinese words around it ("空野 ひかり 的"); after the count ("3 個人的") it would
 * be a stray gap, so a space between the count and a CJK character is dropped. The English word
 * space ("3 people called") stays.
 */
function spliceMany(text: string, count: string): string {
    return text.replace(new RegExp(`${MANY}(\\s*)`, 'g'), (_m, space: string, at: number, all: string) =>
        count + (space && CJK_AFTER.test(all.slice(at + 1 + space.length)) ? '' : space));
}

const LINE: Record<string, string> = {
    'first_of_year.newyear': 'firstNewyear',
    'first_of_year.plain': 'firstPlain',
    began: 'began',
    'anniv.years': 'annivYears',
    'anniv.days': 'annivDays',
    letter_first: 'letterFirst',
    letter_n: 'letterN',
    letter_longest: 'letterLongest',
    letter_month: 'letterMonth',
    voice_hour: 'voiceHour',
    'count.messages': 'countMessages',
    'count.nicknames': 'countNicknames',
    'count.pictures': 'countPictures',
    birthday: 'birthday',
    'moment.oyasumi': 'oyasumi',
    'moment.daisuki': 'daisuki',
};

/** `text` split on the name sentinels; a sentinel with no name stays out. */
export function fill(text: string, names: readonly string[]): Part[] {
    const out: Part[] = [];
    let buf = '';
    for (const ch of text) {
        const i = (SENT as readonly string[]).indexOf(ch);
        if (i < 0) {
            buf += ch;
            continue;
        }
        if (buf) out.push({ text: buf });
        buf = '';
        if (i < names.length) out.push({ text: names[i], name: true });
    }
    if (buf) out.push({ text: buf });
    return out;
}

/** The parts as one string (measuring, tests, an accessible name). */
export function plain(parts: Part[]): string {
    return parts.map((p) => p.text).join('');
}

/** The poster's title, two rows: by her name when the year has one person, else by the count. */
export function personalTitle(t: Tr, serviceId: string, people: number, single: PersonalMember | null): Part[][] {
    const slope = walksTheSlope(serviceId);
    const text = single
        ? t(slope ? 'recap.personal.title1' : 'recap.personal.titleTogether1', { who: SENT[0] })
        : t(slope ? 'recap.personal.titleMany' : 'recap.personal.titleTogetherMany', { n: people });
    const names = single ? [single.name] : [];
    return text.split('\n').map((row) => fill(row, names));
}

/**
 * "Who" of an entry: the sentinel(s) and the names they stand for, or (three or more) the
 * {@link MANY} mark and the count phrase it stands for.
 */
function who(entry: PersonalEntry, t: Tr): { text: string; names: string[]; many: string | null } {
    const names = entry.members.map((m) => m.name);
    if (names.length === 0) return { text: '', names, many: null };
    if (names.length === 1) return { text: SENT[0], names, many: null };
    if (names.length === 2) return { text: t('recap.personal.who2', { a: SENT[0], b: SENT[1] }), names, many: null };
    return { text: MANY, names: [], many: t('recap.personal.whoMany', { n: names.length }) };
}

function day(iso: string) {
    const [y, m, d] = iso.split('-').map(Number);
    return { y, m, d, date: new Date(Date.UTC(y, m - 1, d)) };
}

function dateLabel(entry: PersonalEntry, t: Tr): string {
    const { m, d, date } = day(entry.date);
    if (entry.month_only) {
        return t('recap.personal.monthOnly', { month: m, date, formatParams: { date: { month: 'short', timeZone: 'UTC' } } });
    }
    return t('recap.personal.dateDay', { month: m, day: d, date, formatParams: { date: { month: 'short', day: 'numeric', timeZone: 'UTC' } } });
}

function countedDate(iso: string, t: Tr): string {
    const { y, m, d, date } = day(iso);
    return t('recap.personal.countedDate', { year: y, month: m, day: d, date, formatParams: { date: { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' } } });
}

function entryCopy(entry: PersonalEntry, t: Tr): EntryCopy | null {
    const line = LINE[entry.key];
    if (!line) return null;
    const w = who(entry, t);
    const tw = (key: string, options: Record<string, unknown>) => {
        const text = t(key, options);
        return w.many === null ? text : spliceMany(text, w.many);
    };
    const params = entry.key === 'anniv.years' ? { who: w.text, count: entry.n ?? 0 } : { who: w.text, n: entry.n ?? 0 };
    let note: Part[] | null = null;
    switch (entry.note?.key) {
        case 'counted_from':
            note = entry.note.date ? fill(t('recap.personal.note.countedFrom', { date: countedDate(entry.note.date, t) }), []) : null;
            break;
        case 'letter_longest':
            note = fill(tw('recap.personal.note.letterLongest', { n: entry.n ?? 0, who: w.text }), w.names);
            break;
        case 'letter_month':
            note = fill(t('recap.personal.note.letterMonth'), []);
            break;
        case 'birthday':
            note = fill(t('recap.personal.note.birthday'), []);
            break;
        default:
            note = null;
    }
    return { date: dateLabel(entry, t), line: fill(tw(`recap.personal.line.${line}`, params), w.names), note };
}

/** Every word of the poster but the signature (which follows the nickname switch). */
export function personalCopy(data: RecapPersonal, t: Tr, serviceId: string): PersonalCopy {
    const built = data.entries.map((e) => entryCopy(e, t));
    const entries = built.filter((e): e is EntryCopy => e !== null);
    const { people, letters, oyasumi } = data.footer;
    const parts = [
        people >= 2 ? t('recap.personal.footPeople', { n: people }) : null,
        letters > 0 ? t('recap.personal.footLetters', { count: letters }) : null,
        oyasumi > 0 ? t('recap.personal.footOyasumi', { count: oyasumi }) : null,
    ].filter((p): p is string => p !== null);
    return {
        eyebrow: t('recap.personal.eyebrow', { group: getServiceDisplayName(serviceId) }),
        title: personalTitle(t, serviceId, data.people, data.single),
        entries,
        dropped: built.length - entries.length,
        foot: parts.length ? t('recap.personal.foot', { parts: parts.join(t('recap.personal.footSep')) }) : null,
    };
}

/** "{year} ・ {group} ・ {nickname}", or without the nickname when it is hidden or absent. */
export function signature(t: Tr, year: number, serviceId: string, nickname: string | null): string {
    const group = getServiceDisplayName(serviceId);
    return nickname ? t('recap.personal.signature', { year, group, nickname }) : t('recap.personal.signatureBare', { year, group });
}
