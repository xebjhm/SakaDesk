/**
 * One of her photos on the stage, cropped like the reference (`object-fit: cover`, the focus from
 * {@link objectPosition}). Photo and placeholder fill their box (`h-full w-full`) unless
 * `className` sizes them. No photo, or one that fails to load, leaves the image-off mark in its
 * place, so the composition keeps its shape: on a paper card on a light frame, and on the frame's
 * own ground on a dark one (so white text over the photo stays readable). A failed load leaves a
 * `recap_play` `photo_error` breadcrumb with the slide's key (from the frame) and nothing else,
 * once per failed URL per mount (revisiting the slide logs again); no photo at all is not a failure.
 */
import React, { useRef, useState } from 'react';
import { ImageOff } from 'lucide-react';
import { cn } from '../../../../../utils/classnames';
import type { RecapPhoto } from '../../api';
import { logRecapPlay } from '../../../memoriesLog';
import { objectPosition } from './objpos';
import { useSlideDark, useSlideKey } from './slideContext';

interface StagePhotoProps {
    photo: RecapPhoto | null;
    /** The box the photo fills, in design px (for the face focus). */
    boxW: number;
    boxH: number;
    /** Where her face should land in the box (fractions); see {@link objectPosition}. */
    fx?: number;
    fy?: number;
    /** Placement and size on the grid (`absolute left-[78px] … h-[200px] w-[190px]`), shared by the placeholder; the box by default. */
    className?: string;
}

/** A decorative photo (`alt=""`): her words and the narration carry the meaning. */
export const StagePhoto: React.FC<StagePhotoProps> = ({ photo, boxW, boxH, fx, fy, className }) => {
    // The URL that failed: a new photo gets its own try.
    const [failed, setFailed] = useState<string | null>(null);
    const slideKey = useSlideKey();
    const dark = useSlideDark();
    // URLs already reported in this mount: one breadcrumb per failed URL, however often it is drawn again.
    const reported = useRef(new Set<string>());
    const onError = (url: string) => {
        setFailed(url);
        if (reported.current.has(url)) return;
        reported.current.add(url);
        logRecapPlay('photo_error', slideKey ? { key: slideKey } : {});
    };
    if (!photo || failed === photo.media_url) {
        return (
            <div data-testid="stage-photo-placeholder" className={cn('flex h-full w-full items-center justify-center', dark ? 'text-recap-on-dark-mid' : 'bg-memories-paper text-muted', className)}>
                <ImageOff aria-hidden="true" className="h-10 w-10" />
            </div>
        );
    }
    return (
        <img
            data-testid="stage-photo"
            src={photo.media_url}
            alt=""
            decoding="async"
            draggable={false}
            onError={() => onError(photo.media_url)}
            className={cn('h-full w-full object-cover', className)}
            style={{ objectPosition: objectPosition(photo, boxW, boxH, fx, fy) }}
        />
    );
};
