/**
 * What the kit knows about the slide an element sits on: `SlideFrame` provides it, the kit's
 * pieces read it, so a slide passes nothing extra to them.
 */
import { createContext, useContext } from 'react';

export interface SlideContextValue {
    /** The ground is dark (white ink). */
    dark: boolean;
    /** The slide's key, for breadcrumbs; null outside a `SlideFrame`. */
    slideKey: string | null;
}

export const SlideContext = createContext<SlideContextValue>({ dark: false, slideKey: null });

/** Whether the slide this element sits on is dark (white ink). False outside a `SlideFrame`. */
export function useSlideDark(): boolean {
    return useContext(SlideContext).dark;
}

/** The key of the slide this element sits on, or null outside a `SlideFrame`. */
export function useSlideKey(): string | null {
    return useContext(SlideContext).slideKey;
}
