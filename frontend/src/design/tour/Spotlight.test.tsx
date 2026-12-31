import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Z_INDEX } from '../../constants/zIndex';
import { Spotlight, type SpotlightProps } from './Spotlight';

const reducedMotion = vi.hoisted(() => ({ value: false }));
vi.mock('framer-motion', async (load) => ({
    ...(await load<typeof import('framer-motion')>()),
    useReducedMotion: () => reducedMotion.value,
}));

const handlers = { onNext: vi.fn(), onBack: vi.fn(), onSkip: vi.fn() };
const base: SpotlightProps = {
    target: null,
    title: 'Search 検索',
    body: 'Find a message.',
    stepLabel: '3 / 8',
    nextLabel: 'Next',
    backLabel: 'Back',
    skipLabel: 'Skip',
    ...handlers,
};

function targetAt(left: number, top: number, width: number, height: number) {
    const el = document.createElement('div');
    vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({ left, top, width, height } as DOMRect);
    document.body.append(el);
    return el;
}

const layer = () => screen.getByTestId('tour-spotlight');
const panels = () => screen.getAllByTestId('tour-scrim');
const box = (el: HTMLElement) => [el.style.left, el.style.top, el.style.width, el.style.height].map(parseFloat);
const button = (name: string) => screen.getByRole('button', { name });
/** Elements with a class that turns a transition on. */
const withTransition = () => [layer(), ...layer().querySelectorAll('*')]
    .filter((el) => [...el.classList].some((c) => /^transition(-(?!none$)|$)/.test(c)));

beforeEach(() => {
    vi.stubGlobal('innerWidth', 1000);
    vi.stubGlobal('innerHeight', 700);
});
afterEach(() => {
    vi.useRealTimers();
    cleanup(); // before the body is emptied: the portal's nodes are React's to remove
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    reducedMotion.value = false;
    document.body.replaceChildren();
});

describe('Spotlight layer', () => {
    it('is portaled to the body on the tour layer, in brand scope, without making #root inert', () => {
        const root = document.createElement('div');
        root.id = 'root';
        document.body.append(root);
        render(<Spotlight {...base} />, { container: root });
        expect(layer().parentElement).toBe(document.body);
        expect(layer().style.zIndex).toBe(String(Z_INDEX.TOUR));
        expect(screen.getByRole('dialog').closest('[data-scope="brand"]')).not.toBeNull();
        expect(root).not.toHaveAttribute('inert');
    });

    it('covers the window with one panel and no ring without a target', () => {
        render(<Spotlight {...base} />);
        expect(panels().map(box)).toEqual([[0, 0, 1000, 700]]);
        expect(screen.queryByTestId('tour-ring')).toBeNull();
    });

    it('surrounds the target, padded by 6 px, with four panels and a ring', () => {
        render(<Spotlight {...base} target={targetAt(100, 200, 50, 40)} />);
        expect(panels().map(box)).toEqual([
            [0, 0, 1000, 194],
            [0, 246, 1000, 454],
            [0, 194, 94, 52],
            [156, 194, 844, 52],
        ]);
        expect(box(screen.getByTestId('tour-ring'))).toEqual([94, 194, 62, 52]);
        panels().forEach((p) => expect(p).toHaveClass('bg-scrim'));
    });

    it('clamps the lit area to the window', () => {
        render(<Spotlight {...base} target={targetAt(-20, 2, 60, 800)} />);
        expect(box(screen.getByTestId('tour-ring'))).toEqual([0, 0, 46, 700]);
    });

    it.each([
        ['removed', { left: 0, top: 0, width: 0, height: 0 }],
        ['scrolled out below', { left: 100, top: 703, width: 50, height: 40 }],
        ['scrolled out above', { left: 100, top: -300, width: 50, height: 40 }],
    ])('lights nothing and leaves the card in place when the target is %s', (_name, gone) => {
        const target = targetAt(100, 200, 50, 40);
        render(<Spotlight {...base} target={target} />);
        const card = screen.getByRole('dialog');
        const place = [card.style.left, card.style.top];
        vi.mocked(target.getBoundingClientRect).mockReturnValue(gone as DOMRect);
        act(() => { window.dispatchEvent(new Event('resize')); });
        expect(panels().map(box)).toEqual([[0, 0, 1000, 700]]);
        expect(screen.queryByTestId('tour-ring')).toBeNull();
        expect([card.style.left, card.style.top]).toEqual(place);
    });

    it('centres the card again on a step without a target', () => {
        const { rerender } = render(<Spotlight {...base} target={targetAt(100, 200, 50, 40)} />);
        rerender(<Spotlight {...base} target={null} />);
        const card = screen.getByRole('dialog');
        expect([card.style.left, card.style.top]).toEqual(['500px', '350px']);
    });

    it('follows the window size', () => {
        render(<Spotlight {...base} />);
        vi.stubGlobal('innerWidth', 800);
        act(() => { window.dispatchEvent(new Event('resize')); });
        expect(panels().map(box)).toEqual([[0, 0, 800, 700]]);
    });

    it('gives the ring an outline in forced colours', () => {
        render(<Spotlight {...base} target={targetAt(100, 200, 50, 40)} />);
        expect(screen.getByTestId('tour-ring')).toHaveClass('forced-colors:outline', 'forced-colors:outline-2');
    });

    it('keeps the focus on the card when the dimmed window is pressed', async () => {
        render(<Spotlight {...base} />);
        await userEvent.click(panels()[0]);
        expect(button('Next')).toHaveFocus();
        expect(handlers.onNext).not.toHaveBeenCalled();
        expect(handlers.onSkip).not.toHaveBeenCalled();
    });
});

describe('Spotlight card', () => {
    it('is a modal dialog named by its title and described by its body', () => {
        render(<Spotlight {...base} />);
        const card = screen.getByRole('dialog', { name: base.title });
        expect(card).toHaveAttribute('aria-modal', 'true');
        expect(card).toHaveAccessibleDescription(base.body);
        expect(card).toHaveTextContent('3 / 8');
    });

    it('is placed beside the lit area by its measured size', () => {
        const width = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(320);
        const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(160);
        render(<Spotlight {...base} target={targetAt(100, 200, 50, 40)} />);
        const card = screen.getByRole('dialog');
        expect([card.style.left, card.style.top]).toEqual(['168px', '140px']);
        width.mockRestore();
        height.mockRestore();
    });

    it('runs the handlers from its buttons', async () => {
        render(<Spotlight {...base} />);
        await userEvent.click(button('Next'));
        await userEvent.click(button('Back'));
        await userEvent.click(button('Skip'));
        expect(handlers.onNext).toHaveBeenCalledTimes(1);
        expect(handlers.onBack).toHaveBeenCalledTimes(1);
        expect(handlers.onSkip).toHaveBeenCalledTimes(1);
    });

    it('shows a wait on Next once it is long enough to notice, and stops at once', () => {
        vi.useFakeTimers();
        const { rerender } = render(<Spotlight {...base} busy />);
        expect(button('Next')).not.toHaveAttribute('aria-busy');
        act(() => { vi.advanceTimersByTime(1000); });
        expect(button('Next')).toHaveAttribute('aria-busy', 'true');
        expect(button('Next')).toHaveFocus();
        fireEvent.click(button('Skip'));
        expect(handlers.onSkip).toHaveBeenCalledTimes(1);
        rerender(<Spotlight {...base} />);
        expect(button('Next')).not.toHaveAttribute('aria-busy');
    });

    it('has no Back without a backLabel, and ArrowLeft does nothing', () => {
        render(<Spotlight {...base} backLabel={null} />);
        expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Skip', 'Next']);
        fireEvent.keyDown(button('Next'), { key: 'ArrowLeft' });
        expect(handlers.onBack).not.toHaveBeenCalled();
    });

    it('focuses Next on mount and again on every step change', () => {
        const other = document.createElement('input');
        document.body.append(other);
        const { rerender } = render(<Spotlight {...base} />);
        expect(button('Next')).toHaveFocus();
        other.focus();
        rerender(<Spotlight {...base} title="Memories" stepLabel="4 / 8" />);
        expect(button('Next')).toHaveFocus();
    });

    it('leaves the focus alone on a re-render of the same step', () => {
        const { rerender } = render(<Spotlight {...base} />);
        button('Skip').focus();
        rerender(<Spotlight {...base} onNext={() => {}} />);
        expect(button('Skip')).toHaveFocus();
    });

    it('cycles Tab and Shift+Tab inside the card, also from outside it', async () => {
        const outside = document.createElement('input');
        document.body.append(outside);
        render(<Spotlight {...base} />);
        await userEvent.tab();
        expect(button('Skip')).toHaveFocus();
        await userEvent.tab();
        expect(button('Back')).toHaveFocus();
        await userEvent.tab({ shift: true });
        await userEvent.tab({ shift: true });
        expect(button('Next')).toHaveFocus();
        outside.focus();
        await userEvent.tab();
        expect(button('Skip')).toHaveFocus();
    });
});

describe('Spotlight keys', () => {
    it.each([
        ['Enter', 'onNext'],
        ['ArrowRight', 'onNext'],
        ['ArrowLeft', 'onBack'],
        ['Escape', 'onSkip'],
    ] as const)('%s calls %s once', async (key, handler) => {
        render(<Spotlight {...base} />);
        await userEvent.keyboard(`{${key}}`);
        (['onNext', 'onBack', 'onSkip'] as const).forEach((h) => expect(handlers[h]).toHaveBeenCalledTimes(h === handler ? 1 : 0));
    });

    it.each([
        ['Enter', 'Skip', 'onSkip'],
        ['Space', 'Skip', 'onSkip'],
        ['Enter', 'Back', 'onBack'],
        ['Space', 'Back', 'onBack'],
        ['Enter', 'Next', 'onNext'],
        ['Space', 'Next', 'onNext'],
        ['ArrowRight', 'Skip', 'onNext'],
        ['ArrowLeft', 'Skip', 'onBack'],
        ['Escape', 'Back', 'onSkip'],
    ] as const)('%s with the focus on %s calls %s only, once, out of the app\'s reach', async (code, focused, handler) => {
        const onKey = vi.fn();
        document.addEventListener('keydown', onKey);
        render(<Spotlight {...base} />);
        button(focused).focus();
        await userEvent.keyboard(`[${code}]`);
        (['onNext', 'onBack', 'onSkip'] as const).forEach((h) => expect(handlers[h]).toHaveBeenCalledTimes(h === handler ? 1 : 0));
        expect(onKey).not.toHaveBeenCalled();
        document.removeEventListener('keydown', onKey);
    });

    it.each([
        ['Enter', 'Next'], ['Enter', 'Skip'], ['Enter', 'Back'],
        [' ', 'Next'], [' ', 'Skip'], [' ', 'Back'],
        ['ArrowRight', 'Next'], ['ArrowLeft', 'Next'],
    ])('swallows a held "%s" on %s without acting', (key, focused) => {
        const onKey = vi.fn();
        document.addEventListener('keydown', onKey);
        render(<Spotlight {...base} />);
        button(focused).focus();
        expect(fireEvent.keyDown(button(focused), { key, repeat: true })).toBe(false); // default prevented
        (['onNext', 'onBack', 'onSkip'] as const).forEach((h) => expect(handlers[h]).not.toHaveBeenCalled());
        expect(onKey).not.toHaveBeenCalled();
        document.removeEventListener('keydown', onKey);
    });

    it.each([
        ['Enter', { ctrlKey: true }],
        ['ArrowLeft', { altKey: true }],
        ['Escape', { metaKey: true }],
        ['Tab', { ctrlKey: true }],
    ])('claims %s with %o without acting', (key, modifier) => {
        const onKey = vi.fn();
        document.addEventListener('keydown', onKey);
        render(<Spotlight {...base} />);
        expect(fireEvent.keyDown(button('Next'), { key, ...modifier })).toBe(false); // default prevented
        (['onNext', 'onBack', 'onSkip'] as const).forEach((h) => expect(handlers[h]).not.toHaveBeenCalled());
        expect(button('Next')).toHaveFocus();
        expect(onKey).not.toHaveBeenCalled();
        document.removeEventListener('keydown', onKey);
    });

    it('skips on a held Escape too', () => {
        render(<Spotlight {...base} />);
        expect(fireEvent.keyDown(button('Next'), { key: 'Escape', repeat: true })).toBe(false);
        expect(handlers.onSkip).toHaveBeenCalledTimes(1);
    });

    it('keeps its keys from a window capture listener added after it', () => {
        render(<Spotlight {...base} />);
        const later = vi.fn();
        window.addEventListener('keydown', later, true);
        fireEvent.keyDown(document.body, { key: 'Enter' });
        window.removeEventListener('keydown', later, true);
        expect(handlers.onNext).toHaveBeenCalledTimes(1);
        expect(later).not.toHaveBeenCalled();
    });

    it('uses the latest handlers', () => {
        const { rerender } = render(<Spotlight {...base} />);
        const onNext = vi.fn();
        rerender(<Spotlight {...base} onNext={onNext} />);
        fireEvent.keyDown(document.body, { key: 'Enter' });
        expect(onNext).toHaveBeenCalledTimes(1);
        expect(handlers.onNext).not.toHaveBeenCalled();
    });

    it('keeps every key but Tab from the app, until it unmounts', () => {
        const onKey = vi.fn();
        document.addEventListener('keydown', onKey);
        const { unmount } = render(<Spotlight {...base} />);
        expect(fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true })).toBe(false); // default prevented
        expect(onKey).not.toHaveBeenCalled();
        fireEvent.keyDown(document.body, { key: 'Tab' });
        expect(onKey).toHaveBeenCalledTimes(1);
        unmount();
        expect(fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true })).toBe(true);
        fireEvent.keyDown(document.body, { key: 'Enter' });
        expect(onKey).toHaveBeenCalledTimes(3);
        expect(handlers.onNext).not.toHaveBeenCalled();
        document.removeEventListener('keydown', onKey);
    });

    it('swallows Ctrl + wheel only, until it unmounts', () => {
        const onWheel = vi.fn();
        document.addEventListener('wheel', onWheel);
        const { unmount } = render(<Spotlight {...base} />);
        expect(fireEvent.wheel(document.body, { ctrlKey: true })).toBe(false);
        expect(onWheel).not.toHaveBeenCalled();
        expect(fireEvent.wheel(document.body)).toBe(true);
        expect(onWheel).toHaveBeenCalledTimes(1);
        unmount();
        expect(fireEvent.wheel(document.body, { ctrlKey: true })).toBe(true);
        document.removeEventListener('wheel', onWheel);
    });
});

describe('Spotlight motion', () => {
    it('glides the panels, the ring and the card', () => {
        render(<Spotlight {...base} target={targetAt(100, 200, 50, 40)} />);
        expect(withTransition()).toEqual(expect.arrayContaining([...panels(), screen.getByTestId('tour-ring'), screen.getByRole('dialog')]));
    });

    it('has no transition anywhere with reduced motion', () => {
        reducedMotion.value = true;
        render(<Spotlight {...base} target={targetAt(100, 200, 50, 40)} />);
        expect(withTransition()).toEqual([]);
    });
});
