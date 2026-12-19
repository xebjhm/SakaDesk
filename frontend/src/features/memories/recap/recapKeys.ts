/**
 * Keys belong to the player (or the poster page) only when nothing else wants them: the key is
 * aimed at the page body (or the window) or inside `root` (the player, the poster page), and it is
 * not a held (repeating) key, a field, an IME, a dialog or a menu. Space on a focused button is
 * the button's own (it clicks natively), so it never also toggles pause; Space in a slide's
 * scrolling region (`data-recap-scroll`, the letter too long to fit) scrolls it. The other scroll
 * keys (↑ ↓, Page Up / Down, Home, End) are never the player's, so they reach the region as they
 * are.
 */
export function keyIsOurs(e: KeyboardEvent, root: Element | null): boolean {
    if (e.defaultPrevented || e.repeat || e.isComposing || e.altKey || e.ctrlKey || e.metaKey) return false;
    const el = e.target instanceof Element ? e.target : null;
    if (el) {
        // Only keys aimed at nothing in particular (the body) or at the player itself. A focused
        // widget elsewhere (a tab list, a slider, a listbox) keeps its own Arrow / Space / Esc.
        const atPage = el === document.body || el === document.documentElement;
        if (!atPage && !root?.contains(el)) return false;
        if ((el as HTMLElement).isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName)) return false;
        if (el.closest('[role="dialog"], [role="menu"]')) return false;
        // Space presses a focused button, unless the button is blocked (`aria-disabled`: a slide's
        // call button while the recap is paused), where it still pauses and resumes the recap.
        if ((e.key === ' ' || e.key === 'Spacebar') && el.closest('button:not([aria-disabled="true"]), [data-recap-scroll]')) return false;
    }
    if (e.key === 'Escape' && document.querySelector('[role="menu"]') !== null) return false;
    return document.querySelector('[aria-modal="true"]') === null;
}
