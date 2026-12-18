import { describe, it, expect } from 'vitest';
import { drawnSources, filterAt, recordingEnv } from '../__fixtures__/recordingCanvas';
import { SOFT_EDGE_RADII, SOFT_RADIUS_SHARE, canvasFilterSupported, softGeometry, softImage, softKey } from './softFocus';

const img = (width: number, height: number) =>
    ({ width, height, naturalWidth: width, naturalHeight: height }) as unknown as HTMLImageElement;

describe('softGeometry', () => {
    it('keeps a photo the export enlarges at its own size, with the radius in its own pixels', () => {
        // 2000 x 1000 covering the whole poster: 1350 / 1000 = 1.35 export px per photo px.
        const g = softGeometry({ w: 2000, h: 1000 }, { w: 448, h: 560 })!;
        expect([g.w, g.h]).toEqual([2000, 1000]);
        expect(g.radius).toBeCloseTo((SOFT_RADIUS_SHARE * 1080) / 1.35, 5);
    });

    it('shrinks a photo the export shrinks to what the export draws, the radius 0.8 % of 1080 there', () => {
        // 4000 x 3000 into a 93 x 84 tile: cover = max(224.2 / 4000, 202.5 / 3000).
        const g = softGeometry({ w: 4000, h: 3000 }, { w: 93, h: 84 })!;
        const cover = Math.max((93 * 1080) / 448 / 4000, (84 * 1080) / 448 / 3000);
        expect(g.w).toBe(Math.round(4000 * cover));
        expect(g.h).toBe(Math.round(3000 * cover));
        expect(g.radius).toBeCloseTo(SOFT_RADIUS_SHARE * 1080, 5);
    });

    it('is null for an empty photo or box', () => {
        expect(softGeometry({ w: 0, h: 10 }, { w: 448, h: 560 })).toBeNull();
        expect(softGeometry({ w: 10, h: 10 }, { w: 0, h: 560 })).toBeNull();
    });
});

describe('softImage', () => {
    it('draws the whole photo twice under one blur: past every edge, then exactly over the canvas', () => {
        const { env, made } = recordingEnv();
        const source = img(2000, 1000);
        const out = softImage(source, { w: 448, h: 560 }, env)!;
        const g = softGeometry({ w: 2000, h: 1000 }, { w: 448, h: 560 })!;
        const canvas = made[made.length - 1];
        expect(out).toBe(canvas.canvas);
        expect([out.width, out.height]).toEqual([g.w, g.h]);
        const draws = canvas.log.map((e, i) => [e, i] as const).filter(([e]) => e[0] === 'drawImage');
        expect(draws).toHaveLength(2);
        const e = Math.ceil(SOFT_EDGE_RADII * g.radius);
        expect(draws[0][0].slice(2, 10)).toEqual([0, 0, 2000, 1000, -e, -e, g.w + 2 * e, g.h + 2 * e]);
        expect(draws[1][0].slice(2, 10)).toEqual([0, 0, 2000, 1000, 0, 0, g.w, g.h]);
        for (const [, i] of draws) expect(filterAt(canvas.log, i)).toBe(`blur(${g.radius.toFixed(2)}px)`);
        expect(drawnSources(canvas.log).every((s) => s === source)).toBe(true);
    });

    it('box-blurs by rescaling where the canvas has no filter', () => {
        const { env, made } = recordingEnv({ filter: false });
        const out = softImage(img(1200, 900), { w: 448, h: 560 }, env);
        expect(out).not.toBeNull();
        expect(canvasFilterSupported(made[0].ctx, env)).toBe(false);
        // the bitmap, then one scratch canvas of the rescale pass
        expect(made.length).toBeGreaterThanOrEqual(2);
    });

    it('is null for an empty photo', () => {
        expect(softImage(img(0, 0), { w: 448, h: 560 }, recordingEnv().env)).toBeNull();
    });

    it('keys a bitmap by its source and its box', () => {
        expect(softKey('/a.jpg', { w: 93, h: 84 })).not.toBe(softKey('/a.jpg', { w: 448, h: 560 }));
        expect(softKey('/a.jpg', { w: 93, h: 84 })).toBe(softKey('/a.jpg', { w: 93, h: 84 }));
    });
});
