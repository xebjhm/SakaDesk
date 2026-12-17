/**
 * Where a photo is cropped (slide reference, "objpos"): on her face box when the payload has one
 * (her box in fractions, from the faces wave R3, or `null`). A photo without one takes the
 * fallback, which keeps a head near the top in view. `objectPositionAt` does the same for any
 * point, such as the cover clip's focus (her mean face centre).
 */
import type { RecapPhoto } from '../../api';

const FALLBACK = '50% 25%';

const clampPct = (v: number) => Math.min(100, Math.max(0, v));
const pct = (v: number) => `${Math.round(v * 100) / 100}%`;

/**
 * CSS `object-position` for a picture of `w` × `h` cropped with `object-fit: cover` into a
 * `boxW` × `boxH` box so that the point (`cx`, `cy`) (fractions of the picture) lands at
 * (`fx`, `fy`) of the box. An axis without overflow gets 0 %.
 */
export function objectPositionAt(cx: number, cy: number, w: number, h: number, boxW: number, boxH: number, fx = 0.5, fy = 0.5): string {
    const s = Math.max(boxW / w, boxH / h);
    const scaledW = w * s;
    const scaledH = h * s;
    const overX = scaledW - boxW;
    const overY = scaledH - boxH;
    // Below a hundredth of a pixel the axis does not overflow (float noise from the scale).
    const px = overX > 0.01 ? clampPct(((cx * scaledW - fx * boxW) / overX) * 100) : 0;
    const py = overY > 0.01 ? clampPct(((cy * scaledH - fy * boxH) / overY) * 100) : 0;
    return `${pct(px)} ${pct(py)}`;
}

/**
 * CSS `object-position` for `photo` cropped with `object-fit: cover` into a `boxW` × `boxH` box
 * so that her face centre lands at (`fx`, `fy`) of the box (fractions; default the centre), by
 * {@link objectPositionAt}. `'50% 25%'` when the face or the photo's size is unknown.
 */
export function objectPosition(photo: RecapPhoto, boxW: number, boxH: number, fx = 0.5, fy = 0.5): string {
    const { face, w, h } = photo;
    if (!face || !w || !h) return FALLBACK;
    return objectPositionAt(face.x + face.w / 2, face.y + face.h / 2, w, h, boxW, boxH, fx, fy);
}

/** Wide enough to fill a landscape frame (`w ≥ 1.15 h`); a photo of unknown size counts as landscape. */
export function isLandscape(photo: RecapPhoto): boolean {
    if (!photo.w || !photo.h) return true;
    return photo.w >= photo.h * 1.15;
}
