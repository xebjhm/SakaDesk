import React from 'react';
import { ArrowLeft } from 'lucide-react';
import { IconButton } from '../../../design/primitives';
import { getServiceDisplayName } from '../../../data/services';
import { useTranslation } from '../../../i18n';
import { cn } from '../../../utils/classnames';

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
    /** A quiet line beside the title ("打開任何一天"). */
    subtitle?: React.ReactNode;
    /** Right-hand controls (filters, a member picker, date navigation). Never a bare count (spec 1.1). */
    right?: React.ReactNode;
    /** `night`: the radio's night band and its ink (no wash). */
    tone?: 'paper' | 'night';
    /** A line under the title row (the home's same-time line and gathering line, the calendar's quiet line). */
    children?: React.ReactNode;
}

/**
 * A Memories page header (DESIGN_SYSTEM "Memories paper"): a round hairline Back, the
 * letter-spaced "{group} ・ MEMORIES" eyebrow (a paragraph, not a heading), the serif page title
 * (the page's only `h1`, `tabIndex=-1` so a route change can focus it; the home's is larger), an optional subtitle beside
 * it and a right slot. About 96 px tall. The eyebrow stays at the left edge, where the wash is
 * transparent (small accent text never sits on the wash's tint).
 */
export const PageHeader: React.FC<PageHeaderProps> = ({ service, title, titleSize = 'page', onBack, subtitle, right, tone = 'paper', children }) => {
    const { t } = useTranslation();
    const night = tone === 'night';
    // The group's name is never translated (`lang="ja"`); the word MEMORIES and the dot stay outside it.
    const eyebrow = t('memories.paper.eyebrow', { group: GROUP_MARK }).split(GROUP_MARK);
    return (
        <header
            data-testid="memories-page-header"
            className={cn('relative flex shrink-0 items-center gap-4 px-6 pb-3 pt-4', night && 'bg-memories-night text-memories-night-ink')}
        >
            {onBack && (
                <IconButton
                    aria-label={t('memories.common.back')}
                    icon={<ArrowLeft className="h-5 w-5" />}
                    variant="secondary"
                    shape="circle"
                    onClick={onBack}
                />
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
                <div className="flex min-w-0 items-baseline gap-4">
                    <h1
                        tabIndex={-1}
                        className={cn(
                            'min-w-0 truncate font-display focus:outline-none',
                            titleSize === 'home' ? 'text-memories-home-title' : 'text-memories-page-title',
                            night ? 'text-memories-night-ink' : 'text-primary',
                        )}
                    >
                        {title}
                    </h1>
                    {subtitle && <p className={cn('min-w-0 truncate text-small', night ? 'text-memories-night-ink' : 'text-secondary')}>{subtitle}</p>}
                </div>
                {children}
            </div>
            {right && <div className="flex shrink-0 items-center gap-2">{right}</div>}
        </header>
    );
};
