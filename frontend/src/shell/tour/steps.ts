export type TourStepId = 'welcome' | 'groups' | 'features' | 'search' | 'search_filters'
    | 'chat_menu' | 'favorite' | 'sync' | 'settings';

/** What must be showing for a step's target to exist: the search dialog, or the group's Messages. */
export type TourStepNeed = 'none' | 'search' | 'messages';

/** The tour's steps, in order. */
export const TOUR_STEPS: readonly { id: TourStepId; needs: TourStepNeed }[] = [
    { id: 'welcome', needs: 'none' },
    { id: 'groups', needs: 'none' },
    { id: 'features', needs: 'none' },
    { id: 'search', needs: 'none' },
    { id: 'search_filters', needs: 'search' },
    { id: 'chat_menu', needs: 'messages' },
    { id: 'favorite', needs: 'messages' },
    { id: 'sync', needs: 'messages' },
    { id: 'settings', needs: 'none' },
];

/** Rendered with a box of its own; a feature kept mounted behind another one is not. */
export function isTargetVisible(el: HTMLElement): boolean {
    const { width, height } = el.getBoundingClientRect();
    return width > 0 && height > 0 && el.checkVisibility({ visibilityProperty: true });
}

/** At least partly inside the window's height (a chat also renders messages it has scrolled past). */
function isInWindow(el: HTMLElement): boolean {
    const { top, bottom } = el.getBoundingClientRect();
    return bottom > 0 && top < window.innerHeight;
}

/** Whether `el` can be the lit element of step `id`: visible, and for `favorite` also inside the window. */
export function isTargetFor(id: TourStepId, el: HTMLElement): boolean {
    return isTargetVisible(el) && (id !== 'favorite' || isInWindow(el));
}

/** The open chat's messages are still loading (`MessagesFeature` marks its timeline). */
export const isChatLoading = (): boolean => document.querySelector('[data-chat-loading]') !== null;

/** How much of `el`'s height lies inside the window. */
function heightInWindow(el: HTMLElement): number {
    const { top, bottom } = el.getBoundingClientRect();
    return Math.min(bottom, window.innerHeight) - Math.max(top, 0);
}

/**
 * The element a step lights: its first visible `data-tour` anchor, or for `favorite`, which every
 * message carries, the one that shows the most of itself inside the window (the later one on a
 * tie), so a message that only peeks in at an edge is not the one lit. Null when there is none,
 * and always for `welcome`, which lights nothing.
 */
export function findTarget(id: TourStepId): HTMLElement | null {
    if (id === 'welcome') return null;
    const visible = Array.from(document.querySelectorAll<HTMLElement>(`[data-tour="${id}"]`)).filter((el) => isTargetFor(id, el));
    if (id !== 'favorite') return visible[0] ?? null;
    return visible.reduce<HTMLElement | null>((best, el) => (best === null || heightInWindow(el) >= heightInWindow(best) ? el : best), null);
}
