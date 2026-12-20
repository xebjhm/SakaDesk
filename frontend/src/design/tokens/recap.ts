/**
 * The recap stage (DESIGN_SYSTEM.md "Recap stage"): the values a year-recap slide may use on the
 * fixed 1280 × 800 layer that one `transform: scale()` fits to the pane. Sizes are design px, not
 * the app's `--ds-font-*` variables: those follow the user's text-size setting, and the whole
 * layer is already scaled. The year poster's 448 × 560 grid and its steps live here too
 * (`recap.poster`), outside the stage ladder.
 *
 * Group colour enters only through the group-scoped variables built by `recapGroupVars` (the tint,
 * the four heat steps, and the warm / you / night washes and the ask shadow, which also read the
 * Memories wash and the accent of the same scope), so a slide shown for a member of another group
 * follows that group with no code in the slide.
 */
import { color } from './color';
import { memories } from './memories';
import type { GroupTokens } from './groups';

/** Text on paper: the app's primary ink (Ref Decisions §2); the letter sheet alone has its own (`letterInk`). */
const INK = color.text.primary;
const PAPER = memories.paper;
/** A plain colour as the last layer of a multi-layer `background-image`. */
const flat = (c: string) => `linear-gradient(${c}, ${c})`;
/** White on a dark slide (voice, sentence): the four steps of Ref §A.5 / §B.2 / §B.11. */
const onDark = (alpha: number) => `rgba(255, 255, 255, ${alpha})`;
/** A `#rrggbb` colour at an alpha, as `rgba()`. */
const rgba = (hex: string, alpha: number) => `rgba(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')}, ${alpha})`;
/** The stage ink at an alpha (`#rrggbb` → `rgba()`): the progress segments on paper (Ref §A.5). */
const ink = (alpha: number) => rgba(INK, alpha);
/** The scrim navy of the sentence slide (Ref §B.11). */
const scrimNavy = (alpha: number) => `rgba(10, 20, 40, ${alpha})`;
/** The poster's scrim navy (deeper than the slide scrim's {@link scrimNavy}). */
const posterNavy = (alpha: number) => `rgba(10, 14, 28, ${alpha})`;
/** The poster's side scrim: a horizontal fade from the text's edge plus a top and bottom shade. */
const posterScrimSide = (angle: number) => `linear-gradient(${angle}deg, ${posterNavy(0.5)} 0%, ${posterNavy(0)} 54%), `
    + `linear-gradient(180deg, ${posterNavy(0.3)} 0%, ${posterNavy(0)} 24%, ${posterNavy(0)} 52%, ${posterNavy(0.82)} 100%)`;

/**
 * The sentence slide's scrims (Ref §B.11): a column scrim
 * behind the vertical text and a soft corner behind the name, date and label. Alphas of
 * {@link SENTENCE_SCRIM_NAVY}; lengths in design px. Each is an eased curve written as many stops,
 * so neither has a plateau, a band edge or a kink, and both keep white text at 4.5 : 1 or more on
 * a pure white photo where text sits (`recapTokens.test.ts` computes it per line). Each maximum
 * is a single constant, to be tuned on real photos. Both are written for the text on the right;
 * when the text sits on the left (her face on the right, `kit/textSide.ts`), the slide mirrors
 * both boxes with `-scale-x-100`, so "left" and "right" below swap and every number holds.
 */
export const SENTENCE_SCRIM = {
    /** The column scrim rises from 0 this far left of the text to `columnEdge` at the text's left edge. */
    columnFeather: 320,
    /** At the text's left edge: 4.83 : 1 for white on a pure white photo. */
    columnEdge: 0.6,
    /** The column scrim's maximum, at the stage's right edge. */
    columnMax: 0.7,
    /** The corner: an ellipse this wide and tall from the stage's bottom-left corner. */
    cornerWidth: 1000,
    cornerHeight: 440,
    /** The corner's maximum, at the stage's bottom-left corner. */
    cornerMax: 0.7,
    /** The widest the meta block (name, date or count line, ★ label) may be; a longer line truncates. */
    metaWidth: 320,
} as const;

/**
 * The cover video badge's fill (Ref §B.0): the months scrim's navy (20, 27, 43) at
 * .7, so its white 12 px label reads at 4.5 : 1 or more on a pure white photo and the white
 * icon of its `overlay` button at 3 : 1 or more at rest and on hover. A recap role: the viewer's
 * own control tokens are white glass made for its black stage.
 */
export const COVER_BADGE = { navy: '#141b2b', alpha: 0.7 } as const;

/**
 * her_day: where the day sky's last light stop lies (the share of the stage's width, Ref §B.2).
 * From here to the right edge the ground is dusk turning to night, so the player's chrome over
 * it takes its light-on-dark look (`darkSpan` in `slideRegistry.ts`). Written once: the gradient
 * of `background.day` is built from it.
 */
export const DAY_NIGHT_FROM = 0.66;

/** The progress segments' edge on a dark slide (`shadow.segmentEdge`): a 1 px navy ring. */
export const SEGMENT_EDGE = { alpha: 0.55 } as const;

/** Stops per eased curve (per piece for the column): enough that a straight run between two is not seen. */
const STOPS = 24;
const round = (n: number, digits: number) => Number(n.toFixed(digits));

/**
 * The column scrim's alpha `x` px from its left end, for a box `columnFeather + span` wide whose
 * right end is the stage's right edge (`span`: the text's width and its right margin). One C¹
 * curve of two cubic Hermite pieces: from 0 with no slope up to `columnEdge` at the text's left
 * edge, then on to `columnMax` at the stage's edge with no slope; the slope where they meet is
 * shared, so there is no kink. With the text on the left the slide mirrors the box, so `x` is then
 * measured from its right end.
 */
export function sentenceColumnAlpha(x: number, span: number): number {
    const { columnFeather: f, columnEdge: edge, columnMax: max } = SENTENCE_SCRIM;
    if (x <= 0) return 0;
    if (x >= f + span) return max;
    // The shared slope (alpha per px): gentle enough that neither piece overshoots.
    const m = Math.min(edge / f, (2 * (max - edge)) / span);
    if (x <= f) {
        const t = x / f;
        return edge * (3 * t * t - 2 * t * t * t) + m * f * (t * t * t - t * t);
    }
    const t = (x - f) / span;
    const h00 = 2 * t * t * t - 3 * t * t + 1;
    const h10 = t * t * t - 2 * t * t + t;
    return h00 * edge + h10 * m * span + (1 - h00) * max;
}

/** The column scrim as a gradient for a box `columnFeather + span` wide (see {@link sentenceColumnAlpha}). */
export function sentenceColumnScrim(span: number): string {
    const f = SENTENCE_SCRIM.columnFeather;
    const xs = [
        ...Array.from({ length: STOPS }, (_, k) => (f * k) / STOPS),
        ...Array.from({ length: STOPS + 1 }, (_, k) => f + (span * k) / STOPS),
    ];
    const stops = xs.map((x) => `${scrimNavy(round(sentenceColumnAlpha(x, span), 3))} ${round(x, 1)}px`);
    return `linear-gradient(90deg, ${stops.join(', ')})`;
}

/**
 * The corner's alpha at `x` px from the stage's left and `y` px up from its bottom: an elliptic
 * falloff `cornerMax · (1 − r⁴)²` (r = 1 on the ellipse), flat at the corner and flat where it
 * ends, so it shows no edge. With the text on the left the slide mirrors the stage-sized box, so
 * the corner is then the bottom-right and `x` is measured from the stage's right.
 */
export function sentenceCornerAlpha(x: number, y: number): number {
    const { cornerWidth: w, cornerHeight: h, cornerMax: max } = SENTENCE_SCRIM;
    const r = Math.hypot(x / w, y / h);
    return r >= 1 ? 0 : max * (1 - r ** 4) ** 2;
}

/** The corner as a radial gradient on a stage-sized box (see {@link sentenceCornerAlpha}). */
function sentenceCorner(): string {
    const { cornerWidth: w, cornerHeight: h } = SENTENCE_SCRIM;
    const stops = Array.from({ length: STOPS }, (_, k) => {
        const r = k / STOPS;
        return `${scrimNavy(round(sentenceCornerAlpha(r * w, 0), 3))} ${round(r * 100, 2)}%`;
    });
    return `radial-gradient(${w}px ${h}px at 0% 100%, ${stops.join(', ')}, transparent 100%)`;
}

/** The scrims' navy as a colour (`rgba(10, 20, 40, a)`), for computing contrast. */
export const SENTENCE_SCRIM_NAVY = '#0a1428';

const HIGHLIGHT = '#ffe08a';
const CELL_LINE = '#c9d3e4';

/** Font size (px) → default line height. Fitted text picks a step, never a continuous size. */
const LADDER = {
    11: '1.5', 12: '1.7', 13: '1.6', 14: '1.7', 15: '1.8', 16: '1.8', 18: '1.9', 22: '1.6', 25: '1.6',
    30: '1.5', 34: '1.42', 38: '1.42', 42: '1.42', 46: '1.4', 60: '1.1', 72: '1.2', 84: '1.05',
    132: '1', 170: '1',
} as const;

export type StageStep = keyof typeof LADDER;

export const recap = {
    /** The design grid every slide is laid out on (design px). */
    stage: { width: 1280, height: 800 },
    /**
     * The year poster: its 448 × 560 design grid, the 1080 px export width (1080 / 448 × 560
     * = 1350 px tall), and the font-size steps `features/memories/recap/poster/fitPoster.ts` picks
     * from: the vertical sentence, the horizontal rows, the paper layout's range (every integer from
     * `max` down to `min`) and the size at which the DOM measures a block (`measureAt`, written as
     * `--ds-recap-poster-fit-size`; the fitted size is set inline over it). Not part of the stage ladder.
     */
    poster: {
        width: 448, height: 560, exportWidth: 1080,
        vertical: [30, 28, 26, 24, 22, 20, 18, 16],
        horizontal: [19, 17, 15],
        paper: { max: 24, min: 13 },
        measureAt: 20,
    },
    type: Object.fromEntries(
        Object.entries(LADDER).map(([px, leading]) => [px, { size: `${px}px`, leading }]),
    ) as Record<StageStep, { size: string; leading: string }>,
    /** Eyebrows, meta, large numerals, and the vertical sentence's glyph spacing (Ref §B.11). */
    tracking: {
        // The Memories eyebrow owns the value (tokens/memories.ts `tracking`).
        eyebrow: memories.tracking.eyebrow, meta: '0.14em', tight: '-0.02em', vertical: '0.08em',
        /** The year poster: its vertical column, its horizontal row, the foot line and the mark. */
        posterColumn: '0.07em', posterRow: '0.05em', posterFoot: '0.28em', posterMark: '0.22em',
    },
    /** Line heights apart from the ladder's: the vertical sentence's column pitch (Ref §B.11), the poster's column and row pitch. */
    leading: { vertical: '1.9', posterColumn: '1.8', posterRow: '1.75' },
    color: {
        /** Under the sentence slide's photo. */
        black: '#111111',
        /** The letter's highlight band and the ★ chip text on a dark photo. */
        highlight: HIGHLIGHT,
        /** Year-map cell borders (empty, future and hatch alike). */
        cellLine: CELL_LINE,
        /** The letter sheet's ink: a warm near-black that sits on the tan paper. */
        letterInk: '#33302b',
        /**
         * The eyebrow on the letter's paper (both modes): a sepia, as the reference asks, dark
         * enough for 4.84 : 1 on the paper's darkest tone (#ead9bf); the reference's #8a6a3c is 3.6 : 1.
         */
        letterSepia: '#735730',
        onDarkFaint: onDark(0.12),
        onDarkSoft: onDark(0.28),
        onDarkMid: onDark(0.55),
        onDarkStrong: onDark(0.75),
        /** Full white on a dark slide: the current progress segment, the big numerals. */
        onDark: '#ffffff',
        /** Progress segments on paper: the stage ink at .14 (to come) and .5 (done). */
        inkFaint: ink(0.14),
        inkMid: ink(0.5),
        /** The cover video badge's fill ({@link COVER_BADGE}). */
        badge: rgba(COVER_BADGE.navy, COVER_BADGE.alpha),
    },
    background: {
        /** her_day: a white haze over the day sky (dawn → day → dusk → night, left to right). */
        day: 'linear-gradient(180deg, rgba(255, 255, 255, 0.28) 0%, transparent 45%), '
            + `linear-gradient(90deg, #ffe3c4 0%, #d9eefb 14%, #bfe2f8 40%, #d3c8ee 56%, #8d8fd0 ${Math.round(DAY_NIGHT_FROM * 100)}%, #3c4680 78%, #141b33 100%)`,
        /** letter: tan paper. */
        letter: 'linear-gradient(135deg, #f3e7d3, #ead9bf)',
        /**
         * sentence: the soft corner behind the name, the date or count line and the ★ label (both
         * layouts) on a stage-sized box ({@link sentenceCornerAlpha}). The column scrim depends on
         * the text's width and is built per slide by {@link sentenceColumnScrim}.
         */
        scrimCorner: sentenceCorner(),
        /** months: behind the month numeral at the top of a photo. */
        scrimTop: `linear-gradient(180deg, ${rgba(COVER_BADGE.navy, 0.46)}, transparent)`,
        /** year_map: a day before the subscription (`off`). */
        hatch: `repeating-linear-gradient(135deg, ${CELL_LINE} 0 2px, transparent 2px 5px)`,
        /** letter: the highlight band under a marked phrase. */
        mark: `linear-gradient(transparent 58%, ${HIGHLIGHT} 58% 94%, transparent 94%)`,
        /** poster: full-bleed photo, text on the right (the fade starts at the right edge). */
        posterScrimRight: posterScrimSide(270),
        /** poster: full-bleed photo, text on the left. */
        posterScrimLeft: posterScrimSide(90),
        /** poster: full-bleed photo, horizontal text below (a shade at the top and a deep one at the foot). */
        posterScrimBottom: `linear-gradient(180deg, ${posterNavy(0.18)} 0%, ${posterNavy(0)} 20%, ${posterNavy(0)} 38%, ${posterNavy(0.86)} 100%)`,
    },
    radius: {
        /** first_words bubble: the tail corner bottom left. */
        bubble: '30px 30px 30px 8px',
        /** you: a question bubble. */
        ask: '20px 20px 20px 6px',
        /** her_day: an hour bar, round on top. */
        bar: '10px 10px 4px 4px',
        /** Cards and the year-map grid. */
        card: '20px',
        /** poster: the preview wrapper. */
        poster: '10px',
        /** poster: the paper layout's photo box. */
        posterPhoto: '3px',
    },
    shadow: {
        /** White cards and bubbles: a hairline contact and a long cool drop. */
        card: '0 2px 4px rgba(41, 51, 69, 0.05), 0 20px 36px -22px rgba(13, 60, 100, 0.4)',
        /** Prints lying on a surface: photos, tiles, notes, the letter sheet. */
        print: '0 1px 2px rgba(0, 0, 0, 0.08), 0 16px 28px -14px rgba(41, 51, 69, 0.5)',
        /**
         * Avatar and pinned-cell rings: a paper gap, an ink ring and a drop whose −10 px spread
         * vanishes on a small cell, so only the 190 px avatar casts it.
         */
        ring: `0 0 0 3px ${PAPER}, 0 0 0 4.5px ${INK}, 0 24px 50px -10px rgba(0, 0, 0, 0.6)`,
        /**
         * The player's progress segments on a dark slide: a 1 px navy ring, so a white segment
         * reads at 3 : 1 or more against it on a white photo ({@link SEGMENT_EDGE}).
         */
        segmentEdge: `0 0 0 1px ${scrimNavy(SEGMENT_EDGE.alpha)}`,
    },
    blur: { hero: '40px' },
    /** Text on a photo (the months numeral, the vertical sentence). */
    textShadow: '0 2px 18px rgba(0, 0, 0, 0.45)',
    /** The portrait hero's right-edge fade (alpha only). */
    maskFade: 'linear-gradient(90deg, #000 78%, transparent)',
    /** Peach and blush of the warm and you washes (group-free stops). */
    peach: '#fff0dc',
    blush: '#ffeef4',
} as const;

/**
 * The group-scoped recap variables. They live with the other group variables (`groupTokenVars`)
 * and the composites are declared beside the colour they read: a custom property's `var()`
 * resolves where it is declared, so a composite on `:root` would keep the root group's colour
 * inside a `groupScopeStyle()` subtree.
 */
export function recapGroupVars(scale: GroupTokens['scale']): Record<string, string> {
    const tint = 'var(--ds-recap-tint)';
    return {
        '--ds-recap-tint': scale[100],
        '--ds-recap-heat-1': scale[200],
        '--ds-recap-heat-2': scale[300],
        '--ds-recap-heat-3': scale[500],
        '--ds-recap-heat-4': scale[700],
        '--ds-recap-warm': 'var(--ds-mem-wash), '
            + `radial-gradient(700px 500px at 0% 100%, ${recap.peach}, transparent 60%), ${flat(PAPER)}`,
        '--ds-recap-you': `radial-gradient(800px 520px at 0% 0%, ${recap.blush}, transparent 60%), `
            + `radial-gradient(900px 600px at 100% 100%, ${tint}, transparent 62%), ${flat(PAPER)}`,
        // The preview's glow is the group's step 500 (heat-3), one step lighter than the accent (600).
        '--ds-recap-night': 'radial-gradient(620px 520px at 74% 46%, color-mix(in srgb, var(--ds-recap-heat-3) 60%, transparent), transparent 70%), '
            + 'linear-gradient(160deg, #18203c, #0b1022)',
        '--ds-recap-shadow-ask': '0 12px 26px -14px color-mix(in srgb, var(--ds-accent-strong) 45%, transparent)',
    };
}
