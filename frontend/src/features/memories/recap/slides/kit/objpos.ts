/**
 * Where a photo is cropped (slide reference, "objpos"). The face box arrives with the faces
 * wave; until then every photo takes the fallback, which keeps a head near the top in view.
 */
import type { RecapPhoto } from '../../api';

const FALLBACK = '50% 25%';

const clampPct = (v: number) => Math.min(100, Math.max(0, v));
const pct = (v: number) => `${Math.round(v * 100) / 100}%`;

/**
 * CSS `object-position` for `photo` cropped with `object-fit: cover` into a `boxW` × `boxH` box
 * so that her face centre lands at (`fx`, `fy`) of the box (fractions; default the centre).
 * An axis without overflow gets 0 %. `'50% 25%'` when the face or the photo's size is unknown.
 */
export function objectPosition(photo: RecapPhoto, boxW: number, boxH: number, fx = 0.5, fy = 0.5): string {
    const { face, w, h } = photo;
    if (!face || !w || !h) return FALLBACK;
    const s = Math.max(boxW / w, boxH / h);
    const scaledW = w * s;
    const scaledH = h * s;
    const cx = (face.x + face.w / 2) * scaledW;
    const cy = (face.y + face.h / 2) * scaledH;
    const overX = scaledW - boxW;
    const overY = scaledH - boxH;
    // Below a hundredth of a pixel the axis does not overflow (float noise from the scale).
    const px = overX > 0.01 ? clampPct(((cx - fx * boxW) / overX) * 100) : 0;
    const py = overY > 0.01 ? clampPct(((cy - fy * boxH) / overY) * 100) : 0;
    return `${pct(px)} ${pct(py)}`;
}

/** Wide enough to fill a landscape frame (`w ≥ 1.15 h`); a photo of unknown size counts as landscape. */
export function isLandscape(photo: RecapPhoto): boolean {
    if (!photo.w || !photo.h) return true;
    return photo.w >= photo.h * 1.15;
}
