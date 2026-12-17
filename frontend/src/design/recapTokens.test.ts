import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { GROUP_IDS, color, groupTokens, memories, recap } from './tokens';
import { groupTokenVars, staticTokenVars } from './cssVars';
import { contrastRatio } from './contrast';
import { mixHex } from './tokens/accent';
import { SENTENCE_SCRIM, SENTENCE_SCRIM_NAVY } from './tokens/recap';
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
        expect(v['--ds-recap-scrim-side']).toBe(recap.background.scrimSide);
        expect(v['--ds-recap-scrim-bottom']).toBe(recap.background.scrimBottom);
        expect(v['--ds-recap-scrim-top']).toBe(recap.background.scrimTop);
        expect(v['--ds-recap-hatch']).toBe(recap.background.hatch);
        expect(v['--ds-recap-mark']).toBe(recap.background.mark);
        expect(v['--ds-recap-shadow-card']).toBe(recap.shadow.card);
        expect(v['--ds-recap-shadow-print']).toBe(recap.shadow.print);
        expect(v['--ds-recap-shadow-ring']).toBe(recap.shadow.ring);
        expect(v['--ds-recap-text-shadow']).toBe(recap.textShadow);
        expect(v['--ds-recap-mask-fade']).toBe(recap.maskFade);
    });

    it('pins the shadow, scrim and text-shadow values (a drifted value fails)', () => {
        const v = staticTokenVars();
        expect(v['--ds-recap-shadow-card']).toBe('0 2px 4px rgba(41, 51, 69, 0.05), 0 20px 36px -22px rgba(13, 60, 100, 0.4)');
        expect(v['--ds-recap-shadow-print']).toBe('0 1px 2px rgba(0, 0, 0, 0.08), 0 16px 28px -14px rgba(41, 51, 69, 0.5)');
        expect(v['--ds-recap-text-shadow']).toBe('0 2px 18px rgba(0, 0, 0, 0.45)');
        expect(v['--ds-recap-scrim-side']).toBe('linear-gradient(90deg, transparent, rgba(10, 20, 40, 0.62) 280px, rgba(10, 20, 40, 0.8))');
        expect(v['--ds-recap-scrim-bottom']).toBe('linear-gradient(0deg, rgba(10, 20, 40, 0.72), rgba(10, 20, 40, 0.66) 200px, transparent)');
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
        expect(v['--ds-recap-warm']).toBe('radial-gradient(900px 600px at 100% 0%, var(--ds-recap-tint), transparent 60%), radial-gradient(700px 500px at 0% 100%, #fff0dc, transparent 60%), linear-gradient(#fffdf8, #fffdf8)');
        expect(v['--ds-recap-you']).toBe('radial-gradient(800px 520px at 0% 0%, #ffeef4, transparent 60%), radial-gradient(900px 600px at 100% 100%, var(--ds-recap-tint), transparent 62%), linear-gradient(#fffdf8, #fffdf8)');
        expect(v['--ds-recap-night']).toBe('radial-gradient(620px 520px at 74% 46%, color-mix(in srgb, var(--ds-recap-heat-3) 60%, transparent), transparent 70%), linear-gradient(160deg, #18203c, #0b1022)');
        expect(v['--ds-recap-shadow-ask']).toBe('0 12px 26px -14px color-mix(in srgb, var(--ds-accent-strong) 45%, transparent)');
    });

    it('declares the group-coloured composites in the same scope as the colour they read', () => {
        // A custom property's var() resolves where it is declared: a composite declared on :root
        // would keep the root group's colour inside a groupScopeStyle() subtree.
        const v = groupTokenVars('nogizaka');
        expect(v['--ds-recap-warm']).toContain('var(--ds-recap-tint)');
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
        // The stage ink as a fill reads the app's primary text colour, not a recap copy of it.
        ['backgroundColor', 'recap-ink', '--ds-text-primary'],
        ['backgroundImage', 'recap-warm', '--ds-recap-warm'],
        ['backgroundImage', 'recap-you', '--ds-recap-you'],
        ['backgroundImage', 'recap-day', '--ds-recap-day'],
        ['backgroundImage', 'recap-night', '--ds-recap-night'],
        ['backgroundImage', 'recap-letter', '--ds-recap-letter'],
        ['backgroundImage', 'recap-scrim-side', '--ds-recap-scrim-side'],
        ['backgroundImage', 'recap-scrim-bottom', '--ds-recap-scrim-bottom'],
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
        ['blur', 'recap-hero', '--ds-recap-blur-hero'],
    ] as Array<[string, string, string]>)('%s has %s -> var(%s)', (section, key, variable) => {
        expect(sectionBody(section)).toContain(`'${key}': 'var(${variable})'`);
    });

    it('has at most the four recap shadows', () => {
        expect([...sectionBody('boxShadow').matchAll(/'(recap-[a-z-]+)':/g)].map((m) => m[1]))
            .toEqual(['recap-card', 'recap-print', 'recap-ask', 'recap-ring']);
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

describe('the sentence scrims (Ref §B.11, R2 Task 12)', () => {
    // The worst photo is pure white; the scrim alone must carry the text (a text shadow is a finish).
    const white = recap.color.onDark;
    const onWhitePhoto = (alpha: number) => contrastRatio(white, mixHex(white, SENTENCE_SCRIM_NAVY, alpha))!;

    it('names the navy the gradients are written in', () => {
        expect(recap.background.scrimSide).toContain('rgba(10, 20, 40, ');
        expect([1, 3, 5].map((i) => parseInt(SENTENCE_SCRIM_NAVY.slice(i, i + 2), 16))).toEqual([10, 20, 40]);
    });

    it('keeps white text at 4.5 : 1 on a pure white photo where any text sits', () => {
        // The column scrim at the text's left edge (and darker to its right).
        expect(onWhitePhoto(SENTENCE_SCRIM.columnEdge)).toBeGreaterThanOrEqual(4.5);
        // The foot up to footFull, where the name, the date or count line and the ★ label sit.
        expect(onWhitePhoto(SENTENCE_SCRIM.footTop)).toBeGreaterThanOrEqual(4.5);
        expect(SENTENCE_SCRIM.footBase).toBeGreaterThanOrEqual(SENTENCE_SCRIM.footTop);
        expect(SENTENCE_SCRIM.columnEnd).toBeGreaterThanOrEqual(SENTENCE_SCRIM.columnEdge);
        // The reference's scrims, for the record: about 2 : 1 at the foot's text, under 3 : 1 at its column.
        expect(onWhitePhoto(0.38)).toBeLessThan(3);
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
        expect(cn('animate-reveal', 'animate-recap-grow')).toBe('animate-recap-grow');
        expect(cn('animate-reveal', 'animate-recap-mark')).toBe('animate-recap-mark');
        expect(cn('bg-recap-mark', 'animate-recap-mark')).toBe('bg-recap-mark animate-recap-mark');
        expect(cn('bg-recap-heat-4', 'bg-recap-ink')).toBe('bg-recap-ink');
        expect(cn('bg-recap-ink', 'text-inverse')).toBe('bg-recap-ink text-inverse');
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
        'bg-recap-night', 'bg-recap-letter', 'bg-recap-scrim-side', 'bg-recap-scrim-bottom', 'bg-recap-scrim-top',
        'bg-recap-hatch', 'bg-recap-mark', 'rounded-recap-bubble', 'rounded-recap-ask', 'rounded-recap-bar',
        'rounded-recap-card', 'shadow-recap-card', 'shadow-recap-print', 'shadow-recap-ask', 'shadow-recap-ring',
        'blur-recap-hero', 'text-shadow-recap', 'mask-recap-fade', 'animate-recap-ring', 'animate-recap-pulse',
        'bg-recap-ink', 'animate-recap-grow', 'animate-recap-mark', 'animate-recap-push',
    ])('documents %s', (utility) => {
        expect(section).toContain(utility);
    });
});
