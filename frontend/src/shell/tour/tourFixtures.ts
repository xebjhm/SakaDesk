import type { TourStepId } from './steps';

/** Test helpers: jsdom lays nothing out, so visibility and boxes are given by hand. */

/** `checkVisibility()`, which jsdom lacks: false for an element with the `hidden` attribute. */
export function stubVisibility(): void {
    HTMLElement.prototype.checkVisibility = function checkVisibility(this: HTMLElement) { return this.isConnected && !this.hidden; };
}

/** Adds an element with the step's `data-tour` and a box of its own to the body. */
export function anchor(id: TourStepId, opts: { hidden?: boolean; top?: number; width?: number } = {}): HTMLElement {
    const el = document.createElement('div');
    el.dataset.tour = id;
    el.hidden = opts.hidden ?? false;
    const { top = 10, width = 40 } = opts;
    // A removed element has no box.
    el.getBoundingClientRect = () => (el.isConnected ? new DOMRect(10, top, width, 40) : new DOMRect(0, 0, 0, 0));
    document.body.append(el);
    return el;
}
