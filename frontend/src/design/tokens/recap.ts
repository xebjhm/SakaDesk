/**
 * The recap stage (DESIGN_SYSTEM.md "Recap stage"): the values a year-recap slide may use on the
 * fixed 1280 × 800 layer that one `transform: scale()` fits to the pane. Sizes are design px, not
 * the app's `--ds-font-*` variables: those follow the user's text-size setting, and the whole
 * layer is already scaled.
 *
 * Group colour enters only through the group-scoped variables built by `recapGroupVars` (the tint,
 * the four heat steps, and the warm / you / night washes and the ask shadow that read them), so a
 * slide shown for a member of another group follows that group with no code in the slide.
 */
import { color } from './color';
import { memories } from './memories';
import type { GroupTokens } from './groups';

/** Text on paper: the app's primary ink (Ref Decisions 2: there are no recap ink tokens). */
const INK = color.text.primary;
const PAPER = memories.paper;
/** A plain colour as the last layer of a multi-layer `background-image`. */
const flat = (c: string) => `linear-gradient(${c}, ${c})`;
/** White on a dark slide (voice, sentence): the four steps of Ref §A.5 / §B.2 / §B.11. */
const onDark = (alpha: number) => `rgba(255, 255, 255, ${alpha})`;
/** The stage ink at an alpha (`#rrggbb` → `rgba()`): the progress segments on paper (Ref §A.5). */
const ink = (alpha: number) => `rgba(${[1, 3, 5].map((i) => parseInt(INK.slice(i, i + 2), 16)).join(', ')}, ${alpha})`;
/** The scrim navy of the sentence slide (Ref §B.11). */
const scrimNavy = (alpha: number) => `rgba(10, 20, 40, ${alpha})`;

/**
 * The sentence slide's two scrims (Ref §B.11, strengthened in R2 Task 12): the reference's were
 * tuned on a few photos and left white text near 2 : 1 on a bright one. Alphas of
 * {@link SENTENCE_SCRIM_NAVY}; lengths in design px. On a pure white photo `columnEdge` gives
 * 5.2 : 1 and `footTop` 6 : 1 (`recapTokens.test.ts` computes them).
 */
export const SENTENCE_SCRIM = {
    /** The column scrim reaches `columnEdge` this far in from its left end, where the text begins. */
    columnFeather: 280,
    columnEdge: 0.62,
    columnEnd: 0.8,
    /** The foot: a band across the stage's bottom, as the reference's (Ref §B.11.1), taller and stronger. */
    footHeight: 400,
    /** The foot keeps at least `footTop` up to this height, then fades out over the rest. */
    footFull: 200,
    footBase: 0.72,
    footTop: 0.66,
} as const;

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
    type: Object.fromEntries(
        Object.entries(LADDER).map(([px, leading]) => [px, { size: `${px}px`, leading }]),
    ) as Record<StageStep, { size: string; leading: string }>,
    /** Eyebrows, meta, large numerals, and the vertical sentence's glyph spacing (Ref §B.11). */
    tracking: { eyebrow: '0.32em', meta: '0.14em', tight: '-0.02em', vertical: '0.08em' },
    /** Line heights apart from the ladder's: the vertical sentence's column pitch (Ref §B.11). */
    leading: { vertical: '1.9' },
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
    },
    background: {
        /** her_day: a white haze over the day sky (dawn → day → dusk → night, left to right). */
        day: 'linear-gradient(180deg, rgba(255, 255, 255, 0.28) 0%, transparent 45%), '
            + 'linear-gradient(90deg, #ffe3c4 0%, #d9eefb 14%, #bfe2f8 40%, #d3c8ee 56%, #8d8fd0 66%, #3c4680 78%, #141b33 100%)',
        /** letter: tan paper. */
        letter: 'linear-gradient(135deg, #f3e7d3, #ead9bf)',
        /**
         * sentence: behind the vertical sentence, on a box that ends at the stage's right edge and
         * starts {@link SENTENCE_SCRIM}`.columnFeather` px left of the text, so the text's left edge
         * always sits at `columnEdge` and its right at up to `columnEnd`, whatever its width
         * (both layouts). Strong enough on its own for white text on a pure white photo.
         */
        scrimSide: `linear-gradient(90deg, transparent, ${scrimNavy(SENTENCE_SCRIM.columnEdge)} ${SENTENCE_SCRIM.columnFeather}px, `
            + `${scrimNavy(SENTENCE_SCRIM.columnEnd)})`,
        /**
         * sentence: the foot under the name, the date or count line and the ★ label (both layouts),
         * a band `footHeight` tall across the stage's bottom.
         */
        scrimBottom: `linear-gradient(0deg, ${scrimNavy(SENTENCE_SCRIM.footBase)}, ${scrimNavy(SENTENCE_SCRIM.footTop)} `
            + `${SENTENCE_SCRIM.footFull}px, transparent)`,
        /** months: behind the month numeral at the top of a photo. */
        scrimTop: 'linear-gradient(180deg, rgba(20, 27, 43, 0.46), transparent)',
        /** year_map: a day before the subscription (`off`). */
        hatch: `repeating-linear-gradient(135deg, ${CELL_LINE} 0 2px, transparent 2px 5px)`,
        /** letter: the highlight band under a marked phrase. */
        mark: `linear-gradient(transparent 58%, ${HIGHLIGHT} 58% 94%, transparent 94%)`,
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
        '--ds-recap-warm': `radial-gradient(900px 600px at 100% 0%, ${tint}, transparent 60%), `
            + `radial-gradient(700px 500px at 0% 100%, ${recap.peach}, transparent 60%), ${flat(PAPER)}`,
        '--ds-recap-you': `radial-gradient(800px 520px at 0% 0%, ${recap.blush}, transparent 60%), `
            + `radial-gradient(900px 600px at 100% 100%, ${tint}, transparent 62%), ${flat(PAPER)}`,
        // The preview's glow is the group's step 500 (heat-3), one step lighter than the accent (600).
        '--ds-recap-night': 'radial-gradient(620px 520px at 74% 46%, color-mix(in srgb, var(--ds-recap-heat-3) 60%, transparent), transparent 70%), '
            + 'linear-gradient(160deg, #18203c, #0b1022)',
        '--ds-recap-shadow-ask': '0 12px 26px -14px color-mix(in srgb, var(--ds-accent-strong) 45%, transparent)',
    };
}
