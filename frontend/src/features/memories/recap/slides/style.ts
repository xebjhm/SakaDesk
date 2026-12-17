/** Type classes and the reveal motion of the recap slides (see `common.tsx` for the voices). */
import type React from 'react';

/**
 * A slide's title (app copy): serif display (`font-display`, the UI language's Noto Serif), the
 * heading size, semibold. Never marked `lang="ja"`: it is the app speaking, not her.
 */
export const TITLE_CLASS = 'font-display text-heading font-semibold';

/** `animate-reveal` with an optional stagger, or nothing with reduced motion. */
export function reveal(reducedMotion: boolean, delayMs = 0): { className: string; style?: React.CSSProperties } {
    if (reducedMotion) return { className: '' };
    return {
        className: 'animate-reveal motion-reduce:animate-none',
        style: delayMs ? { animationDelay: `${delayMs}ms`, animationFillMode: 'both' } : undefined,
    };
}

/**
 * Holds a slide's CSS animations while the player is paused (Space or the pause button), so a
 * scroll, a fall or a reveal never runs on behind a paused story. Merge it into the element's style.
 */
export function playState(paused: boolean): React.CSSProperties {
    return { animationPlayState: paused ? 'paused' : 'running' };
}

/** `reveal` that also holds while paused. */
export function heldReveal(reducedMotion: boolean, paused: boolean, delayMs = 0): { className: string; style?: React.CSSProperties } {
    const r = reveal(reducedMotion, delayMs);
    if (reducedMotion) return r;
    return { className: r.className, style: { ...r.style, ...playState(paused) } };
}

/**
 * A CSS animation's timing on a slide with the gallery's fixed time (`useSlideClockAt`): none when
 * calm (still, reduced motion: the element is drawn without its animation class); at a fixed time
 * `at` the animation is held at that moment; else it starts after `delayMs`, held by Pause.
 * (The letter keeps its own copy of this rule in `Letter.tsx`.)
 */
export function heldAt(calm: boolean, paused: boolean, at: number | null, delayMs: number): React.CSSProperties | undefined {
    if (calm) return undefined;
    if (at !== null) return { animationDelay: `${delayMs - at}ms`, animationPlayState: 'paused' };
    return { animationDelay: `${delayMs}ms`, ...playState(paused) };
}
