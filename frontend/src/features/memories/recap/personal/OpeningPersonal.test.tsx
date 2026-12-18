import { describe, it, expect, beforeAll, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import i18n from '../../../../i18n';
import { OpeningPersonalButton } from './OpeningPersonal';
import { OpeningPersonalContext, type OpeningPersonalValue } from './openingPersonalContext';

const TITLE = [[{ text: '和 ' }, { text: '空野 ひかり', name: true as const }, { text: '，' }], [{ text: '走在同一條坡道上的一年' }]];

function draw(value: Partial<OpeningPersonalValue>, slideKey = 'o1_stars') {
    const v: OpeningPersonalValue = { lastKey: 'o1_stars', onPersonal: vi.fn(), title: TITLE, ...value };
    render(<OpeningPersonalContext.Provider value={v}><OpeningPersonalButton slideKey={slideKey} /></OpeningPersonalContext.Provider>);
    return v;
}

beforeAll(async () => { await i18n.changeLanguage('zh-TW'); });

describe('OpeningPersonalButton', () => {
    it('is sized for the stage as the cover\'s quieter button: a stage step no smaller than the title\'s, a pill, no minimum height', () => {
        draw({});
        const button = screen.getByTestId('opening-personal');
        expect(button).toHaveClass('text-stage-16', 'rounded-pill', 'min-h-0', 'pointer-events-auto');
        expect(button).not.toHaveClass('text-body', 'text-small', 'min-h-8', 'min-h-10');
        expect(screen.getByTestId('opening-personal-title')).toHaveClass('text-stage-16');
        expect(button).toHaveTextContent(i18n.t('recap.personal.open'));
    });

    it('draws the title with her name in Japanese', () => {
        draw({});
        expect(screen.getByText('空野 ひかり')).toHaveAttribute('lang', 'ja');
    });

    it('opens the poster without the press reaching the player', () => {
        const outer = vi.fn();
        const onPersonal = vi.fn();
        const v: OpeningPersonalValue = { lastKey: 'o1_stars', onPersonal, title: null };
        render(
            <div onClick={outer}>
                <OpeningPersonalContext.Provider value={v}><OpeningPersonalButton slideKey="o1_stars" /></OpeningPersonalContext.Provider>
            </div>,
        );
        fireEvent.click(screen.getByTestId('opening-personal'));
        expect(onPersonal).toHaveBeenCalledTimes(1);
        expect(outer).not.toHaveBeenCalled();
        expect(screen.queryByTestId('opening-personal-title')).toBeNull();
    });

    it('draws nothing on another slide or when the poster is not offered', () => {
        draw({}, 'o2_titles');
        expect(screen.queryByTestId('opening-personal')).toBeNull();
        draw({ onPersonal: null });
        expect(screen.queryByTestId('opening-personal')).toBeNull();
    });
});
