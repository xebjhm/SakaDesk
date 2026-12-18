import { describe, it, expect } from 'vitest';
import { canvasFilterSupported, FROST_EDGE_PX, FROST_SOURCE_PX, frostImage, type CanvasEnv } from './sharePhotos';
import { drawnSources, filterAt, recordingEnv } from '../__fixtures__/recordingCanvas';

/** A fake canvas whose context records draw calls and answers getImageData with one flat colour. */
function fakeEnv(rgba: [number, number, number, number] = [200, 100, 50, 255]) {
    const made: { width: number; height: number; calls: unknown[][]; filters: string[] }[] = [];
    const env: CanvasEnv = {
        createCanvas(width, height) {
            const rec = { width, height, calls: [] as unknown[][], filters: [] as string[] };
            made.push(rec);
            const ctx = {
                set filter(v: string) { rec.filters.push(v); },
                get filter() { return rec.filters[rec.filters.length - 1] ?? 'none'; },
                imageSmoothingEnabled: true,
                imageSmoothingQuality: 'low',
                drawImage: (...a: unknown[]) => rec.calls.push(['drawImage', ...a]),
                getImageData: (_x: number, _y: number, w: number, h: number) => ({
                    data: Uint8ClampedArray.from({ length: w * h * 4 }, (_, i) => rgba[i % 4]),
                }),
            };
            const canvas = { width, height, getContext: () => ctx } as unknown as HTMLCanvasElement;
            return canvas;
        },
    };
    return { env, made };
}

const img = (width = 1200, height = 900) => ({ width, height, naturalWidth: width, naturalHeight: height }) as unknown as HTMLImageElement;

describe('frostImage', () => {
    it('keeps no more than a tiny, blurred copy of the photo', () => {
        const { env, made } = fakeEnv();
        const out = frostImage(img(), env);
        const small = made[0];
        // What it returns is that tiny canvas, nothing larger.
        expect(made).toHaveLength(1);
        expect([out!.width, out!.height]).toEqual([small.width, small.height]);
        expect(small.width).toBeLessThanOrEqual(FROST_SOURCE_PX);
        expect(small.height).toBeLessThanOrEqual(FROST_SOURCE_PX);
        expect(small.filters.some((f) => /^blur\(/.test(f))).toBe(true);
        // The photo is drawn into the tiny canvas only.
        expect(small.calls[0][0]).toBe('drawImage');
    });

    it('never hands back the source itself', () => {
        const source = img();
        expect(frostImage(source, fakeEnv().env)).not.toBe(source);
    });

    it('returns null for an empty image', () => {
        expect(frostImage(img(0, 0), fakeEnv().env)).toBeNull();
    });
});

describe('frostImage without canvas filter support', () => {
    it('detects the missing filter once per canvas factory', () => {
        const { env, made } = recordingEnv({ filter: false });
        frostImage(img(), env);
        frostImage(img(), env);
        const probes = made.flatMap((m) => m.log.filter((e) => e[0] === 'set:filter' && e[1] === 'blur(1px)'));
        expect(probes).toHaveLength(1);
        expect(canvasFilterSupported(made[0].ctx, env)).toBe(false);
        const fresh = recordingEnv();
        expect(canvasFilterSupported(fresh.env.createCanvas(1, 1).getContext('2d')!, fresh.env)).toBe(true);
    });

    it('keeps the 32 px downscale and adds a box blur by downscale / upscale', () => {
        const { env, made } = recordingEnv({ filter: false });
        const raw = img();
        const out = frostImage(raw, env);
        const tiny = made[0];
        expect(out).toBe(tiny.canvas);
        expect([tiny.canvas.width, tiny.canvas.height]).toEqual([FROST_SOURCE_PX, FROST_SOURCE_PX]);
        // The raw photo is drawn once, into the tiny canvas only.
        expect(made.flatMap((m) => drawnSources(m.log)).filter((s) => s === raw)).toHaveLength(1);
        expect(drawnSources(tiny.log)[0]).toBe(raw);
        // Then the tiny copy is shrunk into smaller scratch canvases and drawn back over itself.
        const scratch = made.slice(1);
        expect(scratch.length).toBeGreaterThanOrEqual(2);
        for (const s of scratch) {
            expect(s.canvas.width).toBeLessThan(FROST_SOURCE_PX);
            expect(drawnSources(s.log)).toEqual([tiny.canvas]);
        }
        expect(drawnSources(tiny.log).slice(1)).toEqual(scratch.map((s) => s.canvas));
    });

    it('uses the filter blur, not the fallback, where filter works', () => {
        const { env, made } = recordingEnv();
        const raw = img();
        frostImage(raw, env);
        expect(made).toHaveLength(1);
        const i = made[0].log.findIndex((e) => e[0] === 'drawImage');
        expect(filterAt(made[0].log, i)).toMatch(/^blur\(/);
    });

    it('lays the blurred square past the edges first, so the blur at an edge samples picture', () => {
        const { env, made } = recordingEnv();
        const raw = img(1200, 900);
        frostImage(raw, env);
        const log = made[0].log;
        const draws = log.map((e, i) => [e, i] as const).filter(([e]) => e[0] === 'drawImage');
        expect(draws).toHaveLength(2);
        const [under, exact] = draws;
        // Same source (the centre square), same blur; the under-layer reaches FROST_EDGE_PX past every edge.
        expect(under[0].slice(2, 6)).toEqual([150, 0, 900, 900]);
        expect(exact[0].slice(2, 6)).toEqual([150, 0, 900, 900]);
        const e = FROST_EDGE_PX;
        expect(e).toBeGreaterThan(0);
        expect(under[0].slice(6, 10)).toEqual([-e, -e, FROST_SOURCE_PX + 2 * e, FROST_SOURCE_PX + 2 * e]);
        expect(exact[0].slice(6, 10)).toEqual([0, 0, FROST_SOURCE_PX, FROST_SOURCE_PX]);
        expect(filterAt(log, under[1])).toBe(filterAt(log, exact[1]));
        expect(filterAt(log, under[1])).toMatch(/^blur\(/);
    });
});
