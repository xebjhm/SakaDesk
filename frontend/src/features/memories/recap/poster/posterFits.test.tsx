import { describe, it, expect, beforeAll } from 'vitest';
import { render, screen } from '@testing-library/react';
import i18n from '../../../../i18n';
import { POSTER_VARIANTS } from '../__fixtures__/galleryVariants';
import { dlen } from '../slides/kit/text';
import { vsplit } from '../slides/kit/vsplit';
import { POSTER, estimateMeasure } from './fitPoster';
import { POSTER_LAYOUTS, posterFits, posterNickname, shownLayout } from './posterFits';
import { PosterView } from './PosterView';

beforeAll(async () => { await i18n.changeLanguage('zh-TW'); });

const TEXT = '%%%がいてくれたから、今日もがんばれたよ';
const photo = POSTER_VARIANTS['face-left']().photo;

describe('posterFits', () => {
    it('cuts the columns for the nickname as drawn, shown or hidden, and both fits carry them', () => {
        const shown = posterFits({ photo, text: TEXT, nickname: 'ゆき', showNickname: true }, estimateMeasure('ゆき'));
        const hidden = posterFits({ photo, text: TEXT, nickname: 'ゆき', showNickname: false }, estimateMeasure(''));
        expect(shown.paper.lines).toEqual(vsplit(TEXT, 'ゆき').lines);
        expect(hidden.paper.lines).toEqual(vsplit(TEXT, '').lines);
        // The mask is wider than the nickname: the hidden one is cut differently.
        expect(hidden.paper.lines).not.toEqual(shown.paper.lines);
        expect(shown.fit.mode).toBe('vertical');
        expect(shown.fit.lines).toEqual(shown.paper.lines);
        expect(hidden.fit.lines).toEqual(hidden.paper.lines);
    });

    it('packs the rows from the same columns when the rows are chosen', () => {
        const wide = POSTER_VARIANTS['face-wide']();
        const { fit, paper } = posterFits(wide, estimateMeasure(posterNickname(wide)));
        expect(fit.mode).toBe('horizontal');
        expect(fit.lines.join('')).toBe(paper.lines.join(''));
    });

    it('gives the view the lines it then draws, in both layouts', () => {
        for (const showNickname of [true, false]) {
            const input = { photo, text: TEXT, nickname: 'ゆき', showNickname };
            const { fit, paper } = posterFits(input, estimateMeasure(posterNickname(input)));
            const drawn = (lines: readonly string[]) => lines.join('').replace('%%%', showNickname ? 'ゆき' : '『＊＊＊』');
            for (const layout of POSTER_LAYOUTS) {
                const { unmount } = render(
                    <PosterView
                        layout={layout} photo={photo} date="2026-05-24" year={2026} serviceId="hinatazaka46"
                        memberName="空野 ひかり" nickname="ゆき" showNickname={showNickname} blur={false} frosted={null}
                        weekly={[]} fit={fit} paper={paper}
                    />,
                );
                expect(screen.getByTestId('poster-text').textContent).toBe(drawn(layout === 'full' ? fit.lines : paper.lines));
                unmount();
            }
        }
    });

    it('does not take blur: a blurred poster is fitted exactly as a sharp one', () => {
        const sharp = POSTER_VARIANTS['face-left']();
        const blurred = POSTER_VARIANTS.blur();
        expect(blurred.blur).toBe(true);
        const m = estimateMeasure('ゆき');
        expect(posterFits(blurred, m)).toEqual(posterFits(sharp, m));
    });

    it('draws the nickname only when shown', () => {
        expect(posterNickname({ nickname: 'ゆき', showNickname: true })).toBe('ゆき');
        expect(posterNickname({ nickname: 'ゆき', showNickname: false })).toBe('');
        expect(POSTER_LAYOUTS).toEqual(['full', 'paper']);
    });
});

describe('shownLayout', () => {
    it('draws the layout asked for, but paper only while its block fits', () => {
        expect(shownLayout('full', { fits: true })).toBe('full');
        expect(shownLayout('full', { fits: false })).toBe('full');
        expect(shownLayout('paper', { fits: true })).toBe('paper');
        expect(shownLayout('paper', { fits: false })).toBe('full');
    });
});

describe('the poster draws the whole sentence (by the estimate)', () => {
    /** The gallery's long shapes (invented): 120 even characters; 120 ending in one run of 52 marks; thirty ー in a row. */
    const EVEN = POSTER_VARIANTS['text-longest']().text;
    const RUN = POSTER_VARIANTS['text-run']().text;
    const PROLONGED = POSTER_VARIANTS['text-prolonged']().text;
    /** The run's letters and commas (68 characters), then `n` marks. */
    const tail = (n: number) => `${RUN.replace(/\u{2728}+$/u, '')}${'\u{2728}'.repeat(n)}`;
    const fitsOf = (text: string, p = photo) => posterFits({ photo: p, text, nickname: 'ゆき', showNickname: true }, estimateMeasure('ゆき'));
    const widths = (lines: readonly string[]) => lines.map((l) => dlen(l, 'ゆき'));
    const rowsFoot = POSTER.FOOT - POSTER.PAD - POSTER.GAP;

    it('120 characters that split evenly: paper holds them at 15 px, and paper is drawn', () => {
        const { fit, paper } = fitsOf(EVEN);
        expect(widths(paper.lines)).toEqual([24, 24, 24, 24, 24]);
        expect(paper).toMatchObject({ size: 15, fits: true });
        expect(paper.text.h).toBeLessThanOrEqual(POSTER.PAPER_PHOTO_H);
        expect(shownLayout('paper', paper)).toBe('paper');
        // Full-bleed: rows. At 19 px each 24 em row is two lines: ten lines, 332.5 px, still inside the poster.
        expect(fit).toMatchObject({ mode: 'horizontal', fits: true });
        expect(estimateMeasure('ゆき')('horizontal', paper.lines, 19).h).toBeCloseTo(10 * 19 * POSTER.ROW_PITCH);
    });

    it('120 characters ending in a run of 52 marks: paper cannot hold them, so full-bleed is drawn, its rows inside the poster', () => {
        expect(tail(52)).toBe(RUN);
        const { fit, paper } = fitsOf(RUN);
        expect(widths(paper.lines)).toEqual([28, 28, 32, 32]);
        // 32 em are 445.1 px at 13 px, the smallest paper size: more than the 388 px column.
        expect(paper).toMatchObject({ size: 13, fits: false });
        expect(paper.text.h).toBeGreaterThan(POSTER.PAPER_PHOTO_H);
        expect(shownLayout('paper', paper)).toBe('full');
        expect(fit).toMatchObject({ mode: 'horizontal', fits: true });
        expect(fit.text.y).toBeGreaterThanOrEqual(POSTER.M);
        expect(fit.text.y + fit.text.h).toBeCloseTo(rowsFoot, 6);
        expect(fit.lines.join('')).toBe(RUN);
    });

    it('the count does not decide: 83 characters of that shape fit the paper column, 88 do not, and 120 even ones do', () => {
        const shorter = fitsOf(tail(15));
        expect(Array.from(tail(15))).toHaveLength(83);
        expect(widths(shorter.paper.lines)).toEqual([14, 14, 14, 14, 27]);
        expect(shorter.paper).toMatchObject({ size: 13, fits: true });
        const longer = fitsOf(tail(20));
        expect(Array.from(tail(20))).toHaveLength(88);
        expect(widths(longer.paper.lines)).toEqual([28, 14, 14, 32]);
        expect(longer.paper).toMatchObject({ size: 13, fits: false });
        expect(shownLayout('paper', longer.paper)).toBe('full');
        expect(longer.fit).toMatchObject({ mode: 'horizontal', fits: true });
        expect(fitsOf(EVEN).paper.fits).toBe(true);
    });

    it('46 characters with thirty prolonged sound marks in a row: one column of 34 em, so full-bleed rows', () => {
        const { fit, paper } = fitsOf(PROLONGED);
        expect(widths(paper.lines)).toEqual([12, 34]);
        expect(paper).toMatchObject({ size: 13, fits: false });
        expect(shownLayout('paper', paper)).toBe('full');
        // Rows at 19 px: the 12 em row is one line and the 34 em row two.
        expect(fit).toMatchObject({ mode: 'horizontal', size: 19, fits: true });
        expect(fit.text.h).toBeCloseTo(3 * 19 * POSTER.ROW_PITCH);
        expect(fit.text.y).toBeGreaterThanOrEqual(POSTER.M);
    });

    it('a sentence that covers her face in full-bleed and that paper cannot hold stays full-bleed, marked', () => {
        const filled = { ...photo, w: 40, h: 30, face: { x: 0, y: 0, w: 1, h: 1 } };
        const { fit, paper } = fitsOf(RUN, filled);
        expect(fit).toMatchObject({ mode: 'horizontal', coversFace: true, fits: true });
        expect(paper.fits).toBe(false);
        expect(shownLayout('paper', paper)).toBe('full');
    });
});
