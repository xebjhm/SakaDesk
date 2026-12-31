/**
 * Canvas helpers of the year recap: render a DOM node to a canvas or PNG, and save an export locally.
 *
 * Rendering goes through `html-to-image` (DOM → SVG `foreignObject` → canvas). It clones the
 * node with its computed styles (so the design tokens resolve), inlines every `<img>` as a data
 * URL and draws the SVG on a canvas. The clone is laid out again inside the SVG, so it must carry
 * everything the layout depends on: the library writes each font size 0.1 px under its
 * whole-pixel floor, and {@link withExactFontSizes} sets the exact sizes back, so the image
 * breaks every line where the node does (`scripts/check-poster-breaks.mjs` checks it in real
 * Chromium against {@link renderToSvg}, the same SVG). Recap media is served same-origin by the
 * local server (`/api/content/media/...`, avatars from the profile-image routes), so the canvas is
 * never tainted. Web fonts are embedded by this module rather than by the library: the Noto families
 * are self-hosted (design/fonts.ts) in `unicode-range` slices (about a hundred or more for each
 * CJK family, a few for the Latin ones), and only
 * the slices the browser itself draws the node's text with are inlined (at most
 * {@link MAX_FONT_FACES}): for each text node, each code point takes the first family of its
 * element's stack that has a face covering it, and a character with combining marks also the first
 * single face that covers all of it ({@link pickFontFaces}), so a zh-TW line takes
 * the TC slices and a `lang="ja"` name the JP ones, never both for the same character. Each
 * slice is fetched again from the app (`/assets`; a slice Vite inlined is already a data URL),
 * and the browser may or may not answer it from its HTTP cache. Each request has a
 * {@link FONT_FETCH_TIMEOUT_MS} timeout and the whole embed a {@link FONT_BUDGET_MS} budget.
 * When fonts cannot be embedded in time (a stalled request), the image is drawn with the
 * system fallback fonts and every fallback is reported as a log code.
 *
 * Saving: the desktop webview ignores `<a download>` blob URLs, so {@link saveBlob} hands the
 * bytes to the local server (`POST /api/memories/export`, held in memory only) and opens the
 * returned URL in a hidden iframe ({@link openDownloadUrl}), which opens the webview's native
 * save dialog. Nothing leaves the machine. Whether the user then saves the file is not
 * observable, so the outcome is `handed_off`, never "saved".
 */
import { openDownloadUrl } from '../../../utils/download';

/** The export's width in px: the 448 × 560 poster (4:5) gives 1080 × 1350. */
export const POSTER_EXPORT_WIDTH = 1080;
/** Upper bound of embedded font slices (a poster's text needs far fewer). */
export const MAX_FONT_FACES = 64;
/** Timeout of one font request (stylesheet or slice). */
export const FONT_FETCH_TIMEOUT_MS = 4000;
/** Budget of the whole font embed; past it the image uses the system fonts. */
export const FONT_BUDGET_MS = 8000;
/** Timeout of the export handoff to the local server. */
export const EXPORT_POST_TIMEOUT_MS = 30000;
/** A transparent pixel drawn in place of an image that cannot be read. */
const IMAGE_PLACEHOLDER = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
/** Children marked with this attribute are left out of the image. */
export const EXCLUDE_ATTR = 'data-image-exclude';
/** Elements marked with this attribute (and their children) stay on one line in the image. */
export const NOWRAP_ATTR = 'data-image-nowrap';
/**
 * Rules added to every image's embedded stylesheet. `html-to-image` copies each computed style
 * onto the clone inline, widths in px included, so a pill measured with the screen font wraps
 * (CJK breaks anywhere) when the export draws a slightly wider font. `!important` rules beat
 * those inline copies: marked elements keep one line and size to their text in the export's font.
 */
export const EXPORT_FIT_CSS =
    `[${NOWRAP_ATTR}], [${NOWRAP_ATTR}] * { white-space: nowrap !important; width: max-content !important; `
    + 'min-width: max-content !important; max-width: none !important; flex-shrink: 0 !important; }';

/** The code point spans of a CSS `unicode-range` value. */
function parseUnicodeRange(range: string): [number, number][] {
    const spans: [number, number][] = [];
    for (const raw of range.split(',')) {
        const token = raw.trim().replace(/^u\+/i, '');
        if (!token) continue;
        let lo: number;
        let hi: number;
        if (token.includes('?')) {
            lo = parseInt(token.replace(/\?/g, '0'), 16);
            hi = parseInt(token.replace(/\?/g, 'F'), 16);
        } else if (token.includes('-')) {
            const [a, b] = token.split('-');
            lo = parseInt(a, 16);
            hi = parseInt(b.replace(/^u\+/i, ''), 16);
        } else {
            lo = hi = parseInt(token, 16);
        }
        if (Number.isFinite(lo) && Number.isFinite(hi)) spans.push([lo, hi]);
    }
    return spans;
}

function normalizeFamily(family: string): string {
    return family.trim().replace(/^['"]|['"]$/g, '').trim().toLowerCase();
}

/** A CSS weight keyword or number as a number (`normal` 400, `bold` 700). */
function weightValue(token: string): number {
    const t = token.trim().toLowerCase();
    if (t === 'bold' || t === 'bolder') return 700;
    const n = parseFloat(t);
    return Number.isFinite(n) ? n : 400;
}

/** A style keyword reduced to what face matching tells apart: `italic` (italic or oblique) or `normal`. */
function styleValue(token: string | undefined): 'italic' | 'normal' {
    return /italic|oblique/i.test(token ?? '') ? 'italic' : 'normal';
}

/**
 * One text node as the browser draws it: the family stack of its element (normalised, in
 * order), the code points it shows, its characters with combining marks ({@link markedClusters}),
 * and the element's computed weight and style.
 */
export interface TextRun {
    families: string[];
    codePoints: Set<number>;
    clusters: Set<string>;
    weight: number;
    style: string;
}

/**
 * The characters of `text` that carry combining marks, each with its marks and without variation
 * selectors (they need no glyph). A browser draws such a cluster with one font: the first of the
 * stack that holds all of it.
 */
export function markedClusters(text: string): string[] {
    return (text.match(/\P{M}\p{M}+/gu) ?? [])
        .map((cluster) => cluster.replace(/[\u{FE00}-\u{FE0F}\u{E0100}-\u{E01EF}]/gu, ''))
        .filter((cluster) => Array.from(cluster).length > 1);
}

/** One `@font-face` block, parsed. */
interface ParsedFace {
    block: string;
    sheet: number;
    index: number;
    family: string;
    /** `null`: no `unicode-range`, so the face covers every code point. */
    spans: [number, number][] | null;
    weight: [number, number];
    style: 'italic' | 'normal';
    /** The `src` value, each `url()` resolved against the sheet's base when one is known. */
    src: string;
}

function parseFaces(cssText: string, sheet: number, base?: string): ParsedFace[] {
    const out: ParsedFace[] = [];
    for (const block of cssText.match(/@font-face\s*\{[^}]*\}/gi) ?? []) {
        const family = /font-family\s*:\s*([^;}]+)/i.exec(block)?.[1];
        if (!family) continue;
        const range = /unicode-range\s*:\s*([^;}]+)/i.exec(block)?.[1];
        const weights = (/font-weight\s*:\s*([^;}]+)/i.exec(block)?.[1] ?? 'normal').trim().split(/\s+/).map(weightValue);
        out.push({
            block,
            sheet,
            index: out.length,
            family: normalizeFamily(family),
            spans: range ? parseUnicodeRange(range) : null,
            weight: [Math.min(...weights), Math.max(...weights)],
            style: styleValue(/font-style\s*:\s*([^;}]+)/i.exec(block)?.[1]),
            src: resolveUrls((/src\s*:\s*([^;}]+)/i.exec(block)?.[1] ?? '').trim(), base),
        });
    }
    return out;
}

/** `src` with each `url()` made absolute against `base` (unchanged without one, or for a data URL). */
function resolveUrls(src: string, base: string | undefined): string {
    if (!base) return src;
    return src.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (whole, _q: string, url: string) => {
        if (url.startsWith('data:')) return whole;
        try {
            return `url(${new URL(url, base).href})`;
        } catch {
            return whole;
        }
    });
}

/** What makes two blocks the same face: family, weight, style, `unicode-range` and source. */
function faceKey(face: ParsedFace): string {
    return JSON.stringify([face.family, face.weight, face.style, face.spans, face.src]);
}

function covers(face: ParsedFace, cp: number): boolean {
    return face.spans === null || face.spans.some(([lo, hi]) => cp >= lo && cp <= hi);
}

/**
 * The `@font-face` blocks the browser itself uses to draw the runs, per stylesheet in
 * stylesheet order, each once. For each code point of a run the family stack is walked down to
 * the first family that has a face covering it; only that family's covering faces are taken. A
 * family with no face (a system or generic family) is passed over; a code point no face covers
 * needs none. Among faces of the same family covering the same code point, those whose weight
 * range holds the run's weight and whose style matches are kept; when none matches, all are
 * kept. A family whose covering faces only name an installed font (`local()`, no file) is taken
 * and the walk goes on, since the PC may not have that font or that character. A character with
 * combining marks also takes the first single face of the stack that covers all of it: the base's face
 * may lack the mark and the mark's face the base, and the browser then draws a box. A face present in several sheets (the same family, weight, style, `unicode-range` and
 * source, each `url()` resolved against its sheet's entry of `bases` when given) is taken from
 * the first of them only.
 *
 * A face without `unicode-range` covers every code point, as CSS says. A browser still falls
 * through to the next family for a character such a font has no glyph for, so a range-less face
 * would be embedded for characters it does not draw; every face the app ships has a range.
 */
export function pickFontFaces(cssTexts: string[], runs: TextRun[], bases?: string[]): string[][] {
    const sheets = cssTexts.map((css, i) => parseFaces(css, i, bases?.[i]));
    const byFamily = new Map<string, ParsedFace[]>();
    const seen = new Set<string>();
    for (const face of sheets.flat()) {
        const key = faceKey(face);
        if (seen.has(key)) continue;
        seen.add(key);
        const list = byFamily.get(face.family);
        if (list) list.push(face);
        else byFamily.set(face.family, [face]);
    }
    const chosen = new Set<ParsedFace>();
    const take = (covering: ParsedFace[], run: TextRun, style: string) => {
        const matching = covering.filter((f) => f.weight[0] <= run.weight && run.weight <= f.weight[1] && f.style === style);
        for (const f of matching.length ? matching : covering) chosen.add(f);
        return covering.some((f) => /url\(/i.test(f.src));
    };
    for (const run of runs) {
        const style = styleValue(run.style);
        const wanted = [...Array.from(run.codePoints, (cp) => [cp]), ...Array.from(run.clusters, (c) => Array.from(c, (ch) => ch.codePointAt(0) as number))];
        for (const cps of wanted) {
            for (const family of run.families) {
                const covering = (byFamily.get(family) ?? []).filter((f) => cps.every((cp) => covers(f, cp)));
                if (covering.length && take(covering, run, style)) break;
            }
        }
    }
    return sheets.map((faces) => faces.filter((f) => chosen.has(f)).map((f) => f.block));
}

const FONT_MIME: Record<string, string> = { woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf', otf: 'font/otf' };

/** Thrown when a font request or the whole embed ran out of time. */
export class FontTimeoutError extends Error {
    constructor() {
        super('font_timeout');
        this.name = 'FontTimeoutError';
    }
}

/** Why one font slice was dropped (a log code). */
export type FaceDropReason = 'timeout' | 'status' | 'network';

export interface FontFetchOptions {
    fetchImpl?: typeof fetch;
    /** Per-request timeout (default {@link FONT_FETCH_TIMEOUT_MS}). */
    requestTimeoutMs?: number;
    /** Aborts every pending request (the overall budget). */
    signal?: AbortSignal;
}

/** Rejects with {@link FontTimeoutError} after `ms`; `onTimeout` runs first. */
function raceTimeout<T>(work: Promise<T>, ms: number, onTimeout?: () => void): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
            onTimeout?.();
            reject(new FontTimeoutError());
        }, ms);
    });
    return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

/** A fetch that is aborted after the per-request timeout or when the outer signal aborts. */
function fetchWithTimeout(url: string, opts: FontFetchOptions): Promise<Response> {
    const fetchImpl = opts.fetchImpl ?? fetch;
    const controller = new AbortController();
    const outer = opts.signal;
    if (outer?.aborted) return Promise.reject(new FontTimeoutError());
    const onAbort = () => controller.abort();
    outer?.addEventListener('abort', onAbort);
    return raceTimeout(fetchImpl(url, { signal: controller.signal }), opts.requestTimeoutMs ?? FONT_FETCH_TIMEOUT_MS, onAbort)
        .catch((e: unknown) => {
            // An abort here is always one of our timeouts (per request or the overall budget).
            if (isAbort(e)) throw new FontTimeoutError();
            throw e;
        })
        .finally(() => outer?.removeEventListener('abort', onAbort));
}

/** Whether `e` is an abort (`DOMException` is not an `Error` in every runtime). */
function isAbort(e: unknown): boolean {
    return typeof e === 'object' && e !== null && (e as { name?: unknown }).name === 'AbortError';
}

function dropReason(e: unknown): FaceDropReason {
    if (e instanceof FontTimeoutError) return 'timeout';
    if (e instanceof Error && e.message === 'font_fetch_status') return 'status';
    return 'network';
}

function toBase64(bytes: Uint8Array): string {
    let binary = '';
    const CHUNK = 0x8000;
    for (let i = 0; i < bytes.length; i += CHUNK) binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
    return btoa(binary);
}

async function fetchDataUrl(url: string, opts: FontFetchOptions): Promise<string> {
    const res = await fetchWithTimeout(url, opts);
    if (!res.ok) throw new Error('font_fetch_status');
    const blob = await res.blob();
    const ext = /\.([a-z0-9]+)(?:[?#]|$)/i.exec(url)?.[1]?.toLowerCase() ?? '';
    const mime = FONT_MIME[ext] || blob.type || 'application/octet-stream';
    return `data:${mime};base64,${toBase64(new Uint8Array(await blob.arrayBuffer()))}`;
}

/**
 * Inlines every `url(...)` of the faces as a data URL. A face whose file cannot be read is
 * dropped, and its reason code is kept in `reasons` (one entry per dropped face).
 */
export async function embedFontFaces(
    faces: string[], baseUrl: string, opts: FontFetchOptions = {},
): Promise<{ css: string; dropped: number; reasons: FaceDropReason[] }> {
    const reasons: FaceDropReason[] = [];
    const embedded = await Promise.all(faces.map(async (face) => {
        try {
            const urls = Array.from(face.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g));
            let out = face;
            for (const m of urls) {
                if (m[2].startsWith('data:')) continue;
                const data = await fetchDataUrl(new URL(m[2], baseUrl).href, opts);
                out = out.replace(m[0], `url(${data})`);
            }
            return out;
        } catch (e) {
            reasons.push(dropReason(e));
            return null;
        }
    }));
    return { css: embedded.filter((f): f is string => f !== null).join('\n'), dropped: reasons.length, reasons };
}

/** The ellipsis a cut line draws (not in its text). */
const ELLIPSIS = '\u2026';

/**
 * The element that may cut `el`'s text with an ellipsis, or `null`: the nearest of `el` and its
 * ancestors up to `root` (inclusive) with computed `text-overflow: ellipsis` or a line clamp
 * other than `none`.
 */
function ellipsisOwner(el: Element, root: HTMLElement): Element | null {
    for (let at: Element | null = el; at; at = at === root ? null : at.parentElement) {
        const style = getComputedStyle(at);
        if (style.textOverflow === 'ellipsis') return at;
        const clamp = style.getPropertyValue('-webkit-line-clamp') || style.getPropertyValue('line-clamp');
        if (clamp && clamp !== 'none') return at;
    }
    return null;
}

/** A run of an element's computed family stack, weight and style (`style`) for the text `shown`. */
function runOf(style: CSSStyleDeclaration, shown: string): TextRun {
    return {
        families: style.fontFamily.split(',').map(normalizeFamily).filter(Boolean),
        codePoints: new Set(Array.from(shown, (ch) => ch.codePointAt(0) as number)),
        clusters: new Set(markedClusters(shown)),
        weight: weightValue(style.fontWeight || 'normal'),
        style: style.fontStyle || 'normal',
    };
}

/**
 * The node's text, one run per text node: its parent element's computed family stack, weight
 * and style, and its code points (with the upper- and lower-case forms when the element
 * transforms its text, since the drawn form is the one that needs a face). Each element that can
 * cut a line of that text with an ellipsis ({@link ellipsisOwner}) adds one run of U+2026 in its
 * own stack, weight and style, once: CSS draws the ellipsis with the font of the block that cuts,
 * not with that of the text inside it.
 */
function textRuns(node: HTMLElement): TextRun[] {
    const runs: TextRun[] = [];
    const owners = new Set<Element>();
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
        const value = text.nodeValue ?? '';
        const el = text.parentElement;
        if (!value || !el) continue;
        const style = getComputedStyle(el);
        const transform = style.textTransform;
        const shown = transform && transform !== 'none' ? `${value}${value.toUpperCase()}${value.toLowerCase()}` : value;
        runs.push(runOf(style, shown));
        const owner = ellipsisOwner(el, node);
        if (owner) owners.add(owner);
    }
    for (const owner of owners) runs.push(runOf(getComputedStyle(owner), ELLIPSIS));
    return runs;
}

export interface FontEmbedResult {
    css: string;
    /** Faces that could not be read. */
    dropped: number;
    /** One reason code per dropped face. */
    reasons: FaceDropReason[];
    /** Faces the text needs, before the {@link MAX_FONT_FACES} cut. */
    needed: number;
    /** Faces left out by the {@link MAX_FONT_FACES} cut. */
    truncated: number;
}

/**
 * The `@font-face` CSS (fonts inlined) that the node's text needs. Rejects with
 * {@link FontTimeoutError} when a stylesheet request times out.
 */
export async function buildFontEmbedCSS(node: HTMLElement, opts: FontFetchOptions = {}): Promise<FontEmbedResult> {
    const runs = textRuns(node);
    const sources: { css: string; base: string }[] = [];
    for (const sheet of Array.from(document.styleSheets)) {
        const base = sheet.href ?? window.location.href;
        try {
            const faces = Array.from(sheet.cssRules).filter((r) => r.constructor.name === 'CSSFontFaceRule' || r.type === 5);
            if (faces.length) sources.push({ css: faces.map((r) => r.cssText).join('\n'), base });
        } catch {
            // A cross-origin sheet hides its rules; read its text instead.
            if (!sheet.href) continue;
            const res = await fetchWithTimeout(sheet.href, opts);
            if (res.ok) sources.push({ css: await res.text(), base });
        }
    }
    const perSheet = pickFontFaces(sources.map((src) => src.css), runs, sources.map((src) => src.base));
    const picked = sources.map((src, i) => ({ base: src.base, faces: perSheet[i] }));
    const needed = picked.reduce((n, p) => n + p.faces.length, 0);
    const parts: string[] = [];
    const reasons: FaceDropReason[] = [];
    let budget = MAX_FONT_FACES;
    for (const src of picked) {
        const faces = src.faces.slice(0, Math.max(0, budget));
        budget -= faces.length;
        if (!faces.length) continue;
        const out = await embedFontFaces(faces, src.base, opts);
        parts.push(out.css);
        reasons.push(...out.reasons);
    }
    return {
        css: parts.join('\n'),
        dropped: reasons.length,
        reasons,
        needed,
        truncated: Math.max(0, needed - MAX_FONT_FACES),
    };
}

/** Why the image fell back to fewer or system fonts (log codes; several can apply). */
export type FontFallback = 'font_embed_failed' | 'font_embed_timeout' | 'font_partial' | 'font_truncated';

export interface RenderOptions extends Omit<FontFetchOptions, 'signal'> {
    width?: number;
    /** Budget of the whole font embed (default {@link FONT_BUDGET_MS}). */
    fontBudgetMs?: number;
    /**
     * Refuse to draw (reject with {@link ImageUnreadableError}) when an `<img>` of the node cannot
     * be decoded or its file cannot be read, instead of drawing the transparent placeholder.
     */
    requireImages?: boolean;
}

/** An `<img>` of the node could not be decoded or read: the image is not drawn (`requireImages`). */
export class ImageUnreadableError extends Error {
    constructor() {
        super('image_unreadable');
        this.name = 'ImageUnreadableError';
    }
}

/**
 * Every `<img>` of the node decodes, and its file (unless a data URL) can be read: the request
 * html-to-image makes to inline it. Rejects with {@link ImageUnreadableError} otherwise. A runtime
 * without `decode` (jsdom) skips that step.
 */
async function checkImages(node: HTMLElement, opts: FontFetchOptions): Promise<void> {
    for (const img of Array.from(node.querySelectorAll('img'))) {
        try {
            if (typeof img.decode === 'function') await img.decode();
            const src = img.currentSrc || img.src;
            if (!src || src.startsWith('data:')) continue;
            const res = await fetchWithTimeout(src, opts);
            if (!res.ok) throw new Error('image_status');
        } catch {
            throw new ImageUnreadableError();
        }
    }
}

export interface RenderResult {
    canvas: HTMLCanvasElement;
    /** Every font fallback that happened, in a stable order; empty when the fonts embedded fully. */
    fontFallbacks: FontFallback[];
    /** Face counts when the {@link MAX_FONT_FACES} cut applied, else `null`. */
    fontTruncation: { needed: number; truncated: number } | null;
}

/** A border width in px from the computed style (0 when unset). */
function borderPx(style: CSSStyleDeclaration, side: 'left' | 'right' | 'top' | 'bottom'): number {
    return parseFloat(style.getPropertyValue(`border-${side}-width`)) || 0;
}

/** The node's layout box as html-to-image 1.11.13 measures it (`util.js` `getNodeWidth` / `getNodeHeight`). */
function layoutBox(node: HTMLElement): { width: number; height: number } {
    const style = getComputedStyle(node);
    return {
        width: node.clientWidth + borderPx(style, 'left') + borderPx(style, 'right'),
        height: node.clientHeight + borderPx(style, 'top') + borderPx(style, 'bottom'),
    };
}

/**
 * Draws the node on a canvas exactly `width` pixels wide (the height follows its layout box's
 * aspect, rounded to a whole pixel), at its exact font sizes ({@link withExactFontSizes}). Children
 * marked {@link EXCLUDE_ATTR} are left out; those marked {@link NOWRAP_ATTR} stay on one line
 * ({@link EXPORT_FIT_CSS}). Font embedding never blocks past its budget; it
 * degrades to system fonts instead. Rejects when the node cannot be drawn, and with
 * {@link ImageUnreadableError} when `requireImages` is set and one of its images cannot be read.
 */
export async function renderToCanvas(node: HTMLElement, opts: RenderOptions = {}): Promise<RenderResult> {
    const { options, fontFallbacks, fontTruncation } = await exportOptions(node, opts);
    // Loaded at export time: the library is only needed when the user saves a poster.
    const { toCanvas } = await import('html-to-image');
    const canvas = await withExactFontSizes(node, (css) => toCanvas(node, { ...options, fontEmbedCSS: `${options.fontEmbedCSS}\n${css}` }));
    return { canvas, fontFallbacks, fontTruncation };
}

/**
 * The SVG document (a `data:` URL) that {@link renderToCanvas} draws on its canvas, made with the
 * same options. The real-browser check `scripts/check-poster-breaks.mjs` reads its line boxes.
 */
export async function renderToSvg(node: HTMLElement, opts: RenderOptions = {}): Promise<string> {
    const { options } = await exportOptions(node, opts);
    const { toSvg } = await import('html-to-image');
    return withExactFontSizes(node, (css) => toSvg(node, { ...options, fontEmbedCSS: `${options.fontEmbedCSS}\n${css}` }));
}

/** While an export is drawn, each element of the node carries its computed font size here. */
export const FONT_SIZE_ATTR = 'data-image-font-size';

/**
 * Runs `draw` with every element of `node` (itself included) marked with its own computed font
 * size ({@link FONT_SIZE_ATTR}), giving it the rules (`!important`, one per size) that set each
 * marked element of the clone back to that size; the marks are removed in a `finally`, so the
 * page never keeps them.
 *
 * Why: html-to-image 1.11.13 copies each computed style onto its clone inline, but writes every
 * font size as `floor(px) - 0.1` (`clone-node.js`, `cloneCSSStyle`): 13 px becomes 12.9 px and a
 * fitted 16.25 px becomes 15.9 px. The clone's text is then narrower than the poster's, so a line
 * the poster breaks can fit whole in the image, and a balanced or phrase-broken line can break at
 * another place. With the exact size back, the clone lays its text out as the poster does (the
 * other inlined values, the inherited `-webkit-locale` among them, are copied as computed).
 *
 * The marks sit on React-owned nodes (the export copy) for the whole asynchronous draw. That is
 * safe because the copy does not change while it is drawn: both poster pages hold every control
 * that changes it while Save runs (`saving` → `disabledReason`), and the year poster's Save is
 * itself held while anything the copy draws is still on its way (a soft bitmap, a picked photo,
 * her phrase's count). A re-render that keeps the nodes keeps the marks too (React writes only
 * the attributes it renders). Only a node React replaced mid-draw would lose its mark and be
 * drawn at the floored size. The one way left: a choice write still in flight when Save is
 * pressed, whose refetched payload, adopted during the draw, carries other content than shown.
 */
export async function withExactFontSizes<T>(node: HTMLElement, draw: (css: string) => Promise<T>): Promise<T> {
    const marked: { el: Element; before: string | null }[] = [];
    const sizes = new Set<string>();
    for (const el of [node, ...Array.from(node.querySelectorAll('*'))]) {
        const size = getComputedStyle(el).fontSize;
        // Only a plain px length is written into a selector (never anything else from the page).
        if (!/^\d+(?:\.\d+)?px$/.test(size)) continue;
        marked.push({ el, before: el.getAttribute(FONT_SIZE_ATTR) });
        el.setAttribute(FONT_SIZE_ATTR, size);
        sizes.add(size);
    }
    try {
        return await draw(Array.from(sizes, (s) => `[${FONT_SIZE_ATTR}="${s}"] { font-size: ${s} !important; }`).join('\n'));
    } finally {
        for (const { el, before } of marked) {
            if (before === null) el.removeAttribute(FONT_SIZE_ATTR);
            else el.setAttribute(FONT_SIZE_ATTR, before);
        }
    }
}

/** The `html-to-image` options of an export, with the font fallbacks met while building them. */
async function exportOptions(node: HTMLElement, opts: RenderOptions): Promise<{
    options: NonNullable<Parameters<typeof import('html-to-image').toCanvas>[1]>;
    fontFallbacks: FontFallback[];
    fontTruncation: RenderResult['fontTruncation'];
}> {
    const width = opts.width ?? POSTER_EXPORT_WIDTH;
    if (opts.requireImages) await checkImages(node, opts);
    const budget = new AbortController();
    const fallbacks = new Set<FontFallback>();
    let fontEmbedCSS = '';
    let fontTruncation: RenderResult['fontTruncation'] = null;
    try {
        const work = (async () => {
            await document.fonts?.ready;
            return buildFontEmbedCSS(node, { ...opts, signal: budget.signal });
        })();
        const fonts = await raceTimeout(work, opts.fontBudgetMs ?? FONT_BUDGET_MS, () => budget.abort());
        fontEmbedCSS = fonts.css;
        if (fonts.reasons.includes('timeout')) fallbacks.add('font_embed_timeout');
        if (fonts.dropped > 0) fallbacks.add('font_partial');
        if (fonts.truncated > 0) {
            fallbacks.add('font_truncated');
            fontTruncation = { needed: fonts.needed, truncated: fonts.truncated };
        }
    } catch (e) {
        fallbacks.add(e instanceof FontTimeoutError ? 'font_embed_timeout' : 'font_embed_failed');
    } finally {
        budget.abort();
    }
    // The canvas is sized exactly: html-to-image draws the node's layout box (`clientWidth` plus the
    // borders, never the client rect, which is fractional under display scaling) and assigns
    // `canvasWidth * pixelRatio` to `canvas.width`, which truncates. So the ratio is 1 and the
    // integer size is given outright: `width`, and the height that follows the box's aspect.
    const box = layoutBox(node);
    const size = box.width > 0 && box.height > 0
        ? { canvasWidth: width, canvasHeight: Math.round((width * box.height) / box.width) }
        : {};
    // CSP dependency: html-to-image must always get a non-empty `fontEmbedCSS` (EXPORT_FIT_CSS at the
    // least). Without it the library adds a <base> (refused by `base-uri 'none'`) and fetches
    // stylesheets through `connect-src`.
    const options = {
        pixelRatio: 1,
        ...size,
        fontEmbedCSS: fontEmbedCSS ? `${fontEmbedCSS}\n${EXPORT_FIT_CSS}` : EXPORT_FIT_CSS,
        cacheBust: false,
        imagePlaceholder: IMAGE_PLACEHOLDER,
        filter: (n: HTMLElement) => !(n instanceof Element && n.hasAttribute(EXCLUDE_ATTR)),
    };
    const order: FontFallback[] = ['font_embed_failed', 'font_embed_timeout', 'font_partial', 'font_truncated'];
    return { options, fontFallbacks: order.filter((c) => fallbacks.has(c)), fontTruncation };
}

/** The canvas as a PNG blob. */
export function canvasToPng(canvas: HTMLCanvasElement): Promise<Blob> {
    return new Promise((resolve, reject) => {
        canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('png_encode_failed'))), 'image/png');
    });
}

/** The export kinds the local handoff accepts (`backend/services/memories/exports.py`). */
export type ExportKind = 'png';

const EXPORT_MIME: Record<ExportKind, string> = { png: 'image/png' };

/** Why a handoff failed (a log code). */
export type SaveErrorCode = 'export_rejected' | 'export_too_large' | 'export_timeout' | 'export_network' | 'export_cancelled';

export class SaveError extends Error {
    constructor(readonly code: SaveErrorCode) {
        super(code);
        this.name = 'SaveError';
    }
}

/** The only outcome: the bytes reached the local server and the save dialog URL was opened. */
export type SaveOutcome = 'handed_off';

/**
 * Saves an export: posts the bytes to the local in-memory handoff, then opens its download
 * URL in a hidden iframe so the webview shows its native save dialog. The server sanitises
 * `filename` and forces the extension to `kind`. Rejects with a {@link SaveError}. Aborting
 * `signal` aborts the upload and rejects with `export_cancelled`; no download is opened then.
 */
export async function saveBlob(
    blob: Blob, kind: ExportKind, filename: string, fetchImpl: typeof fetch = fetch, signal?: AbortSignal,
): Promise<{ outcome: SaveOutcome }> {
    if (signal?.aborted) throw new SaveError('export_cancelled');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), EXPORT_POST_TIMEOUT_MS);
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort);
    let res: Response;
    try {
        res = await fetchImpl(`/api/memories/export?kind=${kind}`, {
            method: 'POST',
            body: blob,
            headers: { 'Content-Type': EXPORT_MIME[kind] },
            signal: controller.signal,
        });
    } catch (e) {
        if (signal?.aborted) throw new SaveError('export_cancelled');
        throw new SaveError(isAbort(e) ? 'export_timeout' : 'export_network');
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
    }
    if (!res.ok) throw new SaveError(res.status === 413 ? 'export_too_large' : 'export_rejected');
    let token: unknown;
    try {
        token = ((await res.json()) as { token?: unknown }).token;
    } catch {
        throw new SaveError('export_rejected');
    }
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(token)) throw new SaveError('export_rejected');
    if (signal?.aborted) throw new SaveError('export_cancelled');
    openDownloadUrl(`/api/memories/export/${token}?filename=${encodeURIComponent(filename)}`);
    return { outcome: 'handed_off' };
}

/** {@link saveBlob} for a PNG; `signal` cancels it as there. */
export function savePng(blob: Blob, filename: string, fetchImpl?: typeof fetch, signal?: AbortSignal): Promise<{ outcome: SaveOutcome }> {
    return saveBlob(blob, 'png', filename, fetchImpl, signal);
}
