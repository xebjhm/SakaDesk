/**
 * Where the Title page, Year map and Twelve months styles place their blocks (posters spec §3), in
 * poster px (448 × 560, `POSTER`). Every block ends above the foot: `FOOT_TOP.bars` (`POSTER.FOOT`)
 * for a style with the weekly bars, `FOOT_TOP.plain` without them (the bars' 12 px gap and 22 px
 * lifted). The gallery's shooter checks each block against the foot it draws (`--poster-style`).
 */
import { POSTER } from '../fitPoster';

export const FOOT_TOP = { bars: POSTER.FOOT, plain: POSTER.FOOT + 34 } as const;

export const TITLE = {
    PHOTO_H: 325, EYEBROW_Y: 341, YEAR_Y: 357, FACTS_X: 168, FACTS_Y: 362, FACTS_W: 254, LINE_Y: 428,
} as const;

export const MAP = {
    EYEBROW_Y: 28, YEAR_Y: 44, GRID_Y: 96, ROW: 15, CELL: 10, LABEL_W: 24, NOTE_GAP: 10, PINS_Y: 312, PIN_W: 124, PIN_GAP: 12,
} as const;

export const TWELVE = {
    EYEBROW_Y: 28, YEAR_Y: 44, GRID_Y: 92, TILE_W: 93, TILE_H: 84, COL: 101, ROW: 110, COLS: 4,
} as const;
