import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';

vi.mock('html-to-image', () => ({ toCanvas: vi.fn(async () => document.createElement('canvas')) }));
vi.mock('../../../utils/download', () => ({ openDownloadUrl: vi.fn() }));
import { toCanvas } from 'html-to-image';
import { openDownloadUrl } from '../../../utils/download';
import {
    buildFontEmbedCSS, embedFontFaces, EXPORT_FIT_CSS, FONT_SIZE_ATTR, withExactFontSizes, ImageUnreadableError, markedClusters, MAX_FONT_FACES, NOWRAP_ATTR, pickFontFaces, renderToCanvas, saveBlob, SaveError, savePng,
} from './posterImage';
import type { TextRun } from './posterImage';

const cps = (s: string) => new Set(Array.from(s).map((c) => c.codePointAt(0) as number));

const CSS = `
@font-face { font-family: 'Noto Serif JP'; src: url(https://fonts.example/a.woff2) format('woff2'); unicode-range: U+3000-30FF; }
@font-face { font-family: 'Noto Serif JP'; src: url(https://fonts.example/b.woff2) format('woff2'); unicode-range: U+4E00-4E0F; }
@font-face { font-family: "Noto Sans"; src: url(https://fonts.example/c.woff2) format('woff2'); }
@font-face { font-family: 'Unused'; src: url(https://fonts.example/d.woff2) format('woff2'); }
`;

/** A text run as the browser sees it: one family stack, normal weight and style. */
const run = (families: string[], text: string, weight = 400, style = 'normal'): TextRun =>
    ({ families, codePoints: cps(text), clusters: new Set(markedClusters(text)), weight, style });

describe('pickFontFaces', () => {
    it('keeps only used families whose range covers the poster text', () => {
        const [picked] = pickFontFaces([CSS], [run(['noto serif jp'], 'あ'), run(['noto sans'], 'A')]);
        expect(picked).toHaveLength(2);
        expect(picked[0]).toContain('a.woff2');
        expect(picked[1]).toContain('c.woff2');
    });

    it('reads unicode-range lists, spans, single points and wildcards', () => {
        const covers = (range: string, text: string) =>
            pickFontFaces([`@font-face { font-family: 'R'; src: url(/r.woff2); unicode-range: ${range}; }`], [run(['r'], text)])[0].length === 1;
        expect(covers('U+0000-00FF, U+0131', 'A')).toBe(true);
        expect(covers('U+0000-00FF, U+0131', 'ı')).toBe(true);
        expect(covers('U+3000-30FF', 'あ')).toBe(true);
        expect(covers('U+4??', 'ѐ')).toBe(true);
        expect(covers('U+0131', 'ı')).toBe(true);
        expect(covers('U+3000-30FF', 'A🌸')).toBe(false);
    });

    it('takes a code point from the first family of the stack that covers it, never from a later one', () => {
        const css = `
@font-face { font-family: 'TC'; src: url(/tc-han.woff2); unicode-range: U+4E00-4E0F; }
@font-face { font-family: 'JP'; src: url(/jp-han.woff2); unicode-range: U+4E00-4E0F; }
@font-face { font-family: 'JP'; src: url(/jp-kana.woff2); unicode-range: U+3040-309F; }
`;
        const [tc] = pickFontFaces([css], [run(['tc', 'jp'], '一あ')]);
        expect(tc).toEqual([expect.stringContaining('tc-han'), expect.stringContaining('jp-kana')]);
        const [jp] = pickFontFaces([css], [run(['jp'], '一あ')]);
        expect(jp).toEqual([expect.stringContaining('jp-han'), expect.stringContaining('jp-kana')]);
    });

    it('skips a system family with no face and needs no face for a code point no web face covers', () => {
        const [picked] = pickFontFaces([CSS], [run(['system-ui', 'noto serif jp'], 'あ🌸')]);
        expect(picked).toEqual([expect.stringContaining('a.woff2')]);
    });

    it('takes the next family too when a face only names an installed font', () => {
        const css = `
@font-face { font-family: 'Sys'; src: local("Segoe UI Emoji"); unicode-range: U+1FAEA; }
@font-face { font-family: 'Own'; src: url(/emoji.woff2); unicode-range: U+1FAEA; }
`;
        const [picked] = pickFontFaces([css], [run(['sys', 'own'], '\u{1FAEA}')]);
        expect(picked).toEqual([expect.stringContaining('Segoe UI Emoji'), expect.stringContaining('emoji.woff2')]);
    });

    it('adds the first later face that holds a base and its marks together, since one font draws a cluster', () => {
        // The base's own family has no such mark and the marks' font no such base: only `KM` can draw them.
        const css = `
@font-face { font-family: 'JP'; src: url(/jp.woff2); unicode-range: U+6F22, U+3042; }
@font-face { font-family: 'Marks'; src: url(/marks.woff2); unicode-range: U+0300-036F, U+1DC4-1DC5, U+3042; }
@font-face { font-family: 'KM'; src: url(/km-1.woff2); unicode-range: U+1DC4-1DC5, U+4E00; }
@font-face { font-family: 'KM'; src: url(/km-2.woff2); unicode-range: U+1DC4-1DC5, U+6F22; }
`;
        const families = ['jp', 'marks', 'km'];
        expect(pickFontFaces([css], [run(families, '\u6F22\u1DC5')])[0]).toEqual([
            expect.stringContaining('/jp.woff2'), expect.stringContaining('/marks.woff2'), expect.stringContaining('/km-2.woff2'),
        ]);
        // The marks' font holds this base too: nothing more is needed.
        expect(pickFontFaces([css], [run(families, '\u3042\u1DC5')])[0]).toEqual([
            expect.stringContaining('/jp.woff2'), expect.stringContaining('/marks.woff2'),
        ]);
        // The same characters apart are no cluster.
        expect(pickFontFaces([css], [run(families, '\u6F22')])[0]).toEqual([expect.stringContaining('/jp.woff2')]);
    });

    it('lets a face without unicode-range cover every code point of its family', () => {
        const [picked] = pickFontFaces([CSS], [run(['noto sans', 'noto serif jp'], 'あA')]);
        expect(picked).toEqual([expect.stringContaining('c.woff2')]);
    });

    it('keeps the static face whose weight and style match, else every face of the range', () => {
        const css = `
@font-face { font-family: 'S'; font-weight: 400; font-style: normal; src: url(/s-400.woff2); unicode-range: U+0041; }
@font-face { font-family: 'S'; font-weight: 700; font-style: normal; src: url(/s-700.woff2); unicode-range: U+0041; }
@font-face { font-family: 'S'; font-weight: 100 900; font-style: italic; src: url(/s-italic.woff2); unicode-range: U+0041; }
`;
        expect(pickFontFaces([css], [run(['s'], 'A', 700)])[0]).toEqual([expect.stringContaining('s-700')]);
        expect(pickFontFaces([css], [run(['s'], 'A', 400, 'italic')])[0]).toEqual([expect.stringContaining('s-italic')]);
        expect(pickFontFaces([css], [run(['s'], 'A', 300)])[0]).toHaveLength(3);
    });

    it('takes a face present in two stylesheets from the first one only', () => {
        const a = "@font-face { font-family: 'JP'; font-weight: 100 900; src: url(/assets/jp-0.woff2); unicode-range: U+4E00; }";
        const b = `${a}\n@font-face { font-family: 'JP'; font-weight: 100 900; src: url(/assets/jp-0.woff2); unicode-range: U+4E00, U+4E01; }`;
        const bases = ['http://app.local/assets/a.css', 'http://app.local/assets/b.css'];
        // The second sheet's copy is the same face; its block with another range is not.
        expect(pickFontFaces([a, b], [run(['jp'], '一丁')], bases)).toEqual([
            [expect.stringContaining('jp-0.woff2')],
            [expect.stringContaining('U+4E00, U+4E01')],
        ]);
    });

    it('keeps two faces whose same relative source resolves to two files', () => {
        const css = "@font-face { font-family: 'JP'; src: url(jp-0.woff2); unicode-range: U+4E00; }";
        const picked = pickFontFaces([css, css], [run(['jp'], '一')], ['http://app.local/a/x.css', 'http://app.local/b/x.css']);
        expect(picked.map((sheet) => sheet.length)).toEqual([1, 1]);
    });

    it('looks across every stylesheet for the first covering family and keeps each sheet in order', () => {
        const a = "@font-face { font-family: 'JP'; src: url(/jp.woff2); unicode-range: U+4E00; }";
        const b = "@font-face { font-family: 'TC'; src: url(/tc.woff2); unicode-range: U+4E00; }";
        expect(pickFontFaces([a, b], [run(['tc', 'jp'], '一')])).toEqual([[], [expect.stringContaining('tc.woff2')]]);
    });
});

describe('markedClusters', () => {
    it('gives each base with its combining marks, without the variation selectors', () => {
        expect(markedClusters('漢\u1DC5字( \u00A8\u032E )')).toEqual(['漢\u1DC5', '\u00A8\u032E']);
        expect(markedClusters('\u2764\uFE0F \u2B1B\uFE0E 漢字')).toEqual([]);
        expect(markedClusters('\uFF65\u1DC4\uFE0E')).toEqual(['\uFF65\u1DC4']);
    });
});

describe('embedFontFaces', () => {
    it('inlines each font file as a data URL and drops faces that fail', async () => {
        const fetchImpl = vi.fn(async (url: string) => {
            if (url.includes('bad')) throw new Error('offline');
            if (url.includes('gone')) return new Response('', { status: 404 });
            return new Response('x', { headers: { 'Content-Type': 'font/woff2' } });
        });
        const faces = [
            "@font-face { font-family: 'A'; src: url(https://fonts.example/a.woff2) format('woff2'); }",
            "@font-face { font-family: 'B'; src: url(\"https://fonts.example/bad.woff2\") format('woff2'); }",
            "@font-face { font-family: 'C'; src: url(https://fonts.example/gone.woff2) format('woff2'); }",
        ];
        const out = await embedFontFaces(faces, 'https://fonts.example/css', { fetchImpl: fetchImpl as unknown as typeof fetch });
        expect(out.css).toContain('url(data:font/woff2;base64,');
        expect(out.css).not.toContain('bad.woff2');
        expect(out.dropped).toBe(2);
        expect([...out.reasons].sort()).toEqual(['network', 'status']);
    });

    it('drops a face whose request outlives the per-request timeout, with a timeout reason', async () => {
        const fetchImpl = vi.fn(() => new Promise<Response>(() => {}));
        const faces = ["@font-face { font-family: 'A'; src: url(https://fonts.example/slow.woff2); }"];
        const out = await embedFontFaces(faces, 'https://fonts.example/css', {
            fetchImpl: fetchImpl as unknown as typeof fetch, requestTimeoutMs: 5,
        });
        expect(out).toEqual({ css: '', dropped: 1, reasons: ['timeout'] });
        expect((fetchImpl.mock.calls[0] as unknown[])[1]).toEqual(expect.objectContaining({ signal: expect.any(AbortSignal) }));
    });
});


/** A poster node whose text uses one family, and stub stylesheets (one cross-origin). */
function stage(text: string, sheets: { href: string | null; css?: string }[]) {
    const node = document.createElement('div');
    node.style.fontFamily = "'Noto Serif JP'";
    node.textContent = text;
    document.body.appendChild(node);
    const list = sheets.map((sh) => ({
        href: sh.href,
        get cssRules(): CSSRuleList {
            if (sh.css === undefined) throw new DOMException('cross-origin', 'SecurityError');
            return [] as unknown as CSSRuleList;
        },
    }));
    Object.defineProperty(document, 'styleSheets', { configurable: true, get: () => list });
    return node;
}

const face = (i: number, range: string) =>
    `@font-face { font-family: 'Noto Serif JP'; src: url(https://fonts.example/${i}.woff2); unicode-range: ${range}; }`;

describe('buildFontEmbedCSS', () => {
    afterEach(() => {
        delete (document as unknown as { styleSheets?: unknown }).styleSheets;
        document.body.innerHTML = '';
    });

    it('reads a cross-origin sheet as text and inlines only the faces the text needs', async () => {
        const node = stage('あ', [{ href: 'https://fonts.example/css' }]);
        const sheet = [face(1, 'U+3000-30FF'), face(2, 'U+4E00-4E0F')].join('\n');
        const fetchImpl = vi.fn(async (url: string) => new Response(url.endsWith('/css') ? sheet : 'x'));
        const out = await buildFontEmbedCSS(node, { fetchImpl: fetchImpl as unknown as typeof fetch });
        expect(out).toEqual(expect.objectContaining({ dropped: 0, needed: 1, truncated: 0 }));
        expect(out.css).toContain('data:font/woff2;base64,');
        expect(fetchImpl).toHaveBeenCalledTimes(2);
    });

    it('reports how many faces the budget cut', async () => {
        const node = stage('A', [{ href: 'https://fonts.example/css' }]);
        const sheet = Array.from({ length: MAX_FONT_FACES + 3 }, (_, i) => face(i, 'U+0041')).join('\n');
        const fetchImpl = vi.fn(async (url: string) => new Response(url.endsWith('/css') ? sheet : 'x'));
        const out = await buildFontEmbedCSS(node, { fetchImpl: fetchImpl as unknown as typeof fetch });
        expect(out.needed).toBe(MAX_FONT_FACES + 3);
        expect(out.truncated).toBe(3);
        expect(fetchImpl).toHaveBeenCalledTimes(1 + MAX_FONT_FACES);
    });

    it('embeds only the faces the browser draws each element with, once each', async () => {
        // jsdom does not inherit computed styles: each text's parent carries its stack inline.
        const node = stage('', [{ href: 'https://fonts.example/css' }]);
        const zh = document.createElement('p');
        zh.style.fontFamily = '"TC", "JP", system-ui';
        zh.textContent = '一あ';
        const name = document.createElement('span');
        name.lang = 'ja';
        name.style.fontFamily = '"JP", system-ui';
        name.textContent = '一あ';
        const mark = document.createElement('span');
        mark.style.fontFamily = '"Latin"';
        mark.style.textTransform = 'uppercase';
        mark.textContent = 'a';
        node.append(zh, name, mark);
        const sheet = [
            "@font-face { font-family: 'TC'; src: url(https://fonts.example/tc-han.woff2); unicode-range: U+4E00-4E0F; }",
            "@font-face { font-family: 'JP'; src: url(https://fonts.example/jp-han.woff2); unicode-range: U+4E00-4E0F; }",
            "@font-face { font-family: 'JP'; src: url(https://fonts.example/jp-kana.woff2); unicode-range: U+3040-309F; }",
            "@font-face { font-family: 'TC'; src: url(https://fonts.example/tc-unused.woff2); unicode-range: U+5000-50FF; }",
            "@font-face { font-family: 'Latin'; src: url(https://fonts.example/upper.woff2); unicode-range: U+0041; }",
            "@font-face { font-family: 'Latin'; src: url(https://fonts.example/lower.woff2); unicode-range: U+0061; }",
        ].join('\n');
        const fetched: string[] = [];
        const fetchImpl = vi.fn(async (url: string) => {
            fetched.push(url);
            return new Response(url.endsWith('/css') ? sheet : 'x');
        });
        const out = await buildFontEmbedCSS(node, { fetchImpl: fetchImpl as unknown as typeof fetch });
        expect(fetched.slice(1).map((u) => u.split('/').pop()).sort()).toEqual([
            'jp-han.woff2', 'jp-kana.woff2', 'lower.woff2', 'tc-han.woff2', 'upper.woff2',
        ]);
        expect(out).toEqual(expect.objectContaining({ needed: 5, truncated: 0, dropped: 0 }));
    });

    it('embeds the face that holds a kanji and its mark together', async () => {
        const node = stage('', [{ href: 'https://fonts.example/css' }]);
        const text = document.createElement('p');
        text.style.fontFamily = '"JP", "Marks", "KM"';
        text.textContent = '漢\u1DC5';
        node.append(text);
        const sheet = [
            "@font-face { font-family: 'JP'; src: url(https://fonts.example/jp.woff2); unicode-range: U+6F22; }",
            "@font-face { font-family: 'Marks'; src: url(https://fonts.example/marks.woff2); unicode-range: U+1DC4-1DC5; }",
            "@font-face { font-family: 'KM'; src: url(https://fonts.example/km.woff2); unicode-range: U+1DC4-1DC5, U+6F22; }",
        ].join('\n');
        const fetched: string[] = [];
        const fetchImpl = vi.fn(async (url: string) => {
            fetched.push(url);
            return new Response(url.endsWith('/css') ? sheet : 'x');
        });
        await buildFontEmbedCSS(node, { fetchImpl: fetchImpl as unknown as typeof fetch });
        expect(fetched.slice(1).map((u) => u.split('/').pop()).sort()).toEqual(['jp.woff2', 'km.woff2', 'marks.woff2']);
    });

    it.each([
        ['a plain line', null, false],
        ['a line cut with text-overflow: ellipsis on the clipping ancestor', ['text-overflow', 'ellipsis'], true],
        ['a line clamped by -webkit-line-clamp', ['-webkit-line-clamp', '2'], true],
    ] as const)('embeds the ellipsis face only for %s', async (_name, cut, wantsEllipsis) => {
        // An ellipsis on an element outside the poster never counts.
        const outside = document.createElement('div');
        outside.style.textOverflow = 'ellipsis';
        document.body.appendChild(outside);
        const node = stage('', [{ href: 'https://fonts.example/css' }]);
        outside.appendChild(node);
        // The cutting block's stack draws the ellipsis, not the stack of the text inside it.
        const box = document.createElement('p');
        if (cut) box.style.setProperty(cut[0], cut[1]);
        box.style.fontFamily = '"Latin"';
        const text = document.createElement('span');
        text.lang = 'ja';
        text.style.fontFamily = '"JP", "Latin"';
        text.textContent = 'A';
        box.appendChild(text);
        node.appendChild(box);
        const sheet = [
            "@font-face { font-family: 'Latin'; src: url(https://fonts.example/latin.woff2); unicode-range: U+0041; }",
            "@font-face { font-family: 'Latin'; src: url(https://fonts.example/punct.woff2); unicode-range: U+2026; }",
            "@font-face { font-family: 'JP'; src: url(https://fonts.example/jp-punct.woff2); unicode-range: U+2026; }",
        ].join('\n');
        const fetched: string[] = [];
        const fetchImpl = vi.fn(async (url: string) => {
            fetched.push(url);
            return new Response(url.endsWith('/css') ? sheet : 'x');
        });
        await buildFontEmbedCSS(node, { fetchImpl: fetchImpl as unknown as typeof fetch });
        expect(fetched.slice(1).map((u) => u.split('/').pop()).sort()).toEqual(wantsEllipsis ? ['latin.woff2', 'punct.woff2'] : ['latin.woff2']);
    });

    it('rejects with a timeout when the stylesheet request stalls', async () => {
        const node = stage('A', [{ href: 'https://fonts.example/css' }]);
        const fetchImpl = vi.fn(() => new Promise<Response>(() => {}));
        await expect(buildFontEmbedCSS(node, { fetchImpl: fetchImpl as unknown as typeof fetch, requestTimeoutMs: 5 }))
            .rejects.toMatchObject({ name: 'FontTimeoutError' });
    });
});

describe('renderToCanvas', () => {
    afterEach(() => {
        delete (document as unknown as { styleSheets?: unknown }).styleSheets;
        document.body.innerHTML = '';
        vi.mocked(toCanvas).mockClear();
    });

    it('has no fallbacks when every face embeds', async () => {
        const node = stage('あ', [{ href: 'https://fonts.example/css' }]);
        const fetchImpl = vi.fn(async (url: string) => new Response(url.endsWith('/css') ? face(1, 'U+3000-30FF') : 'x'));
        const out = await renderToCanvas(node, { fetchImpl: fetchImpl as unknown as typeof fetch });
        expect(out.fontFallbacks).toEqual([]);
        expect(out.fontTruncation).toBeNull();
        expect(vi.mocked(toCanvas).mock.calls[0][1]).toEqual(expect.objectContaining({ fontEmbedCSS: expect.stringContaining('data:font/woff2') }));
    });

    it('reports every fallback at once: a timed-out face, the partial set and the budget cut', async () => {
        const node = stage('A', [{ href: 'https://fonts.example/css' }]);
        const sheet = Array.from({ length: MAX_FONT_FACES + 1 }, (_, i) => face(i, 'U+0041')).join('\n');
        const fetchImpl = vi.fn((url: string) => {
            if (url.endsWith('/css')) return Promise.resolve(new Response(sheet));
            if (url.endsWith('/0.woff2')) return new Promise<Response>(() => {});
            return Promise.resolve(new Response('x'));
        });
        const out = await renderToCanvas(node, { fetchImpl: fetchImpl as unknown as typeof fetch, requestTimeoutMs: 5 });
        expect(out.fontFallbacks).toEqual(['font_embed_timeout', 'font_partial', 'font_truncated']);
        expect(out.fontTruncation).toEqual({ needed: MAX_FONT_FACES + 1, truncated: 1 });
    });

    it('falls back to system fonts when the whole embed outlives its budget', async () => {
        const node = stage('A', [{ href: 'https://fonts.example/css' }]);
        const fetchImpl = vi.fn(() => new Promise<Response>(() => {}));
        const out = await renderToCanvas(node, { fetchImpl: fetchImpl as unknown as typeof fetch, requestTimeoutMs: 10000, fontBudgetMs: 5 });
        expect(out.fontFallbacks).toEqual(['font_embed_timeout']);
        const css = vi.mocked(toCanvas).mock.calls[0][1]!.fontEmbedCSS!;
        expect(css.startsWith(EXPORT_FIT_CSS)).toBe(true);
        expect(css).not.toContain('@font-face');
    });

    it('draws the clone at the exact font sizes and leaves no mark on the page', async () => {
        const node = stage('', []);
        node.style.fontSize = '16.25px';
        const label = document.createElement('span');
        label.style.fontSize = '13px';
        label.setAttribute(FONT_SIZE_ATTR, 'kept');
        label.textContent = 'いちばん多く届いた日';
        node.appendChild(label);
        let seen: (string | null)[] = [];
        vi.mocked(toCanvas).mockImplementationOnce(async (n) => {
            seen = [n.getAttribute(FONT_SIZE_ATTR), label.getAttribute(FONT_SIZE_ATTR)];
            return document.createElement('canvas');
        });
        await renderToCanvas(node, { fetchImpl: vi.fn() as unknown as typeof fetch });
        expect(seen).toEqual(['16.25px', '13px']);
        const css = vi.mocked(toCanvas).mock.calls[0][1]!.fontEmbedCSS!;
        expect(css).toContain(`[${FONT_SIZE_ATTR}="16.25px"] { font-size: 16.25px !important; }`);
        expect(css).toContain(`[${FONT_SIZE_ATTR}="13px"] { font-size: 13px !important; }`);
        expect(node.hasAttribute(FONT_SIZE_ATTR)).toBe(false);
        expect(label.getAttribute(FONT_SIZE_ATTR)).toBe('kept');
    });

    it('always adds the single-line fit rules, which beat the clone\'s copied inline widths', async () => {
        // html-to-image copies every computed style inline (widths in px, white-space normal), so
        // a pill measured with the screen font wraps when the export font is wider (D-M6).
        const node = stage('A', []);
        await renderToCanvas(node, { fetchImpl: vi.fn() as unknown as typeof fetch });
        const css = vi.mocked(toCanvas).mock.calls[0][1]!.fontEmbedCSS!;
        expect(css).toContain(`[${NOWRAP_ATTR}]`);
        expect(css).toContain('white-space: nowrap !important');
        expect(css).toContain('width: max-content !important');
    });

    it('logs font_embed_failed when the stylesheet cannot be read at all', async () => {
        const node = stage('A', [{ href: 'https://fonts.example/css' }]);
        const fetchImpl = vi.fn(async () => { throw new TypeError('offline'); });
        const out = await renderToCanvas(node, { fetchImpl: fetchImpl as unknown as typeof fetch });
        expect(out.fontFallbacks).toEqual(['font_embed_failed']);
    });

    /** A node whose layout box (what html-to-image sizes from) is `w` × `h`, its client rect `rect`. */
    function sized(w: number, h: number, rect: { width: number; height: number }) {
        const node = stage('A', []);
        Object.defineProperty(node, 'clientWidth', { configurable: true, get: () => w });
        Object.defineProperty(node, 'clientHeight', { configurable: true, get: () => h });
        node.getBoundingClientRect = () => ({ ...rect, x: 0, y: 0, top: 0, left: 0, right: rect.width, bottom: rect.height, toJSON: () => ({}) });
        return node;
    }
    /** The canvas size html-to-image 1.11.13 makes from these options (index.js `toCanvas`), truncated as `canvas.width` is. */
    function canvasSize(w: number, h: number, o: { pixelRatio?: number; canvasWidth?: number; canvasHeight?: number }) {
        const ratio = o.pixelRatio || 1;
        return { width: Math.trunc((o.canvasWidth || w) * ratio), height: Math.trunc((o.canvasHeight || h) * ratio) };
    }

    it('sizes the canvas exactly 1080 x 1350 from the layout box under fractional display scaling', async () => {
        const node = sized(448, 560, { width: 448.0000305175781, height: 560.0000381469727 });
        await renderToCanvas(node, { width: 1080, fetchImpl: vi.fn() as unknown as typeof fetch });
        const o = vi.mocked(toCanvas).mock.calls[0][1]!;
        expect(o).toEqual(expect.objectContaining({ pixelRatio: 1, canvasWidth: 1080, canvasHeight: 1350 }));
        expect(canvasSize(448, 560, o)).toEqual({ width: 1080, height: 1350 });
    });

    it('never truncates a size whose float product falls just under an integer', async () => {
        // 1080 / 268 * 335 is 1349.9999999999998 in floating point.
        const tall = sized(268, 335, { width: 268, height: 335 });
        await renderToCanvas(tall, { width: 1080, fetchImpl: vi.fn() as unknown as typeof fetch });
        expect(canvasSize(268, 335, vi.mocked(toCanvas).mock.calls[0][1]!)).toEqual({ width: 1080, height: 1350 });
        // 113 / 41 * 41 is 112.99999999999999: a caller's width is kept as asked.
        vi.mocked(toCanvas).mockClear();
        const narrow = sized(41, 82, { width: 41, height: 82 });
        await renderToCanvas(narrow, { width: 113, fetchImpl: vi.fn() as unknown as typeof fetch });
        expect(canvasSize(41, 82, vi.mocked(toCanvas).mock.calls[0][1]!)).toEqual({ width: 113, height: 226 });
    });

    describe('requireImages', () => {
        /** A node holding one picture at `src`, its `decode` answering `decodes`. */
        function withImage(src: string, decodes = true) {
            const node = stage('A', []);
            const img = document.createElement('img');
            img.src = src;
            img.decode = () => (decodes ? Promise.resolve() : Promise.reject(new DOMException('broken', 'EncodingError')));
            node.appendChild(img);
            return node;
        }

        it('draws when every picture decodes and its file can be read', async () => {
            const fetchImpl = vi.fn(async () => new Response('x'));
            await renderToCanvas(withImage('/api/content/media/a.jpg'), { requireImages: true, fetchImpl: fetchImpl as unknown as typeof fetch });
            expect(toCanvas).toHaveBeenCalledTimes(1);
            // A data URL (the frosted copy) needs no request.
            fetchImpl.mockClear();
            await renderToCanvas(withImage('data:image/png;base64,AAAA'), { requireImages: true, fetchImpl: fetchImpl as unknown as typeof fetch });
            expect(fetchImpl).not.toHaveBeenCalled();
        });

        it('refuses a picture that cannot be decoded or whose file cannot be read, drawing nothing', async () => {
            const ok = vi.fn(async () => new Response('x'));
            await expect(renderToCanvas(withImage('/api/content/media/a.jpg', false), { requireImages: true, fetchImpl: ok as unknown as typeof fetch }))
                .rejects.toBeInstanceOf(ImageUnreadableError);
            const missing = vi.fn(async () => new Response('', { status: 404 }));
            await expect(renderToCanvas(withImage('/api/content/media/b.jpg'), { requireImages: true, fetchImpl: missing as unknown as typeof fetch }))
                .rejects.toBeInstanceOf(ImageUnreadableError);
            const offline = vi.fn(async () => { throw new TypeError('offline'); });
            await expect(renderToCanvas(withImage('/api/content/media/c.jpg'), { requireImages: true, fetchImpl: offline as unknown as typeof fetch }))
                .rejects.toBeInstanceOf(ImageUnreadableError);
            expect(toCanvas).not.toHaveBeenCalled();
        });

        it('is off by default: a picture is not checked', async () => {
            const missing = vi.fn(async () => new Response('', { status: 404 }));
            await renderToCanvas(withImage('/api/content/media/b.jpg', false), { fetchImpl: missing as unknown as typeof fetch });
            expect(toCanvas).toHaveBeenCalledTimes(1);
        });
    });

    it('rejects when the html-to-image chunk cannot be loaded (the poster then shows its export-failed state)', async () => {
        vi.resetModules();
        vi.doMock('html-to-image', () => { throw new TypeError('Failed to fetch dynamically imported module'); });
        try {
            const fresh = await import('./posterImage');
            await expect(fresh.renderToCanvas(stage('A', []), { fetchImpl: vi.fn() as unknown as typeof fetch })).rejects.toThrow();
        } finally {
            vi.doUnmock('html-to-image');
        }
    });
});

describe('saveBlob', () => {
    const blob = new Blob(['png'], { type: 'image/png' });
    const TOKEN = 'abcdefghijklmnopqrstuvwxyz012345_-';
    beforeEach(() => vi.mocked(openDownloadUrl).mockClear());

    it('posts the bytes to the local handoff and opens the download URL in the iframe', async () => {
        const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ token: TOKEN })));
        await expect(savePng(blob, 'sakadesk-recap-2026-空野.png', fetchImpl as unknown as typeof fetch))
            .resolves.toEqual({ outcome: 'handed_off' });
        const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
        expect(url).toBe('/api/memories/export?kind=png');
        expect(init).toEqual(expect.objectContaining({ method: 'POST', body: blob }));
        expect(openDownloadUrl).toHaveBeenCalledWith(
            `/api/memories/export/${TOKEN}?filename=${encodeURIComponent('sakadesk-recap-2026-空野.png')}`,
        );
    });

    it.each([
        [() => new Response('', { status: 413 }), 'export_too_large'],
        [() => new Response('', { status: 400 }), 'export_rejected'],
        [() => new Response('not json'), 'export_rejected'],
        [() => new Response(JSON.stringify({ token: '../x' })), 'export_rejected'],
    ])('rejects with a code and opens nothing on a refused handoff (%#)', async (reply, code) => {
        const fetchImpl = vi.fn(async () => reply());
        const err = await saveBlob(blob, 'png', 'a.png', fetchImpl as unknown as typeof fetch).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(SaveError);
        expect((err as SaveError).code).toBe(code);
        expect(openDownloadUrl).not.toHaveBeenCalled();
    });

    it('reports a network failure', async () => {
        const fetchImpl = vi.fn(async () => { throw new TypeError('down'); });
        await expect(saveBlob(blob, 'png', 'a.png', fetchImpl as unknown as typeof fetch)).rejects.toMatchObject({ code: 'export_network' });
    });

    it('reports a timed-out handoff', async () => {
        const fetchImpl = vi.fn(async () => { throw new DOMException('aborted', 'AbortError'); });
        await expect(saveBlob(blob, 'png', 'a.png', fetchImpl as unknown as typeof fetch)).rejects.toMatchObject({ code: 'export_timeout' });
    });

    it('a save cancelled before it starts sends nothing and opens nothing', async () => {
        const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ token: TOKEN })));
        const ctl = new AbortController();
        ctl.abort();
        const err = await savePng(blob, 'a.png', fetchImpl as unknown as typeof fetch, ctl.signal).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(SaveError);
        expect((err as SaveError).code).toBe('export_cancelled');
        expect(fetchImpl).not.toHaveBeenCalled();
        expect(openDownloadUrl).not.toHaveBeenCalled();
    });

    it('a save cancelled during the upload rejects as cancelled and opens nothing', async () => {
        const ctl = new AbortController();
        const fetchImpl = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }));
        const pending = savePng(blob, 'a.png', fetchImpl as unknown as typeof fetch, ctl.signal).catch((e: unknown) => e);
        ctl.abort();
        const err = await pending;
        expect(err).toBeInstanceOf(SaveError);
        expect((err as SaveError).code).toBe('export_cancelled');
        expect(openDownloadUrl).not.toHaveBeenCalled();
    });

    it('a save cancelled after the upload answered still opens nothing', async () => {
        const ctl = new AbortController();
        const fetchImpl = vi.fn(async () => {
            ctl.abort();
            return new Response(JSON.stringify({ token: TOKEN }));
        });
        const err = await savePng(blob, 'a.png', fetchImpl as unknown as typeof fetch, ctl.signal).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(SaveError);
        expect((err as SaveError).code).toBe('export_cancelled');
        expect(openDownloadUrl).not.toHaveBeenCalled();
    });
});

describe('withExactFontSizes', () => {
    afterEach(() => {
        document.body.innerHTML = '';
    });

    it('gives one rule per size, marks only px sizes, and removes the marks when the drawing fails', async () => {
        const node = document.createElement('div');
        node.style.fontSize = '13px';
        const a = document.createElement('span');
        a.style.fontSize = '13px';
        const b = document.createElement('span');
        b.style.fontSize = 'calc(1em + 1px)';
        node.append(a, b);
        document.body.appendChild(node);
        let css = '';
        await expect(withExactFontSizes(node, async (c) => {
            css = c;
            expect([node, a].map((el) => el.getAttribute(FONT_SIZE_ATTR))).toEqual(['13px', '13px']);
            expect(b.hasAttribute(FONT_SIZE_ATTR)).toBe(false);
            throw new Error('draw_failed');
        })).rejects.toThrow('draw_failed');
        expect(css).toBe(`[${FONT_SIZE_ATTR}="13px"] { font-size: 13px !important; }`);
        expect([node, a, b].some((el) => el.hasAttribute(FONT_SIZE_ATTR))).toBe(false);
    });

    describe('against the real html-to-image', () => {
        // jsdom's computed style has a `cssText`, so the library would copy it whole. Chromium's is
        // empty, which sends the library down the branch that floors every font size; the stub
        // gives jsdom Chromium's empty `cssText` and leaves every property as jsdom computes it.
        // That branch copies the properties the root's computed style lists, and jsdom's list has
        // no `font-size` (Chromium's has): `STYLE_PROPS` stands in for it (the library keeps the
        // first list it is given for the module's life, so every call here passes the same one).
        beforeEach(() => {
            const computed = window.getComputedStyle.bind(window);
            vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => {
                const style = computed(el, pseudo);
                return new Proxy(style, {
                    get: (target, key) => {
                        if (key === 'cssText') return '';
                        const value = Reflect.get(target, key, target) as unknown;
                        return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
                    },
                });
            });
            // The library tests clones against SVGImageElement, which jsdom lacks.
            vi.stubGlobal('SVGImageElement', class SVGImageElement {});
        });
        afterEach(() => {
            vi.restoreAllMocks();
            vi.unstubAllGlobals();
        });

        /** The poster-like node: a 13 px block and a fitted 15.597 px line in it. */
        function sample() {
            const node = document.createElement('div');
            node.style.fontSize = '13px';
            const line = document.createElement('span');
            line.style.fontSize = '15.597px';
            line.textContent = 'そらいろと3周年';
            node.append(line);
            document.body.appendChild(node);
            return node;
        }
        const svgOf = async (url: string) => decodeURIComponent(url.slice(url.indexOf(',') + 1));
        const STYLE_PROPS = ['display', 'font-size', 'color'];

        it('floors every size in the clone without the marks', async () => {
            const { toSvg } = await vi.importActual<typeof import('html-to-image')>('html-to-image');
            const svg = await svgOf(await toSvg(sample(), { fontEmbedCSS: '', includeStyleProperties: STYLE_PROPS }));
            expect(svg).toContain('font-size: 12.9px');
            expect(svg).toContain('font-size: 14.9px');
            expect(svg).not.toContain(FONT_SIZE_ATTR);
        });

        it('with the marks, every cloned element carries its exact size and an !important rule for it', async () => {
            const { toSvg } = await vi.importActual<typeof import('html-to-image')>('html-to-image');
            const node = sample();
            const svg = await svgOf(await withExactFontSizes(node, (css) => toSvg(node, { fontEmbedCSS: css, includeStyleProperties: STYLE_PROPS })));
            const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
            // The library's floored inline size is still there; the rule below outranks it in the browser.
            const cloned = Array.from(doc.querySelectorAll(`[${FONT_SIZE_ATTR}]`));
            expect(cloned.map((el) => [el.getAttribute(FONT_SIZE_ATTR), (el as HTMLElement).getAttribute('style')?.match(/font-size: ([\d.]+px)/)?.[1]]))
                .toEqual([['13px', '12.9px'], ['15.597px', '14.9px']]);
            const rules = doc.querySelector('style')?.textContent ?? '';
            expect(rules).toContain(`[${FONT_SIZE_ATTR}="13px"] { font-size: 13px !important; }`);
            expect(rules).toContain(`[${FONT_SIZE_ATTR}="15.597px"] { font-size: 15.597px !important; }`);
            // The live node is left as it was.
            expect([node, ...Array.from(node.querySelectorAll('*'))].some((el) => el.hasAttribute(FONT_SIZE_ATTR))).toBe(false);
        });
    });
});
