/**
 * Year recap API client and payload types (payload version 8, spec §9).
 *
 * The types follow what `backend/services/memories/recap.py` and the `recap_slides*` modules
 * really return; `contract.test.ts` checks them against real backend output. Mode- and
 * kind-specific fields are modelled as unions, so a renderer narrows on `mode` / `kind` before
 * it reads them. Every date is a JST calendar date `YYYY-MM-DD`; every time is JST `HH:MM`.
 * Her text keeps the nickname placeholder (`%%%`, or `％％％` as she typed it).
 */
import { pollJson, type PollResult } from '../../../utils/pollJson';

/** A recap build reads every fact of the person on a cache miss; give it time. */
export const RECAP_TIMEOUT_MS = 30000;

export type RecapPhase = 'partial' | 'final';
export type RecapTier = 'full' | 'standard' | 'short' | 'none';
export type RecapMessageType = 'text' | 'picture' | 'video' | 'voice';
export const RECAP_FACES = ['ready', 'partial', 'unavailable'] as const;
/**
 * How far the face data has come (spec §6.5): `ready` when the face worker has finished every
 * candidate photo (one it could not analyse counts as finished, without faces), `partial` when the
 * wait ended with photos still pending (such a payload is never cached, so the next open builds
 * again), `unavailable` when faces are off or a face step failed for this build. The UI does not
 * branch on it; the entry logs it as `recap_load` `kind`.
 */
export type RecapFaces = (typeof RECAP_FACES)[number];

export interface RecapMemberBlock {
    id: string;
    name: string;
    avatar_url: string | null;
    graduated: boolean;
}

/**
 * The fan's subscribed span inside the year. `ended`: the backend's shared decision
 * (`reach.period_ended`; see `coverTailCopy`) that the span stopped at `end`.
 */
export interface RecapPeriod {
    start: string;
    end: string;
    ended: boolean;
    /**
     * The year's last day so far, `min(today JST, Dec 31)`: a day after it is yet to come. While the
     * period runs, a day after `end` up to it is not subscribed when `year_map.off` holds it, else
     * no message.
     */
    open_to: string;
    days_subscribed: number;
    days_with_messages: number;
    /** The counted messages of the period (the population of `first_words.count_from`). */
    messages: number;
}

/** A face box, in fractions of the picture. */
export interface RecapFaceBox {
    x: number;
    y: number;
    w: number;
    h: number;
}

/** One of her pictures. `w` / `h` are null when the file could not be read. */
export interface RecapPhoto {
    message_id: number;
    /** The room's display-name path (ids are per room). */
    member_path: string;
    media_url: string;
    date: string;
    w: number | null;
    h: number | null;
    /** Her box (else the largest face) in fractions of the picture; null without a face or a size. */
    face: RecapFaceBox | null;
    /** Null without a face or a known identity. */
    is_her: boolean | null;
    favorited: boolean;
}

/** One of her lines, from one message. */
export interface RecapSentence {
    text: string;
    date: string;
    message_id: number;
    member_path: string;
    favorited: boolean;
}

/** Her signature phrase (phrase mode): a `Sentence` that belongs to no single message. */
export interface RecapPhrase {
    text: string;
    date: null;
    message_id: null;
    member_path: null;
    favorited: false;
}

/**
 * Where a shown piece sits in her chat (the backend's `ref_json`): the message's id in the room
 * at `member_path` (the chat path). What "View in chat" opens.
 */
export interface RecapRef {
    message_id: number;
    member_path: string;
}

/** A piece that may belong to no single message: both fields are then null. */
export interface RecapRefMaybe {
    message_id: number | null;
    member_path: string | null;
}
/** A piece that never belongs to a message. */
export interface RecapNoRef {
    message_id: null;
    member_path: null;
}

/** A dated piece of her text, with its message. */
export interface RecapDatedText extends RecapRef {
    text: string;
    date: string;
}

/** The cover's ★ clip (spec §6.4): loop [start, end) seconds; focus = her mean face centre, fractions of the frame. */
export interface RecapCoverVideo extends RecapRef { media_url: string; start: number; end: number; focus: { x: number; y: number } }

export interface CoverData {
    /** Null when the period has no photo. */
    photo: RecapPhoto | null;
    /** The ★ clip `CoverVideo` plays over the photo; null without one (or when her identity is unknown). */
    video: RecapCoverVideo | null;
    film: { month: number; photo: RecapPhoto }[];
}

export interface FirstWordsData extends RecapRef {
    text: string;
    date: string;
    time: string;
    new_year: boolean;
    /** Counted messages from this one on, inclusive. */
    count_from: number;
}

/**
 * The medians are minutes from 0:00 of the day a message belongs to (before 5:00 belongs to the
 * previous day, so 300–1739), null without messages. The `*_days` counts are null below their
 * threshold: the slide shows a line exactly when its number is not null.
 */
export interface HerDayData {
    /** Messages per JST hour, 24 entries. */
    hours: number[];
    peak_hour: number;
    first_median_min: number | null;
    last_median_min: number | null;
    ohayo_days: number | null;
    oyasumi_days: number | null;
    mata_ashita_days: number | null;
    phrases: { text: string; count: number; hour: number }[];
}

/**
 * `message_id` / `member_path`: the message the pin stands for (the day's best line, her letter,
 * the late message, the thousandth message, her first message); null for a quiet day and for a
 * day without a best line.
 */
interface PinBase {
    date: string;
}

/**
 * A pin on the year map. `quote` is her line of that day, or null when the day has none or the
 * line is already taken by a slide the backend builds before the map (first words, for you, the
 * closing sentence, you, reminders, months, the letter: build order, not the order they play).
 */
export type YearMapPin =
    | (PinBase & RecapRefMaybe & { kind: 'top_day'; quote: string | null; n: number })
    | (PinBase & RecapRef & { kind: 'latest'; quote: string | null; time: string })
    | (PinBase & RecapRef & { kind: 'letter'; quote: null; chars: number })
    | (PinBase & RecapRef & { kind: 'thousandth'; quote: string | null })
    | (PinBase & RecapRefMaybe & { kind: 'birthday'; quote: string | null })
    | (PinBase & RecapNoRef & { kind: 'quiet'; quote: null })
    | (PinBase & RecapRef & { kind: 'first'; quote: null });

export interface YearMapData {
    month_from: number;
    month_to: number;
    /** Her messages per JST date (days without any are absent). */
    counts: Record<string, number>;
    /** The three count quartile bounds of the heat scale. */
    quartiles: number[];
    /** The not-subscribed days: the period's, and its tail's after `period.end` up to `open_to` (recorded or proven by a later start). */
    off: string[];
    star_days: string[];
    pins: YearMapPin[];
}

export interface MonthsData {
    cells: { month: number; photo: RecapPhoto | null; line: RecapSentence | null }[];
}

export type RecapAskTopic = 'eat' | 'day' | 'doing' | 'sleep' | 'watch' | 'like';

/** A `form` bubble carries the form it illustrates; `ask` and `note` bubbles carry none. */
export type YouBubble =
    | (RecapRef & { text: string; date: string; kind: 'form'; form: string })
    | (RecapRef & { text: string; date: string; kind: 'ask' | 'note'; form: null });

interface YouBase {
    /** Her forms of address shown; `%%%` stands for the nickname. */
    forms: string[];
    /** Aligned with `forms`; never 0. */
    form_counts: number[];
    nickname_count: number;
    you_sentences: number;
    asks: { n: number; topics: { key: RecapAskTopic; n: number }[] } | null;
    /** `text` / `date` are null when every name-only message already shows elsewhere. */
    only_name: ({ n: number; text: string | null; date: string | null } & RecapRefMaybe) | null;
    bubbles: YouBubble[];
}

/** `shift`: her form of address changed in `shift_month`. */
export type YouData =
    | (YouBase & { mode: 'nickname' | 'pronoun' | 'two' })
    | (YouBase & { mode: 'shift'; shift_month: number });

export type RecapCareTopic = 'umbrella' | 'warm' | 'water' | 'sleep' | 'easy' | 'monday' | 'side' | 'health';

export interface RemindersData {
    cards: (RecapRef & { topic: RecapCareTopic; n: number; text: string; date: string })[];
}

export interface ForYouData {
    items: { photo: RecapPhoto; caption: string; date: string }[];
    total: number;
}

export interface VoiceData {
    count: number;
    minutes: number;
    /** Null below 3. */
    night_count: number | null;
    longest: { date: string; time: string; seconds: number };
    pick: {
        message_id: number;
        member_path: string;
        media_url: string;
        date: string;
        time: string;
        seconds: number;
        why: 'star' | 'longest';
    };
}

/**
 * `letter`: her best-scored long message of the year (`recap_text._consider_letter`: a text of
 * at least 150 characters, scored by its warmest sentences; not the longest). `text` may be
 * shortened with （中略）; `highlights` are
 * `[start, end)` UTF-16 offsets into `text` as served (before the nickname is substituted);
 * `chars` counts the whole letter as she typed it. `notes`: short notes instead.
 */
export type LetterData =
    | RecapRef & {
        mode: 'letter';
        text: string;
        date: string;
        chars: number;
        highlights: [number, number][];
        favorited: boolean;
        photo: RecapPhoto | null;
    }
    | { mode: 'notes'; notes: RecapDatedText[] };

export interface StarsData {
    total: number;
    /** ★ per message type; types without a ★ are absent. */
    by_type: Partial<Record<RecapMessageType, number>>;
    photos: RecapPhoto[];
    texts: RecapDatedText[];
}

/** `phrase`: her signature phrase stands in for a sentence, with how often she wrote it. */
export type SentenceData =
    | { mode: 'sentence'; sentence: RecapSentence; photo: RecapPhoto; chosen_by_fan: boolean }
    | { mode: 'phrase'; sentence: RecapPhrase; phrase_count: number; photo: RecapPhoto; chosen_by_fan: boolean };

interface SlideDataByKey {
    cover: CoverData;
    first_words: FirstWordsData;
    her_day: HerDayData;
    year_map: YearMapData;
    months: MonthsData;
    you: YouData;
    reminders: RemindersData;
    for_you: ForYouData;
    voice: VoiceData;
    letter: LetterData;
    stars: StarsData;
    sentence: SentenceData;
}

export type RecapSlideKey = keyof SlideDataByKey;
export type SlideDataOf<K extends RecapSlideKey> = SlideDataByKey[K];
export type RecapSlide = { [K in RecapSlideKey]: { key: K; data: SlideDataOf<K> } }[RecapSlideKey];

/** The fan's choice on the poster page: which parts of the sentence slide are hers. */
export interface RecapPosterChosen {
    sentence: boolean;
    photo: boolean;
}

/** The member poster's styles, in the picker's order (posters spec §3.5); the backend serves those it can draw. */
export const RECAP_POSTER_STYLES = ['sentence', 'title_page', 'year_map', 'twelve_months'] as const;
export type RecapPosterStyle = (typeof RECAP_POSTER_STYLES)[number];

/** A Title page fact (posters spec §3.2): a count, and for `voice` the minutes too. */
export type RecapPosterFactKey = 'nickname' | 'voice' | 'oyasumi' | 'letters' | 'stars' | 'photos' | 'messages';
export type RecapPosterFact =
    | { key: Exclude<RecapPosterFactKey, 'voice'>; n: number }
    | { key: 'voice'; n: number; m: number };

/** The year poster's material and the fan's choice (`PosterPage`). */
export interface RecapPoster {
    /** Up to 8, the app's pick first; a phrase-mode sentence has no message. Empty without the `sentence` style. */
    sentences: (RecapSentence | RecapPhrase)[];
    /** Up to 12, the hero first; empty when the period has no photo the poster can use. */
    photos: RecapPhoto[];
    /** Her messages per week, 53 entries. */
    weekly: number[];
    /** Which parts of the `sentence` slide come from the fan's choice (`chosen_by_fan` is their or). */
    chosen: RecapPosterChosen;
    /** The Title page's facts, at most three, in the order they are drawn. */
    facts: RecapPosterFact[];
    /** Her most-said phrase when it is at most 26 display columns (the Title page's fallback line). */
    phrase: string | null;
    /** The styles that can be drawn, in picker order; never empty (no style → no poster). */
    styles: RecapPosterStyle[];
    /** The period's messages and her photos (the Year map's footnote). */
    counts: { messages: number; photos: number };
}

/**
 * One page of the poster picker: `GET …/recap/{year}/photos?member=&offset=` (48 a page,
 * `RecapPhoto`) or `GET …/recap/{year}/sentences?member=&q=&offset=` (50 a page, `RecapSentence`;
 * `total` counts the lines left by the filter `q`). `next_offset` is null on the last page.
 */
export interface RecapPickerPage<T> {
    items: T[];
    total: number;
    next_offset: number | null;
}

/**
 * `GET /api/memories/{service}/recap/{year}?member=...`. A member has a recap exactly when
 * `slides` is not empty (otherwise the quiet card); `poster` is null whenever `slides` is empty.
 */
export interface RecapPayload {
    year: number;
    phase: RecapPhase;
    tier: RecapTier;
    version: 8;
    member: RecapMemberBlock;
    period: RecapPeriod | null;
    faces: RecapFaces;
    slides: RecapSlide[];
    poster: RecapPoster | null;
}

export type RecapTitleKey =
    | 'recap.titles.morning' | 'recap.titles.nickname' | 'recap.titles.longest' | 'recap.titles.voice'
    | 'recap.titles.night' | 'recap.titles.photos' | 'recap.titles.first';

export interface RecapOverviewMember {
    member_path: string;
    member_id: string;
    name: string;
    tier: RecapTier;
    oshi: boolean;
    title_key: RecapTitleKey | null;
}

/**
 * Whether the member has a recap to open this year: tier `full` or `standard`. A `short` or
 * `none` member never has slides (spec §4 Tiers, §9 Semantics) and gets the quiet card. Every
 * list of openable members (the entry, the opening, their breadcrumbs) goes through this.
 */
export function hasRecap(member: Pick<RecapOverviewMember, 'tier'>): boolean {
    return member.tier === 'full' || member.tier === 'standard';
}

/** `GET /api/memories/{service}/recap/{year}/members`. */
export interface RecapOverview {
    year: number;
    phase: RecapPhase;
    members: RecapOverviewMember[];
    opening: {
        star_order: string[];
        first_message: { member_id: string; ts: string } | null;
        oyasumi_total: number | null;
    };
}

const base = (service: string, year: number) =>
    `/api/memories/${encodeURIComponent(service)}/recap/${year}`;

/** The members overview of one service and year (latest call wins). */
export function fetchRecapMembers(service: string, year: number, signal?: AbortSignal): Promise<PollResult<RecapOverview>> {
    return pollJson<RecapOverview>('recap_members', `${base(service, year)}/members`, {
        timeoutMs: RECAP_TIMEOUT_MS, signal, replace: true,
    });
}

/** One member's recap (latest call wins). */
export function fetchMemberRecap(
    service: string, year: number, memberPath: string, signal?: AbortSignal,
): Promise<PollResult<RecapPayload>> {
    const url = `${base(service, year)}?member=${encodeURIComponent(memberPath)}`;
    return pollJson<RecapPayload>('recap_member', url, { timeoutMs: RECAP_TIMEOUT_MS, signal, replace: true });
}

/** `GET /api/memories/{service}/recap/years`: the years with a recap (the shelf), ascending. */
export interface RecapYears {
    years: number[];
}

/** The shelf of yearbooks of one service (latest call wins). */
export function fetchRecapYears(service: string, signal?: AbortSignal): Promise<PollResult<RecapYears>> {
    return pollJson<RecapYears>('recap_years', `/api/memories/${encodeURIComponent(service)}/recap/years`, {
        timeoutMs: RECAP_TIMEOUT_MS, signal, replace: true,
    });
}
