import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Info } from 'lucide-react';
import { cn } from '../../utils/classnames';
import { Z_INDEX } from '../../constants/zIndex';
import { useFeatureActive } from '../featureActive';
import { clampToViewport } from './menuPosition';

export interface InfoTipProps {
    /** Already translated: the button's accessible name. */
    label: string;
    /** Already translated plain text: the note, and the button's accessible description. */
    children: React.ReactNode;
    className?: string;
    'data-testid'?: string;
}

/** Where the open note sits: below the button, or above it when there is no room below. */
interface Placement {
    left: number;
    top: number;
    side: 'below' | 'above';
}

/**
 * A small neutral disclosure of one short note (DESIGN_SYSTEM "Tooltips and info tips"): a
 * 24 × 24 `<button>` with lucide's circled i (16 px, quiet `text-secondary`, `text-primary` on
 * hover and focus; the app-wide focus ring), and the note in the dark app tooltip (`bg-toast
 * text-viewer`, `text-caption`, `rounded-md shadow-card`), wrapping at `max-w-xs`.
 *
 * The note shows on pointer hover, on keyboard focus and on a press; a press (click, Enter, Space)
 * toggles it pinned open. It hides on Escape (claimed with `preventDefault` only while open; focus
 * stays on the button), on blur, on pointer leave when not pinned, on a press outside, and while
 * its feature is hidden. The pointer may move from the button onto the note: the note's layer
 * touches the button (its 4 px gap is the layer's own padding), so leaving one for the other keeps
 * it. No timeout.
 *
 * The note is `role="tooltip"` and the button's `aria-describedby`; it stays in the DOM while
 * hidden (`invisible`), so the description is read when the button takes focus. It is portaled to
 * `document.body`, `position: fixed` on `Z_INDEX.POPOVER` (above any dialog, as a portaled menu), centred on the button and clamped
 * inside the window (`clampToViewport`), so no ancestor's `overflow` clips it; it is placed again
 * on scroll and resize while open.
 */
export const InfoTip: React.FC<InfoTipProps> = ({ label, children, className, 'data-testid': testId }) => {
    const noteId = useId();
    const active = useFeatureActive();
    const buttonRef = useRef<HTMLButtonElement>(null);
    const layerRef = useRef<HTMLDivElement>(null);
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
        const layer = layerRef.current?.getBoundingClientRect();
        if (!button || !layer) return;
        const side = button.bottom + layer.height + 8 > window.innerHeight ? 'above' : 'below';
        const y = side === 'below' ? button.bottom : button.top - layer.height;
        const { left, top } = clampToViewport(button.left + button.width / 2 - layer.width / 2, y, layer);
        setPlacement((p) => (p.left === left && p.top === top && p.side === side ? p : { left, top, side }));
    }, []);

    useLayoutEffect(() => {
        if (open) place();
    }, [open, place]);

    useEffect(() => {
        if (!open) return;
        // Capture phase, like `Menu`: a tip inside a dialog closes before the dialog sees Escape.
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
            e.preventDefault();
            hide();
        };
        const onDown = (e: PointerEvent) => {
            const target = e.target as Node;
            if (buttonRef.current?.contains(target) || layerRef.current?.contains(target)) return;
            hide();
        };
        document.addEventListener('keydown', onKey, true);
        document.addEventListener('pointerdown', onDown);
        window.addEventListener('resize', place);
        window.addEventListener('scroll', place, true);
        return () => {
            document.removeEventListener('keydown', onKey, true);
            document.removeEventListener('pointerdown', onDown);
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
                'w-max max-w-xs transition-opacity duration-fast ease-standard motion-reduce:transition-none',
                placement.side === 'below' ? 'pt-1' : 'pb-1',
                open ? 'visible opacity-100' : 'pointer-events-none invisible opacity-0',
            )}
        >
            <div
                id={noteId}
                role="tooltip"
                className="max-w-xs break-words text-pretty rounded-md bg-toast px-2 py-1 text-caption text-viewer shadow-card"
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
                onFocus={() => setShown(true)}
                onBlur={hide}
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
