import { describe, it, expect } from 'vitest';
import type { RecapSlideKey } from '../api';
import { bubbleSize } from '../recapCopy';
import { dlen } from '../slides/kit/text';
import { SLIDE_KEYS } from '../slideRegistry';
import { GALLERY_VARIANTS, GALLERY_VARIANT_NAMES, isGalleryVariant, withRecap } from './galleryVariants';
import { RECAP_CASES, recapCase, slideOf } from './v7';

/** The slide a variant is about: the longest slide key its name starts with (`v-first-words-…` → first_words). */
const slideOfName = (name: string): RecapSlideKey | undefined =>
    [...SLIDE_KEYS].sort((a, b) => b.length - a.length).find((key) => name.startsWith(`v-${key.replace(/_/g, '-')}-`));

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

    it('a variant changes only the slide it is about', () => {
        const base = recapCase('full_final');
        for (const name of GALLERY_VARIANT_NAMES) {
            const v = GALLERY_VARIANTS[name]();
            const key = slideOfName(name);
            expect({ ...v, slides: [] }).toEqual({ ...base, slides: [] });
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
