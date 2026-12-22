/**
 * The personal poster's fit (posters spec §4). No line is cut and nothing overflows: the ladder
 * steps the type down for the whole poster first, then lets a line wrap to two rows (dropping
 * that entry's note). The step is a number the page logs. Pure; widths are measured by an
 * injected function in export units (1080 wide).
 */
import { dlen } from '../slides/kit/text';
import { plain, type PersonalCopy } from './personalCopy';
import { SLOPE, entryPoint, roomAt } from './slope';

export type TextMeasure = (text: string, size: number) => number;

/** Display width (ems, `dlen`) × size: the estimate the member poster uses too. */
export const estimateText: TextMeasure = (text, size) => dlen(text, '') * size;

export const SCALES = [1, 0.94, 0.88, 0.82, 0.76, 0.7, 0.64, 0.58] as const;
/** The estimate keeps 8 % of each width free; a wrapped line fills its two rows to 90 %. */
const FILL = 0.92;
const WRAP_FILL = 0.9;
/** Free space between one entry's block and the next entry's line. */
const ROW_GAP = 4;

export interface FitInput {
    title: string[];
    lines: string[];
    notes: (string | null)[];
    dates: string[];
    /** The footnote: one line across the foot (920 wide), scaled with the poster. */
    foot: string | null;
}

export interface PersonalFit {
    /** `w * SCALES.length + i` (0-15): scale `i`, wrapping allowed when `w` is 1. */
    step: number;
    scale: number;
    /** Per entry: drawn on two rows (its note dropped). */
    wrapped: boolean[];
    fits: boolean;
}

export function fitInput(copy: PersonalCopy): FitInput {
    return {
        title: copy.title.map(plain),
        lines: copy.entries.map((e) => plain(e.line)),
        notes: copy.entries.map((e) => (e.note ? plain(e.note) : null)),
        dates: copy.entries.map((e) => e.date),
        foot: copy.foot,
    };
}

function tryStep(input: FitInput, scale: number, wrap: boolean, measure: TextMeasure): boolean[] | null {
    const { SIZE, LH, TITLE } = SLOPE;
    if (input.title.some((row) => measure(row, SIZE.title * scale) > TITLE.w * FILL)) return null;
    if (input.foot !== null && measure(input.foot, SIZE.foot * scale) > (SLOPE.W - 2 * SLOPE.FOOT.side) * FILL) return null;
    const n = input.lines.length;
    const line = SIZE.line * scale;
    const note = SIZE.note * scale;
    const rowH = line * LH.line;
    const wrapped: boolean[] = [];
    for (let i = 0; i < n; i += 1) {
        const p = entryPoint(i, n);
        const room = roomAt(p.x) * FILL;
        const w = measure(input.lines[i], line);
        const two = w > room;
        if (two && (!wrap || w > 2 * room * WRAP_FILL)) return null;
        if (measure(input.dates[i], SIZE.date * scale) > SLOPE.DATE_W * FILL) return null;
        const hasNote = !two && input.notes[i] !== null;
        if (hasNote && measure(input.notes[i]!, note) > room) return null;
        const h = (two ? 2 : 1) * rowH + (hasNote ? note * LH.note : 0);
        const bottom = p.y - rowH / 2 + h;
        const limit = i === 0 ? SLOPE.FOOT_TOP : entryPoint(i - 1, n).y - rowH / 2 - ROW_GAP;
        if (bottom > limit) return null;
        wrapped.push(two);
    }
    return wrapped;
}

export function fitPersonal(input: FitInput, measure: TextMeasure = estimateText): PersonalFit {
    for (const wrap of [false, true]) {
        for (let i = 0; i < SCALES.length; i += 1) {
            const wrapped = tryStep(input, SCALES[i], wrap, measure);
            if (wrapped) return { step: (wrap ? SCALES.length : 0) + i, scale: SCALES[i], wrapped, fits: true };
        }
    }
    // Nothing fits: the last step, every line that is too wide on two rows.
    const scale = SCALES[SCALES.length - 1];
    const n = input.lines.length;
    const wrapped = input.lines.map((l, i) => measure(l, SLOPE.SIZE.line * scale) > roomAt(entryPoint(i, n).x) * FILL);
    return { step: 2 * SCALES.length - 1, scale, wrapped, fits: false };
}
