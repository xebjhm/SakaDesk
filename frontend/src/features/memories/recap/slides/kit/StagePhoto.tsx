/**
 * One of her photos on the stage, cropped like the reference (`object-fit: cover`, the focus from
 * {@link objectPosition}). No photo, or one that fails to load, leaves a paper card with the
 * image-off mark in its place, so the composition keeps its shape.
 */
import React, { useState } from 'react';
import { ImageOff } from 'lucide-react';
import { cn } from '../../../../../utils/classnames';
import type { RecapPhoto } from '../../api';
import { objectPosition } from './objpos';

interface StagePhotoProps {
    photo: RecapPhoto | null;
    /** The box the photo fills, in design px (for the face focus). */
    boxW: number;
    boxH: number;
    /** Where her face should land in the box (fractions); see {@link objectPosition}. */
    fx?: number;
    fy?: number;
    /** Placement and size on the grid (`absolute left-[78px] … h-[200px] w-[190px]`), shared by the placeholder. */
    className?: string;
}

/** A decorative photo (`alt=""`): her words and the narration carry the meaning. */
export const StagePhoto: React.FC<StagePhotoProps> = ({ photo, boxW, boxH, fx, fy, className }) => {
    // The URL that failed: a new photo gets its own try.
    const [failed, setFailed] = useState<string | null>(null);
    if (!photo || failed === photo.media_url) {
        return (
            <div data-testid="stage-photo-placeholder" className={cn('flex items-center justify-center bg-memories-paper text-muted', className)}>
                <ImageOff aria-hidden="true" className="h-10 w-10" />
            </div>
        );
    }
    return (
        <img
            data-testid="stage-photo"
            src={photo.media_url}
            alt=""
            draggable={false}
            onError={() => setFailed(photo.media_url)}
            className={cn('object-cover', className)}
            style={{ objectPosition: objectPosition(photo, boxW, boxH, fx, fy) }}
        />
    );
};
