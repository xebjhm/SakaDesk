import React from 'react';
import { cn } from '../../utils/classnames';

export interface PillProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
    /** Selected tab/filter: the accent roles (spec section 8), the oshi roles with tone="oshi", or the neutral star state with tone="star". */
    selected?: boolean;
    /**
     * Selected colour roles. `oshi` is for the 推 (Favorite) filter, which never follows the group accent.
     * `star` is for a ★ (favourite star) filter: a neutral selected state (the yellow star icon the caller
     * passes carries the meaning), never the accent and never oshi.
     */
    tone?: 'accent' | 'oshi' | 'star';
}

/** Level 3 — a fully rounded tab or filter button. */
export const Pill = React.forwardRef<HTMLButtonElement, PillProps>(
    ({ selected = false, tone = 'accent', className, type = 'button', ...rest }, ref) => (
        <button
            ref={ref}
            type={type}
            aria-pressed={selected}
            className={cn(
                'inline-flex items-center gap-1 rounded-pill px-3 py-1 text-small shadow-pill',
                'transition-colors duration-fast ease-standard',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
                // Held (`aria-disabled`, focusable, the caller ignores the click): dimmed as a held Button.
                'aria-disabled:cursor-not-allowed aria-disabled:opacity-40',
                selected
                    ? tone === 'oshi'
                        ? 'bg-semantic-oshi-subtle font-semibold text-semantic-oshi ring-1 ring-inset ring-semantic-oshi'
                        : tone === 'star'
                            ? 'bg-sunken font-semibold text-primary ring-1 ring-inset ring-strong'
                            : 'bg-accent-subtle font-semibold text-accent-strong ring-1 ring-inset ring-accent-border'
                    : 'bg-pill text-secondary hover:text-primary',
                className,
            )}
            {...rest}
        />
    ),
);
Pill.displayName = 'Pill';
