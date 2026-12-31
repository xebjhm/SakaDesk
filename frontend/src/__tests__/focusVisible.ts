import { vi } from 'vitest';

/**
 * Pins `el.matches(':focus-visible')` for the focused element: `true` as after a keyboard focus,
 * `false` as after a mouse click (Chromium focuses a clicked button, but not focus-visibly). The
 * players only ever ask `matches(':focus-visible')`; jsdom infers it from its own event
 * bookkeeping, so tests state the modality they mean. Undo with `vi.restoreAllMocks()`. It may be
 * called again in one test to change the modality: the real `matches` is kept from module load.
 */
const original = Element.prototype.matches;

export function mockFocusVisible(keyboard: boolean) {
    return vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, selector: string) {
        if (selector === ':focus-visible') return keyboard && this === document.activeElement;
        return original.call(this, selector);
    });
}
