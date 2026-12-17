/**
 * Which side of the closing slide's hero the sentence takes: the side away from her face (spec
 * §7.11). This mirrors the backend's geometry, `recap_photos.text_overlap`: the hero is
 * cover-fitted to the 1280 × 800 stage with her face aimed at 34 % (text right, zone 64–100 %) or
 * 66 % (text left, zone 0–36 %; the 36 % zone approximates `block.width + 84 px`). The face band
 * is `FACE_HALF` × the face width on each side of its centre, clipped to the stage before the
 * share is taken. The right side stays unless the left overlaps at least `SIDE_MARGIN` less.
 *
 * Both sides measure the face box clipped to the picture: `text_overlap` clips the detector's box
 * and this file measures the box the payload serves, which `photo_json` clips (a box given here
 * partly outside the picture is clipped the same way). So the two agree on the side for every
 * input, also for a face cut by the picture's edge, except where the two overlaps differ from the
 * margin by less than the rounding: the served box is rounded to 4 decimal places. That cannot
 * cost her visible face more than the rule itself allows: the side chosen here overlaps at most
 * `SIDE_MARGIN` more than the other side would (the right side is kept unless the left is better
 * by that much). The shared table, `backend/tests/fixtures/recap_text_side.json`, pins the two
 * implementations together, boxes cut by the picture's edge included.
 * Pure; the poster (R4) may import it.
 */
import type { RecapPhoto } from '../../api';
import { STAGE_H, STAGE_W } from '../../useStageScale';
import { isLandscape } from './objpos';

export type TextSide = 'right' | 'left';

/** R3 `TEXT_SIDES`: per side, where her face centre is aimed (a share of the stage width) and the text's zone. */
export const TEXT_SIDES: Readonly<Record<TextSide, { aim: number; zone: readonly [number, number] }>> = {
    right: { aim: 0.34, zone: [0.64, 1] },
    left: { aim: 0.66, zone: [0, 0.36] },
};
/** Tried in this order; a later side must beat the kept one by `SIDE_MARGIN`. */
const ORDER: readonly TextSide[] = ['right', 'left'];
/** Half extent of the face band, as a share of the face width. */
export const FACE_HALF = 0.68;
/** The second side must overlap this much less to win. */
export const SIDE_MARGIN = 0.05;

export interface TextPlacement {
    side: TextSide;
    overlap: number;
}

/** Where the face centre lands (a share of the stage width) when aimed at `aim` and clamped to the photo. */
function faceX(w: number, cx: number, s: number, aim: number): number {
    const over = w * s - STAGE_W;
    const off = Math.min(Math.max(cx * s - aim * STAGE_W, 0), over);
    return (cx * s - off) / STAGE_W;
}

/**
 * R3 `text_overlap`, with the side it measured: right unless left overlaps at least SIDE_MARGIN
 * less. Like `text_overlap` it ignores the photo's orientation; the caller decides whether a side
 * applies (`sentenceLayout` keeps a portrait photo on the right).
 */
export function textPlacement(photo: RecapPhoto): TextPlacement {
    const { face, w, h } = photo;
    if (!face || !w || !h) return { side: 'right', overlap: 0 };
    // Clipped to the picture, as `text_overlap` does (a served box is clipped already).
    const x0 = Math.max(face.x, 0);
    const x1 = Math.min(face.x + face.w, 1);
    if (x1 <= x0 || Math.min(face.y + face.h, 1) <= Math.max(face.y, 0)) return { side: 'right', overlap: 0 };
    const cx = ((x0 + x1) / 2) * w;
    const s = Math.max(STAGE_W / w, STAGE_H / h);
    const half = (((x1 - x0) * w * s) / STAGE_W) * FACE_HALF;
    let best: TextPlacement | null = null;
    for (const side of ORDER) {
        const {
            aim,
            zone: [z0, z1],
        } = TEXT_SIDES[side];
        const c = faceX(w, cx, s, aim);
        const a = Math.max(c - half, 0);
        const b = Math.min(c + half, 1);
        const overlap = Math.max(0, Math.min(b, z1) - Math.max(a, z0)) / Math.max(b - a, 1e-6);
        if (best === null || overlap < best.overlap - SIDE_MARGIN) best = { side, overlap };
    }
    return best ?? { side: 'right', overlap: 0 };
}

export type SentenceFallback = 'no_face' | 'no_size' | 'portrait';

export interface SentenceLayout {
    layout: 'landscape' | 'portrait';
    side: TextSide;
    fallback: SentenceFallback | null;
}

/** The closing slide's layout: a landscape hero takes `textPlacement`'s side; a portrait one stays right. */
export function sentenceLayout(photo: RecapPhoto): SentenceLayout {
    if (!isLandscape(photo)) return { layout: 'portrait', side: 'right', fallback: 'portrait' };
    if (!photo.w || !photo.h) return { layout: 'landscape', side: 'right', fallback: 'no_size' };
    if (!photo.face) return { layout: 'landscape', side: 'right', fallback: 'no_face' };
    return { layout: 'landscape', side: textPlacement(photo).side, fallback: null };
}
