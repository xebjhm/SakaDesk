/**
 * Her words on the year poster (spec §8.2): `lang="ja"`, the reading serif, never translated, set
 * at the size `fitPoster` / `fitPaper` picked through the one variable `--ds-recap-poster-fit-size`
 * (`text-recap-poster-fit`), never an inline `font-size`. Vertical (`vertical-rl`): one column per
 * line, lines separated by `<br />`, 1–2 digit numbers upright. Rows: one block per line. The
 * nickname placeholder is replaced by the fan's nickname and marked with a line beside (vertical)
 * or under (rows) it; a hidden or blank nickname is drawn as the mask (`NICKNAME_MASK`), unmarked.
 *
 * The pieces and classes come from `posterTextStyle.ts`, whose `posterTextHtml` is exactly this
 * block's inner markup: `useMeasure` measures that markup, so the measured block is the drawn one.
 */
import React from 'react';
import { cn } from '../../../../utils/classnames';
import type { PosterMode } from './fitPoster';
import { POSTER_ROW_CLASS, POSTER_UPRIGHT_CLASS, posterLinePieces, posterNicknameClass, posterTextClass } from './posterTextStyle';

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
    const mark = posterNicknameClass(mode, dark);
    const renderLine = (line: string): React.ReactNode[] => posterLinePieces(mode, line, nickname).map((p, i) => {
        if (p.kind === 'upright') return <span key={i} className={POSTER_UPRIGHT_CLASS}>{p.text}</span>;
        if (p.kind === 'nickname') return <span key={i} data-testid="poster-nickname" className={mark}>{p.text}</span>;
        return <React.Fragment key={i}>{p.text}</React.Fragment>;
    });
    return (
        <div
            data-testid="poster-text"
            lang="ja"
            className={cn(posterTextClass(mode, dark), className)}
            style={{ ...style, '--ds-recap-poster-fit-size': `${size}px` } as React.CSSProperties}
        >
            {mode === 'vertical'
                ? lines.map((line, i) => (
                    <React.Fragment key={i}>
                        {i > 0 && <br />}
                        {renderLine(line)}
                    </React.Fragment>
                ))
                : lines.map((line, i) => <span key={i} className={POSTER_ROW_CLASS}>{renderLine(line)}</span>)}
        </div>
    );
};
