import React from 'react';
import { ArrowLeft } from 'lucide-react';
import { IconButton } from '../../../design/primitives';
import { getServiceDisplayName } from '../../../data/services';
import { useTranslation } from '../../../i18n';
import { cn } from '../../../utils/classnames';

/** Back's and the right slot's box: the eyebrow-and-title block's height, at the top, its content centred in it. */
const TITLE_ROW_BOX = 'flex h-16 shrink-0 items-center self-start';

/** A stand-in for the group's name while the eyebrow phrase is split around it. */
const GROUP_MARK = '@@group@@';

interface PageHeaderProps {
    /** The page's service: the eyebrow names its group. */
    service: string;
    title: React.ReactNode;
    /** `home`: the home's larger title (`text-memories-home-title`); every other page `page` (default). */
    titleSize?: 'page' | 'home';
    /** Back to the previous page; the home leaves it out (no Back). */
    onBack?: () => void;
    /** Back's name when it does not lead back a page (the recap's member views: "Back to the list"); default the generic Back. */
    backLabel?: string;
    /** A quiet line beside the title ("打開任何一天"). */
    subtitle?: React.ReactNode;
    /** The subtitle wraps under the title when the row is too narrow, instead of being cut (a line whose end matters). */
    wrapSubtitle?: boolean;
    /** Right-hand controls (filters, a member picker, date navigation). Never a bare count (spec 1.1). */
    right?: React.ReactNode;
    /**
     * `night`: the radio's night band (the night's top colour, where the station's night begins) and
     * its ink; Back is then a night control (the translucent control fill, the night ink).
     */
    tone?: 'paper' | 'night';
    /**
     * Lines under the title row: only the home uses it (its same-time line and gathering line); the
     * calendar's quiet line sits in its month row, not here.
     */
    children?: React.ReactNode;
}

/**
 * A Memories page header (DESIGN_SYSTEM "Memories paper"): a round hairline Back, the
 * letter-spaced "{group} ・ MEMORIES" eyebrow (a paragraph, not a heading), the semibold serif page
 * title (the page's only `h1`, `tabIndex=-1` so a route change can focus it; the home's is larger;
 * it never shrinks for the subtitle), an optional subtitle beside it (it takes the shrink: cut to
 * one line, or wrapped under the title) and a right slot. About 96 px tall. The eyebrow stays at the left edge, where the wash is
 * transparent (small accent text never sits on the wash's tint). Back and the right slot sit in
 * boxes as tall as the eyebrow and the title (`h-16`, at the top), so a line under the title or a
 * wrapped subtitle never moves them off the title row.
 */
export const PageHeader: React.FC<PageHeaderProps> = ({ service, title, titleSize = 'page', onBack, backLabel, subtitle, wrapSubtitle = false, right, tone = 'paper', children }) => {
    const { t } = useTranslation();
    const night = tone === 'night';
    // The group's name is never translated (`lang="ja"`); the word MEMORIES and the dot stay outside it.
    const eyebrow = t('memories.paper.eyebrow', { group: GROUP_MARK }).split(GROUP_MARK);
    return (
        <header
            data-testid="memories-page-header"
            className={cn('relative flex shrink-0 items-center gap-4 px-6 pb-3 pt-4', night && 'bg-memories-night-top text-memories-night-ink')}
        >
            {onBack && (
                <div className={TITLE_ROW_BOX}>
                    <IconButton
                        aria-label={backLabel ?? t('memories.common.back')}
                        icon={<ArrowLeft className="h-5 w-5" />}
                        variant={night ? 'overlay' : 'secondary'}
                        shape="circle"
                        onClick={onBack}
                        // On the night: the station's translucent control with a light icon; its fill is
                        // its only edge, so High Contrast outlines it (the tonal-button hook).
                        className={night ? 'text-memories-night-ink' : undefined}
                        {...(night ? { 'data-tonal-button': '' } : {})}
                    />
                </div>
            )}
            <div className="flex min-w-0 flex-1 flex-col gap-1">
                <p
                    data-testid="memories-eyebrow"
                    className={cn('text-memories-eyebrow font-semibold uppercase tracking-memories-eyebrow', night ? 'text-memories-night-ink' : 'text-accent-strong')}
                >
                    {eyebrow[0]}
                    <span lang="ja">{getServiceDisplayName(service)}</span>
                    {eyebrow[1]}
                </p>
                <div className={cn('flex min-w-0 items-baseline', wrapSubtitle ? 'flex-wrap gap-x-4' : 'gap-4')}>
                    {/* The title keeps its width (cut only when it alone is wider than the row); the subtitle beside it absorbs the shrink. */}
                    <h1
                        tabIndex={-1}
                        className={cn(
                            'max-w-full shrink-0 truncate font-display font-semibold focus:outline-none',
                            titleSize === 'home' ? 'text-memories-home-title' : 'text-memories-page-title',
                            night ? 'text-memories-night-ink' : 'text-primary',
                        )}
                    >
                        {title}
                    </h1>
                    {subtitle && <p className={cn('min-w-0 text-small', !wrapSubtitle && 'truncate', night ? 'text-memories-night-ink' : 'text-secondary')}>{subtitle}</p>}
                </div>
                {children}
            </div>
            {right && <div className={cn(TITLE_ROW_BOX, 'gap-2')}>{right}</div>}
        </header>
    );
};
