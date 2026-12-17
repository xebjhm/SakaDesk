import React, { useRef } from 'react';
import { useStageScale } from './useStageScale';

interface RecapStageProps {
    /** The slide on the stage (`data-slide`, for tests and the shooter). */
    slideKey: string;
    paused: boolean;
    reducedMotion: boolean;
    /** The slide is dark (white ink). */
    dark?: boolean;
    /** The stage's accessible name. */
    label?: string;
    /**
     * App chrome (step zones, the progress bar, Pause, Close): inside the box but off the scaled
     * layer, at app size. It may place itself on the grid with `calc(<design px> * var(--recap-scale))`.
     */
    chrome?: React.ReactNode;
    /** What is drawn on the 1280 × 800 layer, in design px. */
    children: React.ReactNode;
}

/**
 * The recap 2.0 stage: a 16:10 box as large as fits its pane, holding a fixed 1280 × 800 layer
 * that one `scale()` fits to the box, so a slide composed in design px looks the same at every
 * pane size. The scale is written as `--recap-scale` on the box: it sizes the box and the
 * layer, and chrome can use it to line up with the grid. The layer lets clicks through; a
 * slide's own control opts in with `pointer-events-auto`.
 */
export const RecapStage: React.FC<RecapStageProps> = ({ slideKey, paused, reducedMotion, dark = false, label, chrome, children }) => {
    const fitRef = useRef<HTMLDivElement>(null);
    const scale = useStageScale(fitRef);
    return (
        <div ref={fitRef} data-testid="recap-fit" className="flex h-full min-h-0 w-full min-w-0 items-center justify-center">
            <section
                data-testid="recap-stage"
                data-slide={slideKey}
                data-paused={paused ? 'true' : 'false'}
                data-reduced-motion={reducedMotion ? 'true' : 'false'}
                data-dark={dark ? 'true' : 'false'}
                aria-label={label}
                aria-roledescription="carousel"
                style={{ '--recap-scale': String(scale) } as React.CSSProperties}
                className="relative aspect-[16/10] w-[calc(1280px*var(--recap-scale))] shrink-0 overflow-hidden rounded-xl bg-memories-paper shadow-sheet"
            >
                <div
                    data-testid="recap-layer"
                    // No `will-change`: Chromium then rasterises the scaled text at its final size.
                    style={{ transform: 'translate(-50%, -50%) scale(var(--recap-scale))' }}
                    className="pointer-events-none absolute left-1/2 top-1/2 z-20 h-[800px] w-[1280px] origin-center"
                >
                    {children}
                </div>
                {chrome}
            </section>
        </div>
    );
};
