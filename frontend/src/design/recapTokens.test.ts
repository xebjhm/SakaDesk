import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { GROUP_IDS, color, groupTokens, memories, recap } from './tokens';
import { groupTokenVars, staticTokenVars } from './cssVars';
import { contrastRatio } from './contrast';
import { mixHex } from './tokens/accent';
import {
    COVER_BADGE, SEGMENT_EDGE, SENTENCE_SCRIM, SENTENCE_SCRIM_NAVY, sentenceColumnAlpha, sentenceColumnScrim, sentenceCornerAlpha,
} from './tokens/recap';
import { cn } from '../utils/classnames';

// The recap stage tokens (DESIGN_SYSTEM.md "Recap stage"): the fixed-px type ladder of the
// 1280 × 800 layer, its letter-spacing, colours, backgrounds, radii, shadows and effects.

const config = readFileSync(resolve(__dirname, '../../tailwind.config.js'), 'utf-8');
const doc = readFileSync(resolve(__dirname, '../../../docs/design/DESIGN_SYSTEM.md'), 'utf-8');
const sectionBody = (name: string) => {
    const start = config.indexOf(`            ${name}: {`);
    expect(start, name).toBeGreaterThan(-1);
    return config.slice(start, config.indexOf('\n            },', start));
};

const LADDER: ReadonlyArray<[step: number, leading: string]> = [
    [11, '1.5'], [12, '1.7'], [13, '1.6'], [14, '1.7'], [15, '1.8'], [16, '1.8'], [18, '1.9'],
    [22, '1.6'], [25, '1.6'], [30, '1.5'], [34, '1.42'], [38, '1.42'], [42, '1.42'], [46, '1.4'],
    [60, '1.1'], [72, '1.2'], [84, '1.05'], [132, '1'], [170, '1'],
];

describe('recap stage type ladder', () => {
    it('has exactly the nineteen steps of the plan', () => {
        expect(Object.keys(recap.type).map(Number).sort((a, b) => a - b)).toEqual(LADDER.map(([s]) => s));
    });

    it.each(LADDER)('text-stage-%i is %ipx in fixed design px with its line height', (step, leading) => {
        const v = staticTokenVars();
        expect(v[`--ds-recap-font-${step}-size`]).toBe(`${step}px`);
        expect(v[`--ds-recap-font-${step}-leading`]).toBe(leading);
        expect(sectionBody('fontSize')).toContain(
            `'stage-${step}': ['var(--ds-recap-font-${step}-size)', { lineHeight: 'var(--ds-recap-font-${step}-leading)' }]`,
        );
    });

    it('never reads the app text-size variables (the layer is scaled by a transform)', () => {
        for (const [step] of LADDER) expect(staticTokenVars()[`--ds-recap-font-${step}-size`]).not.toContain('var(');
    });
});

describe('recap stage static variables', () => {
    const STATIC: ReadonlyArray<[variable: string, value: string]> = [
        ['--ds-recap-tracking-eyebrow', '0.32em'],
        ['--ds-recap-tracking-meta', '0.14em'],
        ['--ds-recap-tracking-tight', '-0.02em'],
        ['--ds-recap-tracking-vertical', '0.08em'],
        ['--ds-recap-leading-vertical', '1.9'],
        ['--ds-recap-black', '#111111'],
        ['--ds-recap-highlight', '#ffe08a'],
        ['--ds-recap-cell-line', '#c9d3e4'],
        ['--ds-recap-letter-ink', '#33302b'],
        ['--ds-recap-letter-sepia', '#735730'],
        ['--ds-recap-on-dark-faint', 'rgba(255, 255, 255, 0.12)'],
        ['--ds-recap-on-dark-soft', 'rgba(255, 255, 255, 0.28)'],
        ['--ds-recap-on-dark-mid', 'rgba(255, 255, 255, 0.55)'],
        ['--ds-recap-on-dark-strong', 'rgba(255, 255, 255, 0.75)'],
        ['--ds-recap-on-dark', '#ffffff'],
        ['--ds-recap-badge', 'rgba(20, 27, 43, 0.7)'],
        ['--ds-recap-ink-faint', 'rgba(31, 41, 55, 0.14)'],
        ['--ds-recap-ink-mid', 'rgba(31, 41, 55, 0.5)'],
        ['--ds-recap-radius-bubble', '30px 30px 30px 8px'],
        ['--ds-recap-radius-ask', '20px 20px 20px 6px'],
        ['--ds-recap-radius-bar', '10px 10px 4px 4px'],
        ['--ds-recap-radius-card', '20px'],
        ['--ds-recap-blur-hero', '40px'],
    ];

    it.each(STATIC)('%s is %s', (variable, value) => {
        expect(staticTokenVars()[variable]).toBe(value);
    });

    it('writes the global backgrounds, shadows and effects from tokens/recap.ts', () => {
        const v = staticTokenVars();
        expect(v['--ds-recap-day']).toBe(recap.background.day);
        expect(v['--ds-recap-letter']).toBe(recap.background.letter);
        expect(v['--ds-recap-scrim-corner']).toBe(recap.background.scrimCorner);
        expect(v['--ds-recap-scrim-top']).toBe(recap.background.scrimTop);
        expect(v['--ds-recap-hatch']).toBe(recap.background.hatch);
        expect(v['--ds-recap-mark']).toBe(recap.background.mark);
        expect(v['--ds-recap-shadow-card']).toBe(recap.shadow.card);
        expect(v['--ds-recap-shadow-print']).toBe(recap.shadow.print);
        expect(v['--ds-recap-shadow-ring']).toBe(recap.shadow.ring);
        expect(v['--ds-recap-shadow-segment-edge']).toBe(recap.shadow.segmentEdge);
        expect(v['--ds-recap-text-shadow']).toBe(recap.textShadow);
        expect(v['--ds-recap-mask-fade']).toBe(recap.maskFade);
    });

    it('pins the shadow, scrim and text-shadow values (a drifted value fails)', () => {
        const v = staticTokenVars();
        expect(v['--ds-recap-shadow-card']).toBe('0 2px 4px rgba(41, 51, 69, 0.05), 0 20px 36px -22px rgba(13, 60, 100, 0.4)');
        expect(v['--ds-recap-shadow-print']).toBe('0 1px 2px rgba(0, 0, 0, 0.08), 0 16px 28px -14px rgba(41, 51, 69, 0.5)');
        expect(v['--ds-recap-text-shadow']).toBe('0 2px 18px rgba(0, 0, 0, 0.45)');
        expect(v['--ds-recap-scrim-corner']).toMatch(/^radial-gradient\(1000px 440px at 0% 100%, rgba\(10, 20, 40, 0\.7\) 0%, .*, transparent 100%\)$/);
        expect(v['--ds-recap-shadow-segment-edge']).toBe('0 0 0 1px rgba(10, 20, 40, 0.55)');
        expect(v['--ds-recap-scrim-top']).toBe('linear-gradient(180deg, rgba(20, 27, 43, 0.46), transparent)');
        expect(v['--ds-recap-shadow-ring']).toMatch(/, 0 24px 50px -10px rgba\(0, 0, 0, 0\.6\)$/);
    });

    it('builds the reference values (Ref §A.7 and §B)', () => {
        expect(recap.background.letter).toBe('linear-gradient(135deg, #f3e7d3, #ead9bf)');
        expect(recap.background.mark).toBe('linear-gradient(transparent 58%, #ffe08a 58% 94%, transparent 94%)');
        expect(recap.background.hatch).toBe('repeating-linear-gradient(135deg, #c9d3e4 0 2px, transparent 2px 5px)');
        expect(recap.background.day).toContain('#ffe3c4 0%');
        expect(recap.background.day).toContain('#141b33 100%');
        expect(recap.maskFade).toBe('linear-gradient(90deg, #000 78%, transparent)');
    });

    it('draws the progress inks from the stage ink (text-primary)', () => {
        expect(color.text.primary).toBe('#1f2937');
    });

    it('rings a pinned cell in paper then ink (Ref §B.3)', () => {
        expect(recap.shadow.ring).toContain(`0 0 0 3px ${memories.paper}`);
        expect(recap.shadow.ring).toContain(`0 0 0 4.5px ${color.text.primary}`);
    });
});

describe('recap stage group-scoped variables', () => {
    it.each(GROUP_IDS)('%s: tint and heat come from its own scale (100 / 200 / 300 / 500 / 700)', (id) => {
        const v = groupTokenVars(id);
        const s = groupTokens[id].scale;
        expect(v['--ds-recap-tint']).toBe(s[100]);
        expect(v['--ds-recap-heat-1']).toBe(s[200]);
        expect(v['--ds-recap-heat-2']).toBe(s[300]);
        expect(v['--ds-recap-heat-3']).toBe(s[500]);
        expect(v['--ds-recap-heat-4']).toBe(s[700]);
    });

    it('changes with the group', () => {
        const a = groupTokenVars('hinatazaka');
        const b = groupTokenVars('sakurazaka');
        for (const name of ['--ds-recap-tint', '--ds-recap-heat-1', '--ds-recap-heat-2', '--ds-recap-heat-3', '--ds-recap-heat-4']) {
            expect(a[name], name).not.toBe(b[name]);
        }
    });

    it('pins the group composites in full (hinatazaka)', () => {
        const v = groupTokenVars('hinatazaka');
        expect(v['--ds-recap-warm']).toBe('var(--ds-mem-wash), radial-gradient(700px 500px at 0% 100%, #fff0dc, transparent 60%), linear-gradient(#fffdf8, #fffdf8)');
        expect(v['--ds-recap-you']).toBe('radial-gradient(800px 520px at 0% 0%, #ffeef4, transparent 60%), radial-gradient(900px 600px at 100% 100%, var(--ds-recap-tint), transparent 62%), linear-gradient(#fffdf8, #fffdf8)');
        expect(v['--ds-recap-night']).toBe('radial-gradient(620px 520px at 74% 46%, color-mix(in srgb, var(--ds-recap-heat-3) 60%, transparent), transparent 70%), linear-gradient(160deg, #18203c, #0b1022)');
        expect(v['--ds-recap-shadow-ask']).toBe('0 12px 26px -14px color-mix(in srgb, var(--ds-accent-strong) 45%, transparent)');
    });

    it('declares the group-coloured composites in the same scope as the colour they read', () => {
        // A custom property's var() resolves where it is declared: a composite declared on :root
        // would keep the root group's colour inside a groupScopeStyle() subtree.
        const v = groupTokenVars('nogizaka');
        // The warm ground reaches the tint through the Memories wash, declared in this same scope.
        expect(v['--ds-recap-warm']).toContain('var(--ds-mem-wash)');
        expect(v['--ds-mem-wash']).toContain('var(--ds-recap-tint)');
        expect(v['--ds-recap-you']).toContain('var(--ds-recap-tint)');
        // The preview's glow is step 500 (heat-3), not the accent (step 600).
        expect(v['--ds-recap-night']).toContain('var(--ds-recap-heat-3)');
        expect(v['--ds-recap-shadow-ask']).toContain('var(--ds-accent-strong)');
        for (const name of ['--ds-recap-warm', '--ds-recap-you', '--ds-recap-night', '--ds-recap-shadow-ask']) {
            expect(staticTokenVars()[name], name).toBeUndefined();
        }
    });
});

describe('recap stage utilities (tailwind.config.js)', () => {
    it.each([
        ['letterSpacing', 'stage-eyebrow', '--ds-recap-tracking-eyebrow'],
        ['letterSpacing', 'stage-meta', '--ds-recap-tracking-meta'],
        ['letterSpacing', 'stage-tight', '--ds-recap-tracking-tight'],
        ['letterSpacing', 'stage-vertical', '--ds-recap-tracking-vertical'],
        ['lineHeight', 'stage-vertical', '--ds-recap-leading-vertical'],
        ['backgroundColor', 'recap-tint', '--ds-recap-tint'],
        ['gradientColorStops', 'recap-tint', '--ds-recap-tint'],
        ['backgroundColor', 'recap-heat-1', '--ds-recap-heat-1'],
        ['backgroundColor', 'recap-heat-2', '--ds-recap-heat-2'],
        ['backgroundColor', 'recap-heat-3', '--ds-recap-heat-3'],
        ['backgroundColor', 'recap-heat-4', '--ds-recap-heat-4'],
        ['borderColor', 'recap-heat-2', '--ds-recap-heat-2'],
        ['backgroundColor', 'recap-black', '--ds-recap-black'],
        ['backgroundColor', 'recap-badge', '--ds-recap-badge'],
        ['backgroundColor', 'recap-highlight', '--ds-recap-highlight'],
        ['textColor', 'recap-highlight', '--ds-recap-highlight'],
        ['backgroundColor', 'recap-cell-line', '--ds-recap-cell-line'],
        ['borderColor', 'recap-cell-line', '--ds-recap-cell-line'],
        ['textColor', 'recap-letter-ink', '--ds-recap-letter-ink'],
        ['textColor', 'recap-letter-sepia', '--ds-recap-letter-sepia'],
        ['backgroundColor', 'recap-on-dark-faint', '--ds-recap-on-dark-faint'],
        ['backgroundColor', 'recap-on-dark-soft', '--ds-recap-on-dark-soft'],
        ['backgroundColor', 'recap-on-dark-mid', '--ds-recap-on-dark-mid'],
        ['backgroundColor', 'recap-on-dark-strong', '--ds-recap-on-dark-strong'],
        ['textColor', 'recap-on-dark-mid', '--ds-recap-on-dark-mid'],
        ['textColor', 'recap-on-dark-strong', '--ds-recap-on-dark-strong'],
        ...(['recap-ink-faint', 'recap-ink-mid', 'recap-on-dark'] as const).flatMap((key) =>
            ['backgroundColor', 'textColor', 'borderColor'].map((section): [string, string, string] => [section, key, `--ds-${key}`])),
        ['borderColor', 'recap-on-dark-soft', '--ds-recap-on-dark-soft'],
        ['borderColor', 'recap-on-dark-mid', '--ds-recap-on-dark-mid'],
        ['borderColor', 'recap-on-dark-strong', '--ds-recap-on-dark-strong'],
        // The stage ink as a fill reads the app's primary text colour, not a recap copy of it.
        ['backgroundColor', 'recap-ink', '--ds-text-primary'],
        ['backgroundImage', 'recap-warm', '--ds-recap-warm'],
        ['backgroundImage', 'recap-you', '--ds-recap-you'],
        ['backgroundImage', 'recap-day', '--ds-recap-day'],
        ['backgroundImage', 'recap-night', '--ds-recap-night'],
        ['backgroundImage', 'recap-letter', '--ds-recap-letter'],
        ['backgroundImage', 'recap-scrim-corner', '--ds-recap-scrim-corner'],
        ['backgroundImage', 'recap-scrim-top', '--ds-recap-scrim-top'],
        ['backgroundImage', 'recap-hatch', '--ds-recap-hatch'],
        ['backgroundImage', 'recap-mark', '--ds-recap-mark'],
        ['borderRadius', 'recap-bubble', '--ds-recap-radius-bubble'],
        ['borderRadius', 'recap-ask', '--ds-recap-radius-ask'],
        ['borderRadius', 'recap-bar', '--ds-recap-radius-bar'],
        ['borderRadius', 'recap-card', '--ds-recap-radius-card'],
        ['boxShadow', 'recap-card', '--ds-recap-shadow-card'],
        ['boxShadow', 'recap-print', '--ds-recap-shadow-print'],
        ['boxShadow', 'recap-ask', '--ds-recap-shadow-ask'],
        ['boxShadow', 'recap-ring', '--ds-recap-shadow-ring'],
        ['boxShadow', 'recap-segment-edge', '--ds-recap-shadow-segment-edge'],
        ['blur', 'recap-hero', '--ds-recap-blur-hero'],
        ['letterSpacing', 'recap-poster-column', '--ds-recap-tracking-poster-column'],
        ['letterSpacing', 'recap-poster-row', '--ds-recap-tracking-poster-row'],
        ['letterSpacing', 'recap-poster-foot', '--ds-recap-tracking-poster-foot'],
        ['letterSpacing', 'recap-poster-mark', '--ds-recap-tracking-poster-mark'],
        ['lineHeight', 'recap-poster-column', '--ds-recap-leading-poster-column'],
        ['lineHeight', 'recap-poster-row', '--ds-recap-leading-poster-row'],
        ['fontSize', 'recap-poster-fit', '--ds-recap-poster-fit-size'],
        ['backgroundImage', 'recap-poster-scrim-right', '--ds-recap-poster-scrim-right'],
        ['backgroundImage', 'recap-poster-scrim-left', '--ds-recap-poster-scrim-left'],
        ['backgroundImage', 'recap-poster-scrim-bottom', '--ds-recap-poster-scrim-bottom'],
        ['borderRadius', 'recap-poster', '--ds-recap-radius-poster'],
        ['borderRadius', 'recap-poster-photo', '--ds-recap-radius-poster-photo'],
    ] as Array<[string, string, string]>)('%s has %s -> var(%s)', (section, key, variable) => {
        expect(sectionBody(section)).toContain(`'${key}': 'var(${variable})'`);
    });

    it("has at most the four slide shadows and the player's segment edge", () => {
        expect([...sectionBody('boxShadow').matchAll(/'(recap-[a-z-]+)':/g)].map((m) => m[1]))
            .toEqual(['recap-card', 'recap-print', 'recap-ask', 'recap-ring', 'recap-segment-edge']);
    });

    it('adds the text-shadow and mask plugin utilities, reading variables only', () => {
        expect(config).toContain("'.text-shadow-recap': { textShadow: 'var(--ds-recap-text-shadow)' }");
        expect(config).toContain("'.mask-recap-fade': { maskImage: 'var(--ds-recap-mask-fade)', WebkitMaskImage: 'var(--ds-recap-mask-fade)' }");
    });

    it('runs the ring for 2.6 s and the pulse for 1.8 s, forever, on the standard easing', () => {
        expect(sectionBody('animation')).toContain("'recap-ring': 'recap-ring 2.6s var(--ds-ease-standard) infinite'");
        expect(sectionBody('animation')).toContain("'recap-pulse': 'recap-pulse 1.8s var(--ds-ease-standard) infinite'");
        expect(sectionBody('keyframes')).toContain("'recap-ring': {");
        expect(sectionBody('keyframes')).toContain("'recap-pulse': {");
    });

    it('grows an hour bar from the floor once, in 600 ms, on the standard easing', () => {
        expect(sectionBody('animation')).toContain("'recap-grow': 'recap-grow 600ms var(--ds-ease-standard) both'");
        expect(sectionBody('keyframes')).toContain("'recap-grow': { '0%': { transform: 'scaleY(0)' } }");
    });

    it('draws a letter highlight left to right once, in 900 ms, on the standard easing', () => {
        expect(sectionBody('animation')).toContain("'recap-mark': 'recap-mark 900ms var(--ds-ease-standard) both'");
        expect(sectionBody('keyframes')).toContain("'recap-mark': { '0%': { backgroundSize: '0% 100%' }, '100%': { backgroundSize: '100% 100%' } }");
    });
});

describe('the sentence scrims (Ref §B.11, R2 Task 12 and its review)', () => {
    // The worst photo is pure white; the scrims alone must carry the text (a text shadow is a finish).
    const white = recap.color.onDark;
    /** White text over the navy at `alpha` on a photo of `photo` (`#rrggbb`). */
    const over = (alpha: number, photo: string) => contrastRatio(white, mixHex(photo, SENTENCE_SCRIM_NAVY, alpha))!;
    /** Two layers of navy over each other. */
    const both = (a: number, b: number) => 1 - (1 - a) * (1 - b);
    const S = SENTENCE_SCRIM;
    const lh = (step: keyof typeof recap.type) => Number(recap.type[step].size.replace('px', '')) * Number(recap.type[step].leading);

    // The stage (1280 × 800): the vertical text's right edge 84 px in, the meta 56 px in and 44 up.
    const TEXT_RIGHT = 1280 - 84;
    const META = { left: 56, bottom: 44 };
    /** The column scrim's alpha at stage x for text `textWidth` wide (its box runs to the right edge). */
    const columnAt = (x: number, textWidth: number) => {
        const span = textWidth + 84;
        return sentenceColumnAlpha(x - (1280 - span - S.columnFeather), span);
    };
    /** Both scrims at stage (x, y), the column one for text `textWidth` wide. */
    const at = (x: number, y: number, textWidth: number) => both(columnAt(x, textWidth), sentenceCornerAlpha(x, 800 - y));

    // The meta lines bottom up, at their ladder heights: date or count (15), mt-1, name (25), mb-3, label (15).
    const dateBox = { top: 800 - META.bottom - lh(15), bottom: 800 - META.bottom };
    const nameBox = { top: dateBox.top - 4 - lh(25), bottom: dateBox.top - 4 };
    const labelBox = { top: nameBox.top - 12 - lh(15), bottom: nameBox.top - 12 };
    /** The least alpha over a line's box (the scrims fall away from the bottom-left corner). */
    const leastOver = (box: { top: number; bottom: number }, textWidth: number) => {
        let least = 1;
        for (let x = META.left; x <= META.left + S.metaWidth; x += 4) {
            for (let y = box.top; y <= box.bottom; y += 2) least = Math.min(least, at(x, y, textWidth));
        }
        return least;
    };
    // Five columns at 30 (the widest text the backend serves): 285 px wide.
    const FIVE_AT_30 = 5 * 1.9 * 30;
    // The portrait layout: the photo stands in the left 600 px; to its right a blurred copy at
    // brightness .75 (a white photo there is #bfbfbf). The meta sits on the photo itself.
    const LAYOUTS = { landscape: { meta: '#ffffff', column: '#ffffff' }, portrait: { meta: '#ffffff', column: '#bfbfbf' } };

    it('names the navy the gradients are written in', () => {
        expect(recap.background.scrimCorner).toContain('rgba(10, 20, 40, ');
        expect(sentenceColumnScrim(300)).toContain('rgba(10, 20, 40, ');
        expect([1, 3, 5].map((i) => parseInt(SENTENCE_SCRIM_NAVY.slice(i, i + 2), 16))).toEqual([10, 20, 40]);
    });

    it('eases the column scrim along one curve: 0 with no slope at its start, its maximum at the stage edge', () => {
        for (const width of [1 * 1.9 * 46, 2 * 1.9 * 46, 3 * 1.9 * 34, FIVE_AT_30]) {
            const span = width + 84;
            const end = S.columnFeather + span;
            expect(sentenceColumnAlpha(0, span)).toBe(0);
            expect(sentenceColumnAlpha(1, span)).toBeLessThan(0.001);
            expect(sentenceColumnAlpha(end, span)).toBeCloseTo(S.columnMax, 6);
            expect(S.columnMax - sentenceColumnAlpha(end - 1, span)).toBeLessThan(0.001);
            // At the text's left edge exactly the alpha that keeps 4.5 : 1.
            expect(sentenceColumnAlpha(S.columnFeather, span)).toBeCloseTo(S.columnEdge, 6);
            // Rising all the way, with no kink: the slope never jumps from one px to the next.
            let prevSlope = 0;
            for (let x = 1; x <= end; x += 1) {
                const slope = sentenceColumnAlpha(x, span) - sentenceColumnAlpha(x - 1, span);
                expect(slope, `x ${x}`).toBeGreaterThanOrEqual(0);
                expect(Math.abs(slope - prevSlope), `x ${x}`).toBeLessThan(0.0002);
                prevSlope = slope;
            }
        }
    });

    it('writes the column curve as many stops that follow it', () => {
        const span = FIVE_AT_30 + 84;
        const css = sentenceColumnScrim(span);
        const stops = [...css.matchAll(/rgba\(10, 20, 40, ([0-9.]+)\) ([0-9.]+)px/g)].map((m) => [Number(m[2]), Number(m[1])]);
        expect(css.startsWith('linear-gradient(90deg, ')).toBe(true);
        expect(stops.length).toBeGreaterThanOrEqual(24);
        for (const [x, alpha] of stops) expect(alpha).toBeCloseTo(sentenceColumnAlpha(x, span), 2);
    });

    it('eases the corner out from the bottom-left to nothing, with no edge', () => {
        expect(sentenceCornerAlpha(0, 0)).toBeCloseTo(S.cornerMax, 6);
        expect(sentenceCornerAlpha(S.cornerWidth, 0)).toBe(0);
        expect(sentenceCornerAlpha(0, S.cornerHeight)).toBe(0);
        expect(sentenceCornerAlpha(S.cornerWidth - 1, 0)).toBeLessThan(0.001);
        expect(sentenceCornerAlpha(0, S.cornerHeight - 1)).toBeLessThan(0.002);
        // Along the bottom and up the left side: falling, with no kink.
        for (const [dx, dy, n] of [[1, 0, S.cornerWidth], [0, 1, S.cornerHeight]] as const) {
            let prevSlope = 0;
            for (let k = 1; k <= n; k += 1) {
                const slope = sentenceCornerAlpha(k * dx, k * dy) - sentenceCornerAlpha((k - 1) * dx, (k - 1) * dy);
                expect(slope).toBeLessThanOrEqual(0);
                expect(Math.abs(slope - prevSlope), `step ${k}`).toBeLessThan(0.0004);
                prevSlope = slope;
            }
        }
        // The corner's stops follow its curve along the ray.
        const stops = [...recap.background.scrimCorner.matchAll(/rgba\(10, 20, 40, ([0-9.]+)\) ([0-9.]+)%/g)];
        expect(stops.length).toBeGreaterThanOrEqual(24);
        for (const m of stops) expect(Number(m[1])).toBeCloseTo(sentenceCornerAlpha(S.cornerWidth * Number(m[2]) / 100, 0), 2);
    });

    it('returns the bottom centre and right of the photo, and the top', () => {
        // The bottom centre at under half the maximum, the bottom right (past the ellipse) clear of it.
        expect(sentenceCornerAlpha(1280 / 2, 0)).toBeLessThan(0.5);
        expect(sentenceCornerAlpha(S.cornerWidth + 1, 0)).toBe(0);
        // Nothing across the top: the stage's top-left quarter is clear.
        expect(at(320, 200, FIVE_AT_30)).toBe(0);
    });

    describe.each(Object.entries(LAYOUTS))('on a pure white photo, %s', (_layout, photo) => {
        it.each([
            ['the left-most column of five at 30', () => over(columnAt(TEXT_RIGHT - FIVE_AT_30, FIVE_AT_30), photo.column)],
            ['the ★ label', () => over(leastOver(labelBox, FIVE_AT_30), photo.meta)],
            ['the name', () => over(leastOver(nameBox, FIVE_AT_30), photo.meta)],
            ['the date', () => over(leastOver(dateBox, FIVE_AT_30), photo.meta)],
            // Phrase mode: the count line where the date is; no label.
            ['the count line', () => over(leastOver(dateBox, 2 * 1.9 * 46), photo.meta)],
        ])('keeps white text at 4.5 : 1 for %s', (_what, ratio) => {
            expect(ratio()).toBeGreaterThanOrEqual(4.5);
        });
    });

    it('keeps the overlap of the column and the corner below the column maximum', () => {
        // Where both lie (bottom right of the meta, left of a five-column text) the sum stays soft.
        for (let x = 0; x <= 1280; x += 8) expect(at(x, 799, FIVE_AT_30)).toBeLessThanOrEqual(S.columnMax + 0.02);
    });

    it("edges a dark slide's progress segment so a white one reads at 3 : 1 on a white photo", () => {
        expect(recap.shadow.segmentEdge).toBe(`0 0 0 1px rgba(10, 20, 40, ${SEGMENT_EDGE.alpha})`);
        expect(over(SEGMENT_EDGE.alpha, '#ffffff')).toBeGreaterThanOrEqual(3);
    });

    it('fills the cover video badge so its white label and icon read on a white photo', () => {
        // The badge sits on any photo; the worst is pure white. Its overlay button is white at
        // `viewer.control` (rest) or `viewer.controlHover` over the badge: the icon needs 3 : 1.
        // The paint is the navy the contrast below is computed from (written once, M4).
        const navy = [1, 3, 5].map((i) => parseInt(COVER_BADGE.navy.slice(i, i + 2), 16)).join(', ');
        expect(recap.color.badge).toBe(`rgba(${navy}, ${COVER_BADGE.alpha})`);
        expect(recap.background.scrimTop).toContain(`rgba(${navy}, 0.46)`);
        const badge = mixHex('#ffffff', COVER_BADGE.navy, COVER_BADGE.alpha);
        expect(contrastRatio(white, badge)!).toBeGreaterThanOrEqual(4.5);
        const alphaOf = (rgba: string) => Number(/,\s*([\d.]+)\)$/.exec(rgba)![1]);
        for (const button of [color.viewer.control, color.viewer.controlHover]) {
            expect(contrastRatio(white, mixHex(badge, '#ffffff', alphaOf(button)))!).toBeGreaterThanOrEqual(3);
        }
    });

    it('runs the push-in once, as long as the slide, on the standard easing', () => {
        expect(sectionBody('animation')).toContain("'recap-push': 'recap-push 8s var(--ds-ease-standard) both'");
        expect(sectionBody('keyframes')).toContain("'recap-push': { '0%': { transform: 'scale(1.04)' }, '100%': { transform: 'scale(1)' } }");
        expect(cn('animate-reveal', 'animate-recap-push')).toBe('animate-recap-push');
    });
});

describe('recap stage utilities in cn()', () => {
    it('keeps text-stage-30 next to a colour utility', () => {
        expect(cn('text-stage-30', 'text-primary')).toBe('text-stage-30 text-primary');
        expect(cn('text-accent-strong', 'text-stage-30')).toBe('text-accent-strong text-stage-30');
        expect(cn('text-stage-30', 'text-recap-highlight')).toBe('text-stage-30 text-recap-highlight');
        // The eyebrow on the letter's paper: the sepia replaces the accent, the size stays.
        expect(cn('text-stage-13 text-accent-strong', 'text-recap-letter-sepia')).toBe('text-stage-13 text-recap-letter-sepia');
    });

    it('lets one ladder step replace another and an app text role', () => {
        expect(cn('text-stage-46', 'text-stage-38')).toBe('text-stage-38');
        expect(cn('text-body', 'text-stage-14')).toBe('text-stage-14');
    });

    it('merges each recap group with itself, not with its neighbours', () => {
        expect(cn('tracking-wide', 'tracking-stage-eyebrow')).toBe('tracking-stage-eyebrow');
        expect(cn('tracking-stage-eyebrow', 'tracking-stage-meta')).toBe('tracking-stage-meta');
        expect(cn('text-stage-13', 'tracking-stage-eyebrow')).toBe('text-stage-13 tracking-stage-eyebrow');
        // The vertical sentence: a ladder size with its own column pitch and glyph spacing.
        expect(cn('text-stage-46', 'leading-stage-vertical', 'tracking-stage-vertical')).toBe('text-stage-46 leading-stage-vertical tracking-stage-vertical');
        expect(cn('leading-loose', 'leading-stage-vertical')).toBe('leading-stage-vertical');
        expect(cn('tracking-stage-meta', 'tracking-stage-vertical')).toBe('tracking-stage-vertical');
        expect(cn('from-accent', 'from-recap-tint')).toBe('from-recap-tint');
        expect(cn('bg-recap-warm', 'bg-memories-paper')).toBe('bg-recap-warm bg-memories-paper');
        expect(cn('text-shadow-recap', 'text-shadow-recap')).toBe('text-shadow-recap');
        expect(cn('mask-fade-y', 'mask-recap-fade')).toBe('mask-recap-fade');
        expect(cn('blur-placeholder', 'blur-recap-hero')).toBe('blur-recap-hero');
        expect(cn('animate-recap-ring', 'animate-recap-pulse')).toBe('animate-recap-pulse');
        // The segment edge is a shadow: it replaces another shadow, not the segment's fill.
        expect(cn('shadow-recap-ring', 'shadow-recap-segment-edge')).toBe('shadow-recap-segment-edge');
        expect(cn('bg-recap-on-dark', 'shadow-recap-segment-edge')).toBe('bg-recap-on-dark shadow-recap-segment-edge');
        expect(cn('animate-reveal', 'animate-recap-grow')).toBe('animate-recap-grow');
        expect(cn('animate-reveal', 'animate-recap-mark')).toBe('animate-recap-mark');
        expect(cn('bg-recap-mark', 'animate-recap-mark')).toBe('bg-recap-mark animate-recap-mark');
        expect(cn('bg-recap-heat-4', 'bg-recap-ink')).toBe('bg-recap-ink');
        expect(cn('bg-recap-ink', 'text-inverse')).toBe('bg-recap-ink text-inverse');
    });
});

describe('recap poster tokens (R4)', () => {
    it('keeps the poster grid and size steps as data', () => {
        expect(recap.poster).toEqual({
            width: 448, height: 560, exportWidth: 1080,
            vertical: [30, 28, 26, 24, 22, 20, 18, 16], horizontal: [19, 17, 15],
            paper: { max: 24, min: 13 }, measureAt: 20,
        });
        expect(recap.poster.exportWidth / recap.poster.width * recap.poster.height).toBe(1350);
    });

    it('writes the fit size as one variable with a default, and never adds ladder steps', () => {
        const v = staticTokenVars();
        expect(v['--ds-recap-poster-fit-size']).toBe('20px');
        expect(Object.keys(recap.type)).toHaveLength(19);
    });

    it('writes the poster scrims, tracking, leading and radii (pinned values)', () => {
        const v = staticTokenVars();
        expect(v['--ds-recap-tracking-poster-column']).toBe('0.07em');
        expect(v['--ds-recap-tracking-poster-row']).toBe('0.05em');
        expect(v['--ds-recap-tracking-poster-foot']).toBe('0.28em');
        expect(v['--ds-recap-tracking-poster-mark']).toBe('0.22em');
        expect(v['--ds-recap-leading-poster-column']).toBe('1.8');
        expect(v['--ds-recap-leading-poster-row']).toBe('1.75');
        expect(v['--ds-recap-radius-poster']).toBe('10px');
        expect(v['--ds-recap-radius-poster-photo']).toBe('3px');
        expect(v['--ds-recap-poster-scrim-bottom']).toBe(
            'linear-gradient(180deg, rgba(10, 14, 28, 0.18) 0%, rgba(10, 14, 28, 0) 20%, rgba(10, 14, 28, 0) 38%, rgba(10, 14, 28, 0.86) 100%)');
        expect(v['--ds-recap-poster-scrim-right']).toContain('linear-gradient(270deg, rgba(10, 14, 28, 0.5) 0%, rgba(10, 14, 28, 0) 54%)');
        expect(v['--ds-recap-poster-scrim-left']).toContain('linear-gradient(90deg, rgba(10, 14, 28, 0.5) 0%');
        // the existing single-word names keep their variables (the loops now kebab-case)
        expect(v['--ds-recap-tracking-eyebrow']).toBe('0.32em');
    });

    it('merges the fit size with a colour and replaces a ladder step in cn()', () => {
        expect(cn('text-recap-on-dark text-recap-poster-fit')).toBe('text-recap-on-dark text-recap-poster-fit');
        expect(cn('text-stage-30 text-recap-poster-fit')).toBe('text-recap-poster-fit');
        expect(cn('tracking-stage-vertical tracking-recap-poster-column')).toBe('tracking-recap-poster-column');
        expect(cn('leading-stage-vertical leading-recap-poster-row')).toBe('leading-recap-poster-row');
    });
});

describe('recap stage documentation', () => {
    const section = doc.slice(doc.indexOf('### Recap stage'), doc.indexOf('\n### ', doc.indexOf('### Recap stage') + 1));

    it('has a Recap stage section', () => {
        expect(doc).toContain('### Recap stage');
    });

    it.each([
        'text-stage-11', 'text-stage-170', 'tracking-stage-eyebrow', 'tracking-stage-meta', 'tracking-stage-tight',
        'tracking-stage-vertical', 'leading-stage-vertical', '--ds-recap-leading-vertical',
        'bg-recap-tint', 'from-recap-tint', 'bg-recap-heat-1', 'border-recap-heat-2', 'recap-black', 'recap-highlight',
        'recap-cell-line', 'recap-letter-ink', 'text-recap-letter-sepia', 'recap-on-dark-faint', 'bg-recap-ink-faint', 'text-recap-ink-mid',
        'border-recap-on-dark', '--ds-recap-shadow-ask', 'var(--ds-recap-heat-3)', 'bg-recap-warm', 'bg-recap-you', 'bg-recap-day',
        'bg-recap-night', 'bg-recap-letter', 'bg-recap-scrim-corner', 'bg-recap-scrim-top',
        'bg-recap-hatch', 'bg-recap-mark', 'rounded-recap-bubble', 'rounded-recap-ask', 'rounded-recap-bar',
        'rounded-recap-card', 'shadow-recap-card', 'shadow-recap-print', 'shadow-recap-ask', 'shadow-recap-ring', 'shadow-recap-segment-edge',
        'blur-recap-hero', 'text-shadow-recap', 'mask-recap-fade', 'animate-recap-ring', 'animate-recap-pulse',
        'bg-recap-ink', 'bg-recap-badge', 'animate-recap-grow', 'animate-recap-mark', 'animate-recap-push',
        'text-recap-poster-fit', 'tracking-recap-poster-column', 'tracking-recap-poster-row', 'tracking-recap-poster-foot',
        'tracking-recap-poster-mark', 'leading-recap-poster-column', 'leading-recap-poster-row', 'bg-recap-poster-scrim-right',
        'bg-recap-poster-scrim-left', 'bg-recap-poster-scrim-bottom', 'rounded-recap-poster', 'rounded-recap-poster-photo',
        '--ds-recap-poster-fit-size',
    ])('documents %s', (utility) => {
        expect(section).toContain(utility);
    });
});

describe('recap classes resolve in the config', () => {
    // Every `*-recap-*` and `*-stage-*` utility the recap code writes must be a key of the config
    // section its prefix reads; a missing key draws nothing and fails silently (final review M1).
    const SECTIONS: Record<string, string[]> = {
        bg: ['backgroundColor', 'backgroundImage'],
        text: ['textColor', 'fontSize'],
        border: ['borderColor'],
        from: ['gradientColorStops'],
        shadow: ['boxShadow'],
        rounded: ['borderRadius'],
        animate: ['animation'],
        blur: ['blur'],
        ring: ['ringColor'],
        leading: ['lineHeight'],
        tracking: ['letterSpacing'],
        mask: [],
    };
    /** Prefixes whose classes are plugin utilities (`addUtilities({ '.mask-recap-fade': … })`), not theme keys. */
    const UTILITY_PREFIXES = new Set(['mask']);
    /** The body of a theme section (found at any indent), braces matched, so a one-line section ends on its own line. */
    const section = (name: string): string => {
        const start = config.search(new RegExp(`(?<![\\w-])${name}\\s*:\\s*\\{`));
        if (start < 0) return '';
        let depth = 0;
        for (let i = config.indexOf('{', start); i < config.length; i += 1) {
            if (config[i] === '{') depth += 1;
            if (config[i] === '}' && (depth -= 1) === 0) return config.slice(start, i + 1);
        }
        return '';
    };
    const root = resolve(__dirname, '../features/memories/recap');
    const sources = (readdirSync(root, { recursive: true }) as string[])
        .filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\.tsx?$/.test(f) && !f.includes('__fixtures__'));
    const CLASS = new RegExp(`(?<![\\w-])(${Object.keys(SECTIONS).join('|')})-((?:recap|stage)-[a-z0-9-]*[a-z0-9])(?![\\w-])`, 'g');

    it('finds the recap sources', () => {
        expect(sources.length).toBeGreaterThan(20);
    });

    it('finds every theme section it reads', () => {
        for (const name of Object.values(SECTIONS).flat()) expect(section(name), name).not.toBe('');
    });

    it('checks the mask utilities too', () => {
        const masks = sources.flatMap((f) => [...readFileSync(resolve(root, f), 'utf-8').matchAll(CLASS)])
            .filter(([, prefix]) => prefix === 'mask');
        expect(masks.map(([cls]) => cls)).toContain('mask-recap-fade');
    });

    it.each(sources)('%s', (file) => {
        const text = readFileSync(resolve(root, file), 'utf-8');
        for (const [, prefix, key] of text.matchAll(CLASS)) {
            const found = UTILITY_PREFIXES.has(prefix)
                ? config.includes(`'.${prefix}-${key}'`)
                : SECTIONS[prefix].some((name) => section(name).includes(`'${key}':`));
            expect(found, `${prefix}-${key} in ${file}`).toBe(true);
        }
    });
});
