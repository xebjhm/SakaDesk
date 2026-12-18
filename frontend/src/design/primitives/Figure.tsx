import React from 'react';
import { useTranslation } from '../../i18n';
import { cn } from '../../utils/classnames';

export type FigureSize = 'xl' | 'lg' | 'md' | 'sm';

/** The numeral's ink: the accent (default), the radio night's ink, or plain ink on the cork. */
const TONE = { accent: 'text-accent-strong', night: 'text-memories-night-ink', ink: 'text-primary' } as const;

/** The rest of the phrase: quiet ink on paper, the night ink on the radio night (never dark on dark). */
const REST = { accent: 'text-secondary', ink: 'text-secondary', night: 'text-memories-night-ink' } as const;

const NUMERAL: Record<FigureSize, string> = {
    xl: 'text-memories-figure-xl',
    lg: 'text-memories-figure-lg',
    md: 'text-memories-figure-md',
    sm: 'text-memories-figure-sm',
};

interface FigureProps {
    /** The number the phrase carries (formatted by the phrase's own `{{…, number}}`). */
    value: number;
    /** The whole localised phrase, as `t()` returns it ("一起走了 376 天"). */
    phrase: string;
    size: FigureSize;
    /** Thousands separators (default true); false for a year. */
    grouping?: boolean;
    /** The numeral's ink (default `accent`); `night` on the radio night, `ink` on the cork. */
    tone?: keyof typeof TONE;
    className?: string;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * A key number as a serif figure (DESIGN_SYSTEM "Memories paper"): the number in the accent at a
 * Memories figure size, the rest of the localised phrase small and muted beside it. The phrase is
 * read once (an sr-only copy; the drawn parts are hidden from screen readers). The number is found
 * in the phrase as the language formats it, never inside a longer number; when it is not there
 * (an English month name), the phrase is drawn once in the figure face, with no split.
 */
export const Figure: React.FC<FigureProps> = ({ value, phrase, size, grouping = true, tone = 'accent', className }) => {
    const { i18n } = useTranslation();
    const formatted = new Intl.NumberFormat(i18n.language, { useGrouping: grouping }).format(value);
    const match = new RegExp(`(?<![\\d.,])${escape(formatted)}(?![\\d.,])`).exec(phrase);
    if (!match) {
        return (
            <span data-testid="figure" className={cn('inline-flex', className)}>
                <span className={cn('font-display', TONE[tone], NUMERAL[size])}>{phrase}</span>
            </span>
        );
    }
    // Untrimmed: the phrase's own spaces stay (the drawn text equals the phrase; `whitespace-pre-wrap` keeps them and lets a long phrase wrap).
    const before = phrase.slice(0, match.index);
    const after = phrase.slice(match.index + formatted.length);
    return (
        <span data-testid="figure" className={cn('inline-flex', className)}>
            <span className="sr-only">{phrase}</span>
            <span aria-hidden="true" className="inline-flex items-baseline whitespace-pre-wrap break-words">
                {before && <span className={cn('text-small', REST[tone])}>{before}</span>}
                <span data-figure-numeral="" className={cn('font-display tabular-nums', TONE[tone], NUMERAL[size])}>{formatted}</span>
                {after && <span className={cn('text-small', REST[tone])}>{after}</span>}
            </span>
        </span>
    );
};
