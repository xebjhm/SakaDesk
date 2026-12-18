/**
 * Her words on the year poster (spec §8.2): `lang="ja"`, the reading serif, never translated, set
 * at the size `fitPoster` / `fitPaper` picked through the one variable `--ds-recap-poster-fit-size`
 * (`text-recap-poster-fit`), never an inline `font-size`. Vertical (`vertical-rl`): one column per
 * line, lines separated by `<br />`, 1–2 digit numbers upright. Rows: one block per line. The
 * nickname placeholder is replaced by the fan's nickname and marked with a line beside (vertical)
 * or under (rows) it; a hidden or blank nickname is drawn as the mask (`NICKNAME_MASK`), unmarked.
 *
 * `useMeasure` measures through the same classes and the same text (`posterTextStyle.ts`), so a
 * measured block is the drawn one.
 */
import React from 'react';
import { cn } from '../../../../utils/classnames';
import { splitNickname } from '../../../messages/utils/nickname';
import { shownNickname } from '../../shared/nicknameMask';
import { uprightDigits } from '../slides/kit/vsplit';
import type { PosterMode } from './fitPoster';
import { posterTextClass } from './posterTextStyle';

interface PosterTextProps {
    mode: PosterMode;
    /** The fit's lines: columns (vertical) or rows (horizontal), placeholder kept. */
    lines: readonly string[];
    /** The nickname to draw ('' when none or hidden: the mask, unmarked). */
    nickname: string;
    /** The fitted size in poster px, written as `--ds-recap-poster-fit-size`. */
    size: number;
    /** On a photo (light, shadowed) or on paper (ink). */
    dark: boolean;
    /** Placement (`absolute`). */
    className?: string;
    /** Placement geometry (`left`, `top`, a row block's `width`). */
    style?: React.CSSProperties;
}

export const PosterText: React.FC<PosterTextProps> = ({ mode, lines, nickname, size, dark, className, style }) => {
    const vertical = mode === 'vertical';
    const marked = nickname.trim() !== '';
    const name = shownNickname(nickname);
    const mark = cn(vertical ? 'border-l-2 py-1' : 'border-b-2 pb-0.5', dark ? 'border-recap-on-dark-strong' : 'border-accent');
    const renderLine = (line: string): React.ReactNode[] => {
        const nodes: React.ReactNode[] = [];
        // Upright numbers only stand in a column; a row reads them as they are.
        const pieces = vertical ? uprightDigits(line) : [line];
        pieces.forEach((piece, j) => {
            if (typeof piece !== 'string') {
                nodes.push(<span key={`d${j}`} className="[text-combine-upright:all]">{piece.tcy}</span>);
                return;
            }
            splitNickname(piece).forEach((part, k) => {
                if (!part.placeholder) nodes.push(<React.Fragment key={`t${j}-${k}`}>{part.text}</React.Fragment>);
                else if (marked) nodes.push(<span key={`n${j}-${k}`} data-testid="poster-nickname" className={mark}>{name}</span>);
                else nodes.push(<React.Fragment key={`m${j}-${k}`}>{name}</React.Fragment>);
            });
        });
        return nodes;
    };
    return (
        <div
            data-testid="poster-text"
            lang="ja"
            className={cn(posterTextClass(mode, dark), className)}
            style={{ ...style, '--ds-recap-poster-fit-size': `${size}px` } as React.CSSProperties}
        >
            {vertical
                ? lines.map((line, i) => (
                    <React.Fragment key={i}>
                        {i > 0 && <br />}
                        {renderLine(line)}
                    </React.Fragment>
                ))
                : lines.map((line, i) => <span key={i} className="block">{renderLine(line)}</span>)}
        </div>
    );
};
