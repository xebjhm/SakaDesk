import React from 'react';
import { cn } from '../../../utils/classnames';

type PaperTileProps = { locked?: boolean } & React.HTMLAttributes<HTMLDivElement>;

/**
 * A tile on the paper (DESIGN_SYSTEM "Memories paper"): white, a hairline, the card radius, no
 * shadow. A locked or parked tile is dashed and transparent (its border is kept in High Contrast).
 */
export const PaperTile = React.forwardRef<HTMLDivElement, PaperTileProps>(({ locked = false, className, ...rest }, ref) => (
    <div
        ref={ref}
        className={cn('rounded-card border', locked ? 'border-dashed border-memories-silhouette bg-transparent' : 'border-memories-paper bg-card', className)}
        {...rest}
    />
));
PaperTile.displayName = 'PaperTile';
