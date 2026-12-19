#!/usr/bin/env node
/**
 * Photographs recap 2.0 slides from the dev-only gallery (`SlideGallery.tsx`), so a slide author
 * can look at a slide for every fixture case (and named variant) that has it. The list comes from the gallery's index
 * on the design page (`?view=design`, `#recap-gallery`); each slide is shot from its own page.
 *
 * It starts nothing itself: run the dev server first (`npm run dev -- --port 5173 --strictPort`).
 *
 *   npm run shoot:recap -- [--base http://localhost:5173] [--case <case>] [--slide <key>]
 *                          [--viewport <W>x<H>] [--stage fit] [--lang <code>] [--at <ms>] [--call <state>]
 *                          [--reduced-motion]
 *   npm run shoot:recap -- --player --slide <key> [--case <case>] [--focus prev|next] [--lang <code>]
 *   npm run shoot:recap -- --entry shown|slow|verySlow|failed [--viewport <W>x<H>] [--lang <code>] [--reduced-motion]
 *   npm run shoot:recap -- --opening o1_stars|o2_titles [--roster <n>] [--stage fit] [--viewport <W>x<H>] [--lang <code>]
 *   npm run shoot:recap -- --poster full|paper [--viewport <W>x<H>] [--lang <code>] [--reduced-motion]
 *   npm run shoot:recap -- --poster-style title_page|year_map|twelve_months [--viewport <W>x<H>] [--lang <code>] [--reduced-motion] [--forced-colors]
 *   npm run shoot:recap -- --poster-page full_final|phrase_fallback|standard [--keys <key>,<key>…] [--viewport <W>x<H>] [--lang <code>]
 *                          [--picker photos|sentences [--picker-answer ok|empty|error|slow]]
 *   npm run shoot:recap -- --personal <variant> [--lang <code>] [--forced-colors]
 *   (every form also takes --forced-colors)
 *
 * Each (case, slide) the index lists, narrowed by --case / --slide, is saved as
 * `frontend/.recap-shots/<case>-<key>.png` (the only place it writes): the bare 1280 × 800 layer. With --stage fit the slide is shown
 * through RecapStage filling a window of --viewport (default 1280x800), the whole window is saved,
 * and the name gains `@<W>x<H>`; a non-default --viewport alone also adds it. --lang (zh-TW, the
 * reference's language, by default; en, ja, zh-CN, yue) is passed as `&lang=` to every page, and a
 * language other than the default adds `.<lang>` before `.png`. --at <ms> draws each slide playing
 * with its own clock held at that time (`&at=`) and adds `-at<ms>` after the key, so a played-out
 * state (months one at a time) can be looked at. A slide with no clock of its own is then drawn not
 * still either: its entrance motion runs from page load, so use --at only on a slide with a clock. --call <state>
 * (playing, paused, ended, failed) holds the voice slide's call at that state (`&call=`, drawn without sound) and adds
 * `-call-<state>` after the key. --reduced-motion shoots with `prefers-reduced-motion: reduce`
 * emulated, so a slide with a looping ambience (the voice slide's rings) gives the same picture
 * every time; the name gains `.rm` just before `.png`. In full:
 * `<case>-<key>[-at<ms>][-call-<state>][@<W>x<H>][.<lang>][.rm][.fc].png`. When nothing matches
 * (no slide registered yet), the index itself is saved as `gallery.png`, and the exit
 * code is 1 if --case or --slide asked for something.
 *
 * --player shoots the real player instead (`&player=<key>`): the case (full_final by default)
 * playing, paused at the first slide --slide names (required), drawn complete, with the player's
 * chrome over it (progress bar, step zones, Pause, Close) in a window of --viewport. --focus
 * prev|next then presses Tab until that step zone has keyboard focus, so its focus ring shows.
 * Saved as `player-<case>-<key>[-focus-<zone>][@<W>x<H>][.<lang>][.rm][.fc].png` (the whole window).
 *
 * --entry <stage> shoots the recap's member wait ("choosing photos", `RecapPreparing`) held at that
 * stage (`&recapEntry=<stage>`), or `failed`: the member load's timeout card with Retry and Back
 * that can follow the wait, over the recap's atmosphere in a window of --viewport. It takes no
 * --player, --slide or --case. Saved as `entry-<stage>[@<W>x<H>][.<lang>][.rm][.fc].png` (the whole window).
 *
 * --opening <key> shoots one slide of the multi-member opening, drawn still: the fixture's own
 * overview, or a generated roster of --roster <n> members (2 to 200). It takes no --poster,
 * --poster-page, --player, --slide, --entry or --case. Saved as
 * `opening-<key>[-r<n>][@<W>x<H>][.<lang>][.rm][.fc].png` (the 1280 × 800 layer, or the whole
 * window with --stage fit).
 *
 * --poster <layout> shoots the year poster gallery (`&poster=<layout>`): every variant its index
 * links (`a[data-poster-shot]`), each from its own page (`&variant=<name>`) once its picture is
 * settled (`data-ready`: the soft bitmap ready or failed), the poster in its frame
 * only. Each shot also checks, in the real fonts, that the foot's top is not above `POSTER.FOOT`
 * (the line `fitPoster` keeps the text above): the measured top is printed, and the run fails when
 * it is more than half a pixel above. On a full-bleed poster whose text is in rows, it also checks
 * that the drawn rows end at `FOOT − PAD − GAP` within a pixel (rows measured as they are drawn:
 * a row that wraps in the measurer but not on the poster leaves a band above the foot); the
 * rows' size and bottom are printed. Each shot also checks that her words lie inside the poster and
 * above the foot (`textInsideProblem`), so a text too long for its layout is reported, not only
 * cut. A sentence the paper layout cannot hold is drawn full-bleed in the paper run too, as the
 * page draws it: the shot keeps the name of the layout asked for, a line says which layout was
 * drawn, and `shownLayoutProblem` checks that it is the expected one. It takes no --player,
 * --slide, --entry or --case. Saved as
 * `poster-<layout>-<variant>[@<W>x<H>][.<lang>][.rm][.fc].png`.
 *
 * --poster-style <style> shoots the member poster styles beside the Sentence one
 * (`&posterStyle=<style>`: the Title page, the Year map or Twelve months): every variant its index
 * links (`a[data-poster-style-shot]`), each from its own page (`&variant=<name>`), the poster in
 * its frame only. Each shot also checks, in the real fonts, that every block the style draws
 * (`data-poster-block`) lies inside the poster and above the foot's top as drawn
 * (`blocksProblem`); the foot's measured top is printed, and the run fails when a block leaves its
 * place. It takes no --poster, --poster-page, --player, --slide, --entry or --case. Saved as
 * `poster-style-<style>-<variant>[@<W>x<H>][.<lang>][.rm][.fc].png`.
 *
 * --poster-page <case> shoots the year poster page (`&posterPage=<case>`, a case with a poster) as
 * the end of the story opens it, in a window of --viewport. --keys presses those keys first (Tab,
 * Shift+Tab, Enter, Space, Escape, comma-separated), so a focus ring or a press's result shows; it
 * needs --poster-page. It takes no --poster, --player, --slide, --entry or --case. Saved as
 * `poster-page-<case>[-<keys>][@<W>x<H>][.<lang>][.rm][.fc].png` (the whole window; the keys
 * joined without their `+`).
 *
 * --picker photos|sentences (with --poster-page) opens the page's "Pick…" dialog on that tab
 * before the keys. The design page has no backend, so this tool alone (with Playwright's
 * `page.route`; no product code knows about it) answers the dialog's two list routes from the
 * case's own `poster.photos` / `poster.sentences` in the contract fixture (one page; the
 * sentence filter `q` applied as a plain substring), gives every thumbnail (`/api/content/thumb/…`)
 * a placeholder picture and the media meta batch no rows. --picker-answer shows the lists' other
 * states instead: `empty` (no items), `error` (a 503) or `slow` (no answer, the loading state).
 * The name gains `-picker-<tab>[-<answer>]` after the case.
 *
 * --personal <variant> shoots the personal year poster (`&personal=<variant>`) alone; it takes no
 * other page option; saved as personal-<variant>[@<W>x<H>][.<lang>][.rm][.fc].png. The run fails
 * when the poster's own fit says it does not fit (`data-fits="false"`) or a row's text leaves the
 * poster box (`personalProblem`).
 *
 * --forced-colors shoots with `forced-colors: active` emulated (Windows High Contrast), in every
 * mode; the name gains `.fc` after `.rm`.
 *
 * Headless Chromium from @playwright/test (browsers already installed; nothing is downloaded).
 */
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const DEFAULT_BASE = 'http://localhost:5173';
const DEFAULT_VIEWPORT = { width: 1280, height: 800 };
const TIMEOUT_MS = 60_000;
/** The UI languages (`SUPPORTED_LANGUAGES`); the default is the reference's own. */
export const LANGS = ['zh-TW', 'en', 'ja', 'zh-CN', 'yue'];
const DEFAULT_LANG = 'zh-TW';
/** The voice call states the gallery can hold (`CALL_SHOT_STATES` in `slides/kit/callShot.ts`). */
export const CALLS = ['playing', 'paused', 'ended', 'failed'];
/** The player's step zones (`data-recap-zone` in `RecapPlayer.tsx`). */
export const ZONES = ['prev', 'next'];
/** The member wait's stages (`ENTRY_SHOT_STAGES` in `src/features/memories/recap/gallery.ts`). */
export const ENTRY_STAGES = ['shown', 'slow', 'verySlow', 'failed'];
/** The opening slides `--opening` can shoot (`OPENING_SHOT_KEYS` in `gallery.ts`). */
export const OPENING_KEYS = ['o1_stars', 'o2_titles'];
/** The year poster's layouts (`POSTER_LAYOUTS` in `src/features/memories/recap/gallery.ts`). */
export const POSTER_LAYOUTS = ['full', 'paper'];
/** The member poster styles the style gallery draws (`POSTER_STYLE_SHOTS` in `src/features/memories/recap/gallery.ts`). */
export const POSTER_STYLE_SHOTS = ['title_page', 'year_map', 'twelve_months'];
/** `POSTER.FOOT` of `src/features/memories/recap/poster/fitPoster.ts`: the foot may not start above it. */
export const POSTER_FOOT = 430;
/** How far above `POSTER_FOOT` the foot's measured top may be (rounding). */
const FOOT_SLACK_PX = 0.5;
/** Where a full-bleed poster's rows end: `POSTER.FOOT − POSTER.PAD − POSTER.GAP` of `fitPoster.ts`. */
export const POSTER_ROWS_BOTTOM = 410;
/** How far the drawn rows' bottom may sit from `POSTER_ROWS_BOTTOM` (rounding). */
const ROWS_SLACK_PX = 1;
/** `POSTER.W` of `fitPoster.ts`: the poster's width in its own px. */
export const POSTER_W = 448;
/** How far past an edge her words' measured box may reach (rounding). */
const TEXT_SLACK_PX = 0.5;
/**
 * Variants whose sentence the paper layout cannot hold (`galleryVariants.ts`; the estimate agrees,
 * `shootRecapGallery.test.ts`): drawn full-bleed whatever layout is asked for.
 */
export const PAPER_UNFIT_VARIANTS = ['text-run', 'text-prolonged'];
/** Variants whose paper fit only the real fonts decide (a run of Latin letters): either layout passes. */
export const PAPER_BY_MEASURE_VARIANTS = ['text-latin'];
/** The case the player is shot on when --case is not given. */
const PLAYER_CASE = 'full_final';
/** The cases the poster page is shot on (`POSTER_PAGE_CASES` in `src/features/memories/recap/gallery.ts`). */
export const POSTER_PAGE_CASES = ['full_final', 'phrase_fallback', 'standard'];
/** The personal poster's gallery variants (`PERSONAL_VARIANT_NAMES` in `src/features/memories/recap/personal/personalVariants.ts`). */
export const PERSONAL_VARIANTS = ['two-four', 'nine', 'single', 'long-names', 'long-merged', 'widest', 'single-long', 'together'];
/** The keys --keys may press, and what Playwright calls each. */
const KEYS = {
    Tab: 'Tab', 'Shift+Tab': 'Shift+Tab', Enter: 'Enter', Space: ' ', Escape: 'Escape', ArrowLeft: 'ArrowLeft', ArrowRight: 'ArrowRight',
};
/** The poster picker's tabs (`--picker`), in the dialog's order. */
export const PICKER_TABS = ['photos', 'sentences'];
/** How the routed picker lists answer (`--picker-answer`). */
export const PICKER_ANSWERS = ['ok', 'empty', 'error', 'slow'];
/** The contract fixture the picker's lists are answered from. */
const FIXTURE = new URL('../src/features/memories/recap/__fixtures__/contract/recap_v8.json', import.meta.url);

/** The name suffix for the emulated media: `.rm` (reduced motion), then `.fc` (forced colours). */
function emulated(opts) {
    return `${opts.reducedMotion ? '.rm' : ''}${opts.forcedColors ? '.fc' : ''}`;
}

/** Command-line options; throws on an unknown or malformed one. */
export function parseArgs(argv) {
    const opts = {
        base: DEFAULT_BASE, case: null, slide: null, viewport: { ...DEFAULT_VIEWPORT }, fit: false, lang: DEFAULT_LANG, at: null, call: null,
        reducedMotion: false, player: false, focus: null, entry: null, poster: null, posterStyle: null, posterPage: null, forcedColors: false, keys: [],
        picker: null, pickerAnswer: 'ok', opening: null, roster: null, personal: null,
    };
    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i];
        const value = () => {
            const v = argv[i + 1];
            if (v === undefined || v.startsWith('--')) throw new Error(`${arg} needs a value`);
            i += 1;
            return v;
        };
        if (arg === '--base') opts.base = value().replace(/\/+$/, '');
        else if (arg === '--case') opts.case = value();
        else if (arg === '--slide') opts.slide = value();
        else if (arg === '--viewport') {
            const m = /^(\d+)x(\d+)$/.exec(value());
            if (!m) throw new Error('--viewport is <W>x<H>, e.g. 960x640');
            opts.viewport = { width: Number(m[1]), height: Number(m[2]) };
        } else if (arg === '--stage') {
            const v = value();
            if (v !== 'fit') throw new Error('--stage takes only "fit"');
            opts.fit = true;
        } else if (arg === '--lang') {
            const v = value();
            if (!LANGS.includes(v)) throw new Error(`--lang is one of ${LANGS.join(', ')}`);
            opts.lang = v;
        } else if (arg === '--at') {
            const v = value();
            if (!/^\d+$/.test(v)) throw new Error('--at is a whole number of milliseconds, e.g. 4500');
            opts.at = Number(v);
        } else if (arg === '--call') {
            const v = value();
            if (!CALLS.includes(v)) throw new Error(`--call is one of ${CALLS.join(', ')}`);
            opts.call = v;
        } else if (arg === '--reduced-motion') opts.reducedMotion = true;
        else if (arg === '--player') opts.player = true;
        else if (arg === '--focus') {
            const v = value();
            if (!ZONES.includes(v)) throw new Error(`--focus is one of ${ZONES.join(', ')}`);
            opts.focus = v;
        } else if (arg === '--entry') {
            const v = value();
            if (!ENTRY_STAGES.includes(v)) throw new Error(`--entry is one of ${ENTRY_STAGES.join(', ')}`);
            opts.entry = v;
        } else if (arg === '--opening') {
            const v = value();
            if (!OPENING_KEYS.includes(v)) throw new Error(`--opening is one of ${OPENING_KEYS.join(', ')}`);
            opts.opening = v;
        } else if (arg === '--roster') {
            const v = value();
            if (!/^\d+$/.test(v) || Number(v) < 2 || Number(v) > 200) throw new Error('--roster is a whole number from 2 to 200');
            opts.roster = Number(v);
        } else if (arg === '--poster') {
            const v = value();
            if (!POSTER_LAYOUTS.includes(v)) throw new Error(`--poster is one of ${POSTER_LAYOUTS.join(', ')}`);
            opts.poster = v;
        } else if (arg === '--poster-style') {
            const v = value();
            if (!POSTER_STYLE_SHOTS.includes(v)) throw new Error(`--poster-style is one of ${POSTER_STYLE_SHOTS.join(', ')}`);
            opts.posterStyle = v;
        } else if (arg === '--poster-page') {
            const v = value();
            if (!POSTER_PAGE_CASES.includes(v)) throw new Error(`--poster-page is one of ${POSTER_PAGE_CASES.join(', ')}`);
            opts.posterPage = v;
        } else if (arg === '--personal') {
            const v = value();
            if (!PERSONAL_VARIANTS.includes(v)) throw new Error(`--personal is one of ${PERSONAL_VARIANTS.join(', ')}`);
            opts.personal = v;
        } else if (arg === '--keys') {
            const keys = value().split(',');
            if (keys.some((k) => !(k in KEYS))) throw new Error(`--keys takes ${Object.keys(KEYS).join(', ')}`);
            opts.keys = keys;
        } else if (arg === '--picker') {
            const v = value();
            if (!PICKER_TABS.includes(v)) throw new Error(`--picker is one of ${PICKER_TABS.join(', ')}`);
            opts.picker = v;
        } else if (arg === '--picker-answer') {
            const v = value();
            if (!PICKER_ANSWERS.includes(v)) throw new Error(`--picker-answer is one of ${PICKER_ANSWERS.join(', ')}`);
            opts.pickerAnswer = v;
        } else if (arg === '--forced-colors') opts.forcedColors = true;
        else throw new Error(`unknown option ${arg}`);
    }
    if (opts.picker !== null && opts.posterPage === null) throw new Error('--picker needs --poster-page');
    if (opts.pickerAnswer !== 'ok' && opts.picker === null) throw new Error('--picker-answer needs --picker');
    if (opts.roster !== null && opts.opening === null) throw new Error('--roster needs --opening');
    if (opts.opening !== null && (opts.poster !== null || opts.posterStyle !== null || opts.posterPage !== null || opts.player || opts.slide !== null || opts.entry !== null || opts.case !== null)) {
        throw new Error('--opening takes no --poster, --poster-style, --poster-page, --player, --slide, --entry or --case');
    }
    if (opts.posterPage !== null && (opts.poster !== null || opts.player || opts.slide !== null || opts.entry !== null || opts.case !== null)) {
        throw new Error('--poster-page takes no --poster, --player, --slide, --entry or --case');
    }
    if (opts.keys.length > 0 && opts.posterPage === null) throw new Error('--keys needs --poster-page');
    if (opts.personal !== null && (opts.poster !== null || opts.posterStyle !== null || opts.posterPage !== null || opts.opening !== null || opts.player || opts.slide !== null || opts.entry !== null || opts.case !== null)) {
        throw new Error('--personal takes no --poster, --poster-style, --poster-page, --opening, --player, --slide, --entry or --case');
    }
    if (opts.posterStyle !== null && (opts.poster !== null || opts.posterPage !== null || opts.player || opts.slide !== null || opts.entry !== null || opts.case !== null)) {
        throw new Error('--poster-style takes no --poster, --poster-page, --player, --slide, --entry or --case');
    }
    if (opts.poster !== null && (opts.player || opts.slide !== null || opts.entry !== null || opts.case !== null)) {
        throw new Error('--poster takes no --player, --slide, --entry or --case');
    }
    if (opts.entry !== null && (opts.player || opts.slide !== null || opts.case !== null)) {
        throw new Error('--entry takes no --player, --slide or --case');
    }
    if (opts.player && !opts.slide) throw new Error('--player needs --slide <key>');
    if (opts.focus !== null && !opts.player) throw new Error('--focus needs --player');
    return opts;
}

/** The single-slide page of the gallery. */
export function shotUrl(opts, recapCase, key) {
    const q = new URLSearchParams({ view: 'design', lang: opts.lang, recap: recapCase, slide: key });
    if (opts.fit) q.set('stage', 'fit');
    if (opts.at !== null) q.set('at', String(opts.at));
    if (opts.call !== null) q.set('call', opts.call);
    return `${opts.base}/?${q}`;
}

/** The player page of the gallery: the case paused at the slide --slide names. */
export function playerUrl(opts) {
    const q = new URLSearchParams({ view: 'design', lang: opts.lang, recap: opts.case ?? PLAYER_CASE, player: opts.slide });
    return `${opts.base}/?${q}`;
}

/** `player-<case>-<key>[-focus-<zone>][@<W>x<H>][.<lang>][.rm][.fc].png`. */
export function playerName(opts) {
    const { width, height } = opts.viewport;
    const sized = width !== DEFAULT_VIEWPORT.width || height !== DEFAULT_VIEWPORT.height;
    const lang = opts.lang === DEFAULT_LANG ? '' : `.${opts.lang}`;
    const focus = opts.focus === null ? '' : `-focus-${opts.focus}`;
    const rm = emulated(opts);
    return `player-${opts.case ?? PLAYER_CASE}-${opts.slide}${focus}${sized ? `@${width}x${height}` : ''}${lang}${rm}.png`;
}

/** Shoot the player page; false when it could not be drawn or the zone not focused. */
async function shootPlayer(page, opts, outDir) {
    await page.goto(playerUrl(opts), { waitUntil: 'domcontentloaded' });
    const shown = page.locator('[data-testid="recap-gallery-player"][data-ready="true"], [data-testid="recap-gallery-missing"]');
    await shown.first().waitFor({ state: 'attached' });
    if (await page.locator('[data-testid="recap-gallery-missing"]').count()) {
        console.error(`player / ${opts.slide}: the gallery could not render it`);
        return false;
    }
    await settle(page);
    if (opts.focus !== null) {
        // Real Tab presses, so the zone matches :focus-visible as it does for a keyboard user.
        let focused = false;
        for (let i = 0; i < 30 && !focused; i += 1) {
            await page.keyboard.press('Tab');
            focused = await page.evaluate((zone) => document.activeElement?.getAttribute('data-recap-zone') === zone, opts.focus);
        }
        if (!focused) {
            console.error(`player / ${opts.slide}: the ${opts.focus} zone never took focus`);
            return false;
        }
        await settle(page);
    }
    const file = path.join(outDir, playerName(opts));
    await page.screenshot({ path: file });
    console.info(file);
    return true;
}

/** The member wait page: `RecapPreparing` held at the stage --entry names. */
export function entryUrl(opts) {
    return `${opts.base}/?${new URLSearchParams({ view: 'design', lang: opts.lang, recapEntry: opts.entry })}`;
}

/** `entry-<stage>[@<W>x<H>][.<lang>][.rm][.fc].png`, by the same size, language and `.rm` rules as `playerName`. */
export function entryName(opts) {
    const { width, height } = opts.viewport;
    const sized = width !== DEFAULT_VIEWPORT.width || height !== DEFAULT_VIEWPORT.height;
    const lang = opts.lang === DEFAULT_LANG ? '' : `.${opts.lang}`;
    const rm = emulated(opts);
    return `entry-${opts.entry}${sized ? `@${width}x${height}` : ''}${lang}${rm}.png`;
}

/** Shoot the member wait page (the whole window). */
async function shootEntry(page, opts, outDir) {
    await page.goto(entryUrl(opts), { waitUntil: 'domcontentloaded' });
    await page.locator('[data-testid="recap-gallery-entry"][data-ready="true"]').waitFor({ state: 'attached' });
    await settle(page);
    const file = path.join(outDir, entryName(opts));
    await page.screenshot({ path: file });
    console.info(file);
}

/** An opening slide's page: the fixture's overview, or a generated roster of --roster members. */
export function openingUrl(opts) {
    const params = new URLSearchParams({ view: 'design', lang: opts.lang, recapOpening: opts.opening });
    if (opts.roster !== null) params.set('roster', String(opts.roster));
    if (opts.fit) params.set('stage', 'fit');
    return `${opts.base}/?${params}`;
}

/** `opening-<key>[-r<n>][@<W>x<H>][.<lang>][.rm][.fc].png`, by the same size, language and `.rm` rules as `entryName`. */
export function openingName(opts) {
    const { width, height } = opts.viewport;
    // Like `shotName`: a fit shot always carries its size.
    const sized = opts.fit || width !== DEFAULT_VIEWPORT.width || height !== DEFAULT_VIEWPORT.height;
    const lang = opts.lang === DEFAULT_LANG ? '' : `.${opts.lang}`;
    const roster = opts.roster === null ? '' : `-r${opts.roster}`;
    return `opening-${opts.opening}${roster}${sized ? `@${width}x${height}` : ''}${lang}${emulated(opts)}.png`;
}

/** Shoot one opening slide: the 1280 × 800 layer, or the whole window with --stage fit. */
async function shootOpening(page, opts, outDir) {
    await page.goto(openingUrl(opts), { waitUntil: 'domcontentloaded' });
    const single = page.locator('[data-testid="recap-gallery-single"]');
    await single.waitFor({ state: 'attached' });
    await settle(page);
    const file = path.join(outDir, openingName(opts));
    if (opts.fit) await page.screenshot({ path: file });
    else await single.screenshot({ path: file });
    console.info(file);
}

/** The poster gallery in the shot's language: the layout's index, or one variant's page. */
export function posterUrl(opts, variant) {
    const q = new URLSearchParams({ view: 'design', lang: opts.lang, poster: opts.poster });
    if (variant) q.set('variant', variant);
    return `${opts.base}/?${q}`;
}

/** `poster-<layout>-<variant>[@<W>x<H>][.<lang>][.rm][.fc].png`, by the same size, language and `.rm` rules as `entryName`. */
export function posterName(opts, variant) {
    const { width, height } = opts.viewport;
    const sized = width !== DEFAULT_VIEWPORT.width || height !== DEFAULT_VIEWPORT.height;
    const lang = opts.lang === DEFAULT_LANG ? '' : `.${opts.lang}`;
    const rm = emulated(opts);
    return `poster-${opts.poster}-${variant}${sized ? `@${width}x${height}` : ''}${lang}${rm}.png`;
}

/** The style gallery in the shot's language: the style's index, or one variant's page. */
export function posterStyleUrl(opts, variant) {
    const q = new URLSearchParams({ view: 'design', lang: opts.lang, posterStyle: opts.posterStyle });
    if (variant) q.set('variant', variant);
    return `${opts.base}/?${q}`;
}

/** `poster-style-<style>-<variant>[@<W>x<H>][.<lang>][.rm][.fc].png`, by the rules of `posterName`. */
export function posterStyleName(opts, variant) {
    const { width, height } = opts.viewport;
    const sized = width !== DEFAULT_VIEWPORT.width || height !== DEFAULT_VIEWPORT.height;
    const lang = opts.lang === DEFAULT_LANG ? '' : `.${opts.lang}`;
    return `poster-style-${opts.posterStyle}-${variant}${sized ? `@${width}x${height}` : ''}${lang}${emulated(opts)}.png`;
}

/**
 * Blocks (`data-poster-block`, measured from the poster's top-left) that reach past the poster or
 * below the foot's top, allowing half a pixel; null when every block is inside.
 */
export function blocksProblem(blocks, footTop) {
    const out = blocks.filter((b) => b.top < -FOOT_SLACK_PX || b.left < -FOOT_SLACK_PX || b.right > POSTER_W + FOOT_SLACK_PX || b.bottom > footTop + FOOT_SLACK_PX);
    return out.length ? `${out.map((b) => b.name).join(', ')} past the poster or into the foot` : null;
}

/** Shoot every variant the style's index links; false when one could not be drawn or a block leaves its place. */
async function shootPosterStyles(page, opts, outDir) {
    await page.goto(posterStyleUrl(opts), { waitUntil: 'domcontentloaded' });
    await page.locator('[data-testid="recap-gallery-poster-styles"]').waitFor({ state: 'attached' });
    const variants = await page.$$eval('a[data-poster-style-shot]', (els) => els.map((el) => el.getAttribute('data-variant')));
    let ok = variants.length > 0;
    if (!ok) console.error(`poster style / ${opts.posterStyle}: the index lists no variant`);
    for (const variant of variants) {
        await page.goto(posterStyleUrl(opts, variant), { waitUntil: 'domcontentloaded' });
        const shown = page.locator('[data-testid="recap-gallery-poster-style"][data-ready="true"], [data-testid="recap-gallery-missing"]');
        await shown.first().waitFor({ state: 'attached' });
        if (await page.locator('[data-testid="recap-gallery-missing"]').count()) {
            console.error(`poster style / ${opts.posterStyle} / ${variant}: the gallery could not render it`);
            ok = false;
            continue;
        }
        await settle(page);
        const file = path.join(outDir, posterStyleName(opts, variant));
        await page.locator('[data-testid="recap-gallery-poster-style"]').screenshot({ path: file });
        const measured = await page.evaluate(() => {
            const view = document.querySelector('[data-testid="poster-view"]');
            const foot = view?.querySelector('[data-testid="poster-foot"]');
            if (!view || !foot) return null;
            const o = view.getBoundingClientRect();
            return {
                footTop: foot.getBoundingClientRect().top - o.top,
                blocks: [...view.querySelectorAll('[data-poster-block]')].map((el) => {
                    const r = el.getBoundingClientRect();
                    return { name: el.getAttribute('data-poster-block'), top: r.top - o.top, left: r.left - o.left, right: r.right - o.left, bottom: r.bottom - o.top };
                }),
            };
        });
        const problem = measured ? blocksProblem(measured.blocks, measured.footTop) : 'no poster drawn';
        console.info(`${file} (foot top ${measured ? measured.footTop.toFixed(2) : '?'} px)`);
        if (problem) {
            console.error(`poster style / ${opts.posterStyle} / ${variant}: ${problem}`);
            ok = false;
        }
    }
    return ok;
}

/** The poster page on a case with a poster. */
export function posterPageUrl(opts) {
    return `${opts.base}/?${new URLSearchParams({ view: 'design', lang: opts.lang, posterPage: opts.posterPage })}`;
}

/** `poster-page-<case>[-<keys>][@<W>x<H>][.<lang>][.rm][.fc].png`, by the same rules as `entryName`. */
export function posterPageName(opts) {
    const { width, height } = opts.viewport;
    const sized = width !== DEFAULT_VIEWPORT.width || height !== DEFAULT_VIEWPORT.height;
    const lang = opts.lang === DEFAULT_LANG ? '' : `.${opts.lang}`;
    const rm = emulated(opts);
    const keys = opts.keys.length === 0 ? '' : `-${opts.keys.join('').replace(/\+/g, '')}`;
    const picker = opts.picker === null ? '' : `-picker-${opts.picker}${opts.pickerAnswer === 'ok' ? '' : `-${opts.pickerAnswer}`}`;
    return `poster-page-${opts.posterPage}${picker}${keys}${sized ? `@${width}x${height}` : ''}${lang}${rm}.png`;
}

/** The personal poster gallery on one invented variant. */
export function personalUrl(opts) {
    return `${opts.base}/?${new URLSearchParams({ view: 'design', lang: opts.lang, personal: opts.personal })}`;
}

/** `personal-<variant>[@<W>x<H>][.<lang>][.rm][.fc].png`, by the same rules as `posterName`. */
export function personalName(opts) {
    const { width, height } = opts.viewport;
    const sized = width !== DEFAULT_VIEWPORT.width || height !== DEFAULT_VIEWPORT.height;
    const lang = opts.lang === DEFAULT_LANG ? '' : `.${opts.lang}`;
    return `personal-${opts.personal}${sized ? `@${width}x${height}` : ''}${lang}${emulated(opts)}.png`;
}

/**
 * What is wrong with a personal poster as drawn: its own fit says it does not fit (`data-fits` is
 * not "true"), or a row's text (`rows`, measured from the poster's top-left) reaches past the poster
 * box, allowing half a pixel; null when it fits and every row is inside.
 */
export function personalProblem(fits, rows, box) {
    if (fits !== 'true') return `the poster says it does not fit (data-fits="${fits}")`;
    const out = rows.filter((r) => r.top < -FOOT_SLACK_PX || r.left < -FOOT_SLACK_PX || r.right > box.width + FOOT_SLACK_PX || r.bottom > box.height + FOOT_SLACK_PX);
    return out.length ? `${out.map((r) => r.name).join(', ')} outside the poster` : null;
}

/** Shoot the poster alone (its 448 × 560 node); false when it does not fit or a row leaves the poster. */
async function shootPersonal(page, opts, outDir) {
    await page.goto(personalUrl(opts), { waitUntil: 'domcontentloaded' });
    const poster = page.locator('[data-testid="personal-poster"]');
    await poster.waitFor({ state: 'attached' });
    await settle(page);
    const file = path.join(outDir, personalName(opts));
    await poster.screenshot({ path: file });
    console.info(file);
    // Each row's text as drawn (a Range, so a line that runs past its box is measured whole).
    const measured = await page.evaluate(() => {
        const view = document.querySelector('[data-testid="personal-poster"]');
        if (!view) return null;
        const o = view.getBoundingClientRect();
        const parts = ['personal-date', 'personal-line', 'personal-note'];
        const rows = [...view.querySelectorAll(parts.map((p) => `[data-testid="${p}"]`).join(', '))].map((el) => {
            const range = document.createRange();
            range.selectNodeContents(el);
            const r = range.getBoundingClientRect();
            return { name: el.getAttribute('data-testid'), top: r.top - o.top, left: r.left - o.left, right: r.right - o.left, bottom: r.bottom - o.top };
        });
        return { fits: view.getAttribute('data-fits'), rows, box: { width: o.width, height: o.height } };
    });
    const problem = measured ? personalProblem(measured.fits, measured.rows, measured.box) : 'no poster drawn';
    if (problem) {
        console.error(`personal / ${opts.personal}: ${problem}`);
        return false;
    }
    return true;
}

/** A stand-in thumbnail: sky, sun and a hill (as the gallery's placeholder picture), 4:3. */
const PLACEHOLDER_SVG = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240" viewBox="0 0 320 240">',
    '<rect width="320" height="240" fill="#cfe3f2"/><circle cx="230" cy="72" r="29" fill="#f6d36b"/>',
    '<path d="M0 240 L112 132 L192 187 L262 149 L320 240 Z" fill="#9aa6b8"/></svg>',
].join('');

/**
 * Answer the poster picker's routes for the shot (this tool only): the two lists from the case's
 * fixture poster (`answer` `empty`, `error` or `slow` instead), the thumbnails with
 * {@link PLACEHOLDER_SVG} and the media meta batch with no rows.
 */
async function routePicker(page, recapCase, answer) {
    const fixture = JSON.parse(await readFile(FIXTURE, 'utf-8'));
    const poster = fixture.member_recaps[recapCase].poster;
    const lists = { photos: poster.photos, sentences: poster.sentences.filter((s) => s.message_id !== null) };
    await page.route(/\/api\/memories\/[^/]+\/recap\/\d+\/(photos|sentences)\?/, async (route) => {
        if (answer === 'slow') return; // never answered: the loading state stays
        if (answer === 'error') {
            await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ detail: 'store_unavailable' }) });
            return;
        }
        const url = new URL(route.request().url());
        const kind = url.pathname.endsWith('/photos') ? 'photos' : 'sentences';
        const q = url.searchParams.get('q') ?? '';
        const items = answer === 'empty' ? [] : lists[kind].filter((item) => kind === 'photos' || item.text.includes(q));
        await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ items, total: items.length, next_offset: null }) });
    });
    await page.route(/\/api\/content\/thumb\//, (route) => route.fulfill({ contentType: 'image/svg+xml', body: PLACEHOLDER_SVG }));
    await page.route(/\/api\/media\/meta/, (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ items: {} }) }));
}

/** Open the page's "Pick…" dialog on `tab`, and wait until its list (or its state) shows. */
async function openPicker(page, tab, answer) {
    await page.locator('[data-testid="poster-pick"]').click();
    const dialog = page.locator('[role="dialog"]');
    // The dialog's entrance (it fades in) ends before the shot.
    await dialog.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    if (tab === 'sentences') await dialog.locator('[role="tab"]').nth(1).click();
    const shown = answer === 'ok' ? '[role="tabpanel"] li'
        : answer === 'slow' ? '[role="tabpanel"] [role="status"]:not([data-stage="hidden"])'
        : answer === 'error' ? '[role="tabpanel"] [role="alert"]' : '[role="tabpanel"] [role="status"]';
    await dialog.locator(shown).first().waitFor({ state: 'visible' });
    if (tab === 'photos' && answer === 'ok') {
        await page.waitForFunction(() => Array.from(document.querySelectorAll('[role="tabpanel"] [data-testid="memory-thumb"]'))
            .every((el) => el.getAttribute('data-state') !== 'loading'), null, { timeout: TIMEOUT_MS });
    }
}

/** Shoot the poster page (the whole window), after the picker --picker opens and the keys --keys names. */
async function shootPosterPage(page, opts, outDir) {
    if (opts.picker !== null) await routePicker(page, opts.posterPage, opts.pickerAnswer);
    await page.goto(posterPageUrl(opts), { waitUntil: 'domcontentloaded' });
    await page.locator('[data-testid="recap-gallery-poster-page"][data-ready="true"]').waitFor({ state: 'attached' });
    await settle(page);
    if (opts.picker !== null) {
        await openPicker(page, opts.picker, opts.pickerAnswer);
        if (opts.pickerAnswer !== 'slow') await settle(page);
    }
    for (const key of opts.keys) await page.keyboard.press(KEYS[key]);
    // A press's result (a swap, a soft bitmap) and its focus ring settle.
    if (opts.keys.length > 0) {
        await page.waitForTimeout(700);
        await settle(page);
    }
    const file = path.join(outDir, posterPageName(opts));
    await page.screenshot({ path: file });
    console.info(file);
}

/** Null when the foot's top (poster px, from the poster's top) leaves the fit's line free, else what is wrong. */
export function footTopProblem(top) {
    if (!Number.isFinite(top)) return 'the foot was not found';
    if (top < POSTER_FOOT - FOOT_SLACK_PX) return `the foot starts at ${top.toFixed(2)} px, above POSTER.FOOT (${POSTER_FOOT}): the text may run into it`;
    return null;
}

/** Null when the drawn rows end (poster px, from the poster's top) at `POSTER_ROWS_BOTTOM` within a pixel, else what is wrong. */
export function rowsBottomProblem(bottom) {
    if (!Number.isFinite(bottom)) return 'the rows were not found';
    if (Math.abs(bottom - POSTER_ROWS_BOTTOM) > ROWS_SLACK_PX) {
        return `the rows end at ${bottom.toFixed(2)} px, not at FOOT − PAD − GAP (${POSTER_ROWS_BOTTOM}): they were not measured as drawn`;
    }
    return null;
}

/**
 * Null when her words lie inside the poster and above the foot (`box`: the drawn text's edges in
 * poster px, from the poster's top left), else what is wrong. A text too long for its layout runs
 * off an edge or under the foot, where the poster's `overflow-hidden` cuts it.
 */
export function textInsideProblem(box) {
    if (!box || ![box.left, box.top, box.right, box.bottom].every(Number.isFinite)) return 'the text was not found';
    const out = [];
    if (box.left < -TEXT_SLACK_PX) out.push(`left edge at ${box.left.toFixed(2)} px`);
    if (box.top < -TEXT_SLACK_PX) out.push(`top edge at ${box.top.toFixed(2)} px`);
    if (box.right > POSTER_W + TEXT_SLACK_PX) out.push(`right edge at ${box.right.toFixed(2)} px (poster ${POSTER_W})`);
    if (box.bottom > POSTER_FOOT + TEXT_SLACK_PX) out.push(`bottom edge at ${box.bottom.toFixed(2)} px (foot ${POSTER_FOOT})`);
    return out.length ? `the text leaves the poster: ${out.join(', ')}` : null;
}

/**
 * Null when the poster asked for in `asked` was drawn in the layout the guard picks (`shown`, the
 * view's `data-layout`) and that layout's fit says her words are whole (`fits`, the view's
 * `data-fits`), else what is wrong.
 */
export function shownLayoutProblem(variant, asked, shown, fits) {
    if (shown !== 'full' && shown !== 'paper') return 'the poster was not found';
    if (!fits) return `the ${shown} fit says her words do not fit, and it was drawn`;
    if (asked === 'full') return shown === 'full' ? null : 'full-bleed was asked for and paper was drawn';
    if (PAPER_BY_MEASURE_VARIANTS.includes(variant)) return null;
    if (PAPER_UNFIT_VARIANTS.includes(variant)) return shown === 'full' ? null : 'the paper layout was drawn for a sentence it cannot hold';
    return shown === 'paper' ? null : 'paper was asked for and full-bleed was drawn: the paper fit refused a sentence it should hold';
}

/**
 * Shoot every poster variant the layout's index links, each from its own page; false when one
 * could not be drawn, its foot is too tall, its text leaves the poster or it was drawn in a layout
 * the guard should not pick.
 */
async function shootPosters(page, opts, outDir) {
    await page.goto(posterUrl(opts), { waitUntil: 'domcontentloaded' });
    await page.locator('[data-testid="recap-gallery-posters"]').waitFor({ state: 'attached' });
    const variants = await page.$$eval('a[data-poster-shot]', (els) => els.map((el) => el.getAttribute('data-variant')));
    let ok = variants.length > 0;
    if (!ok) console.error(`poster / ${opts.poster}: the index lists no variant`);
    for (const variant of variants) {
        await page.goto(posterUrl(opts, variant), { waitUntil: 'domcontentloaded' });
        const shown = page.locator('[data-testid="recap-gallery-poster"][data-ready="true"], [data-testid="recap-gallery-missing"]');
        await shown.first().waitFor({ state: 'attached' });
        if (await page.locator('[data-testid="recap-gallery-missing"]').count()) {
            console.error(`poster / ${opts.poster} / ${variant}: the gallery could not render it`);
            ok = false;
            continue;
        }
        await settle(page);
        const file = path.join(outDir, posterName(opts, variant));
        await page.locator('[data-testid="recap-gallery-poster"]').screenshot({ path: file });
        const top = await page.evaluate(() => {
            const view = document.querySelector('[data-testid="poster-view"]');
            const foot = document.querySelector('[data-testid="poster-foot"]');
            return view && foot ? foot.getBoundingClientRect().top - view.getBoundingClientRect().top : Number.NaN;
        });
        const problem = footTopProblem(top);
        console.info(`${file} (foot top ${Number.isFinite(top) ? top.toFixed(2) : '?'} px)`);
        if (problem) {
            console.error(`poster / ${opts.poster} / ${variant}: ${problem}`);
            ok = false;
        }
        const rows = await page.evaluate(() => {
            const view = document.querySelector('[data-testid="poster-view"]');
            const text = view?.querySelector('[data-testid="poster-text"]');
            if (!view || !text || view.getAttribute('data-layout') !== 'full' || view.getAttribute('data-mode') !== 'horizontal') return null;
            return {
                bottom: text.getBoundingClientRect().bottom - view.getBoundingClientRect().top,
                size: text.style.getPropertyValue('--ds-recap-poster-fit-size'),
            };
        });
        if (rows) {
            const rowsProblem = rowsBottomProblem(rows.bottom);
            console.info(`${file} (rows at ${rows.size}, bottom ${Number.isFinite(rows.bottom) ? rows.bottom.toFixed(2) : '?'} px)`);
            if (rowsProblem) {
                console.error(`poster / ${opts.poster} / ${variant}: ${rowsProblem}`);
                ok = false;
            }
        }
        // Her words as drawn (a range over the text, so what overflows its block counts too).
        const words = await page.evaluate(() => {
            const view = document.querySelector('[data-testid="poster-view"]');
            const text = view?.querySelector('[data-testid="poster-text"]');
            if (!view || !text) return null;
            const range = document.createRange();
            range.selectNodeContents(text);
            const r = range.getBoundingClientRect();
            const v = view.getBoundingClientRect();
            return {
                left: r.left - v.left, top: r.top - v.top, right: r.right - v.left, bottom: r.bottom - v.top,
                size: text.style.getPropertyValue('--ds-recap-poster-fit-size'),
            };
        });
        const textProblem = textInsideProblem(words);
        if (words) {
            console.info(`${file} (text at ${words.size}: ${words.left.toFixed(2)} to ${words.right.toFixed(2)} px across, ${words.top.toFixed(2)} to ${words.bottom.toFixed(2)} px down)`);
        }
        if (textProblem) {
            console.error(`poster / ${opts.poster} / ${variant}: ${textProblem}`);
            ok = false;
        }
        // The layout that was drawn, and its fit's own word.
        const drawn = await page.evaluate(() => {
            const view = document.querySelector('[data-testid="poster-view"]');
            return view ? { layout: view.getAttribute('data-layout'), fits: view.getAttribute('data-fits') === 'true' } : null;
        });
        if (drawn && drawn.layout !== opts.poster) {
            console.info(`${file} (${opts.poster} asked for, ${drawn.layout} drawn: the paper layout cannot hold this sentence)`);
        }
        const layoutProblem = shownLayoutProblem(variant, opts.poster, drawn ? drawn.layout : null, drawn ? drawn.fits : false);
        if (layoutProblem) {
            console.error(`poster / ${opts.poster} / ${variant}: ${layoutProblem}`);
            ok = false;
        }
    }
    return ok;
}

/** The design page holding the index, in the shot's language. */
export function indexUrl(opts) {
    return `${opts.base}/?${new URLSearchParams({ view: 'design', lang: opts.lang })}`;
}

/**
 * `<case>-<key>[-at<ms>][-call-<state>][@<W>x<H>][.<lang>][.rm][.fc].png`: the clock time when held, the
 * call's state when held, the size when fitted or at another viewport, the language when not the
 * default, `.rm` when shot with reduced motion, `.fc` with forced colours.
 */
export function shotName(opts, recapCase, key) {
    const { width, height } = opts.viewport;
    const sized = opts.fit || width !== DEFAULT_VIEWPORT.width || height !== DEFAULT_VIEWPORT.height;
    const lang = opts.lang === DEFAULT_LANG ? '' : `.${opts.lang}`;
    const at = opts.at === null ? '' : `-at${opts.at}`;
    const call = opts.call === null ? '' : `-call-${opts.call}`;
    const rm = emulated(opts);
    return `${recapCase}-${key}${at}${call}${sized ? `@${width}x${height}` : ''}${lang}${rm}.png`;
}

/** The browser page: the viewport at device scale 1, and reduced motion and forced colours emulated when asked. */
export function pageOptions(opts) {
    return {
        viewport: opts.viewport, deviceScaleFactor: 1, reducedMotion: opts.reducedMotion ? 'reduce' : 'no-preference',
        ...(opts.forcedColors ? { forcedColors: 'active' } : {}),
    };
}

/** Wait until web fonts and every picture on the page are loaded, so the shot is final. */
async function settle(page) {
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await page.waitForFunction(() => Array.from(document.images).every((img) => img.complete), null, { timeout: TIMEOUT_MS });
    // Two frames for layout after the last image decodes.
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function main() {
    const opts = parseArgs(process.argv.slice(2));
    const here = path.dirname(fileURLToPath(import.meta.url));
    const outDir = path.resolve(here, '..', '.recap-shots');
    await mkdir(outDir, { recursive: true });

    const browser = await chromium.launch({ headless: true });
    let failed = false;
    try {
        const page = await browser.newPage(pageOptions(opts));
        page.setDefaultTimeout(TIMEOUT_MS);
        if (opts.personal !== null) {
            if (!(await shootPersonal(page, opts, outDir))) process.exitCode = 1;
            return;
        }
        if (opts.posterStyle !== null) {
            if (!(await shootPosterStyles(page, opts, outDir))) process.exitCode = 1;
            return;
        }
        if (opts.posterPage !== null) {
            await shootPosterPage(page, opts, outDir);
            return;
        }
        if (opts.poster !== null) {
            if (!(await shootPosters(page, opts, outDir))) process.exitCode = 1;
            return;
        }
        if (opts.entry !== null) {
            await shootEntry(page, opts, outDir);
            return;
        }
        if (opts.opening !== null) {
            await shootOpening(page, opts, outDir);
            return;
        }
        if (opts.player) {
            if (!(await shootPlayer(page, opts, outDir))) process.exitCode = 1;
            return;
        }

        // The index lists every (case, slide) the registry renders, as links.
        await page.goto(indexUrl(opts), { waitUntil: 'domcontentloaded' });
        const gallery = page.locator('#recap-gallery');
        await gallery.waitFor({ state: 'attached' });
        const listed = await page.$$eval('#recap-gallery a[data-recap-shot]', (els) => els.map((el) => ({
            recapCase: el.getAttribute('data-case'), key: el.getAttribute('data-slide'),
        })));
        const shots = listed.filter((s) => (!opts.case || s.recapCase === opts.case) && (!opts.slide || s.key === opts.slide));

        if (shots.length === 0) {
            await settle(page);
            const file = path.join(outDir, 'gallery.png');
            await gallery.scrollIntoViewIfNeeded();
            await gallery.screenshot({ path: file });
            const asked = [opts.case && `case ${opts.case}`, opts.slide && `slide ${opts.slide}`].filter(Boolean).join(', ');
            console.warn(`no gallery slide matches${asked ? ` (${asked})` : ''}: ${listed.length} listed; saved the index to ${file}`);
            failed = Boolean(opts.case || opts.slide);
        }

        for (const { recapCase, key } of shots) {
            await page.goto(shotUrl(opts, recapCase, key), { waitUntil: 'domcontentloaded' });
            const single = page.locator('[data-testid="recap-gallery-single"], [data-testid="recap-gallery-missing"]');
            await single.first().waitFor({ state: 'attached' });
            if (await page.locator('[data-testid="recap-gallery-missing"]').count()) {
                console.error(`${recapCase} / ${key}: the gallery could not render it`);
                failed = true;
                continue;
            }
            await settle(page);
            const file = path.join(outDir, shotName(opts, recapCase, key));
            if (opts.fit) await page.screenshot({ path: file });
            else await page.locator('[data-testid="recap-gallery-single"]').screenshot({ path: file });
            console.info(file);
        }
    } finally {
        await browser.close();
    }
    if (failed) process.exitCode = 1;
}

// Run only as a script, so the helpers above can be imported by a test.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main().catch((err) => {
        console.error(err instanceof Error ? err.message : err);
        process.exitCode = 1;
    });
}
