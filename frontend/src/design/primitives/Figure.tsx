import React from 'react';
import { useTranslation } from '../../i18n';
import { cn } from '../../utils/classnames';

export type FigureSize = 'xl' | 'lg' | 'md' | 'sm';

/** The numeral's ink: the accent (default), the radio night's ink, or plain ink (`ink`). */
const TONE = { accent: 'text-accent-strong', night: 'text-memories-night-ink', ink: 'text-primary' } as const;

/** The rest of the phrase: quiet ink on paper, the night ink on the radio night (never dark on dark). */
const REST = { accent: 'text-secondary', ink: 'text-secondary', night: 'text-memories-night-ink' } as const;

/** `rest="title"`: the words around the figure as part of a title (display serif, a title step by size). */
const REST_TITLE: Record<FigureSize, string> = {
    xl: 'font-display text-heading',
    lg: 'font-display text-heading',
    md: 'font-display text-title',
    sm: 'font-display text-title',
};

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
    /**
     * The numeral's ink (default `accent`); `night` on the radio night, `ink` plain ink where the
     * accent would draw too much (the recap card's year, the memoir header's binder count).
     */
    tone?: keyof typeof TONE;
    /**
     * The part of the phrase drawn as the figure when the number is not in it (an English month
     * name: "November" in "November 2026"). The number wins when both are found.
     */
    mark?: string;
    /**
     * How the words around the figure are drawn: `quiet` (default) small and muted beside it;
     * `title` as part of a title (the month heading), in the display serif at `text-heading`
     * (`xl`, `lg`) or `text-title` (`md`, `sm`), in the same colour.
     */
    rest?: 'quiet' | 'title';
    className?: string;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * A key number as a serif figure (DESIGN_SYSTEM "Memories paper"): the number in the accent at a
 * Memories figure size, the rest of the localised phrase small and muted beside it. The phrase is
 * read once (an sr-only copy; the drawn parts are hidden from screen readers). The number is found
 * in the phrase as the language formats it, never inside a longer number. When it is not there
 * (an English month name), `mark` is split out the same way and drawn as the figure; when neither
 * is found the whole phrase is drawn once in the figure face, with no split. The figure never
 * breaks across rows. `rest="title"` draws the surrounding words in the display serif at a title
 * step (the month heading's 「月 2026」), not as a small caption.
 */
export const Figure: React.FC<FigureProps> = ({ value, phrase, size, grouping = true, tone = 'accent', mark, rest = 'quiet', className }) => {
    const { i18n } = useTranslation();
    const formatted = new Intl.NumberFormat(i18n.language, { useGrouping: grouping }).format(value);
    // Never inside a longer number: no digit beside it, and no separator that joins it to one
    // ("1,707", "1.5"); a comma or full stop that ends a clause ("2026, so far", "Day 376.") is fine.
    const byNumber = new RegExp(`(?<!\\d|\\d[.,])${escape(formatted)}(?!\\d|[.,]\\d)`).exec(phrase);
    const markAt = !byNumber && mark ? phrase.indexOf(mark) : -1;
    const at = byNumber ? byNumber.index : markAt;
    const drawn = byNumber ? formatted : mark ?? '';
    if (at < 0) {
        return (
            <span data-testid="figure" className={cn('inline-flex', className)}>
                <span className={cn('font-display', TONE[tone], NUMERAL[size])}>{phrase}</span>
            </span>
        );
    }
    // Untrimmed: the phrase's own spaces stay (the drawn text equals the phrase; `whitespace-pre-wrap` keeps them and lets a long phrase wrap).
    const before = phrase.slice(0, at);
    const after = phrase.slice(at + drawn.length);
    const restClass = cn(rest === 'title' ? REST_TITLE[size] : 'text-small', REST[tone]);
    return (
        <span data-testid="figure" className={cn('inline-flex', className)}>
            <span className="sr-only">{phrase}</span>
            <span aria-hidden="true" className="inline-flex items-baseline whitespace-pre-wrap break-words">
                {before && <span data-figure-rest="" className={restClass}>{before}</span>}
                <span data-figure-numeral="" className={cn('whitespace-nowrap font-display', byNumber && 'tabular-nums', TONE[tone], NUMERAL[size])}>{drawn}</span>
                {after && <span data-figure-rest="" className={restClass}>{after}</span>}
            </span>
        </span>
    );
};
