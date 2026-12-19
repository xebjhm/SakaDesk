/**
 * The root of every recap 2.0 slide: the whole 1280 × 800 layer in one background, with the ink
 * that reads on it. A dark ground (night, black) switches the kit's text and marks to their
 * light forms through `useSlideDark`, and `StagePhoto` names the slide in its breadcrumb through
 * `useSlideKey` (`slideContext.ts`).
 */
import React, { useMemo } from 'react';
import { cn } from '../../../../../utils/classnames';
import { SlideContext } from './slideContext';

export type SlideVariant = 'paper' | 'warm' | 'you' | 'day' | 'night' | 'letter' | 'black';

// Full class names so Tailwind's scanner sees them.
const BACKGROUND: Record<SlideVariant, string> = {
    paper: 'bg-memories-paper',
    warm: 'bg-recap-warm',
    you: 'bg-recap-you',
    day: 'bg-recap-day',
    night: 'bg-recap-night',
    letter: 'bg-recap-letter',
    black: 'bg-recap-black',
};

/** The grounds whose ink is white (Ref §A.7 `.dark`); the day sky darkens only behind its chart. */
const DARK: ReadonlySet<SlideVariant> = new Set(['night', 'black']);

interface SlideFrameProps {
    variant: SlideVariant;
    /** The slide's key (`data-slide-key`, for tests and screenshots). */
    slideKey: string;
    className?: string;
    children: React.ReactNode;
}

/** The slide's 1280 × 800 ground; children are placed on it in design px. */
export const SlideFrame: React.FC<SlideFrameProps> = ({ variant, slideKey, className, children }) => {
    const dark = DARK.has(variant);
    const context = useMemo(() => ({ dark, slideKey }), [dark, slideKey]);
    return (
        <SlideContext.Provider value={context}>
            <div
                data-testid="slide-frame"
                data-slide-key={slideKey}
                data-variant={variant}
                data-dark={String(dark)}
                className={cn(
                    'absolute inset-0 h-[800px] w-[1280px] overflow-hidden',
                    BACKGROUND[variant],
                    dark ? 'text-recap-on-dark' : 'text-primary',
                    className,
                )}
            >
                {children}
            </div>
        </SlideContext.Provider>
    );
};
