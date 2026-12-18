import React from 'react';
import { Figure } from '../../../design/primitives';
import { useTranslation } from '../../../i18n';
import { monthHeadingParts } from './monthHeadingPhrase';

interface MonthHeadingProps {
    /** `YYYY-MM`. */
    month: string;
    /** The month's item count beside the heading (`memories.home.countAlbum`); nothing for null or 0. */
    count?: number | null;
    size?: 'lg' | 'md';
    /** `span` inside another control (the calendar's title button); `h2` by default. */
    as?: 'h2' | 'span';
    /** The heading's id, for a region named by it (`aria-labelledby`, the album's month band). */
    id?: string;
}

/**
 * A month as a serif figure, then 月 and the muted year as part of the title (`Figure`
 * `rest="title"`: display serif at a title step), an optional count and a hairline rule
 * (DESIGN_SYSTEM "Memories paper"). The heading's name is the plain month phrase; the count sits
 * beside it, outside the heading.
 */
export const MonthHeading: React.FC<MonthHeadingProps> = ({ month, count, size = 'lg', as = 'h2', id }) => {
    const { t, i18n } = useTranslation();
    const { phrase, monthName } = monthHeadingParts(t, month, i18n.language);
    const figure = <Figure value={Number(month.slice(5))} phrase={phrase} mark={monthName} size={size} rest="title" grouping={false} />;
    if (as === 'span') return figure;
    return (
        <div className="flex items-baseline gap-3">
            <h2 id={id} className="shrink-0">{figure}</h2>
            {count ? (
                <span data-testid="month-heading-count" className="shrink-0 text-small tabular-nums text-secondary">
                    {t('memories.home.countAlbum', { count })}
                </span>
            ) : null}
            {/* On the baseline, under the year and the count (the mock's rule). */}
            <span aria-hidden="true" className="min-w-4 flex-1 border-t border-memories-paper" />
        </div>
    );
};
