/** Who the multi-member opening shows, and in which order. */
import { hasRecap, type RecapOverview, type RecapOverviewMember } from './api';

/** The members in `star_order` (oshi → the fan's ★ → subscription age; never message volume). */
export function starMembers(overview: RecapOverview): RecapOverviewMember[] {
    const byId = new Map(overview.members.map((m) => [m.member_id, m]));
    return overview.opening.star_order.flatMap((id) => {
        const m = byId.get(id);
        return m ? [m] : [];
    });
}

export function titledMembers(overview: RecapOverview): RecapOverviewMember[] {
    return starMembers(overview).filter((m) => hasRecap(m) && m.title_key);
}

/**
 * Share of a grid cell's height each part of a star takes: the star, then up to two
 * caption lines (her name, the first-message label) at {@link STAR_LINE_HEIGHT}.
 * They sum to at most 1, so a cell never clips its star whatever the member count.
 */
export const STAR_SHARE = 0.4;
export const STAR_LABEL_SHARE = 0.22;
export const STAR_LINE_HEIGHT = 1.2;

/** The largest a star and its captions are drawn, in stage px (a small roster does not fill the stage with one star). */
export const STAR_MAX_PX = 56;
export const STAR_LABEL_MAX_PX = 16;

/** The titles slide lists up to this many titles in one column, more in two. */
export const TITLE_ROWS_ONE_COLUMN = 4;

export interface StarGrid {
    cols: number;
    rows: number;
}

/**
 * Columns and rows for `count` equal stars in the opening's column on the 16:10 stage: about
 * 1.4 times as many columns as rows (names run horizontally), then the fewest columns that
 * still fill those rows, so no row is empty and a small roster stays compact (4 → 2 × 2).
 * `cols * rows >= count` always holds.
 */
export function starGrid(count: number): StarGrid {
    const n = Math.max(1, count);
    const rows = Math.ceil(n / Math.max(3, Math.ceil(Math.sqrt(n * 1.4))));
    return { cols: Math.ceil(n / rows), rows };
}
