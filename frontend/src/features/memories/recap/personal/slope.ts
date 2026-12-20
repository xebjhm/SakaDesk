/**
 * The rising line's geometry (posters spec §4.1), in export units: 1080 × 1350. The poster is drawn
 * at 448 × 560, so every number is multiplied by {@link K} when drawn. Pure.
 */
import { recap } from '../../../../design/tokens/recap';

export const SLOPE = {
    W: 1080,
    H: 1350,
    /** The line runs from A (the first entry, bottom-left) to B (the last, top-right). */
    A: { x: 196, y: 1086 },
    B: { x: 452, y: 424 },
    /** Text right of the dot ends this far from the poster's right edge. */
    RIGHT: 80,
    DOT: 14,
    RING: 5,
    /** The date: right-aligned in a box this wide, ending this far left of the dot. */
    DATE_W: 132,
    DATE_GAP: 28,
    /** The line of text starts this far right of the dot. */
    LINE_GAP: 34,
    LINE_W: 2.5,
    /** A partial year's dotted stretch: dash 3, gap 9, for 16 % of the line past the last dot. */
    DASH: 3,
    GAP: 9,
    TAIL: 0.16,
    /** The foot's top: an entry block never reaches below it. */
    FOOT_TOP: 1160,
    EYEBROW: { x: 80, y: 78 },
    YEAR: { x: 72, y: 96 },
    TITLE: { x: 506, y: 150, w: 494 },
    /** The foot: its side margins, its distance from the bottom, the dashed rule's margin above and below. */
    FOOT: { side: 80, bottom: 64, rule: 14 },
    SIZE: { eyebrow: 23, year: 176, title: 40, date: 33, line: 33, note: 21, foot: 23, sign: 22 },
    LH: { line: 1.25, note: 1.375, title: 1.25 },
} as const;

/** Poster px per export px (448 / 1080). */
export const K = recap.poster.width / SLOPE.W;

export interface Point { x: number; y: number }

/** Entry `i` of `n`, spaced evenly by index along the line. */
export function entryPoint(i: number, n: number): Point {
    const t = n > 1 ? i / (n - 1) : 0;
    return { x: SLOPE.A.x + (SLOPE.B.x - SLOPE.A.x) * t, y: SLOPE.A.y + (SLOPE.B.y - SLOPE.A.y) * t };
}

/** The width a line of text has right of a dot at `x`. */
export function roomAt(x: number): number {
    return SLOPE.W - SLOPE.RIGHT - SLOPE.LINE_GAP - x;
}

/** Where a partial year's dotted stretch ends: 16 % of the line's vector past the last dot. */
export function tailEnd(n: number): Point {
    const last = entryPoint(n - 1, n);
    return { x: last.x + SLOPE.TAIL * (SLOPE.B.x - SLOPE.A.x), y: last.y + SLOPE.TAIL * (SLOPE.B.y - SLOPE.A.y) };
}

/** The centres of the stretch's dashes: one every dash + gap, the first a gap past the last dot. */
export function tailDots(n: number): Point[] {
    const from = entryPoint(n - 1, n);
    const to = tailEnd(n);
    const len = Math.hypot(to.x - from.x, to.y - from.y);
    const ux = (to.x - from.x) / len;
    const uy = (to.y - from.y) / len;
    const out: Point[] = [];
    for (let d = SLOPE.GAP + SLOPE.DASH / 2; d <= len; d += SLOPE.DASH + SLOPE.GAP) {
        out.push({ x: from.x + ux * d, y: from.y + uy * d });
    }
    return out;
}

/** A straight line from `a` to `b`, as a box rotated about its left end. */
export function segment(a: Point, b: Point): { left: number; top: number; length: number; angle: number } {
    return {
        left: a.x,
        top: a.y,
        length: Math.hypot(b.x - a.x, b.y - a.y),
        angle: (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI,
    };
}
