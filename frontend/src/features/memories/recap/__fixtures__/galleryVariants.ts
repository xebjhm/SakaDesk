/**
 * Named variant cases for the dev-only slide gallery (`SlideGallery.tsx`): payloads built from a
 * contract-fixture case with one slide's data changed, so a slide author can look at a thin or
 * boundary state (`?view=design&recap=v-cover-no-photo&slide=cover`, or
 * `npm run shoot:recap -- --case v-cover-no-photo`) without a throwaway hook. Imported only by the
 * gallery, which only the dev-only design page loads.
 *
 * Adding one:
 * - One variant per state a slide's reference section calls out under "Thin data" or at a fit
 *   boundary (a size band, a clip, a count limit).
 * - The name is `v-` + lower-case words joined by `-`, starting with the slide key it is about
 *   (with `-` for `_`: `v-first-words-…` is about `first_words`). The gallery shows a variant
 *   only on that slide (`variantSlideKey`): its index row links that slide alone, and
 *   `npm run shoot:recap`, which follows the index, photographs only that slide.
 * - Build it from a fixture case with `withSlide` (or `withRecap` below when a field outside one
 *   slide must change, such as `period`), and change only the fields the variant is about.
 * - Synthetic text only: never a real name, real message text or a real nickname. Put the
 *   placeholder `%%%` in where the nickname matters.
 */
import type { HerDayData, RecapPayload, YearMapData, YearMapPin } from '../api';
import { recapCase, slideOf, withSlide } from './v7';

/** A copy of `recap` with top-level fields (outside the slides) replaced. */
export function withRecap(recap: RecapPayload, patch: Partial<Omit<RecapPayload, 'slides'>>): RecapPayload {
    return { ...structuredClone(recap), ...structuredClone(patch) };
}

/** The base for every variant: a case with every slide and a photo on the cover. */
const base = () => recapCase('full_final');

/** `n` film items, one per month from January, reusing the base's film photos in turn. */
function film(n: number): RecapPayload {
    const recap = base();
    const photos = slideOf(recap, 'cover').film.map((item) => item.photo);
    return withSlide(recap, 'cover', {
        film: Array.from({ length: n }, (_, i) => ({ month: i + 1, photo: structuredClone(photos[i % photos.length]) })),
    });
}

/** Her first words as the backend serves them, already clipped (84 characters / 4 lines, `…`). */
const LONG_FIRST_WORDS =
    'あけましておめでとう%%%！きのうはおそくまでおきていたから、けさはねぼうしちゃった。'
    + 'おしょうがつはおぞうにをたべて、神社へはつもうでにいったよ。おみくじは大…';

/** Her day with `peak` as the busiest hour and a little everywhere she usually writes. */
function peakAt(peak: number): Partial<HerDayData> {
    const hours = [0, 0, 0, 0, 0, 0, 0, 6, 0, 0, 0, 0, 10, 0, 0, 0, 0, 0, 4, 9, 12, 40, 1, 7];
    hours[peak] = 174;
    return { hours, peak_hour: peak, phrases: [{ text: 'おつかれさま🌙', count: 22, hour: peak }] };
}

const yearMapOf = (recap: RecapPayload) => slideOf(recap, 'year_map');
const iso = (d: Date) => d.toISOString().slice(0, 10);

/** Every date from `start` to `end`, both included (UTC, so the served JST dates are not shifted). */
function datesBetween(start: string, end: string): string[] {
    const out: string[] = [];
    for (let d = new Date(`${start}T00:00:00Z`); iso(d) <= end; d.setUTCDate(d.getUTCDate() + 1)) out.push(iso(d));
    return out;
}

/**
 * The base with its year map (and the period it counts) narrowed or reshaped: `counts` and `off`
 * replace the map's, the period's three counts follow them, so the foot stays true to the cells.
 */
function mapWith(patch: Partial<YearMapData> & Pick<YearMapData, 'counts'>, period: { start?: string; end?: string } = {}): RecapPayload {
    const recap = base();
    const p = recap.period!;
    const start = period.start ?? p.start;
    const end = period.end ?? p.end;
    const off = patch.off ?? [];
    const values = Object.values(patch.counts);
    const next = withRecap(recap, {
        period: {
            ...p, start, end,
            days_subscribed: datesBetween(start, end).length - off.length,
            days_with_messages: values.length,
            messages: values.reduce((a, b) => a + b, 0),
        },
    });
    return withSlide(next, 'year_map', patch);
}

/** The base map's counts inside [start, end]. */
const countsBetween = (start: string, end: string) =>
    Object.fromEntries(Object.entries(yearMapOf(base()).counts).filter(([d]) => d >= start && d <= end));

/** A cut like the backend's: the sorted daily counts at 25 / 50 / 75 %. */
function quartilesOf(counts: Record<string, number>): number[] {
    const v = Object.values(counts).sort((a, b) => a - b);
    return [0.25, 0.5, 0.75].map((q) => v[Math.floor(v.length * q)]);
}

/** A skewed run of daily counts (7 ones, 4 twos, 2 threes, then 4, 5, 8). */
const SPREAD = [1, 1, 2, 1, 3, 1, 2, 5, 1, 2, 4, 1, 8, 2, 1, 3];

/** The first date in [start, end] on which the base map has no message (a quiet day to pin). */
const firstQuiet = (start: string, end: string) => datesBetween(start, end).find((d) => !(d in yearMapOf(base()).counts))!;

/** Five pins, as many as the map shows: quotes long and short, the nickname, one without a quote. */
const FIVE_PINS: YearMapPin[] = [
    { date: '2026-01-01', kind: 'first', quote: null },
    { date: '2026-02-06', kind: 'birthday', quote: 'みんなお祝いありがとう%%%🎂 またひとつ大人になりました、これからもよろしくね' },
    { date: '2026-05-05', kind: 'top_day', quote: 'きょうは一日じゅう%%%とお話しできてうれしかったよ☀️', n: 3 },
    { date: '2026-09-15', kind: 'letter', quote: null, chars: 1640 },
    { date: '2026-10-14', kind: 'latest', quote: 'ねむれなくて星をかぞえてたよ🌌 もうすぐ朝だね', time: '03:15' },
];

/** Synthetic pin quotes long enough to reach the card's three-line clamp. */
const LONG_QUOTES = [
    'きょうはリハーサルでいっぱい歌ったよ、%%%もちゃんと休んでね。あしたも朝からいっしょにがんばろうね🌸',
    'おなかすいたーって言ってたら、メンバーがおにぎりを作ってくれたの。とってもしあわせな一日でした🍙',
    'ひさしぶりに地元に帰ってきたよ。駅前のパン屋さんがまだあって、なんだか泣きそうになっちゃった',
    'こんな時間までおきててごめんね、%%%。でもどうしても今日のうちに伝えたかったんだ、ほんとうにありがとう',
] as const;

export const GALLERY_VARIANTS = {
    // Ref §B.0 Thin data: no photo → the tinted column; one film item; a full year of film.
    'v-cover-no-photo': () => withSlide(base(), 'cover', { photo: null }),
    'v-cover-film-one': () => film(1),
    'v-cover-film-twelve': () => film(12),
    // Ref §B.1: the bubble's size bands (≤ 12 → 46, ≤ 30 → 38, ≤ 56 → 30, else 22) and the clip.
    'v-first-words-short': () => withSlide(base(), 'first_words', { text: 'おはよう%%%🌸' }),
    'v-first-words-mid': () => withSlide(base(), 'first_words', {
        text: 'あけましておめでとう！きのうは雪がふっていたけど、けさは晴れたよ☀️ ことしもいっしょにたのしもうね',
    }),
    'v-first-words-long': () => withSlide(base(), 'first_words', { text: LONG_FIRST_WORDS }),
    'v-first-words-latin': () => withSlide(base(), 'first_words', { text: 'Happy new year %%%! See you soon at the hall :)' }),
    // Ref §B.2: the narration's thin states, the hours sentence's band, the hour names' bands.
    'v-her-day-no-phrases': () => withSlide(base(), 'her_day', { phrases: [] }),
    'v-her-day-morning-only': () => withSlide(base(), 'her_day', { ohayo_days: 42 }),
    'v-her-day-night-only': () => withSlide(base(), 'her_day', { oyasumi_days: 120, mata_ashita_days: 45 }),
    'v-her-day-every-line': () => withSlide(base(), 'her_day', {
        first_median_min: 430, last_median_min: 1420, ohayo_days: 186, oyasumi_days: 240, mata_ashita_days: 64,
        phrases: [
            { text: 'おはよう%%%☀️', count: 186, hour: 7 },
            { text: 'お昼ごはんなににしようかな', count: 80, hour: 12 },
            { text: 'おやすみ%%%、きょうもいちにちおつかれさまでした🌙', count: 240, hour: 23 },
        ],
    }),
    'v-her-day-no-medians': () => withSlide(base(), 'her_day', { first_median_min: null, last_median_min: null }),
    'v-her-day-close-medians': () => withSlide(base(), 'her_day', { first_median_min: 1200, last_median_min: 1289 }),
    'v-her-day-range-medians': () => withSlide(base(), 'her_day', { first_median_min: 1200, last_median_min: 1290 }),
    'v-her-day-peak-midnight': () => withSlide(base(), 'her_day', peakAt(0)),
    'v-her-day-peak-noon': () => withSlide(base(), 'her_day', peakAt(12)),
    // Ref §B.3: few months (the large cells), a skewed year with all four heat steps, tied cuts, days not subscribed,
    // two pins on one date, a quiet day, quotes (one null), no pins.
    'v-year-map-few-months': () => mapWith({
        month_from: 6, counts: countsBetween('2026-06-10', '2026-12-08'),
        star_days: yearMapOf(base()).star_days.filter((d) => d >= '2026-06-10'),
        pins: yearMapOf(base()).pins.filter((p) => p.date >= '2026-06-10'),
    }, { start: '2026-06-10' }),
    // A skewed year like a real one (most days one or two messages, a few long ones): the cuts come
    // out [1, 2, 3], so all four steps show and the darkest holds only the rarer days.
    'v-year-map-spread': () => {
        const counts = Object.fromEntries(Object.keys(yearMapOf(base()).counts).map((d, i) => [d, SPREAD[i % SPREAD.length]]));
        return mapWith({ counts, quartiles: quartilesOf(counts) });
    },
    // Tied cuts, as a quiet year serves them: one message reads lightest, more reads darkest.
    'v-year-map-tied': () => {
        const counts = Object.fromEntries(Object.keys(yearMapOf(base()).counts).map((d, i) => [d, i % 5 === 0 ? 2 : 1]));
        return mapWith({ counts, quartiles: [1, 1, 1] });
    },
    'v-year-map-off': () => {
        const off = datesBetween('2026-08-03', '2026-08-23');
        const counts = Object.fromEntries(Object.entries(yearMapOf(base()).counts).filter(([d]) => !off.includes(d)));
        return mapWith({ counts, off });
    },
    'v-year-map-shared-date': () => withSlide(base(), 'year_map', {
        pins: [
            { date: '2026-01-01', kind: 'first', quote: null },
            { date: '2026-05-05', kind: 'top_day', quote: null, n: 3 },
            { date: '2026-05-05', kind: 'birthday', quote: 'おめでとうって言ってくれてありがとう%%%🎂' },
            { date: '2026-09-15', kind: 'letter', quote: null, chars: 164 },
        ],
    }),
    'v-year-map-quiet': () => withSlide(base(), 'year_map', {
        pins: [...yearMapOf(base()).pins, { date: firstQuiet('2026-07-01', '2026-07-31'), kind: 'quiet' as const, quote: null }]
            .sort((a, b) => a.date.localeCompare(b.date)),
    }),
    'v-year-map-quotes': () => withSlide(base(), 'year_map', { pins: FIVE_PINS }),
    'v-year-map-no-pins': () => withSlide(base(), 'year_map', { pins: [] }),
    // The count limits: five cards with a quiet day (its note is the only unclamped text), and four;
    // every quote long enough to reach the three-line clamp.
    'v-year-map-five-quiet': () => withSlide(base(), 'year_map', {
        pins: [
            { date: '2026-02-06', kind: 'birthday', quote: LONG_QUOTES[1] },
            { date: '2026-03-20', kind: 'thousandth', quote: LONG_QUOTES[0] },
            { date: '2026-05-05', kind: 'top_day', quote: LONG_QUOTES[2], n: 3 },
            { date: firstQuiet('2026-07-01', '2026-07-31'), kind: 'quiet' as const, quote: null },
            { date: '2026-10-14', kind: 'latest', quote: LONG_QUOTES[3], time: '03:15' },
        ],
    }),
    'v-year-map-four': () => withSlide(base(), 'year_map', {
        pins: [
            { date: '2026-02-06', kind: 'birthday', quote: LONG_QUOTES[1] },
            { date: '2026-03-20', kind: 'thousandth', quote: LONG_QUOTES[0] },
            { date: '2026-05-05', kind: 'top_day', quote: LONG_QUOTES[2], n: 3 },
            { date: '2026-10-14', kind: 'latest', quote: LONG_QUOTES[3], time: '03:15' },
        ],
    }),
} satisfies Record<`v-${string}`, () => RecapPayload>;

export type GalleryVariantName = keyof typeof GALLERY_VARIANTS;

/** Every variant name, in declaration order. */
export const GALLERY_VARIANT_NAMES = Object.keys(GALLERY_VARIANTS) as GalleryVariantName[];

export const isGalleryVariant = (name: string): name is GalleryVariantName =>
    Object.prototype.hasOwnProperty.call(GALLERY_VARIANTS, name);
