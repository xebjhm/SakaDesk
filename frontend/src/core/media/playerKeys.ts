/**
 * Which keys a player's window shortcuts take, by where the key was typed and how that control got
 * focus: a clicked control is where the mouse happened to be, a control reached with the keyboard is
 * one the user is working with.
 */

const FIELD_OR_MENU = '[role="menu"], input:not([type="range"]), textarea, select, [contenteditable=""], [contenteditable="true"]';

/** The keys a range input acts on itself. */
const RANGE_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown']);

// Tracked here, not read from `:focus-visible`: Chromium turns that on for the focused element at
// the first key pressed, however it got focus.
let byPointer = false; // the last mouse press or Tab was a mouse press
let pointerFocused: EventTarget | null = null; // the element that got focus that way

document.addEventListener('pointerdown', (e) => {
    byPointer = true;
    // A press on the element that already has focus fires no `focusin`.
    const active = document.activeElement;
    if (active && e.target instanceof Node && active.contains(e.target)) pointerFocused = active;
}, true);
document.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab') return;
    byPointer = false;
    pointerFocused = null;
}, true);
// Focus a script moves after a press (a closed menu's trigger) counts as the mouse's.
document.addEventListener('focusin', (e) => { pointerFocused = byPointer ? e.target : null; }, true);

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

/** True when `el` has focus and got it from a mouse press, with no Tab since. */
export function isPointerFocused(el: EventTarget | null): boolean {
    return el !== null && el === pointerFocused && el === document.activeElement;
}

/**
 * True when `key`, typed in `el`, is not for the player in `box`: a text field or menu, a range that
 * is not the player's own slider (`markPlayerSlider`), or one of the range's own keys (arrows, Home,
 * End, Page Up / Down) on its own slider the mouse did not focus (the slider then steps natively).
 */
export function leavesKeyToField(el: Element | null, key: string, box: Element | null): boolean {
    if (!el) return false;
    if (el.closest(FIELD_OR_MENU)) return true;
    if (!el.matches('input[type="range"]')) return false;
    if (!playerSliders.has(el) || !box?.contains(el)) return true;
    return RANGE_KEYS.has(key) && !isPointerFocused(el);
}
