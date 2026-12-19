/**
 * Her words on the stage. Everything she wrote (a text, a caption, a phrase, a form of address)
 * renders through one of these: `lang="ja"`, the reading serif, never translated, and the
 * nickname placeholder replaced by the fan's nickname and marked.
 */
import React from 'react';
import { useTranslation } from '../../../../../i18n';
import { cn } from '../../../../../utils/classnames';
import { splitNickname } from '../../../../messages/utils/nickname';
import { MemoryText } from '../../../shared/MemoryText';
import { maskedNickname, shownNickname } from '../../../shared/nicknameMask';
import { useSlideDark } from './slideContext';
import { uprightDigits, type VerticalSize } from './vsplit';

interface HerTextProps {
    /** Her raw words, placeholder kept. */
    text: string;
    /** The fan's nickname (`SlideProps.nickname`); blank shows the mask. */
    nickname: string;
    as?: 'p' | 'span' | 'div';
    /** Size, weight, colour and placement; the slide chooses its ladder step. */
    className?: string;
}

/** Horizontal: `shared/MemoryText` (line breaks kept, nickname underlined) in the reading serif. */
export const HerText: React.FC<HerTextProps> = ({ text, nickname, as, className }) => (
    <MemoryText text={text} nickname={nickname} underlineNickname as={as} className={cn('font-reading', className)} />
);

const VERTICAL_SIZE: Record<VerticalSize, string> = {
    46: 'text-stage-46', 42: 'text-stage-42', 38: 'text-stage-38', 34: 'text-stage-34', 30: 'text-stage-30', 25: 'text-stage-25',
};

interface HerVerticalProps {
    /** Columns from `vsplit`, first (rightmost) first, placeholder kept. */
    lines: string[];
    nickname: string;
    size: VerticalSize;
    /** Placement, weight and effects (`font-semibold text-shadow-recap`…). */
    className?: string;
    /** A column's own class and style by its index (first column 0): an entrance per column. */
    line?: (index: number) => { className?: string; style?: React.CSSProperties };
}

/**
 * Vertical (`vertical-rl`): each line one column, 1–2 digit numbers set upright, the nickname
 * marked with a line beside it (light on a dark slide, the group's accent on paper). Columns sit
 * 1.9 em apart and glyphs .08 em apart (`leading-stage-vertical`, `tracking-stage-vertical`). Written out
 * here rather than through `MemoryText`, which cannot set digits upright.
 */
export const HerVertical: React.FC<HerVerticalProps> = ({ lines, nickname, size, className, line }) => {
    const { t } = useTranslation();
    const dark = useSlideDark();
    // The same rule the measuring helpers use (`dlen`), so the drawn name is the measured one.
    const name = shownNickname(nickname, maskedNickname(t));
    const mark = cn('border-l-2 py-1', dark ? 'border-recap-on-dark-mid' : 'border-accent');
    /** One line as a flat list of keyed nodes: text runs, upright numbers and nickname marks. */
    const renderLine = (line: string): React.ReactNode[] => {
        const nodes: React.ReactNode[] = [];
        uprightDigits(line).forEach((piece, j) => {
            if (typeof piece !== 'string') {
                nodes.push(<span key={`d${j}`} className="[text-combine-upright:all]">{piece.tcy}</span>);
                return;
            }
            splitNickname(piece).forEach((part, k) => nodes.push(part.placeholder
                ? <span key={`n${j}-${k}`} data-testid="her-vertical-nickname" className={mark}>{name}</span>
                : <React.Fragment key={`t${j}-${k}`}>{part.text}</React.Fragment>));
        });
        return nodes;
    };
    return (
        <div
            data-testid="her-vertical"
            lang="ja"
            // The pitch and spacing last, after `className`: a size class there (`text-stage-N`) would
            // otherwise drop the column pitch in `cn`.
            className={cn('font-reading [writing-mode:vertical-rl]', VERTICAL_SIZE[size], className, 'leading-stage-vertical tracking-stage-vertical')}
        >
            {lines.map((text, i) => {
                const own = line?.(i);
                return <span key={i} data-testid="her-vertical-line" className={cn('block', own?.className)} style={own?.style}>{renderLine(text)}</span>;
            })}
        </div>
    );
};
