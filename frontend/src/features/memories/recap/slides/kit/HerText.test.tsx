import { describe, it, expect, beforeAll } from 'vitest';
import { render, screen } from '@testing-library/react';
import i18n from '../../../../../i18n';
import { NICKNAME_MASK } from '../../../shared/nicknameMask';
import { HerText, HerVertical } from './HerText';
import { SlideFrame } from './SlideFrame';
import { vsplit } from './vsplit';

beforeAll(async () => { await i18n.changeLanguage('en'); });

describe('HerText', () => {
    it('is her words: lang="ja" in the reading serif, both placeholder forms marked once each', () => {
        render(<HerText text={'%%%ちゃん🌸 ありがとう、％％％！'} nickname="ひかり✨" />);
        const p = screen.getByTestId('memory-text');
        expect(p).toHaveAttribute('lang', 'ja');
        expect(p).toHaveClass('font-reading');
        expect(p).toHaveTextContent('ひかり✨ちゃん🌸 ありがとう、ひかり✨！');
        const marks = p.querySelectorAll('.underline');
        expect(marks).toHaveLength(2);
        for (const m of marks) expect(m).toHaveTextContent('ひかり✨');
    });

    it('renders an emoji-only text as it is, with no mark', () => {
        render(<HerText text="🌙✨" nickname="ゆき" as="span" className="text-stage-46" />);
        const span = screen.getByTestId('memory-text');
        expect(span.tagName).toBe('SPAN');
        expect(span).toHaveTextContent('🌙✨');
        expect(span).toHaveClass('text-stage-46', 'font-reading');
        expect(span.querySelector('.underline')).toBeNull();
    });

    it('masks the placeholder when the nickname is blank', () => {
        render(<HerText text="%%%へ" nickname=" " />);
        expect(screen.getByTestId('memory-text')).toHaveTextContent(`${NICKNAME_MASK}へ`);
    });
});

describe('HerVertical', () => {
    it('sets one block per line, vertical, lang="ja", at the ladder size', () => {
        render(<HerVertical lines={['きょうも', 'ありがとう']} nickname="ゆき" size={42} />);
        const root = screen.getByTestId('her-vertical');
        expect(root).toHaveAttribute('lang', 'ja');
        expect(root).toHaveClass('font-reading', 'text-stage-42', 'leading-stage-vertical', 'tracking-stage-vertical', '[writing-mode:vertical-rl]');
        const lines = screen.getAllByTestId('her-vertical-line');
        expect(lines.map((l) => l.textContent)).toEqual(['きょうも', 'ありがとう']);
        for (const l of lines) expect(l).toHaveClass('block');
    });

    it('stands a one- or two-digit number upright, and leaves a year alone', () => {
        render(<HerVertical lines={['あと12日で2026年']} nickname="ゆき" size={38} />);
        const upright = screen.getByTestId('her-vertical').querySelectorAll('.\\[text-combine-upright\\:all\\]');
        expect([...upright].map((u) => u.textContent)).toEqual(['12']);
        expect(screen.getByTestId('her-vertical-line')).toHaveTextContent('あと12日で2026年');
    });

    it('marks the nickname with the vertical mark, accent on paper and light on a dark slide', () => {
        const { unmount } = render(<HerVertical lines={['%%%、おやすみ', 'また％％％']} nickname="ゆき" size={46} />);
        let marks = screen.getAllByTestId('her-vertical-nickname');
        expect(marks).toHaveLength(2);
        for (const m of marks) {
            expect(m).toHaveTextContent('ゆき');
            expect(m).toHaveClass('border-l-2', 'border-accent');
        }
        unmount();
        render(<SlideFrame variant="black" slideKey="sentence"><HerVertical lines={['%%%']} nickname="ゆき" size={46} /></SlideFrame>);
        marks = screen.getAllByTestId('her-vertical-nickname');
        expect(marks[0]).toHaveClass('border-recap-on-dark-mid');
    });

    it.each([
        ['100%％％％へ', '100%ゆきへ'],
        ['％％％%へ', 'ゆき%へ'],
        ['1%%%%へ', '1ゆき%へ'],
        ['へ%%%%', 'へゆき%'],
    ])('draws the nickname where the placeholder is and keeps a literal %% in place: %s', (line, shown) => {
        render(<HerVertical lines={[line]} nickname="ゆき" size={46} />);
        expect(screen.getByTestId('her-vertical-line').textContent).toBe(shown);
        expect(screen.getAllByTestId('her-vertical-nickname')).toHaveLength(1);
    });

    it('draws vsplit\'s columns of a text with a literal % beside the placeholder unchanged', () => {
        const { lines, size } = vsplit('きょうは100%％％％のおかげだよ、ほんとうにありがとう', 'ゆき');
        render(<HerVertical lines={lines} nickname="ゆき" size={size} />);
        const drawn = screen.getAllByTestId('her-vertical-line').map((l) => l.textContent).join('');
        expect(drawn).toBe('きょうは100%ゆきのおかげだよ、ほんとうにありがとう');
    });

    it('keeps the column pitch and spacing when className carries a size', () => {
        render(<HerVertical lines={['おやすみ']} nickname="ゆき" size={46} className="text-stage-30 font-semibold" />);
        const root = screen.getByTestId('her-vertical');
        expect(root).toHaveClass('text-stage-30', 'font-semibold', 'leading-stage-vertical', 'tracking-stage-vertical');
        expect(root).not.toHaveClass('text-stage-46');
    });

    it('gives each column its own class and style when asked (an entrance per column)', () => {
        render(<HerVertical lines={['きょうも', 'ありがとう']} nickname="ゆき" size={46} line={(i) => ({ className: 'animate-reveal', style: { animationDelay: `${i * 250}ms` } })} />);
        const cols = screen.getAllByTestId('her-vertical-line');
        expect(cols.map((c) => c.className)).toEqual(['block animate-reveal', 'block animate-reveal']);
        expect(cols.map((c) => c.style.animationDelay)).toEqual(['0ms', '250ms']);
    });

    it('masks a blank nickname', () => {
        render(<HerVertical lines={['%%%']} nickname="" size={46} />);
        expect(screen.getByTestId('her-vertical-nickname')).toHaveTextContent(NICKNAME_MASK);
    });
});
