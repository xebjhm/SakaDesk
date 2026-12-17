import { describe, it, expect } from 'vitest';
import type { RecapSlideKey } from '../api';
import { bubbleSize, herDayTimeCopy } from '../recapCopy';
import { yearGrid } from '../slides/kit/yearGrid';
import { dlen } from '../slides/kit/text';
import { variantSlideKey } from '../gallery';
import { SLIDE_KEYS } from '../slideRegistry';
import { GALLERY_VARIANTS, GALLERY_VARIANT_NAMES, isGalleryVariant, withRecap } from './galleryVariants';
import { RECAP_CASES, recapCase, slideOf } from './v7';

/** The slide a variant is about, as the gallery reads it (`v-first-words-…` → first_words). */
const slideOfName = (name: string): RecapSlideKey | undefined =>
    (variantSlideKey(name, SLIDE_KEYS) as RecapSlideKey | null) ?? undefined;

const NICK = 'ゆき';

describe('gallery variants', () => {
    it.each(GALLERY_VARIANT_NAMES)('%s is named v-<slide>-<words>, builds, and still has its slide', (name) => {
        expect(name).toMatch(/^v-[a-z0-9]+(-[a-z0-9]+)*$/);
        const key = slideOfName(name);
        expect(key, `no slide key starts ${name}`).toBeDefined();
        const recap = GALLERY_VARIANTS[name]();
        expect(recap.slides.some((s) => s.key === key)).toBe(true);
        // A fresh copy each time: one caller cannot change another's.
        expect(GALLERY_VARIANTS[name]()).not.toBe(recap);
        expect(GALLERY_VARIANTS[name]()).toEqual(recap);
    });

    it('never shares a name with a fixture case', () => {
        for (const name of GALLERY_VARIANT_NAMES) expect((RECAP_CASES as string[]).includes(name)).toBe(false);
        expect(isGalleryVariant('v-cover-no-photo')).toBe(true);
        expect(isGalleryVariant('standard')).toBe(false);
        expect(isGalleryVariant('toString')).toBe(false);
    });

    it('cover variants: no photo, one film item, twelve film items', () => {
        expect(slideOf(GALLERY_VARIANTS['v-cover-no-photo'](), 'cover').photo).toBeNull();
        expect(slideOf(GALLERY_VARIANTS['v-cover-film-one'](), 'cover').film).toHaveLength(1);
        const twelve = slideOf(GALLERY_VARIANTS['v-cover-film-twelve'](), 'cover').film;
        expect(twelve.map((f) => f.month)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    });

    it('first_words variants sit in the bands their names say', () => {
        const text = (name: keyof typeof GALLERY_VARIANTS) => slideOf(GALLERY_VARIANTS[name](), 'first_words').text;
        expect(dlen(text('v-first-words-short'), NICK)).toBeLessThanOrEqual(12);
        expect(bubbleSize(text('v-first-words-short'), NICK)).toBe(46);
        const mid = dlen(text('v-first-words-mid'), NICK);
        expect(mid).toBeGreaterThan(30);
        expect(mid).toBeLessThanOrEqual(56);
        expect(bubbleSize(text('v-first-words-mid'), NICK)).toBe(30);
        const long = text('v-first-words-long');
        expect(long.endsWith('…')).toBe(true);
        expect(Array.from(long).length).toBeLessThanOrEqual(84);
        expect(bubbleSize(long, NICK)).toBe(22);
        expect(text('v-first-words-latin')).toMatch(/^[\x20-\x7e]+$/);
        // The placeholder is in at least one of them.
        expect(GALLERY_VARIANT_NAMES.some((n) => JSON.stringify(GALLERY_VARIANTS[n]()).includes('%%%'))).toBe(true);
    });

    it('her_day variants: each thin state and band their names say', () => {
        const day = (name: keyof typeof GALLERY_VARIANTS) => slideOf(GALLERY_VARIANTS[name](), 'her_day');
        expect(day('v-her-day-no-phrases').phrases).toEqual([]);
        expect(day('v-her-day-morning-only')).toMatchObject({ ohayo_days: 42, oyasumi_days: null });
        expect(day('v-her-day-night-only')).toMatchObject({ ohayo_days: null, oyasumi_days: 120 });
        expect(day('v-her-day-every-line').phrases).toHaveLength(3);
        expect(day('v-her-day-no-medians')).toMatchObject({ first_median_min: null, last_median_min: null });
        expect(herDayTimeCopy(day('v-her-day-close-medians'))?.key).toBe('recap.herDay.around');
        expect(herDayTimeCopy(day('v-her-day-range-medians'))?.key).toBe('recap.herDay.range');
        for (const [name, peak] of [['v-her-day-peak-midnight', 0], ['v-her-day-peak-noon', 12]] as const) {
            const d = day(name);
            expect(d.peak_hour).toBe(peak);
            expect(Math.max(...d.hours)).toBe(d.hours[peak]);
        }
    });

    it('months variants: the counts, the missing photo and line, the long line, the nickname, one photo shape', () => {
        const cells = (name: keyof typeof GALLERY_VARIANTS) => slideOf(GALLERY_VARIANTS[name](), 'months').cells;
        for (const [name, n] of [['v-months-one', 1], ['v-months-six', 6], ['v-months-seven', 7], ['v-months-twelve', 12]] as const) {
            expect(cells(name).map((c) => c.month)).toEqual(Array.from({ length: n }, (_, i) => i + 1));
            expect(cells(name).every((c) => c.photo && c.line)).toBe(true);
        }
        expect(cells('v-months-no-photo').filter((c) => c.photo === null)).toHaveLength(1);
        expect(cells('v-months-no-line').filter((c) => c.line === null)).toHaveLength(1);
        expect(dlen(cells('v-months-long-line')[1].line!.text, NICK)).toBeGreaterThan(80);
        expect(cells('v-months-nickname')[0].line!.text).toContain('%%%');
        expect(cells('v-months-landscape').every((c) => c.photo!.w! > c.photo!.h!)).toBe(true);
        expect(cells('v-months-portrait').every((c) => c.photo!.h! > c.photo!.w!)).toBe(true);
        // Each month's photo is its own message, so the stand-in pictures differ.
        expect(new Set(cells('v-months-twelve').map((c) => c.photo!.message_id)).size).toBe(12);
    });

    it('year_map variants: rows, heat steps, off days, shared date, quiet day, quotes, no pins', () => {
        const recapOf = (name: keyof typeof GALLERY_VARIANTS) => GALLERY_VARIANTS[name]();
        const gridOf = (name: keyof typeof GALLERY_VARIANTS) => {
            const r = recapOf(name);
            const map = slideOf(r, 'year_map');
            return yearGrid(map, r.year, r.period, map.pins.map((p, i) => ({ date: p.date, number: i + 1 })));
        };
        const few = gridOf('v-year-map-few-months');
        expect(few.rows).toHaveLength(7);
        expect(few.rows[0].days[0].state).toBe('outside');
        expect(few.fallbacks).toEqual([]);
        const levelsOf = (name: keyof typeof GALLERY_VARIANTS) =>
            gridOf(name).rows.flatMap((r) => r.days).map((d) => d.level).filter((l): l is NonNullable<typeof l> => l !== null);
        const spread = levelsOf('v-year-map-spread');
        expect(slideOf(recapOf('v-year-map-spread'), 'year_map').quartiles).toEqual([1, 2, 3]);
        expect([...new Set(spread)].sort()).toEqual([1, 2, 3, 4]);
        // The darkest step holds the rarer days.
        expect(spread.filter((l) => l === 4).length / spread.length).toBeLessThan(0.25);
        const tied = levelsOf('v-year-map-tied');
        expect([...new Set(tied)].sort()).toEqual([1, 4]);
        expect(tied.filter((l) => l === 1).length).toBeGreaterThan(tied.filter((l) => l === 4).length);
        expect(gridOf('v-year-map-off').legend.off).toBe(true);
        const shared = slideOf(recapOf('v-year-map-shared-date'), 'year_map').pins.map((p) => p.date);
        expect(new Set(shared).size).toBe(shared.length - 1);
        const quiet = slideOf(recapOf('v-year-map-quiet'), 'year_map');
        const quietPin = quiet.pins.find((p) => p.kind === 'quiet')!;
        expect(quiet.counts[quietPin.date]).toBeUndefined();
        const quotes = slideOf(recapOf('v-year-map-quotes'), 'year_map').pins;
        expect(quotes).toHaveLength(5);
        expect(quotes.some((p) => p.quote === null)).toBe(true);
        expect(quotes.some((p) => p.quote?.includes('%%%'))).toBe(true);
        expect(slideOf(recapOf('v-year-map-no-pins'), 'year_map').pins).toEqual([]);
        // The count limits: five cards with a quiet day, and four, every quote long enough to clamp.
        const five = slideOf(recapOf('v-year-map-five-quiet'), 'year_map').pins;
        expect(five).toHaveLength(5);
        expect(new Set(five.map((p) => p.date)).size).toBe(5);
        expect(five.filter((p) => p.kind === 'quiet')).toHaveLength(1);
        expect(five.filter((p) => p.kind !== 'quiet').every((p) => (p.quote ?? '').length >= 40)).toBe(true);
        const four = slideOf(recapOf('v-year-map-four'), 'year_map').pins;
        expect(four).toHaveLength(4);
        expect(new Set(four.map((p) => p.date)).size).toBe(4);
        expect(four.every((p) => p.quote !== null)).toBe(true);
        expect(gridOf('v-year-map-five-quiet').fallbacks).toEqual([]);
        expect(gridOf('v-year-map-four').fallbacks).toEqual([]);
        // Where the map's counts change, the period's counts follow them, so the foot stays true.
        for (const name of ['v-year-map-few-months', 'v-year-map-spread', 'v-year-map-tied', 'v-year-map-off'] as const) {
            const r = recapOf(name);
            const map = slideOf(r, 'year_map');
            const values = Object.values(map.counts);
            expect(r.period!.days_with_messages, name).toBe(values.length);
            expect(r.period!.messages, name).toBe(values.reduce((a, b) => a + b, 0));
        }
    });

    it('a variant changes only the slide it is about (and the period its map counts)', () => {
        const base = recapCase('full_final');
        // These narrow or reshape the map, so the period's counts are rewritten with it (withRecap).
        const WITH_PERIOD = new Set(['v-year-map-few-months', 'v-year-map-spread', 'v-year-map-tied', 'v-year-map-off']);
        for (const name of GALLERY_VARIANT_NAMES) {
            const v = GALLERY_VARIANTS[name]();
            const key = slideOfName(name);
            if (WITH_PERIOD.has(name)) expect({ ...v, slides: [], period: null }).toEqual({ ...base, slides: [], period: null });
            else expect({ ...v, slides: [] }).toEqual({ ...base, slides: [] });
            expect(v.slides.filter((s) => s.key !== key)).toEqual(base.slides.filter((s) => s.key !== key));
        }
    });

    it('withRecap replaces top-level fields on a copy', () => {
        const base = recapCase('full_final');
        const next = withRecap(base, { period: null });
        expect(next.period).toBeNull();
        expect(base.period).not.toBeNull();
        expect(next.slides).toEqual(base.slides);
    });
});
