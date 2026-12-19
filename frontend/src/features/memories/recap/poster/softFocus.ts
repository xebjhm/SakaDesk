/**
 * Soft focus for the member poster (posters spec §3.6): a light Gaussian blur of a photo, made once
 * as a bitmap (`useSoftFocus`) and drawn by the preview and the export alike. It is a look, not a
 * privacy measure: the bitmap keeps the photo's whole frame and aspect, so the poster crops it
 * exactly as it crops the original (the her-box rules are unchanged).
 *
 * Size: the photo scaled to what the export draws of it (its `cover` scale into its box at
 * {@link POSTER_EXPORT_WIDTH}), never above its own size. Radius ({@link softExportRadius}):
 * {@link SOFT_RADIUS_SHARE} of the width of the photo's own box at export size, never below
 * {@link SOFT_RADIUS_MIN_PX}, in export pixels, converted to bitmap pixels: each photo is softened
 * in proportion to its own size on the saved image (4.86 px for a full-width photo at 1080, the
 * floor for a Twelve months tile), only slightly. Edges: the photo is first drawn stretched
 * {@link SOFT_EDGE_RADII} radii past every edge under the same blur, so the blur at an edge samples
 * picture, never the transparency outside the canvas. Where the canvas `filter` is unsupported
 * ({@link canvasFilterSupported}, probed once per canvas factory) the bitmap is box-blurred by
 * downscale / upscale instead ({@link boxBlurByRescale}), by a factor equal to the same radius in
 * bitmap px (never below 1, where a rescale does nothing); a box blur that wide blurs less than
 * the Gaussian, so this fallback stays visibly weaker. The caller encodes it as a JPEG data URL:
 * the export can read a `data:` image, never a `blob:` one (`connect-src 'self'`).
 */
import { POSTER_EXPORT_WIDTH } from '../posterImage';
import { POSTER } from './fitPoster';

/** The blur radius as a share of the photo box's export width (0.45 %: 4.86 px for a 1080 px box). */
export const SOFT_RADIUS_SHARE = 0.0045;
/** The smallest blur radius, in export px (a small tile stays a soft face, never a blob). */
export const SOFT_RADIUS_MIN_PX = 1.6;
/** The JPEG quality of the bitmap's data URL. */
export const SOFT_JPEG_QUALITY = 0.92;
/** How far the under-layer reaches past each edge, in blur radii. */
export const SOFT_EDGE_RADII = 3;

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

/** The box a photo covers on the poster, in poster px (448 × 560 for a full-bleed photo). */
export interface SoftBox {
    w: number;
    h: number;
}

/** The blur radius in export px of a photo that covers `box` on a poster exported `exportWidth` px wide. */
export function softExportRadius(box: SoftBox, exportWidth: number = POSTER_EXPORT_WIDTH): number {
    return Math.max(SOFT_RADIUS_MIN_PX, (SOFT_RADIUS_SHARE * box.w * exportWidth) / POSTER.W);
}

/**
 * The bitmap's size and its blur radius in bitmap px for a `natural`-sized photo that covers `box`
 * on a poster exported `exportWidth` px wide; null for an empty photo or box.
 */
export function softGeometry(
    natural: { w: number; h: number }, box: SoftBox, exportWidth: number = POSTER_EXPORT_WIDTH,
): { w: number; h: number; radius: number } | null {
    if (natural.w <= 0 || natural.h <= 0 || box.w <= 0 || box.h <= 0) return null;
    const px = exportWidth / POSTER.W;
    // Export px per photo px when the photo covers its box, and bitmap px per photo px (never above 1).
    const cover = Math.max((box.w * px) / natural.w, (box.h * px) / natural.h);
    const k = Math.min(1, cover);
    return {
        w: Math.max(1, Math.round(natural.w * k)),
        h: Math.max(1, Math.round(natural.h * k)),
        radius: (softExportRadius(box, exportWidth) * k) / cover,
    };
}

/**
 * The soft bitmap of a photo that covers `box` (see the module comment); null for an empty image or
 * when no 2D context is available. Never the source itself.
 */
export function softImage(src: CanvasImageSource, box: SoftBox, env: CanvasEnv = browserCanvasEnv): HTMLCanvasElement | null {
    const { w: nw, h: nh } = sizeOf(src);
    const g = softGeometry({ w: nw, h: nh }, box);
    if (!g) return null;
    const canvas = env.createCanvas(g.w, g.h);
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    if (canvasFilterSupported(ctx, env)) {
        const e = Math.ceil(SOFT_EDGE_RADII * g.radius);
        ctx.filter = `blur(${g.radius.toFixed(2)}px)`;
        ctx.drawImage(src, 0, 0, nw, nh, -e, -e, g.w + 2 * e, g.h + 2 * e);
        ctx.drawImage(src, 0, 0, nw, nh, 0, 0, g.w, g.h);
        ctx.filter = 'none';
        return canvas;
    }
    ctx.drawImage(src, 0, 0, nw, nh, 0, 0, g.w, g.h);
    // The rescale factor equals the filter path's radius (fractional at the floor, 1.6), so it scales
    // with each photo as that radius does. The look is weaker: a rescale by r is a box blur about r
    // wide (sigma near 0.29 r), where `blur(r)` is a Gaussian with sigma r. Below 1 a rescale would
    // not blur at all.
    return boxBlurByRescale(canvas, ctx, env, [Math.max(1, g.radius)]) ? canvas : null;
}

/** One bitmap per photo and box. */
export const softKey = (src: string, box: SoftBox): string => `${box.w}x${box.h}|${src}`;
