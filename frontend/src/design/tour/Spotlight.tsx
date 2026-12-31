import React, { useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useReducedMotion } from 'framer-motion';
import { Z_INDEX } from '../../constants/zIndex';
import { cn } from '../../utils/classnames';
import { BrandScope } from '../brandScope';
import { useLoadingStages } from '../loading';
import { tabbables } from '../dialog/tabbables';
import { Button } from '../primitives';
import { placeCard } from './placeCard';
import { useTargetRect, type Rect } from './useTargetRect';

/** How far the lit area reaches past the target, px. */
const LIT_PADDING = 6;
const GLIDE = 'transition-all duration-base ease-standard';

interface Size { width: number; height: number }

const windowSize = (): Size => ({ width: window.innerWidth, height: window.innerHeight });

function useWindowSize(): Size {
    const [size, setSize] = useState(windowSize);
    useLayoutEffect(() => {
        const update = () => setSize(windowSize());
        window.addEventListener('resize', update);
        return () => window.removeEventListener('resize', update);
    }, []);
    return size;
}

/**
 * The target's box with its padding, inside the window, on whole px so that the panels meet without a
 * seam. Null when there is nothing to light: an empty box (a removed or hidden target) or one outside
 * the window.
 */
function litArea(target: Rect, view: Size): Rect | null {
    const inWindow = target.left < view.width && target.top < view.height
        && target.left + target.width > 0 && target.top + target.height > 0;
    if (target.width <= 0 || target.height <= 0 || !inWindow) return null;
    const within = (value: number, max: number) => Math.max(0, Math.min(value, max));
    const left = within(Math.floor(target.left - LIT_PADDING), view.width);
    const top = within(Math.floor(target.top - LIT_PADDING), view.height);
    const right = within(Math.ceil(target.left + target.width + LIT_PADDING), view.width);
    const bottom = within(Math.ceil(target.top + target.height + LIT_PADDING), view.height);
    return { top, left, width: right - left, height: bottom - top };
}

/** The dimmed panels: above, below, left and right of the lit area, or one over the whole window. */
function scrims(lit: Rect | null, view: Size): Rect[] {
    if (!lit) return [{ top: 0, left: 0, ...view }];
    const right = lit.left + lit.width;
    const bottom = lit.top + lit.height;
    return [
        { top: 0, left: 0, width: view.width, height: lit.top },
        { top: bottom, left: 0, width: view.width, height: view.height - bottom },
        { top: lit.top, left: 0, width: lit.left, height: lit.height },
        { top: lit.top, left: right, width: view.width - right, height: lit.height },
    ];
}

export interface SpotlightProps {
    /**
     * The element to light; null lights nothing and centres the card. One that is removed, hidden or
     * outside the window lights nothing either, and the card stays where it was.
     */
    target: HTMLElement | null;
    title: string;
    body: string;
    /** Already translated, e.g. "3 / 8". */
    stepLabel: string;
    nextLabel: string;
    /** Null hides Back. */
    backLabel: string | null;
    skipLabel: string;
    /** The next step is being got ready: Next shows it once the wait is long enough to notice. */
    busy?: boolean;
    onNext: () => void;
    onBack: () => void;
    onSkip: () => void;
}

/**
 * One step of a tour (docs/design/DESIGN_SYSTEM.md, "Tour spotlight"): the window is dimmed but for
 * a rectangle around `target`, with a small card beside it. Every string comes translated.
 *
 * It is on purpose not a `Modal` and not on the dialog stack, so `#root` never turns inert and a
 * dialog the tour opened can be shown behind it. It keeps input to itself instead: its layer takes
 * every pointer event, and a capture-phase window listener takes every key but Tab (Enter / →
 * next, ← back, Escape skip; with the focus on Skip or Back, Enter presses that button, and Space
 * presses whichever button has the focus) and Ctrl + wheel (the interface zoom). A held key acts
 * once: its repeats are swallowed (Escape's still skip). A key with Ctrl, Alt or Meta, Tab included,
 * is swallowed and does nothing. Tab and Shift + Tab cycle inside the card.
 * Focus goes to Next on mount and on every step change; giving focus back when the tour ends is
 * the caller's.
 */
export const Spotlight: React.FC<SpotlightProps> = (props) => {
    const { target, title, body, stepLabel, nextLabel, backLabel, skipLabel, busy = false, onNext, onBack, onSkip } = props;
    const titleId = useId();
    const bodyId = useId();
    const cardRef = useRef<HTMLDivElement>(null);
    const nextRef = useRef<HTMLButtonElement>(null);
    const backRef = useRef<HTMLButtonElement>(null);
    const skipRef = useRef<HTMLButtonElement>(null);
    const reduced = useReducedMotion();
    const view = useWindowSize();
    const rect = useTargetRect(target);
    const lit = rect && litArea(rect, view);
    // The card keeps its place beside the last lit area while the target has none.
    const lastLit = useRef<Rect | null>(null);
    useLayoutEffect(() => {
        if (lit || !target) lastLit.current = lit;
    });
    const beside = lit ?? (target ? lastLit.current : null);
    const waitShown = useLoadingStages(busy).stage !== 'hidden';

    const [cardSize, setCardSize] = useState<Size | null>(null);
    // The card's size follows its text (and the interface zoom, a window resize), so it is read again
    // before paint when one of them changes.
    useLayoutEffect(() => {
        const card = cardRef.current;
        if (!card) return;
        const { offsetWidth: width, offsetHeight: height } = card;
        setCardSize((prev) => (prev?.width === width && prev.height === height ? prev : { width, height }));
    }, [title, body, stepLabel, nextLabel, backLabel, skipLabel, view]);
    const place = placeCard(beside, cardSize ?? { width: 0, height: 0 }, view);

    // The card glides from step to step, but not from its unmeasured place to its first one: the
    // transition is turned on only once the measured place has been laid out (the read forces it).
    const measured = cardSize !== null;
    const [settled, setSettled] = useState(false);
    useLayoutEffect(() => {
        if (!measured) return;
        void cardRef.current?.offsetHeight;
        setSettled(true);
    }, [measured]);

    useLayoutEffect(() => {
        nextRef.current?.focus({ preventScroll: true });
    }, [stepLabel, title, target]);

    const latest = useRef(props);
    useLayoutEffect(() => { latest.current = props; });
    useLayoutEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            const modified = e.ctrlKey || e.altKey || e.metaKey;
            if (e.key === 'Tab' && !modified) {
                const items = cardRef.current ? tabbables(cardRef.current) : [];
                if (items.length === 0) return;
                const at = items.findIndex((el) => el === document.activeElement);
                const step = e.shiftKey ? -1 : 1;
                const next = at < 0 ? (e.shiftKey ? items.length - 1 : 0) : (at + step + items.length) % items.length;
                e.preventDefault();
                items[next].focus();
                return;
            }
            // Immediate: later capture listeners on the window must not see it either.
            e.stopImmediatePropagation();
            e.preventDefault();
            if (modified) return;
            const now = latest.current;
            // One press, one step: a held key must not run through the tour.
            if (e.repeat && e.key !== 'Escape') return;
            // The claimed key no longer clicks a focused button by itself, so the buttons are pressed here.
            const focused = document.activeElement;
            const press = e.key === 'Enter' || e.key === ' ';
            if (press && focused !== null && focused === skipRef.current) now.onSkip();
            else if (press && focused !== null && focused === backRef.current) now.onBack();
            else if (e.key === 'Enter' || e.key === 'ArrowRight' || (press && focused !== null && focused === nextRef.current)) now.onNext();
            else if (e.key === 'ArrowLeft' && now.backLabel !== null) now.onBack();
            else if (e.key === 'Escape') now.onSkip();
        };
        const onWheel = (e: WheelEvent) => {
            if (!e.ctrlKey) return;
            e.stopPropagation();
            e.preventDefault();
        };
        window.addEventListener('keydown', onKeyDown, true);
        window.addEventListener('wheel', onWheel, { capture: true, passive: false });
        return () => {
            window.removeEventListener('keydown', onKeyDown, true);
            window.removeEventListener('wheel', onWheel, { capture: true });
        };
    }, []);

    const glide = !reduced && GLIDE;
    // The buttons carry a hover transition of their own.
    const still = reduced ? 'transition-none' : undefined;
    return createPortal(
        <div
            data-testid="tour-spotlight"
            className="fixed inset-0"
            style={{ zIndex: Z_INDEX.TOUR }}
            // A press anywhere here leaves the focus where it is, on the card.
            onMouseDown={(e) => e.preventDefault()}
        >
            <BrandScope>
                {scrims(lit, view).map((panel, i) => (
                    <div key={i} data-testid="tour-scrim" aria-hidden="true" className={cn('absolute bg-scrim', glide)} style={{ ...panel }} />
                ))}
                {lit && (
                    <div
                        data-testid="tour-ring"
                        aria-hidden="true"
                        className={cn('absolute rounded-xs ring-2 ring-surface forced-colors:outline forced-colors:outline-2', glide)}
                        style={{ ...lit }}
                    />
                )}
                <div
                    ref={cardRef}
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby={titleId}
                    aria-describedby={bodyId}
                    className={cn('absolute flex w-80 flex-col gap-3 rounded-card bg-card p-4 shadow-card', settled && glide)}
                    style={{ top: place.top, left: place.left }}
                >
                    {/* Focus stays on Next from step to step, so a screen reader hears the new step from here. */}
                    <div aria-live="polite" aria-atomic="true" className="flex flex-col gap-1">
                        <p className="text-caption tabular-nums text-secondary">{stepLabel}</p>
                        <h2 id={titleId} className="text-title font-semibold text-primary">{title}</h2>
                        <p id={bodyId} className="phrase-break text-pretty text-small text-secondary">{body}</p>
                    </div>
                    <div className="flex flex-wrap justify-end gap-2">
                        <Button ref={skipRef} variant="ghost" size="sm" className={cn('mr-auto', still)} onClick={onSkip}>{skipLabel}</Button>
                        {backLabel !== null && (
                            <Button ref={backRef} variant="secondary" size="sm" className={still} onClick={onBack}>{backLabel}</Button>
                        )}
                        <Button ref={nextRef} variant="primary" size="sm" className={still} loading={waitShown} onClick={onNext}>{nextLabel}</Button>
                    </div>
                </div>
            </BrandScope>
        </div>,
        document.body,
    );
};
