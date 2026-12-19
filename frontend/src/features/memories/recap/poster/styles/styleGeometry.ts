/**
 * Where the Title page, Year map and Twelve months styles place their blocks (posters spec §3), in
 * poster px (448 × 560). Every block ends above the foot (top `POSTER.FOOT` = 430 with the weekly
 * bars, 464 without them: the bars' 12 px gap and 22 px lifted). The gallery's shooter checks each
 * block against the foot it draws (`--poster-style`).
 */

export const TITLE = {
    PHOTO_H: 325, EYEBROW_Y: 341, YEAR_Y: 357, FACTS_X: 168, FACTS_Y: 362, FACTS_W: 254, LINE_Y: 428,
} as const;

/**
 * The Year map: a month row is `ROW` tall (the cells stay `CELL` px squares, `GAP` apart, after a
 * `LABEL_W` label), so twelve rows are 216 px (96 to 312); the footnote sits `NOTE_GAP` under the
 * grid and is `NOTE_H` tall; the pin cards (`PIN_W` wide, `PIN_GAP` apart) start `PINS_GAP` under it.
 * A card's labels are clamped to `PIN_LINES` rows (`line-clamp-4`, as the slide's pin note), so the
 * longest card ends at about 461 px, above the foot's 464.
 */
export const MAP = {
    EYEBROW_Y: 28, YEAR_Y: 44, GRID_Y: 96, ROW: 18, CELL: 10, GAP: 2, LABEL_W: 24, NOTE_GAP: 10, NOTE_H: 16, PINS_GAP: 14, PIN_W: 124, PIN_GAP: 12,
    PIN_LINES: 4,
} as const;

/** Where the grid of `rows` month rows ends, the footnote starts and the pin cards start (poster px). */
export const mapGridBottom = (rows: number): number => MAP.GRID_Y + rows * MAP.ROW;
export const mapNoteTop = (rows: number): number => mapGridBottom(rows) + MAP.NOTE_GAP;
export const mapPinsTop = (rows: number): number => mapNoteTop(rows) + MAP.NOTE_H + MAP.PINS_GAP;

export const TWELVE = {
    EYEBROW_Y: 28, YEAR_Y: 44, GRID_Y: 92, TILE_W: 93, TILE_H: 84, COL: 101, ROW: 110, COLS: 4,
} as const;
