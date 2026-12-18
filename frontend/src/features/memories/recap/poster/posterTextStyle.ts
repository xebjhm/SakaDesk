/**
 * The poster text's classes and its text-only markup, shared by `PosterText` (which draws it) and
 * `useMeasure` (which measures it in a hidden node), so the measured block is the drawn one. Kept
 * apart from the component so the component file exports only components (fast refresh).
 */
import { cn } from '../../../../utils/classnames';
import { splitNickname } from '../../../messages/utils/nickname';
import { shownNickname } from '../../shared/nicknameMask';
import { POSTER, type PosterMode } from './fitPoster';

/**
 * The poster text's classes in `mode`: the reading serif at the fitted size, then the column or
 * row pitch and spacing (last, so `cn` keeps them after the size class), light with a shadow on a
 * photo (`dark`) or ink on paper.
 */
export function posterTextClass(mode: PosterMode, dark: boolean): string {
    return cn(
        'font-reading font-semibold text-recap-poster-fit',
        dark ? 'text-recap-on-dark text-shadow-recap' : 'text-primary',
        mode === 'vertical'
            ? '[writing-mode:vertical-rl] whitespace-nowrap leading-recap-poster-column tracking-recap-poster-column'
            : 'leading-recap-poster-row tracking-recap-poster-row',
    );
}

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * The lines as text-only markup for the measuring node: escaped, the placeholder as the drawn name
 * (`shownNickname`), `<br>` between columns, or a `div` per row as wide as the poster's inner width.
 */
export function posterTextHtml(mode: PosterMode, lines: readonly string[], nickname: string): string {
    const name = shownNickname(nickname);
    const text = (line: string) => escapeHtml(splitNickname(line).map((p) => (p.placeholder ? name : p.text)).join(''));
    return mode === 'vertical'
        ? lines.map(text).join('<br>')
        : lines.map((line) => `<div style="width: ${POSTER.W - 2 * POSTER.M}px">${text(line)}</div>`).join('');
}
