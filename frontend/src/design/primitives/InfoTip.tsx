import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Info } from 'lucide-react';
import { cn } from '../../utils/classnames';
import { Z_INDEX } from '../../constants/zIndex';
import { useFeatureActive } from '../featureActive';
import { clampToViewport, type ViewSize } from './menuPosition';

export interface InfoTipProps {
    /** Already translated: the button's accessible name. */
    label: string;
    /** Already translated plain text: the note, and the button's accessible description. */
    children: React.ReactNode;
    className?: string;
    'data-testid'?: string;
}

/** Which side of the button the open note sits on (its 4 px gap is the layer's padding on that side). */
type Side = 'below' | 'above' | 'right' | 'left';

/** Where the open note sits. */
interface Placement {
    left: number;
    top: number;
    side: Side;
}

/** The layer's padding between the note and the button (`pt-1` and the like: 4 px). */
const GAP = 4;
/** The margin kept inside the view (`clampToViewport`'s `pad`). */
const MARGIN = 8;
const SIDE_PADDING: Record<Side, string> = { below: 'pt-1', above: 'pb-1', right: 'pl-1', left: 'pr-1' };

/**
 * Where the note (`width` × `height`, without its gap) goes for the button's box, in a view of
 * `innerWidth` × `innerHeight` (the caller passes the window). The first side with room for the
 * note, its gap and the margin: below, above, then beside the button (right, then left), centred
 * on the button and clamped inside the view. When no side has room, below or above, wherever there
 * is more room, clamped only along the button's edge: the note may run past the view's edge, but
 * it never covers its button. Pure: it reads only its arguments.
 */
function placeNote(
    button: Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom' | 'width' | 'height'>,
    note: { width: number; height: number },
    view: ViewSize,
): Placement {
    const tall = { width: note.width, height: note.height + GAP };
    const wide = { width: note.width + GAP, height: note.height };
    const x = button.left + button.width / 2 - tall.width / 2;
    const y = button.top + button.height / 2 - wide.height / 2;
    if (button.bottom + tall.height + MARGIN <= view.innerHeight) {
        return { ...clampToViewport(x, button.bottom, tall, MARGIN, view), side: 'below' };
    }
    if (button.top - tall.height >= MARGIN) {
        return { ...clampToViewport(x, button.top - tall.height, tall, MARGIN, view), side: 'above' };
    }
    if (button.right + wide.width + MARGIN <= view.innerWidth) {
        return { ...clampToViewport(button.right, y, wide, MARGIN, view), side: 'right' };
    }
    if (button.left - wide.width >= MARGIN) {
        return { ...clampToViewport(button.left - wide.width, y, wide, MARGIN, view), side: 'left' };
    }
    const { left } = clampToViewport(x, 0, tall, MARGIN, view);
    return view.innerHeight - button.bottom >= button.top
        ? { left, top: button.bottom, side: 'below' }
        : { left, top: button.top - tall.height, side: 'above' };
}

/**
 * A small neutral disclosure of one short note (DESIGN_SYSTEM "Tooltips and info tips"): a
 * 24 × 24 `<button>` with lucide's circled i (16 px, quiet `text-secondary`, `text-primary` on
 * hover and focus; the app-wide focus ring), and the note in the dark app tooltip (`bg-toast
 * text-viewer`, `text-caption`, `rounded-md shadow-card`), wrapping at its own `max-w-xs` (the layer around it is
 * `w-max`, so the side's 4 px gap is added outside that width, never taken from it), Japanese between
 * phrases (`phrase-break`), never mid-word. In forced colours the note, like every `bg-toast`
 * surface, is opaque `Canvas` with `CanvasText` and a hairline edge (`index.css`).
 *
 * The note shows on pointer hover, on keyboard focus and on a press; a press (click, Enter, Space)
 * toggles it pinned open. It hides on Escape (claimed with `preventDefault` only while open; focus
 * stays on the button), on blur, on pointer leave when not pinned, on a press outside, and while
 * its feature is hidden. A press on the note's own text (to read or select it) moves focus off the
 * button but keeps the note: that blur is skipped, and the note then hides on the next Tab (the
 * capture `keydown`, as that Tab can leave the page without a `focusin`), when focus lands on
 * anything outside the button and the note, or on the next press outside. The pointer may move from the button onto the note: the note's layer
 * touches the button (its 4 px gap is the layer's own padding), so leaving one for the other keeps
 * it. No timeout.
 *
 * The note fades in and out (`duration-fast`, opacity and visibility on one transition, none with
 * reduced motion); a closed note leaves hit testing at once and the accessibility tree once faded.
 * The note is `role="tooltip"` and the button's `aria-describedby`; it stays in the DOM while
 * hidden (`invisible`), so the description is read when the button takes focus. It is portaled to
 * `document.body`, `position: fixed` on `Z_INDEX.POPOVER` (above any dialog, as a portaled menu), centred on the button and clamped
 * inside the window (`clampToViewport`), so no ancestor's `overflow` clips it: below the button,
 * above it, or beside it in a window too short for both, and never over it ({@link placeNote}); it is placed again
 * on scroll and resize while open, and it closes (a pin ends) once the button leaves the visible
 * area of the window or of a scrolling ancestor (an `IntersectionObserver` on the button).
 */
export const InfoTip: React.FC<InfoTipProps> = ({ label, children, className, 'data-testid': testId }) => {
    const noteId = useId();
    const active = useFeatureActive();
    const buttonRef = useRef<HTMLButtonElement>(null);
    const layerRef = useRef<HTMLDivElement>(null);
    // The last press while open was on the note: the button's blur that follows keeps the note.
    const pressedNote = useRef(false);
    const [shown, setShown] = useState(false);
    const [pinned, setPinned] = useState(false);
    const [placement, setPlacement] = useState<Placement>({ left: 0, top: 0, side: 'below' });
    const open = active && (shown || pinned);

    const hide = useCallback(() => {
        setShown(false);
        setPinned(false);
    }, []);

    useEffect(() => {
        if (!active) hide();
    }, [active, hide]);

    const place = useCallback(() => {
        const button = buttonRef.current?.getBoundingClientRect();
        // The note itself (without the layer's gap, whose side changes with the placement). Its width
        // cap is its own (`max-w-xs` on the note, the layer only `w-max` around it), so the gap the
        // side brings never narrows it: the size measured here is the size it keeps on every side.
        const note = layerRef.current?.firstElementChild?.getBoundingClientRect();
        if (!button || !note) return;
        const { left, top, side } = placeNote(button, note, window);
        setPlacement((p) => (p.left === left && p.top === top && p.side === side ? p : { left, top, side }));
    }, []);

    useLayoutEffect(() => {
        if (open) place();
    }, [open, place]);

    // The button left the visible area (the window, or a scrolling ancestor's box): the note,
    // pinned or not, closes rather than stay clamped at the window's edge.
    useEffect(() => {
        const button = buttonRef.current;
        if (!open || !button || typeof IntersectionObserver === 'undefined') return undefined;
        const io = new IntersectionObserver((entries) => {
            const last = entries[entries.length - 1];
            if (last && !last.isIntersecting) hide();
        });
        io.observe(button);
        return () => io.disconnect();
    }, [open, hide]);

    useEffect(() => {
        if (!open) return;
        // Capture phase, like `Menu`: a tip inside a dialog closes before the dialog sees Escape.
        const onKey = (e: KeyboardEvent) => {
            // Tab with focus off the button (after a press on the note): the Tab can leave the page
            // without a `focusin` (the portal is the body's last node), so it hides here. Tab keeps
            // its job; with focus on the button, the blur that follows hides it.
            if (e.key === 'Tab') {
                if (document.activeElement !== buttonRef.current) hide();
                return;
            }
            if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
            e.preventDefault();
            hide();
        };
        // A pointerdown comes before the blur it causes, so the blur can tell a press on the note.
        const onDown = (e: PointerEvent) => {
            const target = e.target as Node;
            pressedNote.current = layerRef.current?.contains(target) ?? false;
            if (pressedNote.current || buttonRef.current?.contains(target)) return;
            hide();
        };
        // Focus that moves to anything else (Tab after a press on the note) hides it.
        const onFocusIn = (e: FocusEvent) => {
            const target = e.target as Node;
            if (buttonRef.current?.contains(target) || layerRef.current?.contains(target)) return;
            hide();
        };
        document.addEventListener('keydown', onKey, true);
        document.addEventListener('pointerdown', onDown);
        document.addEventListener('focusin', onFocusIn);
        window.addEventListener('resize', place);
        window.addEventListener('scroll', place, true);
        return () => {
            document.removeEventListener('keydown', onKey, true);
            document.removeEventListener('pointerdown', onDown);
            document.removeEventListener('focusin', onFocusIn);
            window.removeEventListener('resize', place);
            window.removeEventListener('scroll', place, true);
        };
    }, [open, hide, place]);

    /** The pointer left the button or the note: it hides unless it went to the other one, or the note is pinned. */
    const onLeave = (e: React.MouseEvent) => {
        const to = e.relatedTarget;
        if (to instanceof Node && (buttonRef.current?.contains(to) || layerRef.current?.contains(to))) return;
        setShown(false);
    };

    const layer = (
        <div
            ref={layerRef}
            data-info-tip=""
            data-state={open ? 'open' : 'closed'}
            onMouseLeave={onLeave}
            style={{ position: 'fixed', left: placement.left, top: placement.top, zIndex: Z_INDEX.POPOVER }}
            className={cn(
                // Visibility rides the opacity transition: visible at the start of the fade in, hidden only at
                // the end of the fade out. Hit testing stops at once; reduced motion drops both fades.
                'w-max transition-[opacity,visibility] duration-fast ease-standard motion-reduce:transition-none',
                SIDE_PADDING[placement.side],
                open ? 'visible opacity-100' : 'pointer-events-none invisible opacity-0',
            )}
        >
            <div
                id={noteId}
                role="tooltip"
                className="max-w-xs break-words text-pretty phrase-break rounded-md bg-toast px-2 py-1 text-caption text-viewer shadow-card"
            >
                {children}
            </div>
        </div>
    );

    return (
        <>
            <button
                ref={buttonRef}
                type="button"
                aria-label={label}
                aria-describedby={noteId}
                data-testid={testId}
                onMouseEnter={() => setShown(true)}
                onMouseLeave={onLeave}
                onFocus={() => {
                    pressedNote.current = false;
                    setShown(true);
                }}
                onBlur={() => {
                    if (!pressedNote.current) hide();
                }}
                onClick={() => {
                    if (pinned) hide();
                    else {
                        setPinned(true);
                        setShown(true);
                    }
                }}
                className={cn(
                    'inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-secondary',
                    'transition-colors duration-fast ease-standard hover:text-primary focus-visible:text-primary',
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
                    className,
                )}
            >
                <Info aria-hidden="true" className="h-4 w-4" />
            </button>
            {createPortal(layer, document.body)}
        </>
    );
};
