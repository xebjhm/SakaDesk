import { describe, it, expect, beforeAll } from 'vitest';
import { render, screen } from '@testing-library/react';
import i18n from '../../../../i18n';
import { POSTER_VARIANTS } from '../__fixtures__/galleryVariants';
import { vsplit } from '../slides/kit/vsplit';
import { estimateMeasure } from './fitPoster';
import { POSTER_LAYOUTS, posterFits, posterNickname } from './posterFits';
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
                        layout={layout} photo={photo} text={TEXT} date="2026-05-24" year={2026} serviceId="hinatazaka46"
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
