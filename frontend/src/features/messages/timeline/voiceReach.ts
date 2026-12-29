/**
 * How far (px) outside the chat list's view, above or below, the row of a playing voice may be
 * before the voice is stopped (MessageList's voice keeper). The distance is taken from the row
 * heights the list knows ({@link voiceDistance}), so in practice it is about 800 px: a row the
 * list has not measured counts with an estimated height, and after rows were inserted above, the
 * heights stay with their old positions until the list measures again.
 */
export const PLAYING_VOICE_REACH_PX = 800;

/** A run of neighbouring rows with the same height, as react-virtuoso's `getState` gives them. */
export interface RowSizeRange { startIndex: number; endIndex: number; size: number }

/**
 * How far (px) a row lies outside the view: from its nearest edge to the view's nearest edge,
 * 0 or less when it touches the view. Null when `ranges` do not reach the row.
 *
 * `ranges` start at index 0 in ascending order and `flatIndex` is an index of the same kind: in a
 * grouped list both count the group headers. The view is the scroller's box; the date header
 * stuck on top of it is not taken off.
 */
export function voiceDistance(ranges: readonly RowSizeRange[], flatIndex: number, scrollTop: number, viewHeight: number): number | null {
    let top = 0;
    for (const { startIndex, endIndex, size } of ranges) {
        if (flatIndex <= endIndex) {
            top += (flatIndex - startIndex) * size;
            return Math.max(scrollTop - (top + size), top - (scrollTop + viewHeight));
        }
        top += (endIndex - startIndex + 1) * size;
    }
    return null;
}
