/**
 * Which keys a player's window shortcuts take, by where the key was typed and how that control got
 * focus: a clicked control is where the mouse happened to be, a control reached with the keyboard is
 * one the user is working with.
 */

const FIELD_OR_MENU = '[role="menu"], input:not([type="range"]), textarea, select, [contenteditable=""], [contenteditable="true"]';

/** The control focused by the mouse, recorded at focus time: Chromium turns `:focus-visible` on at the next key. */
let pointerFocused: EventTarget | null = null;

document.addEventListener('focusin', (e) => {
    const el = e.target;
    pointerFocused = el instanceof Element && !el.matches(':focus-visible') ? el : null;
}, true);
// A click on the control that already has keyboard focus fires no `focusin`.
document.addEventListener('pointerdown', (e) => {
    const active = document.activeElement;
    if (active && e.target instanceof Node && active.contains(e.target)) pointerFocused = active;
}, true);

/** The players' own seek and volume ranges (kept here, not in the markup). */
const playerSliders = new WeakSet<Element>();

/** `ref` of a player's seek or volume range. */
export function markPlayerSlider(el: HTMLInputElement | null): void {
    if (el) playerSliders.add(el);
}

/** True when `el` is a player's slider that only the mouse focused: its arrows are still the player's. */
export function isClickedPlayerSlider(el: Element): boolean {
    return playerSliders.has(el) && isPointerFocused(el);
}

/** True when `el` has the focus a mouse click gave it. */
export function isPointerFocused(el: EventTarget | null): boolean {
    return el !== null && el === pointerFocused && el === document.activeElement;
}

/**
 * True when `key`, typed in `el`, is not for the player in `box`: a text field or menu, a range that
 * is not the player's own slider (`markPlayerSlider`), or an arrow on its own slider while the
 * keyboard put focus there (the slider then steps natively, and the player does nothing).
 */
export function leavesKeyToField(el: Element | null, key: string, box: Element | null): boolean {
    if (!el) return false;
    if (el.closest(FIELD_OR_MENU)) return true;
    if (!el.matches('input[type="range"]')) return false;
    if (!playerSliders.has(el) || !box?.contains(el)) return true;
    return key.startsWith('Arrow') && !isPointerFocused(el);
}
