/**
 * The member poster styles' pure rules (posters spec §3): the styles offered and the controls each
 * shows, the style remembered per member and year for the session, the Title page's line of hers
 * and its facts' copy and size, the Year map's pins and footnote, the Twelve months tiles, and
 * where each reads its data in the payload. No DOM; every rule is a function of the payload (the
 * session memory aside).
 */
import type { RecapPayload, RecapPhoto, RecapPoster, RecapPosterFact, RecapPosterStyle, YearMapData, YearMapPin } from '../api';
import type { CopyLine } from '../recapCopy';
import { yearMapPinCards } from '../recapCopy';
import { dlen } from '../slides/kit/text';
import { TITLE } from './styles/styleGeometry';

/** The longest line of hers the Title page draws, in display columns (the placeholder as drawn). */
export const TITLE_LINE_COLS = 26;

/**
 * The Title page's line (§3.2): the current sentence when it is at most {@link TITLE_LINE_COLS}
 * columns as drawn (`nickname` is the name drawn for the placeholder, '' when hidden), else her
 * most-said phrase when that fits too, else null.
 */
export function titleLine(current: string | null, phrase: string | null, nickname: string): string | null {
    for (const text of [current, phrase]) {
        if (text && dlen(text, nickname) <= TITLE_LINE_COLS) return text;
    }
    return null;
}

/** One fact as a copy line: `count`, and `minutes` for the calls. */
export function factCopy(fact: RecapPosterFact): CopyLine {
    return fact.key === 'voice'
        ? { key: 'recap.poster.fact.voice', params: { count: fact.n, minutes: fact.m } }
        : { key: `recap.poster.fact.${fact.key}`, params: { count: fact.n } };
}

/** The facts' size: 12 px, or 11 when a line (translated) is wider than the column at 12 by the estimate. */
export function factSize(lines: readonly string[]): 12 | 11 {
    return lines.every((line) => dlen(line, '') * 12 <= TITLE.FACTS_W) ? 12 : 11;
}

/** The Year map's pins, at most this many. */
export const MAP_PINS = 3;
/** The year map slide's pin order (spec §7.3 of Recap 2.0): the first kinds win a place. */
const PIN_ORDER: readonly YearMapPin['kind'][] = ['top_day', 'birthday', 'letter', 'latest', 'quiet', 'thousandth', 'first'];

export interface MapPin {
    date: string;
    /**
     * The app's phrases for the day, never her line. A letter pin keeps its count (`pinLabelCopy`'s
     * `chars`): the app's phrase for her long letter; the number is its length, none of her words.
     */
    labels: CopyLine[];
}

/**
 * The Year map's pinned days (§3.3): the slide's pins merged by date (`yearMapPinCards`), the first
 * {@link MAP_PINS} by the slide's kind order (a date ranks by its best-ranked kind), ties by date, then
 * drawn by date. Date and label only: no quote and no detail (a letter pin's label keeps its count).
 */
export function mapPins(pins: readonly YearMapPin[]): MapPin[] {
    const rank = new Map<string, number>();
    for (const p of pins) {
        const at = PIN_ORDER.indexOf(p.kind);
        const r = at < 0 ? PIN_ORDER.length : at;
        rank.set(p.date, Math.min(rank.get(p.date) ?? r, r));
    }
    return yearMapPinCards(pins)
        .sort((a, b) => (rank.get(a.date)! - rank.get(b.date)!) || a.date.localeCompare(b.date))
        .slice(0, MAP_PINS)
        .sort((a, b) => a.date.localeCompare(b.date))
        .map((card) => ({ date: card.date, labels: card.labels.map(({ key, params }) => (params ? { key, params } : { key })) }));
}

/** The Year map's footnote parts (§3.3): her messages and her photos, each only above zero. */
export function mapFootnote(counts: RecapPoster['counts']): CopyLine[] {
    const parts: CopyLine[] = [];
    if (counts.messages > 0) parts.push({ key: 'recap.poster.mapMessages', params: { count: counts.messages } });
    if (counts.photos > 0) parts.push({ key: 'recap.poster.mapPhotos', params: { count: counts.photos } });
    return parts;
}

/** The `year_map` slide's data, or null. */
export function yearMapOf(recap: RecapPayload): YearMapData | null {
    const slide = recap.slides.find((s) => s.key === 'year_map');
    return slide && slide.key === 'year_map' ? slide.data : null;
}

/** Twelve months is offered from this many months with a photo (the backend's rule, §3.4). */
export const TWELVE_MONTHS_MIN = 6;

export type MonthTile =
    | { month: number; kind: 'photo'; photo: RecapPhoto }
    | { month: number; kind: 'paper' | 'blank' };

/** The cover's film strip: the month-best photos (§6.3 of Recap 2.0). */
export function filmOf(recap: RecapPayload): { month: number; photo: RecapPhoto }[] {
    const slide = recap.slides.find((s) => s.key === 'cover');
    return slide && slide.key === 'cover' ? slide.data.film : [];
}

/**
 * The months of the period: the year map's, else from the period (to December while it runs, i.e.
 * while the backend's shared `period.ended` is false), else the year.
 */
export function monthRange(recap: RecapPayload): { from: number; to: number } {
    const map = yearMapOf(recap);
    if (map) return { from: map.month_from, to: map.month_to };
    const period = recap.period;
    if (!period) return { from: 1, to: 12 };
    return { from: Number(period.start.slice(5, 7)), to: period.ended ? Number(period.end.slice(5, 7)) : 12 };
}

/** Twelve slots, January first: her month-best photo, a paper tile without one; a month outside the period is kind `blank`. Both kinds are drawn as the same quiet tile. */
export function monthTiles(film: readonly { month: number; photo: RecapPhoto }[], range: { from: number; to: number }): MonthTile[] {
    const byMonth = new Map(film.map((f) => [f.month, f.photo]));
    return Array.from({ length: 12 }, (_, i): MonthTile => {
        const month = i + 1;
        if (month < range.from || month > range.to) return { month, kind: 'blank' };
        const photo = byMonth.get(month);
        return photo ? { month, kind: 'photo', photo } : { month, kind: 'paper' };
    });
}

/** What the three data styles draw of a payload, for a shown photo and sentence and the drawn nickname. */
export function styleData(recap: RecapPayload, shown: { photo: RecapPhoto | null; text: string | null }, drawnNickname: string) {
    const poster = recap.poster!;
    return {
        title: { photo: shown.photo ?? poster.photos[0] ?? null, facts: poster.facts, line: titleLine(shown.text, poster.phrase, drawnNickname) },
        map: yearMapOf(recap),
        tiles: monthTiles(filmOf(recap), monthRange(recap)),
    };
}

/** The member poster styles served for this poster, in the fixed order (the backend omits what it cannot draw). */
export function availableStyles(poster: RecapPoster): RecapPosterStyle[] {
    return [...poster.styles];
}

export interface StyleControls {
    layout: boolean;
    sentenceSwaps: boolean;
    photoSwaps: boolean;
    /** Pick…: both tabs, the photos tab alone, or none. */
    pick: 'both' | 'photos' | null;
    soft: boolean;
    nickname: boolean;
}

/**
 * The controls each style shows (spec §3.5). `canChoose`: the poster serves the Sentence style, so
 * its choice (photo and sentence, remembered by `usePosterChoice`) exists; the Title page swaps and
 * picks its photo through that same choice, and has no photo controls without it.
 */
export function styleControls(style: RecapPosterStyle, canChoose: boolean): StyleControls {
    switch (style) {
        case 'sentence': return { layout: true, sentenceSwaps: true, photoSwaps: true, pick: 'both', soft: true, nickname: true };
        case 'title_page': return { layout: false, sentenceSwaps: false, photoSwaps: canChoose, pick: canChoose ? 'photos' : null, soft: true, nickname: true };
        case 'year_map': return { layout: false, sentenceSwaps: false, photoSwaps: false, pick: null, soft: false, nickname: true };
        case 'twelve_months': return { layout: false, sentenceSwaps: false, photoSwaps: false, pick: null, soft: true, nickname: true };
    }
}

/** Whether a style draws one of her photos (the original-photo line, Save's image check; Soft focus is `styleControls`'). */
export const drawsPhoto = (style: RecapPosterStyle): boolean => style !== 'year_map';

/** The style last chosen per member and year, for the app's life (never stored). */
const chosen = new Map<string, RecapPosterStyle>();
export const styleMemoryKey = (service: string, memberPath: string, year: number): string => `${service}|${memberPath}|${year}`;
export function rememberStyle(key: string, style: RecapPosterStyle): void {
    chosen.set(key, style);
}
/** The remembered style when still served, else the first served. */
export function initialStyle(key: string, styles: readonly RecapPosterStyle[]): RecapPosterStyle {
    const last = chosen.get(key);
    return last !== undefined && styles.includes(last) ? last : styles[0];
}
/** Forget every remembered style (tests). */
export function forgetStyles(): void {
    chosen.clear();
}
