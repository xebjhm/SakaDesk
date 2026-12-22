import React, { useId } from 'react';
import { cn } from '../../utils/classnames';
import { Spinner } from './Spinner';
import { swallowHeldPress } from './heldPress';
import { joinIds } from './joinIds';

export type ButtonVariant = 'primary' | 'tonal' | 'secondary' | 'ghost' | 'danger' | 'warning' | 'overlay';
export type IconButtonVariant = 'secondary' | 'ghost' | 'overlay' | 'accent' | 'soft';
/** `circle` for floating buttons (over content or the viewer), `rounded` (12 px) for inline ones. */
export type IconButtonShape = 'rounded' | 'circle';
export type ButtonSize = 'sm' | 'md';

/** States per spec §8: hover brighten + lift + glow, pressed shrink, focus ring, disabled keeps colour. */
const BASE = cn(
    'relative inline-flex items-center justify-center gap-2 rounded-md font-semibold',
    'transition duration-fast ease-standard',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface',
    'active:scale-97 active:brightness-94',
    'disabled:cursor-not-allowed disabled:opacity-40 disabled:shadow-none',
    'disabled:hover:translate-y-0 disabled:hover:brightness-100 disabled:hover:shadow-none disabled:active:scale-100 disabled:active:brightness-100 disabled:active:shadow-none',
    'aria-disabled:cursor-not-allowed aria-disabled:opacity-40 aria-disabled:shadow-none',
    'aria-disabled:hover:translate-y-0 aria-disabled:hover:brightness-100 aria-disabled:hover:shadow-none aria-disabled:active:scale-100 aria-disabled:active:brightness-100 aria-disabled:active:shadow-none',
    // Loading looks blocked: no lift/press feedback (clicks are swallowed in the handler).
    'data-[loading=true]:cursor-wait data-[loading=true]:hover:translate-y-0 data-[loading=true]:hover:brightness-100 data-[loading=true]:active:scale-100 data-[loading=true]:active:brightness-100',
);

const LIFT = 'hover:brightness-106 hover:-translate-y-px';
const GLOW = 'shadow-accent-glow hover:shadow-accent-glow-hover active:shadow-pill';

const VARIANT: Record<ButtonVariant, string> = {
    /** L1: logo → accent gradient + glow. At most ONE primary, warning or danger per screen and per dialog. */
    primary: cn('bg-accent-gradient text-inverse', GLOW, LIFT),
    /**
     * Secondary emphasis (e.g. "mark all read"): soft tonal gradient, dark accent text. Its fill is
     * its only edge, so it is marked (`data-tonal-button`) for the High Contrast hairline too.
     */
    tonal: cn('bg-accent-tonal text-accent-tonal', LIFT),
    secondary: 'bg-pill text-primary border border-strong hover:bg-sunken disabled:hover:bg-pill aria-disabled:hover:bg-pill',
    /**
     * Neutral text action for secondary / tertiary actions; never the group colour. The ghost
     * variant has no edge of its own, so it is marked (`data-ghost-button`) for the High Contrast
     * hairline in `index.css`.
     */
    ghost: 'bg-transparent text-secondary hover:bg-sunken hover:text-primary',
    /** Destructive confirm (semantic, never follows context). Counts as the screen's one primary. */
    danger: cn('bg-status-danger text-inverse shadow-pill', LIFT),
    /** Cautionary confirm (semantic warning, never follows context; restores `e4e4118`'s amber solid as warning solid `#9b5e1e`, white text >= 4.5:1, already pinned in `tokens.test.ts`). Counts as the screen's one primary. */
    warning: cn('bg-status-attention text-inverse shadow-pill', LIFT),
    /** Controls on the dark photo/video viewer. */
    overlay: 'bg-viewer-control text-viewer hover:bg-viewer-control-hover',
};

const ICON_VARIANT: Record<IconButtonVariant, string> = {
    secondary: VARIANT.secondary,
    ghost: 'bg-transparent text-secondary hover:bg-sunken hover:text-primary',
    overlay: VARIANT.overlay,
    /** Floating accent button (the chat's unread arrows). */
    accent: cn('bg-accent-gradient text-inverse', GLOW, LIFT),
    /** The accent on its subtle tint, filled on hover (the group rail's actions, in brand ink). */
    soft: 'bg-accent-subtle text-accent hover:bg-accent hover:text-inverse',
};

/** Floating variants default to a circle; the rest keep the button radius. */
const FLOATING: ReadonlySet<IconButtonVariant> = new Set<IconButtonVariant>(['overlay', 'accent']);
const SHAPE: Record<IconButtonShape, string> = { rounded: 'rounded-md', circle: 'rounded-full' };

// min-h, not h, and no wrapping (UI health C-L4): a CJK label can no longer shrink to one character
// per line inside a fixed-height button; single-line labels look exactly as before.
const SIZE: Record<ButtonSize, string> = {
    sm: 'min-h-8 px-3 text-small whitespace-nowrap',
    md: 'min-h-10 px-5 text-body whitespace-nowrap',
};

const ICON_SIZE: Record<ButtonSize, string> = {
    sm: 'h-8 w-8',
    md: 'h-10 w-10',
};

let warnedNoReason = false;
function warnNoReason(): void {
    if (!import.meta.env.DEV || warnedNoReason) return;
    warnedNoReason = true;
    console.warn('[Button] disabled without disabledReason: tell the user why (docs/design/DESIGN_SYSTEM.md, "States")');
}

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
    variant?: ButtonVariant;
    size?: ButtonSize;
    /**
     * Shows a centred spinner over the hidden label, keeps the width, sets `aria-busy` and swallows
     * clicks. Under reduced motion the label stays visible (dimmed) with a static glyph at the
     * leading edge, so the button never shows an icon alone.
     */
    loading?: boolean;
    /**
     * Translated reason the action is unavailable. It blocks the button whether or not `disabled` is
     * set: `aria-disabled`, still focusable, clicks swallowed, the reason as its description and
     * title. With it, a native `disabled` is not applied (so the button stays focusable and its
     * reason can be read); `disabled` without a reason is applied as usual, with a dev warning.
     * A caller's own `aria-describedby` is kept in front of the reason.
     */
    disabledReason?: string;
    /**
     * `target` of the `control_blocked` breadcrumb a swallowed press leaves (`^[a-z0-9_]{1,40}$`);
     * without it a swallowed press logs nothing.
     */
    logTarget?: string;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
    ({ variant = 'secondary', size = 'md', type = 'button', className, loading = false, disabledReason, disabled, onClick, title, logTarget, children, ...rest }, ref) => {
        const reasonId = useId();
        const reason = disabledReason || undefined;
        if (disabled && !reason) warnNoReason();
        const blocked = loading || reason !== undefined;
        return (
            <button
                {...rest}
                ref={ref}
                type={type}
                disabled={disabled && !reason}
                aria-disabled={reason !== undefined ? true : rest['aria-disabled']}
                aria-busy={loading || undefined}
                aria-describedby={joinIds(rest['aria-describedby'], reason !== undefined && reasonId)}
                data-loading={loading || undefined}
                data-ghost-button={variant === 'ghost' || undefined}
                data-tonal-button={variant === 'tonal' || undefined}
                title={reason ?? title}
                className={cn(BASE, VARIANT[variant], SIZE[size], className)}
                onClick={blocked ? (e) => swallowHeldPress(e, 'button', reason !== undefined ? 'held' : 'loading', logTarget) : onClick}
            >
                {loading && (
                    <Spinner
                        size="sm"
                        tone="current"
                        decorative
                        className="absolute inset-0 m-auto motion-reduce:left-1 motion-reduce:right-auto"
                    />
                )}
                {/* Stays in the a11y tree while loading (opacity, not visibility) so width and name are unchanged.
                    Under reduced motion it stays readable, nudged clear of the static glyph (a transform: no width change). */}
                <span
                    className={cn(
                        'inline-flex items-center justify-center gap-2',
                        loading && 'opacity-0 motion-reduce:translate-x-2 motion-reduce:opacity-60',
                    )}
                >
                    {children}
                </span>
                {reason !== undefined && <span id={reasonId} aria-hidden="true" className="sr-only">{reason}</span>}
            </button>
        );
    },
);
Button.displayName = 'Button';

export interface IconButtonProps
    extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label' | 'children'> {
    /** Required: an icon-only button has no other accessible name. */
    'aria-label': string;
    icon: React.ReactNode;
    variant?: IconButtonVariant;
    size?: ButtonSize;
    /** Defaults to `circle` for `overlay` / `accent` (floating) and `rounded` otherwise (inline). */
    shape?: IconButtonShape;
    /**
     * Translated reason the action is unavailable: aria-disabled, focusable, the reason as title and description, clicks swallowed (as `Button`).
     * A caller's own `aria-describedby` is kept in front of the reason.
     */
    disabledReason?: string;
    /** `target` of the `control_blocked` breadcrumb a swallowed press leaves (as `Button`). */
    logTarget?: string;
}

export const IconButton = React.forwardRef<HTMLButtonElement, IconButtonProps>(
    ({ icon, variant = 'ghost', size = 'md', shape, type = 'button', className, disabledReason, disabled, onClick, title, logTarget, ...rest }, ref) => {
        const resolved: IconButtonShape = shape ?? (FLOATING.has(variant) ? 'circle' : 'rounded');
        const reasonId = useId();
        const reason = disabledReason || undefined;
        // No warnNoReason() here (unlike Button): existing icon buttons that pass `disabled` would start warning.
        return (
            <button
                {...rest}
                ref={ref}
                type={type}
                disabled={disabled && !reason}
                aria-disabled={reason !== undefined ? true : rest['aria-disabled']}
                aria-describedby={joinIds(rest['aria-describedby'], reason !== undefined && reasonId)}
                title={reason ?? title}
                data-shape={resolved}
                className={cn(BASE, ICON_VARIANT[variant], ICON_SIZE[size], SHAPE[resolved], className)}
                onClick={reason !== undefined ? (e) => swallowHeldPress(e, 'icon_button', 'held', logTarget) : onClick}
            >
                <span aria-hidden="true" className="flex h-5 w-5 items-center justify-center">{icon}</span>
                {reason !== undefined && <span id={reasonId} aria-hidden="true" className="sr-only">{reason}</span>}
            </button>
        );
    },
);
IconButton.displayName = 'IconButton';
