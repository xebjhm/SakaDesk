/**
 * The Year map style (posters spec §3.3): the year at a glance with no photo and none of her words,
 * the one member poster that is free to share. The `year_map` slide's grid redrawn in poster units
 * (`yearGrid`: a row per month of the period, the four heat steps, ★ days, not-subscribed days
 * hatched, a pinned day in ink), up to three pinned days as date and label only (`mapPins`; the
 * label balanced and clamped to `MAP.PIN_LINES` rows), one footnote of her messages and photos
 * (`mapFootnote`), and the shared foot without the weekly bars.
 */
import { forwardRef } from 'react';
import { Star } from 'lucide-react';
import { useTranslation } from '../../../../../i18n';
import { cn } from '../../../../../utils/classnames';
import type { RecapPeriod, RecapPoster, YearMapData } from '../../api';
import { monthDay, yearMapMonth } from '../../recapCopy';
import { yearGrid, type DaySlot, type HeatLevel } from '../../slides/kit/yearGrid';
import { PosterFoot } from '../PosterFoot';
import { GROUP_MARK, groupMark, withMarks } from '../posterMarks';
import { mapFootnote, mapPins } from '../posterStyles';
import { MAP, mapNoteTop, mapPinsTop } from './styleGeometry';

export interface YearMapPosterProps {
    data: YearMapData;
    period: RecapPeriod | null;
    counts: RecapPoster['counts'];
    year: number;
    serviceId: string;
    memberName: string;
    nickname: string;
    showNickname: boolean;
    nicknameFallback?: boolean;
}

const HEAT: Record<HeatLevel, string> = {
    1: 'bg-recap-heat-1', 2: 'bg-recap-heat-2', 3: 'bg-recap-heat-3', 4: 'bg-recap-heat-4',
};

/** How a day looks on the poster (the slide's `dayLook`, at a 10 px cell). */
function cellLook(day: DaySlot): string {
    if (day.pin !== null) return 'bg-recap-ink';
    switch (day.state) {
        case 'heat': return HEAT[day.level ?? 4];
        case 'none': return 'border border-recap-cell-line bg-card';
        case 'off': return 'bg-recap-hatch';
        case 'future': return 'border border-dotted border-recap-cell-line';
        case 'missing': return 'invisible';
        case 'outside': return '';
    }
}

export const YearMapPoster = forwardRef<HTMLDivElement, YearMapPosterProps>(({
    data, period, counts, year, serviceId, memberName, nickname, showNickname, nicknameFallback = false,
}, ref) => {
    const { t } = useTranslation();
    const pins = mapPins(data.pins);
    const grid = yearGrid(data, year, period, pins.map((p, i) => ({ date: p.date, number: i + 1 })));
    const note = mapFootnote(counts).map((c) => t(c.key, c.params)).join(t('recap.yearMap.pin.join'));
    return (
        <div
            ref={ref}
            data-testid="poster-view"
            data-recap-poster=""
            data-style="year_map"
            data-soft="false"
            className="relative h-[560px] w-[448px] overflow-hidden bg-memories-paper text-primary [forced-color-adjust:none]"
        >
            <p data-poster-block="eyebrow" className="absolute left-[26px] right-[26px] truncate font-sans text-stage-11 font-semibold leading-none tracking-recap-poster-mark text-accent-strong" style={{ top: MAP.EYEBROW_Y }}>
                {withMarks(t('recap.poster.titleEyebrow', { group: GROUP_MARK }), groupMark(serviceId))}
            </p>
            <p data-poster-block="year" className="absolute left-[26px] font-display text-stage-34 font-semibold leading-none" style={{ top: MAP.YEAR_Y }}>{year}</p>
            <div aria-hidden data-poster-block="grid" className="absolute left-[26px]" style={{ top: MAP.GRID_Y }}>
                {grid.rows.map((row) => (
                    <div key={row.month} data-testid="poster-map-row" className="flex items-center" style={{ height: MAP.ROW }}>
                        <span className="shrink-0 font-sans text-stage-11 leading-none text-secondary" style={{ width: MAP.LABEL_W }}>{yearMapMonth(row.month, year, t)}</span>
                        <div className="flex" style={{ marginLeft: MAP.GAP, gap: MAP.GAP }}>
                            {row.days.map((day) => (
                                <span key={day.date} data-testid="poster-map-cell" data-date={day.date} data-state={day.state} className={cn('relative shrink-0 rounded-xs', cellLook(day))} style={{ width: MAP.CELL, height: MAP.CELL }}>
                                    {day.star && <Star aria-hidden="true" strokeWidth={0} className="absolute -right-0.5 -top-0.5 h-[6px] w-[6px] fill-current text-semantic-star" />}
                                </span>
                            ))}
                        </div>
                    </div>
                ))}
            </div>
            {note !== '' && (
                <p data-testid="poster-map-note" data-poster-block="note" className="absolute left-[26px] right-[26px] font-sans text-stage-12 text-secondary" style={{ top: mapNoteTop(grid.rows.length) }}>{note}</p>
            )}
            <ol data-poster-block="pins" className="absolute left-[26px] flex" style={{ top: mapPinsTop(grid.rows.length), gap: MAP.PIN_GAP }}>
                {pins.map((p) => (
                    <li key={p.date} data-testid="poster-map-pin" className="flex flex-col gap-0.5" style={{ width: MAP.PIN_W }}>
                        <span className="font-display text-stage-14 font-semibold">{monthDay(p.date, t)}</span>
                        {/* Balanced, broken between phrases, and clamped to MAP.PIN_LINES rows so no card reaches the foot. */}
                        <span data-testid="poster-map-pin-label" className="phrase-break line-clamp-4 text-balance font-sans text-stage-13 text-secondary">{p.labels.map((l) => t(l.key, l.params)).join(t('recap.yearMap.pin.join'))}</span>
                    </li>
                ))}
            </ol>
            <PosterFoot tone="paper" year={year} serviceId={serviceId} memberName={memberName} nickname={nickname} showNickname={showNickname} nicknameFallback={nicknameFallback} detail={null} weekly={null} />
        </div>
    );
});
YearMapPoster.displayName = 'YearMapPoster';
