import React, { useId } from 'react';
import { cn } from '../../utils/classnames';
import { swallowHeldPress } from './heldPress';
import { joinIds } from './joinIds';

export interface SwitchProps extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'onChange' | 'onClick' | 'aria-label' | 'children' | 'role'> {
    checked: boolean;
    onCheckedChange: (next: boolean) => void;
    /** Required: a switch has no visible text of its own. */
    'aria-label': string;
    /**
     * Translated reason the switch is held (as `Button`): `aria-disabled`, still focusable, dimmed,
     * the change ignored, the reason as `title` and as description. A caller's own
     * `aria-describedby` is kept in front of the reason.
     */
    disabledReason?: string;
    /**
     * Id of a line on the page that already shows `disabledReason` (a held group's or row's inline
     * reason). While held, the switch is described by that line in place of its own hidden copy, so
     * the reason is read once; ignored while the switch is not held. The caller must render the
     * element with this id whenever `disabledReason` is set: without it the held switch has no
     * description at all.
     */
    reasonId?: string;
    /** `target` of the `control_blocked` breadcrumb a swallowed press leaves (as `Button`). */
    logTarget?: string;
}

/** On / off control. On is the group action colour (DESIGN_SYSTEM.md: form control on state). */
export const Switch = React.forwardRef<HTMLButtonElement, SwitchProps>(
    ({ checked, onCheckedChange, className, type = 'button', disabledReason, reasonId: shownReasonId, disabled, title, logTarget, ...rest }, ref) => {
        const ownReasonId = useId();
        const reason = disabledReason || undefined;
        // The page's own line when it shows the reason, else the switch's hidden copy.
        const ownCopy = reason !== undefined && !shownReasonId;
        return (
            <button
                {...rest}
                ref={ref}
                type={type}
                role="switch"
                // A reason wins over a native `disabled`: the held switch stays focusable (as `Button`).
                disabled={disabled && !reason}
                aria-checked={checked}
                aria-disabled={reason !== undefined ? true : rest['aria-disabled']}
                aria-describedby={joinIds(rest['aria-describedby'], reason !== undefined && (shownReasonId || ownReasonId))}
                title={reason ?? title}
                onClick={reason !== undefined ? (e) => swallowHeldPress(e, 'switch', 'held', logTarget) : () => onCheckedChange(!checked)}
                className={cn(
                    'relative inline-flex h-6 w-11 shrink-0 rounded-pill transition-colors duration-fast ease-standard',
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-accent focus-visible:ring-offset-surface',
                    'disabled:pointer-events-none disabled:opacity-50',
                    // Held (`disabledReason`, or a caller's bare `aria-disabled`): dimmed as when disabled.
                    'aria-disabled:cursor-not-allowed aria-disabled:opacity-50',
                    checked ? 'bg-accent' : 'bg-control-off',
                    className,
                )}
            >
                <span
                    aria-hidden="true"
                    className={cn(
                        'absolute left-1 top-1 h-4 w-4 rounded-pill bg-card shadow-pill transition-transform duration-fast ease-standard motion-reduce:transition-none',
                        checked && 'translate-x-5',
                    )}
                />
                {ownCopy && <span id={ownReasonId} aria-hidden="true" className="sr-only">{reason}</span>}
            </button>
        );
    },
);
Switch.displayName = 'Switch';
