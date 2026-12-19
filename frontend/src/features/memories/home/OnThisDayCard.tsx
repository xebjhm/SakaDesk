import React, { useState } from 'react';
import { CalendarHeart, ChevronRight } from 'lucide-react';
import { useTranslation } from '../../../i18n';
import { cn } from '../../../utils/classnames';
import type { MemoriesRoute } from '../MemoriesFeature';
import { MemoryText } from '../shared/MemoryText';
import { MemoryThumb } from '../shared/MemoryThumb';
import { PaperTile } from '../shared/PaperTile';
import { PhotoCard } from '../shared/PhotoCard';
import { sepiaClass } from '../shared/sepia';
import type { HubMoment, MemoryMessage } from '../types';

interface OnThisDayCardProps {
    moment: HubMoment;
    go: (next: MemoriesRoute) => void;
}

/** The label that is true for the moment's rule: never "today" for `week` / `first`, never "0 years". */
function momentLabel(moment: HubMoment, t: (key: string, opts?: Record<string, unknown>) => string): string {
    if (moment.rule === 'today') return t('memories.home.yearsAgo', { count: moment.years_ago });
    if (moment.rule === 'week') return t('memories.home.thisWeek', { count: moment.years_ago });
    return t('memories.home.firstMessage');
}

/** Where the card leads: today's On This Day, the moment's own month-day, or her memoir for `first`. */
function momentRoute(moment: HubMoment): MemoriesRoute {
    if (moment.rule === 'first') return { page: 'memoir', memberPath: moment.member_path };
    if (moment.rule === 'week') return { page: 'onThisDay', monthDay: moment.date.slice(5) };
    return { page: 'onThisDay' };
}

const isStill = (m: MemoryMessage) => (m.type === 'picture' || m.type === 'video') && Boolean(m.media_url);

/**
 * The hub's On This Day card in the today row (spec 4, `home.html`): a `PaperTile` with her name,
 * the rule's label (semibold serif), her words (two lines, in the Japanese serif) and "Open this day"; at the top right a bordered,
 * slightly turned stamp (`rotate-3`) in neutral ink (how long ago, or the year of a `first` moment, over the
 * serif month.day), then a photo of that day in a `PhotoCard`. A photo-only moment shows the photo
 * as its message; a photo that cannot load at all hides its frame. A `today` moment opens today's
 * On This Day, a `week` moment the day it belongs to (today's month-day would be empty), a `first`
 * moment her memoir.
 */
export const OnThisDayCard: React.FC<OnThisDayCardProps> = ({ moment, go }) => {
    const { t } = useTranslation();
    const words = moment.message.text ?? moment.message.caption;
    const photo = moment.photo && isStill(moment.photo) ? moment.photo : isStill(moment.message) ? moment.message : null;
    const year = Number(moment.date.slice(0, 4));
    // The still that could not load at all (keyed, so a new moment gets its own try).
    const [failedId, setFailedId] = useState<number | null>(null);
    const shownPhoto = photo && failedId !== photo.id ? photo : null;
    const [, month, day] = moment.date.split('-').map(Number);
    return (
        <PaperTile className="h-full">
            <button
                type="button"
                data-testid="memories-hub-otd"
                onClick={() => go(momentRoute(moment))}
                className="flex h-full w-full items-start gap-5 rounded-card px-6 py-5 text-left text-primary transition-shadow hover:shadow-accent-glow-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
                <span className="flex min-w-0 flex-1 flex-col gap-2">
                    <span className="flex items-center gap-2 text-small text-secondary">
                        <CalendarHeart aria-hidden="true" className="h-4 w-4" />
                        <span lang="ja" className="truncate">{moment.name}</span>
                    </span>
                    <span className="font-display text-heading font-semibold">{momentLabel(moment, t)}</span>
                    {/* Her words in the Japanese serif (`MemoryText` is `lang="ja"`). */}
                    {words && <MemoryText as="span" text={words} className="line-clamp-2 font-reading text-body" />}
                    <span className="flex items-center gap-1 text-small text-secondary">
                        {t('memories.paper.openDay')}
                        <ChevronRight aria-hidden="true" className="h-4 w-4" />
                    </span>
                </span>
                <span data-testid="memories-hub-otd-stamp" className="flex shrink-0 rotate-3 flex-col items-center rounded-md border border-strong px-3 py-1 text-caption text-secondary">
                    <span>{moment.rule === 'first' ? year : t('memories.paper.stampYearsAgo', { count: moment.years_ago })}</span>
                    <span className="font-display text-title text-primary">{`${month}.${day}`}</span>
                </span>
                {shownPhoto && (
                    <span data-testid="memories-hub-otd-photo" className="shrink-0">
                        <PhotoCard index={1}>
                            <MemoryThumb message={shownPhoto} px={128} onFail={() => setFailedId(shownPhoto.id)} className={cn('block h-32 w-32 rounded-xs', sepiaClass(year))} />
                        </PhotoCard>
                    </span>
                )}
            </button>
        </PaperTile>
    );
};
