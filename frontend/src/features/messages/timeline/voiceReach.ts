/**
 * How far (px) behind the scroll the chat list keeps rows mounted while a voice plays in the room.
 * A voice stops when its row is unmounted, so this is the furthest it can be scrolled away and
 * still play; KEEP_BEHIND_SCROLL says where the list keeps fewer rows.
 */
export const PLAYING_VOICE_REACH_PX = 800;

/**
 * The chat list's `overscan` while a voice plays in the room (MessageList). What GroupedVirtuoso
 * 4.18 does with it (probe facts 7-10, e2e/probe/grouped-virtuoso.spec.ts):
 * - it picks its rows again only when a scroll leaves the rendered rows short of an edge of the
 *   view; it then keeps the rows up to PLAYING_VOICE_REACH_PX behind the scroll and renders
 *   nothing extra ahead, so a row is unmounted at the first pick after it got further away;
 * - changing the value mounts and unmounts nothing by itself;
 * - above the view it renders no row of a day before the one whose date header is stuck on top:
 *   after a scroll down, rows are kept back to the start of that day at most.
 * One object, so the list gets the same value on every render.
 *
 * A row that stays mounted stays as it was left: from the moment a voice plays until no voice plays
 * and no row is kept outside the list's box any more, MessageList tells no mounted row to
 * collapse its transcript or translation, also not a row hidden behind the date header. A panel
 * then ends with its row, when the list unmounts it.
 */
export const KEEP_BEHIND_SCROLL = { main: 0, reverse: PLAYING_VOICE_REACH_PX };
