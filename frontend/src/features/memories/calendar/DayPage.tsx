import React, { useMemo } from 'react';
import { useTranslation } from '../../../i18n';
import type { MemoriesRoute } from '../MemoriesFeature';
import { DayView } from '../day/DayView';
import { PageHeader } from '../shared/PageHeader';
import { PaperGround } from '../shared/PaperGround';
import { formatJstIsoDate, jstDateFormat } from '../shared/jst';

export type DayRoute = Extract<MemoriesRoute, { page: 'day' }>;

interface DayPageProps {
    service: string;
    route: DayRoute;
    go: (next: MemoriesRoute) => void;
}

/** Where back leads: the origin in `route.from`, else home. */
function backRoute(route: DayRoute): MemoriesRoute {
    if (route.from === 'calendar') return { page: 'calendar', month: route.date.slice(0, 7), memberPath: route.memberPath };
    if (route.from) return route.from;
    return { page: 'home' };
}

/**
 * 那一天 as its own page (`{page: 'day'}`) on the Memories paper (`PaperGround`): the page header titled with the JST date (localized)
 * over the core `DayView` of that date, filtered to `memberPath` when the route has one. Back
 * returns to the calendar month the day belongs to (with the same member filter) when the day
 * was opened from the calendar, to her memoir 24h tab when opened from a 24h slot, else home.
 */
export const DayPage: React.FC<DayPageProps> = ({ service, route, go }) => {
    const { i18n } = useTranslation();
    const dateFormat = useMemo(() => jstDateFormat(i18n.language), [i18n.language]);
    const title = formatJstIsoDate(dateFormat, route.date);
    const back = () => go(backRoute(route));
    return (
        <PaperGround data-testid="memories-page-day" data-service={service} className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <PageHeader service={service} title={title} onBack={back} />
            <DayView service={service} date={route.date} memberPath={route.memberPath} />
        </PaperGround>
    );
};
