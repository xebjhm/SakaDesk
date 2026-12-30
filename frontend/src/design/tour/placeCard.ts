import type { Rect } from './useTargetRect';

export type CardSide = 'right' | 'left' | 'bottom' | 'top' | 'center';

interface Size { width: number; height: number }

/** Smallest distance between the card and the window's edge, px. */
const MARGIN = 12;

/** `start` moved so that a `size` long card keeps the margin at both ends of `extent`. */
const clamp = (start: number, size: number, extent: number) =>
    Math.max(MARGIN, Math.min(start, extent - size - MARGIN));

/**
 * Where the tour card goes, in window px: `gap` px beside the target on the first side with room
 * (right, left, bottom, top), centred on it and kept `MARGIN` inside the window. When no side has
 * room for the gap, the card may come closer to the target. When none has room at all it stays
 * inside the window and covers part of the target, on the side where it reaches over it least.
 * Without a target it is centred in the window.
 */
export function placeCard(
    target: Rect | null, card: Size, viewport: Size, gap = 12,
): { side: CardSide; top: number; left: number } {
    if (!target) {
        return {
            side: 'center',
            top: clamp((viewport.height - card.height) / 2, card.height, viewport.height),
            left: clamp((viewport.width - card.width) / 2, card.width, viewport.width),
        };
    }
    const right = target.left + target.width;
    const bottom = target.top + target.height;
    const middleTop = target.top + (target.height - card.height) / 2;
    const middleLeft = target.left + (target.width - card.width) / 2;
    // `spare`: the room left on that side once the card and the margin are in it (negative: too little).
    const sides = [
        { side: 'right', spare: viewport.width - right - card.width - MARGIN, top: middleTop, left: right + gap },
        { side: 'left', spare: target.left - card.width - MARGIN, top: middleTop, left: target.left - gap - card.width },
        { side: 'bottom', spare: viewport.height - bottom - card.height - MARGIN, top: bottom + gap, left: middleLeft },
        { side: 'top', spare: target.top - card.height - MARGIN, top: target.top - gap - card.height, left: middleLeft },
    ] as const;
    const best = sides.find((s) => s.spare >= gap)
        ?? sides.find((s) => s.spare >= 0)
        ?? sides.reduce((a, b) => (b.spare > a.spare ? b : a));
    return {
        side: best.side,
        top: clamp(best.top, card.height, viewport.height),
        left: clamp(best.left, card.width, viewport.width),
    };
}
