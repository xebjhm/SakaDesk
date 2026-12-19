import { describe, it, expect } from 'vitest';
import i18n from '../../../../i18n';
import { SCALES, estimateText, fitInput, fitPersonal, type FitInput, type TextMeasure } from './fitPersonal';
import { personalCopy } from './personalCopy';
import { PERSONAL_VARIANTS, PERSONAL_VARIANT_SERVICE, type PersonalVariant } from './personalVariants';

/** One unit per character: the tests reason in characters × size. */
const chars: TextMeasure = (text, size) => [...text].length * size;

function input(lines: string[], extra: Partial<FitInput> = {}): FitInput {
    return { title: ['ab', 'cd'], lines, notes: lines.map(() => null), dates: lines.map(() => '3.1'), foot: null, ...extra };
}

describe('fitPersonal', () => {
    it('keeps the full size when every line fits on one row', () => {
        expect(fitPersonal(input(['aaaa', 'aaaa', 'aaaa', 'aaaa']), chars)).toEqual({
            step: 0, scale: 1, wrapped: [false, false, false, false], fits: true,
        });
    });

    it('steps the whole poster down before any line wraps', () => {
        // 15 chars × 33 = 495 > 514 × 0.92 at the top entry; × 0.94 it is 465.
        expect(fitPersonal(input(['a', 'a', 'a', 'a'.repeat(15)]), chars))
            .toEqual({ step: 1, scale: 0.94, wrapped: [false, false, false, false], fits: true });
    });

    it('then lets a line wrap to two rows', () => {
        // 30 chars fit no single row even at 0.58 (574.2 > 472.88); on two rows they fit at 0.82.
        const fit = fitPersonal(input(['a', 'a', 'a', 'a'.repeat(30)], { notes: [null, null, null, 'note'] }), chars);
        expect(fit).toEqual({ step: SCALES.length + 3, scale: 0.82, wrapped: [false, false, false, true], fits: true });
    });

    it('says when nothing fits and draws the last step', () => {
        expect(fitPersonal(input(['a', 'a', 'a', 'a'.repeat(60)]), chars))
            .toMatchObject({ step: 2 * SCALES.length - 1, scale: 0.58, fits: false });
    });

    it('steps down for a title row that is too wide', () => {
        // 494 × 0.92 = 454.5; 12 × 40 = 480 is too wide; × 0.94 = 451 fits.
        expect(fitPersonal(input(['a', 'a', 'a', 'a'], { title: ['a'.repeat(12)] }), chars).step).toBe(1);
    });

    it('steps down when a wrapped line is too tall for nine entries', () => {
        // Entry 4 of 9 has 642 × 0.92 = 590.6 px of room. 31 chars fit no single row even at 0.58
        // (593.3). Wrapped at full size the block is 82.5 tall, more than the 78.75 free before the
        // next entry (82.75 apart, less half a row and the 4 px gap); at 0.94 it is 77.55.
        const nine = Array.from({ length: 9 }, () => 'a');
        nine[4] = 'a'.repeat(31);
        const fit = fitPersonal(input(nine), chars);
        expect(fit).toMatchObject({ step: SCALES.length + 1, scale: 0.94, fits: true });
        expect(fit.wrapped[4]).toBe(true);
    });

    it('steps down for a date wider than its box with the same 8 % room', () => {
        // The box is 132 wide; 4 × 33 = 132 filled it, but 132 × 0.92 = 121.4. × 0.94 = 124.1 is still too wide; × 0.88 = 116.2 fits.
        expect(fitPersonal(input(['a', 'a', 'a', 'a'], { dates: ['3.1', '3.1', '3.1', 'aaaa'] }), chars).step).toBe(2);
    });

    it('steps down for a footnote wider than the foot', () => {
        // 920 × 0.92 = 846.4; 37 × 23 = 851 is too wide; × 0.94 = 800 fits.
        expect(fitPersonal(input(['a', 'a', 'a', 'a'], { foot: 'a'.repeat(37) }), chars).step).toBe(1);
    });

    it('is deterministic', () => {
        expect(fitPersonal(input(['a'.repeat(30), 'b', 'c', 'd']), chars)).toEqual(fitPersonal(input(['a'.repeat(30), 'b', 'c', 'd']), chars));
    });

    it('estimates with display width × size', () => {
        expect(estimateText('ひかり', 10)).toBe(30);
    });
});

describe('fitPersonal in five locales, with the longest lines and 10-character names', () => {
    const WORST: PersonalVariant[] = ['long-names', 'long-merged', 'widest', 'nine', 'single-long', 'together'];
    it('ja: the widest line the rules can make fits at the top of the slope, with a step to spare', async () => {
        await i18n.changeLanguage('ja');
        const copy = personalCopy(PERSONAL_VARIANTS.widest(), i18n.t, 'hinatazaka46');
        const fit = fitPersonal(fitInput(copy), estimateText);
        expect(fit.fits).toBe(true);
        expect(fit.scale).toBeGreaterThan(SCALES[SCALES.length - 1]);
    });
    it.each(['zh-TW', 'en', 'ja', 'zh-CN', 'yue'])('%s: every line is whole and nothing overflows', async (lang) => {
        await i18n.changeLanguage(lang);
        for (const name of WORST) {
            const copy = personalCopy(PERSONAL_VARIANTS[name](), i18n.t, PERSONAL_VARIANT_SERVICE[name] ?? 'hinatazaka46');
            const fit = fitPersonal(fitInput(copy), estimateText);
            expect(fit.fits, `${lang} ${name} step ${fit.step}`).toBe(true);
        }
    });
});
