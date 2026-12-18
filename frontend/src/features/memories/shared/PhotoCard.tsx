import React from 'react';
import { cn } from '../../../utils/classnames';

/** The fixed tilts a photo card takes by index (no motion; the same photo always leans the same way). */
export const PHOTO_TILTS = ['-rotate-3', 'rotate-2', '-rotate-1', 'rotate-3', '-rotate-2', 'rotate-1'] as const;

interface PhotoCardProps {
    index?: number;
    className?: string;
    children: React.ReactNode;
}

/** A photo laid on the paper: a paper border, the polaroid shadow and a fixed tilt by index. */
export const PhotoCard: React.FC<PhotoCardProps> = ({ index = 0, className, children }) => (
    <span
        data-testid="photo-card"
        className={cn('inline-block rounded-sm bg-memories-paper p-2 shadow-memories-polaroid', PHOTO_TILTS[index % PHOTO_TILTS.length], className)}
    >
        {children}
    </span>
);
