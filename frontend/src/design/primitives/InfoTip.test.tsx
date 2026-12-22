import { afterEach, describe, it, expect, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FeatureActiveContext } from '../featureActive';
import { InfoTip } from './InfoTip';

const LABEL = 'How this is counted';
const NOTE = 'Only the days that count are counted.';

const setup = () => {
    render(
        <div>
            <InfoTip label={LABEL} data-testid="tip">{NOTE}</InfoTip>
            <button type="button">elsewhere</button>
        </div>,
    );
    return { button: screen.getByRole('button', { name: LABEL }), note: screen.getByRole('tooltip') };
};

const isOpen = (note: HTMLElement) => note.closest('[data-info-tip]')?.getAttribute('data-state') === 'open';

describe('InfoTip', () => {
    it('names the button with the label and describes it with the note, kept in the DOM while hidden', () => {
        const { button, note } = setup();
        expect(button).toHaveAttribute('type', 'button');
        expect(button).toHaveAttribute('data-testid', 'tip');
        expect(note).toHaveTextContent(NOTE);
        expect(note.id).not.toBe('');
        expect(button).toHaveAttribute('aria-describedby', note.id);
        expect(button).toHaveAccessibleDescription(NOTE);
        expect(isOpen(note)).toBe(false);
        // the icon is decoration: the name comes from the label alone
        expect(button.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
        // no live region: the description is read with the button, never announced
        expect(document.querySelector('[aria-live]')).toBeNull();
    });

    it('shows on pointer hover and hides on pointer leave', () => {
        const { button, note } = setup();
        fireEvent.mouseEnter(button);
        expect(isOpen(note)).toBe(true);
        fireEvent.mouseLeave(button, { relatedTarget: document.body });
        expect(isOpen(note)).toBe(false);
    });

    it('stays open while the pointer moves from the button onto the note, and hides when it leaves the note', () => {
        const { button, note } = setup();
        fireEvent.mouseEnter(button);
        fireEvent.mouseLeave(button, { relatedTarget: note });
        expect(isOpen(note)).toBe(true);
        fireEvent.mouseLeave(note.closest('[data-info-tip]')!, { relatedTarget: document.body });
        expect(isOpen(note)).toBe(false);
    });

    it('shows on keyboard focus and hides on blur', async () => {
        const { button, note } = setup();
        await userEvent.tab();
        expect(button).toHaveFocus();
        expect(isOpen(note)).toBe(true);
        await userEvent.tab();
        expect(isOpen(note)).toBe(false);
    });

    it('a press pins it open (no hover needed), and a second press hides it', () => {
        const { button, note } = setup();
        fireEvent.click(button);
        expect(isOpen(note)).toBe(true);
        // pinned: the pointer leaving does not hide it
        fireEvent.mouseLeave(button, { relatedTarget: document.body });
        expect(isOpen(note)).toBe(true);
        fireEvent.click(button);
        expect(isOpen(note)).toBe(false);
    });

    it('Enter and Space press it too', async () => {
        const { button, note } = setup();
        act(() => { button.focus(); });
        // focus already shows it; Enter pins it, Enter again hides it
        await userEvent.keyboard('{Enter}');
        expect(isOpen(note)).toBe(true);
        await userEvent.keyboard('{Enter}');
        expect(isOpen(note)).toBe(false);
        await userEvent.keyboard(' ');
        expect(isOpen(note)).toBe(true);
    });

    it('Escape hides it, keeps focus on the button and claims the key only while it is open', () => {
        const { button, note } = setup();
        act(() => { button.focus(); });
        fireEvent.click(button);
        expect(isOpen(note)).toBe(true);
        const open = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        act(() => { button.dispatchEvent(open); });
        expect(open.defaultPrevented).toBe(true);
        expect(isOpen(note)).toBe(false);
        expect(button).toHaveFocus();
        // closed: Escape keeps its usual job (a dialog around it still closes)
        const closed = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        act(() => { button.dispatchEvent(closed); });
        expect(closed.defaultPrevented).toBe(false);
    });

    it('Escape hides a hovered note while focus is elsewhere, and is swallowed only while it is open', () => {
        const { button, note } = setup();
        fireEvent.mouseEnter(button);
        expect(button).not.toHaveFocus();
        expect(isOpen(note)).toBe(true);
        const open = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        act(() => { document.body.dispatchEvent(open); });
        expect(open.defaultPrevented).toBe(true);
        expect(isOpen(note)).toBe(false);
        const closed = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        act(() => { document.body.dispatchEvent(closed); });
        expect(closed.defaultPrevented).toBe(false);
    });

    it('a pinned note stays open when its text is pressed (focus leaves the button), and still hides on a press outside', async () => {
        const user = userEvent.setup();
        const { button, note } = setup();
        await user.click(button);
        expect(button).toHaveFocus();
        expect(isOpen(note)).toBe(true);
        await user.pointer({ keys: '[MouseLeft]', target: note });
        expect(button).not.toHaveFocus();
        expect(isOpen(note)).toBe(true);
        await user.click(screen.getByRole('button', { name: 'elsewhere' }));
        expect(isOpen(note)).toBe(false);
    });

    it('a pinned note whose text was pressed still hides when Tab moves focus away', async () => {
        const user = userEvent.setup();
        // jsdom tabs on from the body (the first tabbable), not from the pressed point: put one first
        render(
            <div>
                <button type="button">before</button>
                <InfoTip label={LABEL}>{NOTE}</InfoTip>
            </div>,
        );
        const button = screen.getByRole('button', { name: LABEL });
        const note = screen.getByRole('tooltip');
        await user.click(button);
        await user.pointer({ keys: '[MouseLeft]', target: note });
        expect(isOpen(note)).toBe(true);
        await user.tab();
        expect(screen.getByRole('button', { name: 'before' })).toHaveFocus();
        expect(isOpen(note)).toBe(false);
    });

    it('after a press on the note, one Tab hides it even when that Tab moves focus out of the page', async () => {
        const user = userEvent.setup();
        const { button, note } = setup();
        await user.click(button);
        await user.pointer({ keys: '[MouseLeft]', target: note });
        expect(document.activeElement).toBe(document.body);
        expect(isOpen(note)).toBe(true);
        // The portal is the body's last node: a real Tab from here can leave the page with no focusin.
        const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
        act(() => { document.body.dispatchEvent(tab); });
        expect(isOpen(note)).toBe(false);
        // Tab keeps its job: focus moves on as usual
        expect(tab.defaultPrevented).toBe(false);
    });

    it('Tab while the button has focus leaves the note to the usual path (focus moves on, the blur hides it)', async () => {
        const { button, note } = setup();
        act(() => { button.focus(); });
        fireEvent.click(button);
        // the keydown alone does not hide it: the button still has focus
        fireEvent.keyDown(button, { key: 'Tab' });
        expect(isOpen(note)).toBe(true);
        await userEvent.tab();
        expect(screen.getByRole('button', { name: 'elsewhere' })).toHaveFocus();
        expect(isOpen(note)).toBe(false);
    });

    it('a press outside hides it', () => {
        const { button, note } = setup();
        fireEvent.click(button);
        expect(isOpen(note)).toBe(true);
        fireEvent.pointerDown(document.body);
        expect(isOpen(note)).toBe(false);
    });

    it('a press on the note itself keeps it', () => {
        const { button, note } = setup();
        fireEvent.click(button);
        fireEvent.pointerDown(note);
        expect(isOpen(note)).toBe(true);
    });

    describe('when its button scrolls out of view', () => {
        let observed: { callback: IntersectionObserverCallback; targets: Element[]; disconnected: boolean }[] = [];
        class FakeObserver {
            readonly entry: (typeof observed)[number];
            constructor(callback: IntersectionObserverCallback) {
                this.entry = { callback, targets: [], disconnected: false };
                observed.push(this.entry);
            }
            observe(target: Element) { this.entry.targets.push(target); }
            unobserve() {}
            disconnect() { this.entry.disconnected = true; }
            takeRecords() { return []; }
        }
        const live = () => observed.filter((o) => !o.disconnected);
        /** The live observer reports the button in or out of the visible area. */
        const report = (isIntersecting: boolean) => {
            const [o] = live();
            act(() => {
                o.callback([{ isIntersecting, target: o.targets[0] } as IntersectionObserverEntry], {} as IntersectionObserver);
            });
        };

        afterEach(() => {
            observed = [];
            vi.unstubAllGlobals();
        });

        it('a pinned note closes (its pin ends) when the button leaves the visible area, and opens again when it is back', () => {
            vi.stubGlobal('IntersectionObserver', FakeObserver);
            const { button, note } = setup();
            // nothing is watched while the note is closed
            expect(live()).toHaveLength(0);
            fireEvent.click(button);
            expect(isOpen(note)).toBe(true);
            expect(live()).toHaveLength(1);
            expect(live()[0].targets).toEqual([button]);
            // still in view: it follows the button as before
            report(true);
            expect(isOpen(note)).toBe(true);
            report(false);
            expect(isOpen(note)).toBe(false);
            // the watch stops with it
            expect(live()).toHaveLength(0);
            // the pin ended too: a hover shows it again and a pointer leave hides it
            fireEvent.mouseEnter(button);
            expect(isOpen(note)).toBe(true);
            fireEvent.mouseLeave(button, { relatedTarget: document.body });
            expect(isOpen(note)).toBe(false);
            // back in view: one press opens (pins) it again
            fireEvent.click(button);
            expect(isOpen(note)).toBe(true);
            report(true);
            expect(isOpen(note)).toBe(true);
        });

        it('stops watching on unmount', () => {
            vi.stubGlobal('IntersectionObserver', FakeObserver);
            const { unmount } = render(<InfoTip label={LABEL}>{NOTE}</InfoTip>);
            fireEvent.click(screen.getByRole('button', { name: LABEL }));
            expect(live()).toHaveLength(1);
            unmount();
            expect(live()).toHaveLength(0);
        });
    });

    it('escapes clipping ancestors: the note is portaled to the body and placed on the popover layer', () => {
        const { note } = setup();
        const layer = note.closest('[data-info-tip]') as HTMLElement;
        expect(layer.parentElement).toBe(document.body);
        expect(layer.style.position).toBe('fixed');
        expect(layer.style.zIndex).toBe('1000');
    });

    it('hides while its feature is hidden behind another one', () => {
        const { rerender } = render(
            <FeatureActiveContext.Provider value={true}><InfoTip label={LABEL}>{NOTE}</InfoTip></FeatureActiveContext.Provider>,
        );
        const button = screen.getByRole('button', { name: LABEL });
        fireEvent.click(button);
        expect(isOpen(screen.getByRole('tooltip'))).toBe(true);
        rerender(<FeatureActiveContext.Provider value={false}><InfoTip label={LABEL}>{NOTE}</InfoTip></FeatureActiveContext.Provider>);
        expect(isOpen(screen.getByRole('tooltip'))).toBe(false);
    });

    it('fades in and out on the same duration token, and a closed note is out of hit testing and the accessibility tree', () => {
        const { button, note } = setup();
        const layer = note.closest('[data-info-tip]') as HTMLElement;
        // Opacity and visibility share one transition: visibility turns visible at the start of the
        // fade in and hidden only at the end of the fade out, so the note fades both ways.
        expect(layer).toHaveClass('transition-[opacity,visibility]', 'duration-fast', 'ease-standard');
        expect(layer).not.toHaveClass('transition-opacity');
        // closed: no hit testing at once, and hidden (out of the accessibility tree) after the fade
        expect(layer).toHaveClass('pointer-events-none', 'invisible', 'opacity-0');
        fireEvent.click(button);
        expect(layer).toHaveClass('visible', 'opacity-100');
        expect(layer).not.toHaveClass('pointer-events-none', 'invisible', 'opacity-0');
        fireEvent.click(button);
        expect(layer).toHaveClass('pointer-events-none', 'invisible', 'opacity-0');
    });

    it('with reduced motion there is no fade either way: the whole transition is dropped', () => {
        const { note } = setup();
        const layer = note.closest('[data-info-tip]') as HTMLElement;
        expect(layer).toHaveClass('motion-reduce:transition-none');
    });

    it('stays neutral: the dark app tooltip and quiet ink, never the accent or the group colour', () => {
        const { button, note } = setup();
        const layer = note.closest('[data-info-tip]') as HTMLElement;
        expect(note).toHaveClass('bg-toast', 'text-viewer', 'text-caption', 'rounded-md', 'shadow-card', 'max-w-xs');
        // a wrapping note, broken only at spaces and phrase edges in CJK
        expect(note).not.toHaveClass('whitespace-nowrap');
        expect(note).toHaveClass('text-pretty', 'break-words');
        // Japanese breaks between phrases (word-break: auto-phrase), never mid-word
        expect(note).toHaveClass('phrase-break');
        // forced colours make every bg-toast surface opaque (index.css, forcedColors.test.ts)
        expect(button).toHaveClass('text-secondary', 'hover:text-primary', 'focus-visible:text-primary', 'h-6', 'w-6');
        // the one accent is the app-wide keyboard focus ring (section 9), not a colour of the control
        const classes = [...button.classList, ...note.classList, ...layer.classList, ...button.querySelector('svg')!.classList]
            .filter((c) => c !== 'focus-visible:ring-accent');
        expect(classes.filter((c) => /accent|group|expressive/.test(c))).toEqual([]);
    });
});

// Where the open note sits. jsdom lays nothing out: the button's and the note's boxes are given
// here, and the window's size. The note's layer is the note plus its 4 px gap on the button's side.
describe('InfoTip placement', () => {
    const NOTE_W = 200;
    const NOTE_H = 100;
    const size = { innerWidth: window.innerWidth, innerHeight: window.innerHeight };
    afterEach(() => {
        vi.restoreAllMocks();
        Object.assign(window, size);
    });

    /** Opens a tip whose button has the box `b` in a window of `w` × `h`; returns the layer's place and the button's box. */
    const openAt = (b: { left: number; top: number }, w: number, h: number) => {
        Object.assign(window, { innerWidth: w, innerHeight: h });
        const button = { left: b.left, top: b.top, right: b.left + 24, bottom: b.top + 24, width: 24, height: 24 };
        vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
            const box = (left: number, top: number, width: number, height: number) => ({
                left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}),
            }) as DOMRect;
            if (this.getAttribute('aria-label') === LABEL) return box(button.left, button.top, 24, 24);
            if (this.getAttribute('role') === 'tooltip') return box(0, 0, NOTE_W, NOTE_H);
            if (this.hasAttribute('data-info-tip')) return box(0, 0, NOTE_W, NOTE_H + 4);
            return box(0, 0, 0, 0);
        });
        const { button: el, note } = setup();
        fireEvent.click(el);
        const layer = note.closest('[data-info-tip]') as HTMLElement;
        const left = parseFloat(layer.style.left);
        const top = parseFloat(layer.style.top);
        const horizontal = layer.classList.contains('pl-1') || layer.classList.contains('pr-1');
        const place = { left, top, width: NOTE_W + (horizontal ? 4 : 0), height: NOTE_H + (horizontal ? 0 : 4), layer };
        return { place, button };
    };
    /** Whether the layer's box overlaps the button's. */
    const covers = (p: { left: number; top: number; width: number; height: number }, b: { left: number; top: number; right: number; bottom: number }) =>
        p.left < b.right && p.left + p.width > b.left && p.top < b.bottom && p.top + p.height > b.top;

    it('below the button when there is room below', () => {
        const { place, button } = openAt({ left: 400, top: 100 }, 1000, 800);
        expect(place.top).toBe(button.bottom);
        expect(place.layer).toHaveClass('pt-1');
        expect(covers(place, button)).toBe(false);
    });

    it('above the button when only above has room, kept inside the window', () => {
        const { place, button } = openAt({ left: 400, top: 600 }, 1000, 700);
        expect(place.top).toBe(button.top - NOTE_H - 4);
        expect(place.layer).toHaveClass('pb-1');
        expect(covers(place, button)).toBe(false);
    });

    it('a window too short for above and below: beside the button, on the side with room, never over it', () => {
        // Below: 64 + 104 + 8 > 150; above: 40 - 104 < 8. The right has room.
        const { place, button } = openAt({ left: 400, top: 40 }, 1000, 150);
        expect(place.left).toBe(button.right);
        expect(place.layer).toHaveClass('pl-1');
        expect(place.top).toBeGreaterThanOrEqual(8);
        expect(place.top + place.height).toBeLessThanOrEqual(150 - 8);
        expect(covers(place, button)).toBe(false);
    });

    it('beside it on the left when only the left has room', () => {
        const { place, button } = openAt({ left: 700, top: 40 }, 760, 150);
        expect(place.left).toBe(button.left - NOTE_W - 4);
        expect(place.layer).toHaveClass('pr-1');
        expect(covers(place, button)).toBe(false);
    });

    it('no side has room: below or above (where there is more room), never clamped over the button', () => {
        const below = openAt({ left: 100, top: 40 }, 300, 150);
        expect(below.place.top).toBe(below.button.bottom);
        expect(covers(below.place, below.button)).toBe(false);
    });

    it('caps the note\'s own width, not the padded layer\'s, so a side\'s 4 px gap never narrows the measured note', () => {
        const { place } = openAt({ left: 400, top: 40 }, 1000, 150);
        expect(place.layer).toHaveClass('pl-1', 'w-max');
        expect([...place.layer.classList].filter((c) => c.startsWith('max-w-'))).toEqual([]);
        expect(place.layer.querySelector('[role="tooltip"]')).toHaveClass('max-w-xs');
    });

    it('no side has room and more room is above: above the button, never clamped over it', () => {
        const above = openAt({ left: 100, top: 90 }, 300, 150);
        expect(above.place.top).toBe(above.button.top - NOTE_H - 4);
        expect(above.place.layer).toHaveClass('pb-1');
        expect(covers(above.place, above.button)).toBe(false);
    });
});
