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
 * `<case>-<key>[-at<ms>][-call-<state>][@<W>x<H>][.<lang>][.rm].png`. When nothing matches
 * (no slide registered yet), the index itself is saved as `gallery.png`, and the exit
 * code is 1 if --case or --slide asked for something.
 *
 * Headless Chromium from @playwright/test (browsers already installed; nothing is downloaded).
 */
import { mkdir } from 'node:fs/promises';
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

/** Command-line options; throws on an unknown or malformed one. */
export function parseArgs(argv) {
    const opts = {
        base: DEFAULT_BASE, case: null, slide: null, viewport: { ...DEFAULT_VIEWPORT }, fit: false, lang: DEFAULT_LANG, at: null, call: null,
        reducedMotion: false,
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
        else throw new Error(`unknown option ${arg}`);
    }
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

/** The design page holding the index, in the shot's language. */
export function indexUrl(opts) {
    return `${opts.base}/?${new URLSearchParams({ view: 'design', lang: opts.lang })}`;
}

/**
 * `<case>-<key>[-at<ms>][-call-<state>][@<W>x<H>][.<lang>][.rm].png`: the clock time when held, the
 * call's state when held, the size when fitted or at another viewport, the language when not the
 * default, `.rm` when shot with reduced motion.
 */
export function shotName(opts, recapCase, key) {
    const { width, height } = opts.viewport;
    const sized = opts.fit || width !== DEFAULT_VIEWPORT.width || height !== DEFAULT_VIEWPORT.height;
    const lang = opts.lang === DEFAULT_LANG ? '' : `.${opts.lang}`;
    const at = opts.at === null ? '' : `-at${opts.at}`;
    const call = opts.call === null ? '' : `-call-${opts.call}`;
    const rm = opts.reducedMotion ? '.rm' : '';
    return `${recapCase}-${key}${at}${call}${sized ? `@${width}x${height}` : ''}${lang}${rm}.png`;
}

/** The browser page: the viewport at device scale 1, and reduced motion emulated when asked. */
export function pageOptions(opts) {
    return { viewport: opts.viewport, deviceScaleFactor: 1, reducedMotion: opts.reducedMotion ? 'reduce' : 'no-preference' };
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
