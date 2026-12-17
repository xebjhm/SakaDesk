/** Whether the slide an element sits on is dark: `SlideFrame` provides it, the kit reads it. */
import { createContext, useContext } from 'react';

export const SlideDarkContext = createContext(false);

/** Whether the slide this element sits on is dark (white ink). False outside a `SlideFrame`. */
export function useSlideDark(): boolean {
    return useContext(SlideDarkContext);
}
