import { describe, it, expect } from 'vitest';
import { recapCase, slideOf } from './__fixtures__/v8';
import { OPENING_SHOT_KEYS, POSTER_LAYOUTS, POSTER_PAGE_CASES, flatPicture, galleryOpeningQuery, galleryEntryStage, galleryPosterPageCase, galleryHref, galleryPosterHref, galleryPosterQuery, galleryPosterStyleHref, galleryPosterStyleQuery, galleryQuery, galleryRecap, pictureFor, variantSlideKey } from './gallery';
import type { RecapPhoto } from './api';

const decode = (uri: string) => decodeURIComponent(uri.replace('data:image/svg+xml,', ''));
const photo = (over: Partial<RecapPhoto> = {}): RecapPhoto => ({
    message_id: 7, member_path: 'm', media_url: '/x.jpg', date: '2026-05-01', w: 1600, h: 1200,
    face: null, is_her: null, favorited: false, ...over,
});

describe('pictureFor', () => {
    it('draws an SVG data URI at the photo\'s own proportions, landscape or portrait', () => {
        expect(pictureFor(photo())).toMatch(/^data:image\/svg\+xml,/);
        expect(decode(pictureFor(photo()))).toContain('viewBox="0 0 1600 1200"');
        expect(decode(pictureFor(photo({ w: 900, h: 1600 })))).toContain('viewBox="0 0 900 1600"');
        // Unknown size counts as landscape (objpos / isLandscape).
        expect(decode(pictureFor(photo({ w: null, h: null })))).toContain('viewBox="0 0 1200 800"');
    });

    it('marks the face box only when the photo has one', () => {
        expect(decode(pictureFor(photo()))).not.toContain('data-face');
        const svg = decode(pictureFor(photo({ face: { x: 0.25, y: 0.1, w: 0.5, h: 0.25 } })));
        expect(svg).toContain('data-face');
        expect(svg).toContain('x="400" y="120" width="800" height="300"');
    });

    it('varies with the message so a grid of photos tells them apart', () => {
        expect(pictureFor(photo({ message_id: 1 }))).not.toBe(pictureFor(photo({ message_id: 2 })));
    });
});

describe('galleryRecap', () => {
    it('replaces every photo\'s media URL and leaves the voice clip and the fixture alone', () => {
        const recap = recapCase('full_final');
        const before = JSON.stringify(recap);
        const out = galleryRecap(recap);
        expect(JSON.stringify(recap)).toBe(before);
        const photos: RecapPhoto[] = [];
        const walk = (node: unknown) => {
            if (Array.isArray(node)) node.forEach(walk);
            else if (node && typeof node === 'object') {
                const o = node as Record<string, unknown>;
                if ('media_url' in o && 'face' in o) photos.push(o as unknown as RecapPhoto);
                Object.values(o).forEach(walk);
            }
        };
        walk(out);
        expect(photos.length).toBeGreaterThan(5);
        for (const p of photos) expect(p.media_url).toMatch(/^data:image\/svg\+xml,/);
        expect(slideOf(out, 'voice').pick.media_url).toBe(slideOf(recap, 'voice').pick.media_url);
    });

    it('leaves a photo served without a URL without one, so a variant can show a photo that fails to load', () => {
        const recap = recapCase('full_final');
        slideOf(recap, 'for_you').items[0].photo.media_url = '';
        const out = galleryRecap(recap);
        expect(slideOf(out, 'for_you').items[0].photo.media_url).toBe('');
        expect(slideOf(out, 'for_you').items[1].photo.media_url).toMatch(/^data:image\/svg\+xml,/);
    });
});

describe('flatPicture', () => {
    it('is one flat colour at the given size, and galleryRecap keeps it', () => {
        const white = flatPicture('#ffffff', 40, 30);
        expect(decode(white)).toContain('viewBox="0 0 40 30"');
        expect(decode(white)).toContain('fill="#ffffff"');
        const recap = recapCase('full_final');
        const sentence = recap.slides.find((s) => s.key === 'sentence')!.data as { photo: RecapPhoto };
        sentence.photo.media_url = white;
        expect((galleryRecap(recap).slides.find((s) => s.key === 'sentence')!.data as { photo: RecapPhoto }).photo.media_url).toBe(white);
    });
});

describe('galleryQuery', () => {
    it('reads one slide of one case, bare or fitted to the stage', () => {
        expect(galleryQuery('?view=design&recap=standard&slide=months')).toEqual({ recapCase: 'standard', slide: 'months', fit: false, atMs: null });
        expect(galleryQuery('?view=design&recap=standard&slide=months&stage=fit')).toEqual({ recapCase: 'standard', slide: 'months', fit: true, atMs: null });
    });

    it('reads the player case: the real player paused at one slide', () => {
        expect(galleryQuery('?view=design&recap=full_final&player=her_day')).toEqual({
            recapCase: 'full_final', slide: null, fit: false, atMs: null, player: 'her_day',
        });
    });

    it('reads a whole case, which is never fitted', () => {
        expect(galleryQuery('?view=design&recap=standard')).toEqual({ recapCase: 'standard', slide: null, fit: false, atMs: null });
        expect(galleryQuery('?view=design&recap=standard&slide=&stage=fit')).toEqual({ recapCase: 'standard', slide: null, fit: false, atMs: null });
    });

    it('reads a fixed time on a slide\'s own clock, for one slide only, in whole milliseconds', () => {
        expect(galleryQuery('?view=design&recap=standard&slide=months&at=4500')).toEqual({ recapCase: 'standard', slide: 'months', fit: false, atMs: 4500 });
        expect(galleryQuery('?view=design&recap=standard&slide=months&stage=fit&at=0')?.atMs).toBe(0);
        expect(galleryQuery('?view=design&recap=standard&at=4500')?.atMs).toBeNull();
        for (const bad of ['-5', '1.5', 'soon', '']) expect(galleryQuery(`?view=design&recap=standard&slide=months&at=${bad}`)?.atMs).toBeNull();
        // The voice call held at a state, for one slide only, and only a state a press reaches.
        expect(galleryQuery('?view=design&recap=full_final&slide=voice&call=playing')?.call).toBe('playing');
        expect(galleryQuery('?view=design&recap=full_final&slide=voice&call=failed')?.call).toBe('failed');
        expect(galleryQuery('?view=design&recap=full_final&call=playing')?.call).toBeUndefined();
        for (const bad of ['ringing', 'loud', '']) expect(galleryQuery(`?view=design&recap=full_final&slide=voice&call=${bad}`)?.call).toBeUndefined();
    });

    it('is null without a case (the design page and its index)', () => {
        expect(galleryQuery('?view=design')).toBeNull();
        expect(galleryQuery('?view=design&slide=months')).toBeNull();
    });
});

describe('galleryEntryStage', () => {
    it('reads the member wait held at a stage, and only a stage the shoot script knows', () => {
        expect(galleryEntryStage('?view=design&recapEntry=slow')).toBe('slow');
        expect(galleryEntryStage('?view=design&recapEntry=failed')).toBe('failed');
        expect(galleryEntryStage('?view=design&recapEntry=nope')).toBeNull();
        expect(galleryEntryStage('?view=design')).toBeNull();
    });
});

describe('galleryPosterPageCase', () => {
    it('reads a case with a poster for the poster page, and nothing else', () => {
        expect([...POSTER_PAGE_CASES]).toEqual(['full_final', 'phrase_fallback', 'standard']);
        for (const name of POSTER_PAGE_CASES) expect(recapCase(name).poster).not.toBeNull();
        expect(galleryPosterPageCase('?view=design&posterPage=full_final')).toBe('full_final');
        expect(galleryPosterPageCase('?view=design&posterPage=phrase_fallback')).toBe('phrase_fallback');
        // `standard` serves the Year map alone: the page without the Sentence style.
        expect(recapCase('standard').poster!.styles).toEqual(['year_map']);
        expect(galleryPosterPageCase('?view=design&posterPage=standard')).toBe('standard');
        expect(galleryPosterPageCase('?view=design&posterPage=unknown_case')).toBeNull();
        expect(galleryPosterPageCase('?view=design')).toBeNull();
    });
});

describe('galleryPosterQuery', () => {
    it('reads a poster layout and an optional variant, and only a layout the poster has', () => {
        expect(POSTER_LAYOUTS).toEqual(['full', 'paper']);
        expect(galleryPosterQuery('?view=design&poster=paper&variant=soft')).toEqual({ layout: 'paper', variant: 'soft' });
        expect(galleryPosterQuery('?view=design&poster=full')).toEqual({ layout: 'full', variant: null });
        expect(galleryPosterQuery('?view=design&poster=other')).toBeNull();
        expect(galleryPosterQuery('?view=design')).toBeNull();
    });

    it('addresses a layout\'s index or one variant, and reads back what it wrote', () => {
        expect(galleryPosterHref('full')).toBe('?view=design&poster=full');
        expect(galleryPosterHref('paper', 'face-left')).toBe('?view=design&poster=paper&variant=face-left');
        expect(galleryPosterQuery(galleryPosterHref('paper', 'soft'))).toEqual({ layout: 'paper', variant: 'soft' });
    });
});

describe('galleryPosterStyleQuery', () => {
    it('reads and writes the poster style gallery\'s address', () => {
        expect(galleryPosterStyleQuery('?view=design&posterStyle=year_map')).toEqual({ style: 'year_map', variant: null });
        expect(galleryPosterStyleQuery(galleryPosterStyleHref('title_page', 'two-facts'))).toEqual({ style: 'title_page', variant: 'two-facts' });
        expect(galleryPosterStyleQuery('?view=design&posterStyle=sentence')).toBeNull();
        expect(galleryPosterStyleQuery('?view=design')).toBeNull();
    });
});

describe('galleryHref', () => {
    it('addresses a case or one slide of it', () => {
        expect(galleryHref('standard')).toBe('?view=design&recap=standard');
        expect(galleryHref('standard', 'months')).toBe('?view=design&recap=standard&slide=months');
    });
});

describe('variantSlideKey', () => {
    const KEYS = ['cover', 'first_words', 'her_day', 'year_map', 'year'];
    it('names the slide a variant is about, from the start of its name', () => {
        expect(variantSlideKey('v-year-map-few-months', KEYS)).toBe('year_map');
        expect(variantSlideKey('v-first-words-long', KEYS)).toBe('first_words');
        expect(variantSlideKey('v-cover-no-photo', KEYS)).toBe('cover');
    });

    it('takes the longest key that fits, so one key that starts another never steals its variants', () => {
        expect(variantSlideKey('v-year-map-off', KEYS)).toBe('year_map');
        expect(variantSlideKey('v-year-short', KEYS)).toBe('year');
    });

    it('is null for a fixture case or a name about no listed slide', () => {
        expect(variantSlideKey('full_final', KEYS)).toBeNull();
        expect(variantSlideKey('v-months-thin', KEYS)).toBeNull();
        expect(variantSlideKey('v-covering', KEYS)).toBeNull();
    });
});

describe('galleryOpeningQuery', () => {
    it('reads an opening slide, an optional roster size and the fit stage', () => {
        expect([...OPENING_SHOT_KEYS]).toEqual(['o1_stars', 'o2_titles']);
        expect(galleryOpeningQuery('?view=design&recapOpening=o1_stars')).toEqual({ key: 'o1_stars', roster: null, fit: false });
        expect(galleryOpeningQuery('?view=design&recapOpening=o2_titles&roster=18&stage=fit')).toEqual({ key: 'o2_titles', roster: 18, fit: true });
    });

    it('is null for an unknown slide and ignores a roster that is not 2 to 200', () => {
        expect(galleryOpeningQuery('?view=design&recapOpening=cover')).toBeNull();
        expect(galleryOpeningQuery('?view=design')).toBeNull();
        for (const bad of ['1', '201', '-3', '2.5', 'many']) {
            expect(galleryOpeningQuery(`?view=design&recapOpening=o1_stars&roster=${bad}`)?.roster, bad).toBeNull();
        }
    });
});
