/**
 * The poster text's one source of markup, shared by `PosterText` (which draws it with React) and
 * `useMeasure` (which writes the same markup into a hidden node and measures it), so the measured
 * block is the drawn one: the same classes on the block, the same line breaks, the same marked
 * nickname span (its rule and padding change the block's length) and the same upright-digits span
 * (two digits in one cell, not two sideways glyphs). `posterTextHtml` is, character for character,
 * what `PosterText` renders inside its block (`posterText.test.tsx` pins it). Kept apart from the
 * component so the component file exports only components (fast refresh).
 */
import { cn } from '../../../../utils/classnames';
import { splitNickname } from '../../../messages/utils/nickname';
import { shownNickname } from '../../shared/nicknameMask';
import { uprightDigits } from '../slides/kit/vsplit';
import type { PosterMode } from './fitPoster';

/**
 * The poster text's classes in `mode`: the reading serif at the fitted size, then the column or
 * row pitch and spacing (last, so `cn` keeps them after the size class), light with a shadow on a
 * photo (`dark`) or ink on paper. Columns never wrap. Rows wrap at their box, and a run with no
 * break point (Latin letters) is broken inside it (`break-words`) instead of running past the
 * poster's edge; the measurer's node carries the same classes, so it measures the lines that are
 * drawn. Rows use exact glyph widths (`geometricPrecision`): rounded ones differ with the display
 * scaling, and a row would then wrap at another place in the saved image than on screen.
 */
export function posterTextClass(mode: PosterMode, dark: boolean): string {
    return cn(
        'font-reading font-semibold text-recap-poster-fit',
        dark ? 'text-recap-on-dark text-shadow-recap' : 'text-primary',
        mode === 'vertical'
            ? '[writing-mode:vertical-rl] whitespace-nowrap leading-recap-poster-column tracking-recap-poster-column'
            : 'break-words [text-rendering:geometricPrecision] leading-recap-poster-row tracking-recap-poster-row',
    );
}

/** A 1–2 digit number set upright in one cell of a column. */
export const POSTER_UPRIGHT_CLASS = '[text-combine-upright:all]';
/** One row of horizontal text. */
export const POSTER_ROW_CLASS = 'block';

/** The nickname's mark: a rule beside it in a column, under it in a row; light on a photo, accent on paper. */
export function posterNicknameClass(mode: PosterMode, dark: boolean): string {
    return cn(mode === 'vertical' ? 'border-l-2 py-1' : 'border-b-2 pb-0.5', dark ? 'border-recap-on-dark-strong' : 'border-accent');
}

/** A piece of one drawn line: plain text (the mask included), an upright number, or the marked nickname. */
export interface PosterPiece {
    kind: 'text' | 'upright' | 'nickname';
    text: string;
}

/**
 * One line as drawn: 1–2 digit numbers upright (columns only; a row reads them as they are), then
 * the placeholder as the nickname, marked, or as the mask (`NICKNAME_MASK`), unmarked, when the
 * nickname is blank or hidden ('').
 */
export function posterLinePieces(mode: PosterMode, line: string, nickname: string): PosterPiece[] {
    const marked = nickname.trim() !== '';
    const name = shownNickname(nickname);
    const out: PosterPiece[] = [];
    for (const piece of mode === 'vertical' ? uprightDigits(line) : [line]) {
        if (typeof piece !== 'string') {
            out.push({ kind: 'upright', text: piece.tcy });
            continue;
        }
        for (const part of splitNickname(piece)) {
            if (!part.placeholder) out.push({ kind: 'text', text: part.text });
            else out.push({ kind: marked ? 'nickname' : 'text', text: name });
        }
    }
    return out;
}

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\u00a0/g, '&nbsp;');

/**
 * The markup `PosterText` renders inside its block, as HTML: escaped text, the nickname and
 * upright-digit spans with their classes, `<br>` between columns or a `span.block` per row.
 */
export function posterTextHtml(mode: PosterMode, lines: readonly string[], nickname: string, dark: boolean): string {
    const mark = posterNicknameClass(mode, dark);
    const line = (text: string) => posterLinePieces(mode, text, nickname).map((p) => {
        if (p.kind === 'upright') return `<span class="${POSTER_UPRIGHT_CLASS}">${escapeHtml(p.text)}</span>`;
        if (p.kind === 'nickname') return `<span data-testid="poster-nickname" class="${mark}">${escapeHtml(p.text)}</span>`;
        return escapeHtml(p.text);
    }).join('');
    return mode === 'vertical'
        ? lines.map(line).join('<br>')
        : lines.map((text) => `<span class="${POSTER_ROW_CLASS}">${line(text)}</span>`).join('');
}
