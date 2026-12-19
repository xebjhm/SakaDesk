/** The screenshot script's pure helpers (`scripts/shoot-recap-gallery.mjs`, dev tooling). */
import { describe, it, expect } from 'vitest';
import { ENTRY_SHOT_STAGES, OPENING_SHOT_KEYS, POSTER_LAYOUTS, POSTER_PAGE_CASES, POSTER_STYLE_SHOTS } from './gallery';
import { POSTER, estimateMeasure } from './poster/fitPoster';
import { POSTER_VARIANTS } from './__fixtures__/galleryVariants';
import { posterFits, posterNickname } from './poster/posterFits';
import { PERSONAL_VARIANT_NAMES } from './personal/personalVariants';
import {
    ENTRY_STAGES, OPENING_KEYS, PICKER_ANSWERS, PICKER_TABS, POSTER_FOOT, POSTER_ROWS_BOTTOM, POSTER_LAYOUTS as SCRIPT_POSTER_LAYOUTS, POSTER_PAGE_CASES as SCRIPT_POSTER_PAGE_CASES, POSTER_STYLE_SHOTS as SCRIPT_POSTER_STYLE_SHOTS, posterStyleUrl, posterStyleName, blocksProblem, footTopProblem, openingName, openingUrl, rowsBottomProblem, posterPageName, posterPageUrl, entryName, entryUrl, indexUrl, pageOptions, parseArgs, playerName, playerUrl, posterName, posterUrl, shotName, shotUrl,
    POSTER_W, textInsideProblem, personalName, personalProblem, personalUrl, PERSONAL_VARIANTS as SCRIPT_PERSONAL_VARIANTS, PAPER_BY_MEASURE_VARIANTS, PAPER_UNFIT_VARIANTS, shownLayoutProblem,
} from '../../../../scripts/shoot-recap-gallery.mjs';

describe('shoot-recap-gallery', () => {
    it('shoots the poster style gallery with --poster-style', () => {
        const opts = parseArgs(['--poster-style', 'year_map', '--lang', 'ja', '--forced-colors']);
        expect(posterStyleUrl(opts)).toBe('http://localhost:5173/?view=design&lang=ja&posterStyle=year_map');
        expect(posterStyleUrl(opts, 'one-pin')).toBe('http://localhost:5173/?view=design&lang=ja&posterStyle=year_map&variant=one-pin');
        expect(posterStyleName(opts, 'one-pin')).toBe('poster-style-year_map-one-pin.ja.fc.png');
        expect(SCRIPT_POSTER_STYLE_SHOTS).toEqual([...POSTER_STYLE_SHOTS]);
        expect(() => parseArgs(['--poster-style', 'sentence'])).toThrow('--poster-style is one of title_page, year_map, twelve_months');
        expect(() => parseArgs(['--poster-style', 'year_map', '--poster', 'full'])).toThrow('--poster-style takes no --poster, --poster-page, --player, --slide, --entry or --case');
    });

    it('checks that every block stays inside the poster and above the foot, allowing half a pixel', () => {
        const inside = { name: 'facts', top: 362, left: 168, right: 422, bottom: 413 };
        expect(blocksProblem([inside], 464)).toBeNull();
        expect(blocksProblem([{ ...inside, bottom: 464.5 }], 464)).toBeNull();
        expect(blocksProblem([{ ...inside, bottom: 465 }], 464)).toBe('facts past the poster or into the foot');
        expect(blocksProblem([{ ...inside, name: 'pins', right: 449 }], 464)).toBe('pins past the poster or into the foot');
    });

    it('shoots in zh-TW by default and passes the language to every page', () => {
        const opts = parseArgs([]);
        expect(opts.lang).toBe('zh-TW');
        expect(indexUrl(opts)).toBe('http://localhost:5173/?view=design&lang=zh-TW');
        expect(shotUrl(opts, 'standard', 'cover')).toBe('http://localhost:5173/?view=design&lang=zh-TW&recap=standard&slide=cover');
        expect(shotName(opts, 'standard', 'cover')).toBe('standard-cover.png');
    });

    it('names a shot in another language with .<lang>, after the size', () => {
        const ja = parseArgs(['--case', 'v-first-words-long', '--lang', 'ja']);
        expect(shotUrl(ja, 'v-first-words-long', 'first_words')).toContain('lang=ja&recap=v-first-words-long');
        expect(shotName(ja, 'v-first-words-long', 'first_words')).toBe('v-first-words-long-first_words.ja.png');
        const fit = parseArgs(['--stage', 'fit', '--viewport', '960x640', '--lang', 'en']);
        expect(shotUrl(fit, 'standard', 'cover')).toMatch(/&stage=fit$/);
        expect(shotName(fit, 'standard', 'cover')).toBe('standard-cover@960x640.en.png');
    });

    it('holds a slide\'s own clock at --at and names the shot after the time', () => {
        expect(parseArgs([]).at).toBeNull();
        const at = parseArgs(['--case', 'standard', '--slide', 'months', '--at', '4500']);
        expect(shotUrl(at, 'standard', 'months')).toBe('http://localhost:5173/?view=design&lang=zh-TW&recap=standard&slide=months&at=4500');
        expect(shotName(at, 'standard', 'months')).toBe('standard-months-at4500.png');
        const fit = parseArgs(['--at', '0', '--stage', 'fit', '--viewport', '960x640', '--lang', 'en']);
        expect(shotName(fit, 'standard', 'months')).toBe('standard-months-at0@960x640.en.png');
        expect(() => parseArgs(['--at', '-1'])).toThrow(/--at is a whole number/);
        expect(() => parseArgs(['--at', '1.5'])).toThrow(/--at is a whole number/);
    });

    it('holds the voice call at --call and names the shot after the state', () => {
        expect(parseArgs([]).call).toBeNull();
        const call = parseArgs(['--case', 'full_final', '--slide', 'voice', '--call', 'playing']);
        expect(shotUrl(call, 'full_final', 'voice')).toBe('http://localhost:5173/?view=design&lang=zh-TW&recap=full_final&slide=voice&call=playing');
        expect(shotName(call, 'full_final', 'voice')).toBe('full_final-voice-call-playing.png');
        expect(shotName(parseArgs(['--call', 'failed', '--lang', 'en']), 'full_final', 'voice')).toBe('full_final-voice-call-failed.en.png');
        expect(() => parseArgs(['--call', 'ringing'])).toThrow(/--call is one of playing, paused, ended, failed/);
    });

    it('emulates reduced motion with --reduced-motion and names the shot .rm, after the language', () => {
        const plain = parseArgs([]);
        expect(plain.reducedMotion).toBe(false);
        expect(pageOptions(plain)).toEqual({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, reducedMotion: 'no-preference' });
        const rm = parseArgs(['--case', 'full_final', '--slide', 'voice', '--reduced-motion']);
        expect(pageOptions(rm).reducedMotion).toBe('reduce');
        // The page address is unchanged: the browser, not the gallery, asks for less motion.
        expect(shotUrl(rm, 'full_final', 'voice')).toBe(shotUrl(parseArgs([]), 'full_final', 'voice'));
        expect(shotName(rm, 'full_final', 'voice')).toBe('full_final-voice.rm.png');
        const all = parseArgs(['--reduced-motion', '--call', 'playing', '--stage', 'fit', '--viewport', '960x640', '--lang', 'ja']);
        expect(shotName(all, 'full_final', 'voice')).toBe('full_final-voice-call-playing@960x640.ja.rm.png');
        expect(() => parseArgs(['--reduced-motion', 'yes'])).toThrow(/unknown option yes/);
    });

    it('shoots the real player paused at --slide with --player, a step zone focused with --focus', () => {
        expect(parseArgs([]).player).toBe(false);
        const plain = parseArgs(['--player', '--slide', 'her_day']);
        expect(playerUrl(plain)).toBe('http://localhost:5173/?view=design&lang=zh-TW&recap=full_final&player=her_day');
        expect(playerName(plain)).toBe('player-full_final-her_day.png');
        const focus = parseArgs(['--player', '--slide', 'voice', '--focus', 'next', '--lang', 'en', '--viewport', '960x640']);
        expect(playerName(focus)).toBe('player-full_final-voice-focus-next@960x640.en.png');
        expect(playerUrl(parseArgs(['--player', '--case', 'standard', '--slide', 'months']))).toContain('recap=standard&player=months');
        expect(() => parseArgs(['--player'])).toThrow(/--player needs --slide/);
        expect(() => parseArgs(['--focus', 'next'])).toThrow(/--focus needs --player/);
        expect(() => parseArgs(['--player', '--slide', 'voice', '--focus', 'up'])).toThrow(/--focus is one of prev, next/);
    });

    it('shoots the recap entry wait at a stage', () => {
        const opts = parseArgs(['--entry', 'verySlow', '--lang', 'en', '--viewport', '960x640']);
        expect(entryUrl(opts)).toBe('http://localhost:5173/?view=design&lang=en&recapEntry=verySlow');
        expect(entryName(opts)).toBe('entry-verySlow@960x640.en.png');
        expect(entryName(parseArgs(['--entry', 'shown']))).toBe('entry-shown.png');
        expect(entryName(parseArgs(['--entry', 'failed']))).toBe('entry-failed.png');
        // The script's list is the gallery's.
        expect(ENTRY_STAGES).toEqual([...ENTRY_SHOT_STAGES]);
        expect(() => parseArgs(['--entry', 'later'])).toThrow('--entry is one of shown, slow, verySlow, failed');
        expect(() => parseArgs(['--entry', 'slow', '--player', '--slide', 'cover'])).toThrow('--entry takes no --player, --slide or --case');
    });

    it('shoots an opening slide, alone or with a roster size', () => {
        expect(OPENING_KEYS).toEqual([...OPENING_SHOT_KEYS]);
        const opts = parseArgs(['--opening', 'o1_stars']);
        expect(openingUrl(opts)).toBe('http://localhost:5173/?view=design&lang=zh-TW&recapOpening=o1_stars');
        expect(openingName(opts)).toBe('opening-o1_stars.png');
        const big = parseArgs(['--opening', 'o1_stars', '--roster', '60', '--stage', 'fit', '--viewport', '960x640', '--lang', 'ja', '--forced-colors']);
        expect(openingUrl(big)).toBe('http://localhost:5173/?view=design&lang=ja&recapOpening=o1_stars&roster=60&stage=fit');
        expect(openingName(big)).toBe('opening-o1_stars-r60@960x640.ja.fc.png');
        expect(() => parseArgs(['--opening', 'cover'])).toThrow('--opening is one of o1_stars, o2_titles');
        expect(() => parseArgs(['--roster', '18'])).toThrow('--roster needs --opening');
        expect(() => parseArgs(['--opening', 'o1_stars', '--roster', '1'])).toThrow('--roster is a whole number from 2 to 200');
        expect(() => parseArgs(['--opening', 'o1_stars', '--slide', 'cover'])).toThrow('--opening takes no --poster, --poster-style, --poster-page, --player, --slide, --entry or --case');
        expect(() => parseArgs(['--opening', 'o2_titles', '--entry', 'slow'])).toThrow('--opening takes no --poster, --poster-style, --poster-page, --player, --slide, --entry or --case');
        expect(() => parseArgs(['--opening', 'o2_titles', '--poster-style', 'year_map'])).toThrow('--opening takes no --poster, --poster-style,');
    });

    it('shoots the poster gallery with --poster', () => {
        const opts = parseArgs(['--poster', 'paper', '--lang', 'en']);
        expect(posterUrl(opts)).toBe('http://localhost:5173/?view=design&lang=en&poster=paper');
        expect(posterUrl(opts, 'soft')).toBe('http://localhost:5173/?view=design&lang=en&poster=paper&variant=soft');
        expect(posterName(opts, 'soft')).toBe('poster-paper-soft.en.png');
        expect(() => parseArgs(['--poster', 'wide'])).toThrow('--poster is one of full, paper');
        expect(() => parseArgs(['--poster', 'full', '--player', '--slide', 'cover'])).toThrow('--poster takes no --player, --slide, --entry or --case');
    });

    it('names a poster shot by the size, language and .rm rules, and knows the gallery\'s layouts', () => {
        expect(parseArgs([]).poster).toBeNull();
        expect(posterName(parseArgs(['--poster', 'full']), 'face-left')).toBe('poster-full-face-left.png');
        expect(posterName(parseArgs(['--poster', 'full', '--viewport', '960x640', '--lang', 'ja', '--reduced-motion']), 'soft'))
            .toBe('poster-full-soft@960x640.ja.rm.png');
        expect(SCRIPT_POSTER_LAYOUTS).toEqual([...POSTER_LAYOUTS]);
        expect(() => parseArgs(['--poster', 'paper', '--entry', 'slow'])).toThrow('--poster takes no --player, --slide, --entry or --case');
        expect(() => parseArgs(['--poster', 'paper', '--case', 'standard'])).toThrow('--poster takes no --player, --slide, --entry or --case');
    });

    it('shoots the poster page with --poster-page', () => {
        const opts = parseArgs(['--poster-page', 'full_final', '--viewport', '960x640', '--lang', 'en', '--forced-colors']);
        expect(posterPageUrl(opts)).toBe('http://localhost:5173/?view=design&lang=en&posterPage=full_final');
        expect(posterPageName(opts)).toBe('poster-page-full_final@960x640.en.fc.png');
        expect(posterPageName(parseArgs(['--poster-page', 'phrase_fallback']))).toBe('poster-page-phrase_fallback.png');
        expect(posterPageName(parseArgs(['--poster-page', 'full_final', '--keys', 'Tab,Tab,Enter']))).toBe('poster-page-full_final-TabTabEnter.png');
        expect(posterPageName(parseArgs(['--poster-page', 'full_final', '--keys', 'Shift+Tab,Space']))).toBe('poster-page-full_final-ShiftTabSpace.png');
        expect(SCRIPT_POSTER_PAGE_CASES).toEqual([...POSTER_PAGE_CASES]);
        expect(() => parseArgs(['--poster-page', 'phrase_only'])).toThrow('--poster-page is one of full_final, phrase_fallback, standard');
        expect(posterPageName(parseArgs(['--poster-page', 'standard']))).toBe('poster-page-standard.png');
        expect(() => parseArgs(['--poster-page', 'full_final', '--poster', 'full'])).toThrow('--poster-page takes no --poster, --player, --slide, --entry or --case');
        expect(() => parseArgs(['--poster-page', 'full_final', '--keys', 'Tab,F5'])).toThrow('--keys takes Tab, Shift+Tab, Enter, Space, Escape, ArrowLeft, ArrowRight');
        expect(() => parseArgs(['--keys', 'Tab'])).toThrow('--keys needs --poster-page');
    });

    it('opens the poster picker on a tab with --picker, its lists answered as --picker-answer says', () => {
        expect(PICKER_TABS).toEqual(['photos', 'sentences']);
        expect(PICKER_ANSWERS).toEqual(['ok', 'empty', 'error', 'slow']);
        const opts = parseArgs(['--poster-page', 'full_final', '--picker', 'sentences', '--keys', 'ArrowLeft,ArrowRight', '--viewport', '960x640']);
        expect(opts.picker).toBe('sentences');
        expect(opts.pickerAnswer).toBe('ok');
        expect(posterPageName(opts)).toBe('poster-page-full_final-picker-sentences-ArrowLeftArrowRight@960x640.png');
        expect(posterPageName(parseArgs(['--poster-page', 'full_final', '--picker', 'photos', '--picker-answer', 'error', '--forced-colors'])))
            .toBe('poster-page-full_final-picker-photos-error.fc.png');
        expect(() => parseArgs(['--picker', 'photos'])).toThrow('--picker needs --poster-page');
        expect(() => parseArgs(['--poster-page', 'full_final', '--picker', 'videos'])).toThrow('--picker is one of photos, sentences');
        expect(() => parseArgs(['--poster-page', 'full_final', '--picker-answer', 'empty'])).toThrow('--picker-answer needs --picker');
        expect(() => parseArgs(['--poster-page', 'full_final', '--picker', 'photos', '--picker-answer', 'late'])).toThrow('--picker-answer is one of ok, empty, error, slow');
    });

    it('emulates forced colours with --forced-colors in every mode, named .fc after .rm', () => {
        expect(parseArgs([]).forcedColors).toBe(false);
        expect(pageOptions(parseArgs([]))).not.toHaveProperty('forcedColors');
        expect(pageOptions(parseArgs(['--forced-colors'])).forcedColors).toBe('active');
        expect(shotName(parseArgs(['--forced-colors', '--reduced-motion']), 'full_final', 'cover')).toBe('full_final-cover.rm.fc.png');
        expect(playerName(parseArgs(['--player', '--slide', 'cover', '--forced-colors']))).toBe('player-full_final-cover.fc.png');
        expect(entryName(parseArgs(['--entry', 'shown', '--forced-colors', '--lang', 'en']))).toBe('entry-shown.en.fc.png');
        expect(posterName(parseArgs(['--poster', 'full', '--forced-colors', '--reduced-motion']), 'soft')).toBe('poster-full-soft.rm.fc.png');
    });

    it('checks the poster foot against the fit\'s FOOT line, allowing half a pixel', () => {
        expect(POSTER_FOOT).toBe(POSTER.FOOT);
        expect(footTopProblem(POSTER.FOOT)).toBeNull();
        expect(footTopProblem(POSTER.FOOT + 20)).toBeNull();
        expect(footTopProblem(POSTER.FOOT - 0.5)).toBeNull();
        expect(footTopProblem(POSTER.FOOT - 0.6)).toMatch(/above POSTER\.FOOT \(430\)/);
        expect(footTopProblem(Number.NaN)).toMatch(/not found/);
    });

    it('checks that drawn rows end at FOOT − PAD − GAP, allowing a pixel', () => {
        expect(POSTER_ROWS_BOTTOM).toBe(POSTER.FOOT - POSTER.PAD - POSTER.GAP);
        expect(rowsBottomProblem(POSTER_ROWS_BOTTOM)).toBeNull();
        expect(rowsBottomProblem(POSTER_ROWS_BOTTOM - 1)).toBeNull();
        expect(rowsBottomProblem(POSTER_ROWS_BOTTOM + 1)).toBeNull();
        // A row that wrapped in the measurer only: the block sits a row (about 30 px) too high.
        expect(rowsBottomProblem(POSTER_ROWS_BOTTOM - 29.75)).toMatch(/not measured as drawn/);
        expect(rowsBottomProblem(Number.NaN)).toMatch(/not found/);
    });

    it('checks that her words stay inside the poster and above the foot, allowing half a pixel', () => {
        expect(POSTER_W).toBe(POSTER.W);
        const inside = { left: POSTER.M, top: POSTER.M, right: POSTER.W - POSTER.M, bottom: POSTER.FOOT - POSTER.PAD - POSTER.GAP };
        expect(textInsideProblem(inside)).toBeNull();
        expect(textInsideProblem({ ...inside, top: -0.5, bottom: POSTER.FOOT + 0.5 })).toBeNull();
        expect(textInsideProblem({ ...inside, top: -115 })).toMatch(/top edge at -115\.00 px/);
        expect(textInsideProblem({ ...inside, bottom: 1139 })).toMatch(/bottom edge at 1139\.00 px \(foot 430\)/);
        expect(textInsideProblem({ ...inside, left: -3, right: POSTER.W + 3 })).toMatch(/left edge at -3\.00 px, right edge at 451\.00 px \(poster 448\)/);
        expect(textInsideProblem(null)).toMatch(/not found/);
        expect(textInsideProblem({ ...inside, top: Number.NaN })).toMatch(/not found/);
    });

    it('knows which variants the paper layout cannot hold, and checks the layout that was drawn', () => {
        // The list is the estimate's answer too (the shooter itself measures in the real fonts).
        const unfit = Object.keys(POSTER_VARIANTS).filter((name) => {
            const v = POSTER_VARIANTS[name]();
            return !posterFits(v, estimateMeasure(posterNickname(v))).paper.fits;
        });
        expect([...PAPER_UNFIT_VARIANTS].sort()).toEqual([...unfit].sort());
        expect(PAPER_BY_MEASURE_VARIANTS).toEqual(['text-latin']);
        expect(Object.keys(POSTER_VARIANTS)).toContain('text-latin');
        // Full-bleed asked for: full-bleed drawn.
        expect(shownLayoutProblem('face-left', 'full', 'full', true)).toBeNull();
        expect(shownLayoutProblem('text-run', 'full', 'full', true)).toBeNull();
        expect(shownLayoutProblem('face-left', 'full', 'paper', true)).toMatch(/full-bleed was asked for/);
        // Paper asked for: paper for a sentence it holds, full-bleed for one it cannot, either for the Latin run.
        expect(shownLayoutProblem('text-longest', 'paper', 'paper', true)).toBeNull();
        expect(shownLayoutProblem('text-longest', 'paper', 'full', true)).toMatch(/refused a sentence it should hold/);
        expect(shownLayoutProblem('text-run', 'paper', 'full', true)).toBeNull();
        expect(shownLayoutProblem('text-prolonged', 'paper', 'paper', true)).toMatch(/a sentence it cannot hold/);
        expect(shownLayoutProblem('text-latin', 'paper', 'paper', true)).toBeNull();
        expect(shownLayoutProblem('text-latin', 'paper', 'full', true)).toBeNull();
        // Whatever was drawn, its own fit must say her words are whole.
        expect(shownLayoutProblem('text-run', 'paper', 'full', false)).toMatch(/do not fit/);
        expect(shownLayoutProblem('face-left', 'paper', null, false)).toMatch(/not found/);
    });

    it('refuses an unknown language and the removed --out', () => {
        expect(() => parseArgs(['--lang', 'fr'])).toThrow(/--lang is one of zh-TW, en, ja, zh-CN, yue/);
        expect(() => parseArgs(['--lang'])).toThrow(/needs a value/);
        expect(() => parseArgs(['--out', 'x'])).toThrow(/unknown option/);
    });

    it('shoots a personal poster variant', () => {
        const opts = parseArgs(['--personal', 'nine', '--lang', 'en']);
        expect(personalUrl(opts)).toBe('http://localhost:5173/?view=design&lang=en&personal=nine');
        expect(personalName(opts)).toBe('personal-nine.en.png');
        expect(personalName(parseArgs(['--personal', 'together']))).toBe('personal-together.png');
        expect(() => parseArgs(['--personal', 'nope'])).toThrow('--personal is one of');
        expect(() => parseArgs(['--personal', 'nine', '--poster', 'full'])).toThrow('--personal takes no');
        expect(() => parseArgs(['--personal', 'nine', '--poster-style', 'year_map'])).toThrow('--personal takes no --poster, --poster-style,');
    });

    it('fails a personal shot that does not fit or has a row outside the poster', () => {
        const box = { width: 448, height: 560 };
        const inside = { name: 'personal-line', top: 100, left: 120, right: 420, bottom: 120 };
        expect(personalProblem('true', [inside], box)).toBeNull();
        expect(personalProblem('true', [{ ...inside, right: 448.5 }], box)).toBeNull();
        expect(personalProblem('false', [inside], box)).toBe('the poster says it does not fit (data-fits="false")');
        expect(personalProblem(null, [inside], box)).toBe('the poster says it does not fit (data-fits="null")');
        expect(personalProblem('true', [{ ...inside, right: 449 }], box)).toBe('personal-line outside the poster');
        expect(personalProblem('true', [{ ...inside, top: -1 }, { ...inside, name: 'personal-date', bottom: 561 }], box))
            .toBe('personal-line, personal-date outside the poster');
    });

    it('knows the same personal variants as the gallery', () => {
        expect([...SCRIPT_PERSONAL_VARIANTS]).toEqual([...PERSONAL_VARIANT_NAMES]);
    });
});
