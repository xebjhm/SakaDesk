/**
 * Frosted photos for the year poster's share version (spec §8.4), through `poster/useFrosted.ts`.
 *
 * **No raw member photo ever reaches a blurred poster export.** A photo is read once, drawn into a
 * canvas at most {@link FROST_SOURCE_PX} pixels on a side with a blur filter, and only that tiny
 * copy is kept (a {@link FrostedImage}). Where the canvas `filter` is not supported
 * ({@link canvasFilterSupported}, probed once per canvas factory), nothing finer than 32 × 32
 * pixels survives either, and the copy is box-blurred by repeated downscale / upscale
 * ({@link boxBlurByRescale}) instead. The poster export draws only images registered by this
 * module ({@link isFrosted}) under blur.
 */

/** Longest side of the only copy of a photo the export keeps. */
export const FROST_SOURCE_PX = 32;
/** Blur applied while shrinking (in pixels of the tiny copy). */
const FROST_SOURCE_BLUR_PX = 1;
/**
 * How far the under-layer of the filter path reaches past each edge of the tiny canvas (pixels of
 * the tiny copy): three blur radii, so the blur at the canvas edge samples picture, never the
 * transparency outside it (which shows as a pale band once the copy is scaled up on the poster).
 */
export const FROST_EDGE_PX = 3 * FROST_SOURCE_BLUR_PX;
/** Downscale factors of the box blur used where the canvas `filter` is unsupported. */
export const FROST_FALLBACK_PASSES = [3, 2] as const;

export interface CanvasEnv {
    createCanvas(width: number, height: number): HTMLCanvasElement;
}

export const browserCanvasEnv: CanvasEnv = {
    createCanvas(width, height) {
        const c = document.createElement('canvas');
        c.width = width;
        c.height = height;
        return c;
    },
};

declare const frostedBrand: unique symbol;
/** A frosted (shrunken, blurred) photo: the only kind of photo a blurred poster export draws. */
export type FrostedImage = HTMLCanvasElement & { readonly [frostedBrand]: true };

const frosted = new WeakSet<object>();

/** Whether `x` was produced by this module's frosting (or a layer composed only of such images). */
export function isFrosted(x: unknown): x is FrostedImage {
    return typeof x === 'object' && x !== null && frosted.has(x);
}

/** Registers a canvas composed only of frosted images (the poster's blurred photo). */
export function markFrosted(canvas: HTMLCanvasElement): FrostedImage {
    frosted.add(canvas);
    return canvas as FrostedImage;
}

const filterSupport = new WeakMap<CanvasEnv, boolean>();

/**
 * Whether this canvas factory's 2D contexts honour `filter`, probed once per factory on `ctx` (a
 * context it made) by setting a blur and reading it back. The probe leaves `filter` at `none`.
 */
export function canvasFilterSupported(ctx: CanvasRenderingContext2D, env: CanvasEnv = browserCanvasEnv): boolean {
    const known = filterSupport.get(env);
    if (known !== undefined) return known;
    let ok = false;
    try {
        ctx.filter = 'blur(1px)';
        ok = ctx.filter === 'blur(1px)';
        ctx.filter = 'none';
    } catch {
        ok = false;
    }
    filterSupport.set(env, ok);
    return ok;
}

/**
 * A box blur without `filter`: the canvas is shrunk by each factor (with smoothing) into a scratch
 * canvas and drawn back up over itself. Returns false when a scratch context is unavailable.
 */
export function boxBlurByRescale(
    canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D, env: CanvasEnv, factors: readonly number[],
): boolean {
    const { width: w, height: h } = canvas;
    for (const f of factors) {
        const sw = Math.max(1, Math.round(w / f));
        const sh = Math.max(1, Math.round(h / f));
        const scratch = env.createCanvas(sw, sh);
        const sctx = scratch.getContext('2d');
        if (!sctx) return false;
        sctx.imageSmoothingEnabled = true;
        sctx.drawImage(canvas, 0, 0, w, h, 0, 0, sw, sh);
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.imageSmoothingEnabled = true;
        ctx.clearRect(0, 0, w, h);
        ctx.drawImage(scratch, 0, 0, sw, sh, 0, 0, w, h);
        ctx.restore();
    }
    return true;
}

function sizeOf(src: CanvasImageSource): { w: number; h: number } {
    const s = src as { naturalWidth?: number; naturalHeight?: number; width?: number; height?: number };
    return { w: s.naturalWidth || s.width || 0, h: s.naturalHeight || s.height || 0 };
}

/**
 * The frosted copy of a photo: its centre square shrunk to {@link FROST_SOURCE_PX} with a blur
 * (the `filter` blur, or {@link boxBlurByRescale} where `filter` is unsupported). Returns null
 * for an empty image or when no 2D context is available.
 *
 * On the filter path the square is drawn twice with the same blur: first stretched
 * {@link FROST_EDGE_PX} past every edge (an opaque under-layer, so the blur at the edges finds
 * picture to sample), then exactly over the canvas. Both are the same 32 px copy at the same blur:
 * nothing finer than before survives. The fallback path draws once without a filter (opaque to
 * the edges) and blurs by rescaling a canvas that has no transparent border to fade into.
 */
export function frostImage(src: CanvasImageSource, env: CanvasEnv = browserCanvasEnv): FrostedImage | null {
    const { w, h } = sizeOf(src);
    if (w <= 0 || h <= 0) return null;
    const side = Math.min(w, h);
    const canvas = env.createCanvas(FROST_SOURCE_PX, FROST_SOURCE_PX);
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    const filterOk = canvasFilterSupported(ctx, env);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'low';
    const sx = (w - side) / 2;
    const sy = (h - side) / 2;
    if (filterOk) {
        ctx.filter = `blur(${FROST_SOURCE_BLUR_PX}px)`;
        const e = FROST_EDGE_PX;
        ctx.drawImage(src, sx, sy, side, side, -e, -e, FROST_SOURCE_PX + 2 * e, FROST_SOURCE_PX + 2 * e);
    }
    ctx.drawImage(src, sx, sy, side, side, 0, 0, FROST_SOURCE_PX, FROST_SOURCE_PX);
    if (filterOk) ctx.filter = 'none';
    else if (!boxBlurByRescale(canvas, ctx, env, FROST_FALLBACK_PASSES)) return null;
    return markFrosted(canvas);
}
