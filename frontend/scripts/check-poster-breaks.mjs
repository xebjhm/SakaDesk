#!/usr/bin/env node
/**
 * Checks, in real Chromium, that a saved poster breaks its lines where the poster on screen does.
 *
 * For every poster the dev gallery draws (the Sentence poster in both layouts, the Title page, the
 * Year map, Twelve months and the personal poster, every variant each gallery index lists) in
 * every UI language, it compares two layouts of the same text:
 *
 * - live: the poster as the gallery draws it, unscaled, in the app's document (what the export
 *   copy of the poster page is: an unscaled copy under `<html lang>`);
 * - saved: the SVG document the app draws on its canvas when it saves (`renderToSvg` of
 *   `posterImage.ts`, the very options `renderToCanvas` uses), opened as a document of its own in
 *   a second page, its embedded fonts loaded.
 *
 * The live poster is read at 100 % and at 150 % display scaling (`SCALES`; a browser started with
 * that scale factor, since a page's emulated `deviceScaleFactor` does not change its layout): the
 * scaling changes the widths measured on screen by a px or two, and the saved image keeps them. The
 * saved document is always read at 100 %, as an image is laid out.
 *
 * In each, every text node is read character by character with `Range.getClientRects()`; a line
 * starts where a character sits on another line than the visible character before it. The run
 * prints one line per poster (`ok` or `DIFF`) and, for a difference, each text whose breaks differ,
 * with `⏎` where a line starts. Reading line boxes in the saved document itself (rather than
 * comparing pixels with a screenshot) names the text and the place that differ, and does not
 * depend on anti-aliasing or on the soft-focus bitmap. Exit code 1 on any difference or failure.
 *
 * It starts nothing itself: run the dev server first (`npm run dev -- --port 5173 --strictPort`).
 *
 *   npm run check:poster-breaks -- [--base http://localhost:5173] [--lang <code>] [--only <prefix>] [--scale <n>]
 *
 * --lang narrows the run to one language (all five by default); --only to the posters whose name
 * (`poster-full-<variant>`, `style-year_map-<variant>`, `personal-<variant>`, ...) starts with the
 * prefix; --scale to one display scaling (1.75 for 175 %). Each saved SVG is written to
 * `frontend/.recap-shots/breaks/<name>.<lang>[@<scale>].svg` (the only
 * place it writes), so a difference can be opened and looked at.
 *
 * Headless Chromium from @playwright/test (browsers already installed; nothing is downloaded).
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';
import {
    LANGS, PERSONAL_VARIANTS, POSTER_LAYOUTS, POSTER_STYLE_SHOTS, personalUrl, posterStyleUrl, posterUrl,
} from './shoot-recap-gallery.mjs';

const DEFAULT_BASE = 'http://localhost:5173';
const TIMEOUT_MS = 60_000;
/** The module the app saves posters with, as the dev server serves it. */
const POSTER_IMAGE_MODULE = '/src/features/memories/recap/posterImage.ts';
/** The display scalings the live poster is read at, unless `--scale` names one. */
export const SCALES = [1, 1.5];
/** Where a line starts, in the printed text. */
export const BREAK_MARK = '⏎';

/** Command-line options; throws on an unknown or malformed one. */
export function parseArgs(argv) {
    const opts = { base: DEFAULT_BASE, langs: [...LANGS], only: '' };
    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i];
        const value = () => {
            const v = argv[i + 1];
            if (v === undefined || v.startsWith('--')) throw new Error(`${arg} needs a value`);
            i += 1;
            return v;
        };
        if (arg === '--base') opts.base = value().replace(/\/+$/, '');
        else if (arg === '--lang') {
            const v = value();
            if (!LANGS.includes(v)) throw new Error(`--lang is one of ${LANGS.join(', ')}`);
            opts.langs = [v];
        } else if (arg === '--only') opts.only = value();
        else if (arg === '--scale') {
            const n = Number(value());
            if (!(n >= 1 && n <= 4)) throw new Error('--scale is a number from 1 to 4');
            opts.scale = n;
        }
        else throw new Error(`unknown option ${arg}`);
    }
    return opts;
}

/**
 * Runs in the browser (live page and saved SVG document alike; self-contained: Playwright sends it
 * as source). For each text node under `root` (none under a `[data-image-exclude]` element, which
 * the export leaves out, nor in the `<style>` the export adds), in tree order: its text and the
 * code-unit offsets where a line starts. A
 * character with no box (a collapsed space) is passed over; a line starts at a character whose
 * box's vertical centre lies outside the previous visible character's box.
 */
export function readLineBreaks(root) {
    const doc = root.ownerDocument;
    const walker = doc.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */);
    const out = [];
    let prev = null;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const text = node.nodeValue ?? '';
        if (!text || node.parentElement?.closest('[data-image-exclude], style')) continue;
        const breaks = [];
        const range = doc.createRange();
        for (let i = 0; i < text.length;) {
            const step = text.codePointAt(i) > 0xffff ? 2 : 1;
            range.setStart(node, i);
            range.setEnd(node, i + step);
            const box = Array.from(range.getClientRects()).find((r) => r.width > 0 || r.height > 0);
            if (box) {
                const mid = box.top + box.height / 2;
                if (prev && (mid < prev.top || mid > prev.bottom)) breaks.push(i);
                prev = { top: box.top, bottom: box.bottom };
            }
            i += step;
        }
        out.push({ text, breaks });
    }
    return out;
}

/**
 * The texts of `readLineBreaks` as one: their joined text and every line start as an offset in it.
 * The saved SVG is serialised and parsed again, which merges adjacent text nodes, so the two
 * posters are compared as one text each rather than node for node.
 */
export function joinTexts(list) {
    let text = '';
    const breaks = [];
    for (const t of list) {
        for (const b of t.breaks) breaks.push(text.length + b);
        text += t.text;
    }
    return { text, breaks };
}

/** `text[from, to)` with `BREAK_MARK` before each character in it that starts a line. */
export function markBreaks({ text, breaks }, from = 0, to = text.length) {
    let out = '';
    let at = from;
    for (const b of breaks.filter((x) => x >= from && x < to)) {
        out += `${text.slice(at, b)}${BREAK_MARK}`;
        at = b;
    }
    return out + text.slice(at, to);
}

/** Characters shown on each side of a differing line start. */
const CONTEXT = 16;

/**
 * Where the live poster and the saved one start lines differently: one `{ at, live, saved }` per
 * differing line start (`at`: its offset in the joined text; `live` / `saved`: the text around it,
 * marked). A different text is itself a difference (`at` -1), since the breaks are then not
 * comparable.
 */
export function compareBreaks(live, saved) {
    const a = joinTexts(live);
    const b = joinTexts(saved);
    if (a.text !== b.text) return [{ at: -1, live: a.text, saved: b.text }];
    const inA = new Set(a.breaks);
    const inB = new Set(b.breaks);
    const differing = [...new Set([...a.breaks, ...b.breaks])].filter((x) => inA.has(x) !== inB.has(x)).sort((x, y) => x - y);
    return differing.map((at) => {
        const from = Math.max(0, at - CONTEXT);
        const to = Math.min(a.text.length, at + CONTEXT);
        return { at, live: markBreaks(a, from, to), saved: markBreaks(b, from, to) };
    });
}

/** Every poster to check in one language: its name, its page and the frame that holds it. */
async function listPosters(page, opts, lang) {
    const posters = [];
    for (const layout of POSTER_LAYOUTS) {
        const o = { base: opts.base, lang, poster: layout };
        await page.goto(posterUrl(o), { waitUntil: 'domcontentloaded' });
        await page.locator('a[data-poster-shot]').first().waitFor({ state: 'attached' });
        for (const v of await page.$$eval('a[data-poster-shot]', (els) => els.map((el) => el.getAttribute('data-variant')))) {
            posters.push({ name: `poster-${layout}-${v}`, url: posterUrl(o, v), frame: '[data-testid="recap-gallery-poster"][data-ready="true"]' });
        }
    }
    for (const style of POSTER_STYLE_SHOTS) {
        const o = { base: opts.base, lang, posterStyle: style };
        await page.goto(posterStyleUrl(o), { waitUntil: 'domcontentloaded' });
        await page.locator('a[data-poster-style-shot]').first().waitFor({ state: 'attached' });
        for (const v of await page.$$eval('a[data-poster-style-shot]', (els) => els.map((el) => el.getAttribute('data-variant')))) {
            posters.push({ name: `style-${style}-${v}`, url: posterStyleUrl(o, v), frame: '[data-testid="recap-gallery-poster-style"][data-ready="true"]' });
        }
    }
    for (const v of PERSONAL_VARIANTS) {
        posters.push({ name: `personal-${v}`, url: personalUrl({ base: opts.base, lang, personal: v }), frame: '[data-testid="recap-gallery-personal"]' });
    }
    return posters.filter((p) => p.name.startsWith(opts.only));
}

/** Waits for web fonts, every picture and two frames of layout. */
async function settle(page) {
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await page.waitForFunction(() => Array.from(document.images).every((img) => img.complete), null, { timeout: TIMEOUT_MS });
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

/** The live poster's breaks and the SVG document the app would draw for it. */
async function liveAndSvg(page, poster) {
    await page.goto(poster.url, { waitUntil: 'domcontentloaded' });
    await page.locator(poster.frame).first().waitFor({ state: 'attached' });
    await settle(page);
    const node = page.locator(`${poster.frame} > *`).first();
    const live = await node.evaluate(readLineBreaks);
    // The app's own module, loaded as the dev server serves it (a module script, so this file holds
    // no dynamic import for a bundler to rewrite when its test imports it).
    await page.addScriptTag({ type: 'module', content: `import * as m from '${POSTER_IMAGE_MODULE}'; window.__posterImage = m;` });
    await page.waitForFunction(() => Boolean(window.__posterImage));
    const svg = await node.evaluate(async (el) => {
        const url = await window.__posterImage.renderToSvg(el);
        return decodeURIComponent(url.slice(url.indexOf(',') + 1));
    });
    return { live, svg };
}

/** The saved SVG's breaks, read in a document of its own once its embedded fonts are loaded. */
async function savedBreaks(svgPage, file) {
    await svgPage.goto(pathToFileURL(file).href, { waitUntil: 'load' });
    await settle(svgPage);
    return svgPage.locator('foreignObject > *').first().evaluate(readLineBreaks);
}

/** Checks every poster with the live page at one display scaling; the counts of posters checked and failed. */
async function checkAtScale(opts, scale, svgPage, outDir) {
    const browser = await chromium.launch({ headless: true, args: [`--force-device-scale-factor=${scale}`] });
    let checked = 0;
    let failed = 0;
    try {
        // No viewport: an emulated one would put its own scale factor in place of the browser's.
        const page = await (await browser.newContext({ viewport: null })).newPage();
        page.setDefaultTimeout(TIMEOUT_MS);
        for (const lang of opts.langs) {
            for (const poster of await listPosters(page, opts, lang)) {
                const label = `${lang} ${poster.name} at ${scale * 100} %`;
                checked += 1;
                try {
                    const { live, svg } = await liveAndSvg(page, poster);
                    const file = path.join(outDir, `${poster.name}.${lang}${scale === 1 ? '' : `@${scale}`}.svg`);
                    await writeFile(file, svg, { encoding: 'utf-8' });
                    const diffs = compareBreaks(live, await savedBreaks(svgPage, file));
                    if (diffs.length === 0) {
                        console.info(`ok   ${label} (${joinTexts(live).breaks.length} line starts)`);
                        continue;
                    }
                    failed += 1;
                    console.info(`DIFF ${label}`);
                    for (const d of diffs) console.info(`     at ${d.at}\n       live : ${d.live}\n       saved: ${d.saved}`);
                } catch (err) {
                    failed += 1;
                    console.error(`FAIL ${label}: ${err instanceof Error ? err.message : err}`);
                }
            }
        }
    } finally {
        await browser.close();
    }
    return { checked, failed };
}

async function main() {
    const opts = parseArgs(process.argv.slice(2));
    const here = path.dirname(fileURLToPath(import.meta.url));
    const outDir = path.resolve(here, '..', '.recap-shots', 'breaks');
    await mkdir(outDir, { recursive: true });
    const browser = await chromium.launch({ headless: true });
    let checked = 0;
    let failed = 0;
    try {
        const svgPage = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
        svgPage.setDefaultTimeout(TIMEOUT_MS);
        for (const scale of opts.scale ? [opts.scale] : SCALES) {
            const result = await checkAtScale(opts, scale, svgPage, outDir);
            checked += result.checked;
            failed += result.failed;
        }
    } finally {
        await browser.close();
    }
    console.info(`${checked} posters checked, ${checked - failed} same, ${failed} different or failed`);
    if (failed || checked === 0) process.exitCode = 1;
}

// Run only as a script, so the helpers above can be imported by a test.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main().catch((err) => {
        console.error(err instanceof Error ? err.message : err);
        process.exitCode = 1;
    });
}
