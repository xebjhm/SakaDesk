import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { PosterText } from './posterText';
import { posterTextHtml } from './posterTextStyle';
import type { PosterMode } from './fitPoster';

/** Lines with everything that changes a block's size: the nickname, 1–2 digit numbers, markup characters. */
const CASES: Array<[string, PosterMode, string[], string, boolean]> = [
    ['columns, nickname shown, on a photo', 'vertical', ['あした24日、', '%%%に会えるね'], 'ゆき', true],
    ['columns, nickname hidden, on paper', 'vertical', ['%%%がいて', '7時と12時と123'], '', false],
    ['rows, nickname shown', 'horizontal', ['あした24日、%%%に', '<会える>&ね'], 'ゆき', true],
    ['rows, nickname hidden, on paper', 'horizontal', ['%%%へ', '9'], '', false],
];

describe('PosterText and the measurer draw the same markup', () => {
    it.each(CASES)('%s', (_name, mode, lines, nickname, dark) => {
        render(<PosterText mode={mode} lines={lines} nickname={nickname} size={22} dark={dark} />);
        expect(screen.getByTestId('poster-text').innerHTML).toBe(posterTextHtml(mode, lines, nickname, dark));
    });

    it('marks the nickname and sets numbers upright with the classes the measurer writes', () => {
        const html = posterTextHtml('vertical', ['%%%と24日'], 'ゆき', false);
        render(<PosterText mode="vertical" lines={['%%%と24日']} nickname="ゆき" size={22} dark={false} />);
        const nick = screen.getByTestId('poster-nickname');
        const digits = screen.getByText('24');
        expect(html).toContain(`class="${nick.className}"`);
        expect(html).toContain(`class="${digits.className}"`);
        expect(nick.className).toContain('py-1');
        expect(digits.className).toContain('text-combine-upright');
    });
});
