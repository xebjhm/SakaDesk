import React, { useMemo, useState } from 'react';
import { useTranslation } from '../../../i18n';
import { holidayName } from '../../../utils/jpHolidays';
import type { MemoriesRoute } from '../MemoriesFeature';
import { DayView } from '../day/DayView';
import { formatMonthDayLabel, formatWeekday } from '../day/format';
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
 * 那一天 as its own page (`{page: 'day'}`) on the Memories paper (`PaperGround`). The date is said
 * once: the page header's title is the JST date (localized), its subtitle the weekday, the
 * holiday name (`lang="ja"`) and the number of messages shown (from `DayView`'s `onCount`); in
 * 歷年同一天 (`onYearsMode`) the title is the month-day alone with no subtitle, as the list spans
 * several years; the
 * core `DayView` of that date below draws no date line of its own (`showDate={false}`) and is
 * filtered to `memberPath` when the route has one. Back returns to the calendar month the day
 * belongs to (with the same member filter) when the day was opened from the calendar, to her
 * memoir 24h tab when opened from a 24h slot, else home.
 */
export const DayPage: React.FC<DayPageProps> = ({ service, route, go }) => {
    const { t, i18n } = useTranslation();
    const dateFormat = useMemo(() => jstDateFormat(i18n.language), [i18n.language]);
    const [count, setCount] = useState<number | null>(null);
    const [yearsMode, setYearsMode] = useState(false);
    // 歷年同一天 spans several years: the title is the month-day alone, with no subtitle.
    const title = yearsMode ? formatMonthDayLabel(route.date.slice(5), i18n.language) : formatJstIsoDate(dateFormat, route.date);
    const holiday = holidayName(route.date);
    const dot = t('memories.paper.dot');
    const parts: React.ReactNode[] = [formatWeekday(route.date, i18n.language)];
    if (holiday) parts.push(<span lang="ja">{holiday}</span>);
    if (count !== null) parts.push(<span className="tabular-nums">{t('memories.day.count', { count })}</span>);
    const subtitle = parts.map((part, i) => (
        <React.Fragment key={i}>
            {i > 0 && ` ${dot} `}
            {part}
        </React.Fragment>
    ));
    const back = () => go(backRoute(route));
    return (
        <PaperGround data-testid="memories-page-day" data-service={service} className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <PageHeader service={service} title={title} subtitle={yearsMode ? undefined : subtitle} onBack={back} />
            <DayView service={service} date={route.date} memberPath={route.memberPath} showDate={false} onCount={setCount} onYearsMode={setYearsMode} />
        </PaperGround>
    );
};
