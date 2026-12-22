import React from 'react';
import { cn } from '../../../utils/classnames';

type PaperGroundProps = { tone?: 'paper' | 'night' } & React.HTMLAttributes<HTMLDivElement> & { 'data-testid'?: string; 'data-service'?: string };

/**
 * A Memories page's ground (DESIGN_SYSTEM "Memories paper"): the warm paper with the group wash at
 * the upper right (an aria-hidden layer under the content; High Contrast hides it through
 * `[data-memories-wash]`). The `night` tone is the night surface with no wash; no page uses it
 * (the radio is a paper page whose header and station wear the night). The page's
 * own flex layout goes in `className`; every other div prop (`ref`, `onKeyDown`) passes through.
 */
export const PaperGround = React.forwardRef<HTMLDivElement, PaperGroundProps>(({ tone = 'paper', className, children, ...rest }, ref) => (
    <div
        ref={ref}
        {...rest}
        data-memories-paper=""
        className={cn('relative isolate', tone === 'night' ? 'bg-memories-night text-memories-night-ink' : 'bg-memories-paper', className)}
    >
        {tone === 'paper' && <div aria-hidden="true" data-memories-wash="" className="pointer-events-none absolute inset-0 -z-10 bg-memories-wash" />}
        {children}
    </div>
));
PaperGround.displayName = 'PaperGround';
