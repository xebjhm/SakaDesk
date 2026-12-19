import { describe, it, expect } from 'vitest';
import { drawnSources, filterAt, recordingEnv } from '../__fixtures__/recordingCanvas';
import {
    SOFT_EDGE_RADII, SOFT_RADIUS_MIN_PX, SOFT_RADIUS_SHARE, canvasFilterSupported, softExportRadius, softGeometry, softImage, softKey,
} from './softFocus';

const img = (width: number, height: number) =>
    ({ width, height, naturalWidth: width, naturalHeight: height }) as unknown as HTMLImageElement;

describe('softExportRadius', () => {
    it('is 0.45 % of the photo box\'s own export width', () => {
        expect(SOFT_RADIUS_SHARE).toBe(0.0045);
        // A full-width photo (Sentence full-bleed, Title page): 1080 export px wide.
        expect(softExportRadius({ w: 448, h: 560 })).toBeCloseTo(4.86, 5);
        // The Sentence style's inset photo: its own box width (288 poster px = 694.3 export px).
        expect(softExportRadius({ w: 288, h: 216 })).toBeCloseTo((0.0045 * 288 * 1080) / 448, 5);
    });

    it('never falls below the floor, so a small tile is softened, not blurred away', () => {
        expect(SOFT_RADIUS_MIN_PX).toBe(1.6);
        // A Twelve months tile: about 224 export px wide, 1.01 px by share.
        expect(softExportRadius({ w: 93, h: 84 })).toBe(1.6);
    });
});

describe('softGeometry', () => {
    it('keeps a photo the export enlarges at its own size, with the radius in its own pixels', () => {
        // 2000 x 1000 covering the whole poster: 1350 / 1000 = 1.35 export px per photo px.
        const g = softGeometry({ w: 2000, h: 1000 }, { w: 448, h: 560 })!;
        expect([g.w, g.h]).toEqual([2000, 1000]);
        expect(g.radius).toBeCloseTo(4.86 / 1.35, 5);
    });

    it('shrinks a photo the export shrinks to what the export draws, the radius the tile\'s floor there', () => {
        // 4000 x 3000 into a 93 x 84 tile: cover = max(224.2 / 4000, 202.5 / 3000).
        const g = softGeometry({ w: 4000, h: 3000 }, { w: 93, h: 84 })!;
        const cover = Math.max((93 * 1080) / 448 / 4000, (84 * 1080) / 448 / 3000);
        expect(g.w).toBe(Math.round(4000 * cover));
        expect(g.h).toBe(Math.round(3000 * cover));
        expect(g.radius).toBeCloseTo(SOFT_RADIUS_MIN_PX, 5);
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

    it('box-blurs with the same radius as the filter path: the rescale factor follows it', () => {
        // 4000 x 4000 full-bleed: the bitmap is 1350 px, so radius = factor = 4.86 bitmap px.
        const full = recordingEnv({ filter: false });
        softImage(img(4000, 4000), { w: 448, h: 560 }, full.env);
        const big = full.made[0].canvas;
        expect(softGeometry({ w: 4000, h: 4000 }, { w: 448, h: 560 })!.radius).toBeCloseTo(4.86, 2);
        expect(full.made[1].canvas.width).toBe(Math.round(big.width / 4.86));
        // A tile at the floor: the factor is the floor's 1.6 bitmap px itself, not rounded up to 2.
        const tile = recordingEnv({ filter: false });
        softImage(img(4000, 3000), { w: 93, h: 84 }, tile.env);
        const tileW = tile.made[0].canvas.width;
        expect(tile.made[1].canvas.width).toBe(Math.round(tileW / SOFT_RADIUS_MIN_PX));
        expect(tile.made[1].canvas.width).not.toBe(Math.round(tileW / 2));
        // A small photo drawn larger than itself: under 1 bitmap px the factor stays 1.
        const small = recordingEnv({ filter: false });
        softImage(img(60, 60), { w: 448, h: 560 }, small.env);
        expect(small.made[1].canvas.width).toBe(small.made[0].canvas.width);
    });

    it('is null for an empty photo', () => {
        expect(softImage(img(0, 0), { w: 448, h: 560 }, recordingEnv().env)).toBeNull();
    });

    it('keys a bitmap by its source and its box', () => {
        expect(softKey('/a.jpg', { w: 93, h: 84 })).not.toBe(softKey('/a.jpg', { w: 448, h: 560 }));
        expect(softKey('/a.jpg', { w: 93, h: 84 })).toBe(softKey('/a.jpg', { w: 93, h: 84 }));
    });
});
