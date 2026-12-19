/**
 * The year at a glance (Ref §B.3): one row of day cells per month, each day in its own state —
 * her messages as heat, a quiet subscribed day, a day not subscribed, a day outside the period, a
 * day still to come, a date that does not exist — the fan's ★ days marked, a few pinned days
 * numbered and told on cards below, with her line of that day. Every state and pick is served
 * (`yearGrid`); this only draws it.
 */
import React, { useEffect, useMemo } from 'react';
import { Star } from 'lucide-react';
import { useTranslation } from '../../../../i18n';
import { cn } from '../../../../utils/classnames';
import { logRecapPlay } from '../../memoriesLog';
import type { YearMapData } from '../api';
import { monthDay, yearMapFootCopy, yearMapMonth, yearMapPinCards } from '../recapCopy';
import type { SlideProps } from './common';
import { heldReveal, playState } from './style';
import { Eyebrow, SlideTitle } from './kit/chrome';
import { HerText } from './kit/HerText';
import { SlideFrame } from './kit/SlideFrame';
import { yearGrid, type DaySlot, type HeatLevel, type Legend } from './kit/yearGrid';

/** Up to this many rows the calendar has room for the large cells (Ref §B.3 `.big`). */
const BIG_ROWS = 8;
/** Rows fade in this far apart; the pins pop and the cards rise after the last row. */
const ROW_STEP_MS = 40;
const PIN_AFTER_MS = 200;
const CARDS_AFTER_MS = 400;
/** The pin cards share at least three columns, so one or two pins leave empty thirds. */
const MIN_PIN_COLUMNS = 3;
/**
 * From this many pins the card row spans the slide's content width (1136 px) instead of the
 * calendar card's, so each card keeps room for her quote to wrap by phrase.
 */
const WIDE_PINS = 4;

const HEAT: Record<HeatLevel, string> = {
    1: 'bg-recap-heat-1', 2: 'bg-recap-heat-2', 3: 'bg-recap-heat-3', 4: 'bg-recap-heat-4',
};

/** How a day looks, by its state (a pinned day is drawn in ink over any state). */
function dayLook(day: DaySlot): string {
    if (day.pin !== null) return 'bg-recap-ink text-inverse shadow-recap-ring';
    switch (day.state) {
        case 'heat': return HEAT[day.level ?? 4];
        case 'none': return 'border-2 border-recap-cell-line bg-card';
        case 'off': return 'bg-recap-hatch';
        case 'future': return 'border-2 border-dotted border-recap-cell-line';
        case 'missing': return 'invisible';
        // Outside the period: only the faint centre dot (OUTSIDE_DOT), quieter than every other state.
        case 'outside': return '';
    }
}

/** The faint dot of a day outside the period: about a fifth of the cell, no ring, no fill. */
const OUTSIDE_DOT = 'rounded-full bg-recap-ink-faint';

/**
 * The ★ overlaps its own cell's top-right corner by about a third of the star (12 px), placed
 * on the cell's round edge so it never floats in the row gap above.
 */
const STAR_AT = { big: '-right-1 -top-1', small: '-right-[5px] -top-[5px]' };

/** The legend's sample of each item (Ref §B.3: an 11 px dot, the ★ as its icon). */
const LEGEND_ITEMS: ReadonlyArray<{ item: keyof Legend; key: string; sample: string }> = [
    { item: 'none', key: 'recap.yearMap.legendNone', sample: 'border-2 border-recap-cell-line bg-card' },
    { item: 'off', key: 'recap.yearMap.legendOff', sample: 'bg-recap-hatch' },
    { item: 'star', key: 'recap.yearMap.legendStar', sample: '' },
    { item: 'future', key: 'recap.yearMap.legendFuture', sample: 'border-2 border-dotted border-recap-cell-line' },
    { item: 'outside', key: 'recap.yearMap.legendOutside', sample: '' },
];

export const YearMap: React.FC<SlideProps<YearMapData>> = ({ data, recap, nickname, reducedMotion, paused, still }) => {
    const { t } = useTranslation();
    const calm = reducedMotion || still;
    const pins = useMemo(() => yearMapPinCards(data.pins), [data.pins]);
    const grid = useMemo(() => yearGrid(data, recap.year, recap.period, pins), [data, recap.year, recap.period, pins]);
    const fallbackKey = grid.fallbacks.join(',');
    useEffect(() => {
        // Data the map cannot place is drawn in its plain form; say so once per visit, by code only.
        for (const reason of fallbackKey ? fallbackKey.split(',') : []) logRecapPlay('data_fallback', { key: 'year_map', reason });
    }, [fallbackKey]);

    const foot = recap.period ? yearMapFootCopy(data, recap.period) : null;
    const footText = foot ? t(foot.key, foot.params) : null;
    const big = grid.rows.length <= BIG_ROWS;
    const pinDelay = grid.rows.length * ROW_STEP_MS + PIN_AFTER_MS;
    const cardsMotion = heldReveal(calm, paused, grid.rows.length * ROW_STEP_MS + CARDS_AFTER_MS);
    const legendItems = LEGEND_ITEMS.filter(({ item }) => grid.legend[item]);
    const joiner = t('recap.yearMap.pin.join');
    const widePins = pins.length >= WIDE_PINS;

    return (
        <SlideFrame variant="warm" slideKey="year_map">
            <div className="absolute left-[72px] right-[72px] top-[62px] flex items-end justify-between gap-8">
                <div>
                    <Eyebrow>{t('recap.yearMap.eyebrow')}</Eyebrow>
                    <SlideTitle size={34} className="mt-2.5">{t('recap.yearMap.title')}</SlideTitle>
                </div>
                {footText && (
                    <p data-testid="map-foot" className="shrink-0 whitespace-pre-line break-words text-right font-sans text-stage-13 leading-relaxed text-muted">
                        {footText}
                    </p>
                )}
            </div>

            <div className="absolute bottom-[22px] left-[72px] right-[72px] top-[160px] flex flex-col items-center justify-center">
                <div className={cn('flex flex-col gap-6', widePins && 'w-full')}>
                    <div data-testid="map-card" className="self-center rounded-recap-card border border-memories-paper bg-memories-paper px-7 pb-3.5 pt-6">
                        <div
                            role="img"
                            aria-label={(footText ?? t('recap.yearMap.title')).replace(/\n/g, ' ')}
                            className="flex flex-col items-center"
                        >
                            {grid.rows.map((row, r) => {
                                const fade = heldReveal(calm, paused, r * ROW_STEP_MS);
                                return (
                                    <div
                                        key={row.month}
                                        data-testid="map-row"
                                        className={cn('mb-2 flex items-center gap-2', fade.className)}
                                        style={fade.style}
                                    >
                                        <span data-testid="map-month" className="mr-2 w-[34px] shrink-0 text-right font-sans text-stage-12 text-muted">
                                            {yearMapMonth(row.month, recap.year, t)}
                                        </span>
                                        {row.days.map((day) => (
                                            <span
                                                key={day.date}
                                                data-testid="map-day"
                                                data-year-map-day=""
                                                data-date={day.date}
                                                data-state={day.state}
                                                data-level={day.level ?? undefined}
                                                data-pin={day.pin ?? undefined}
                                                data-star={String(day.star)}
                                                className={cn(
                                                    'relative flex shrink-0 items-center justify-center rounded-full',
                                                    big ? 'h-[24px] w-[24px]' : 'h-[19px] w-[19px]',
                                                    dayLook(day),
                                                    day.pin !== null && !calm && 'animate-pop motion-reduce:animate-none',
                                                )}
                                                style={day.pin !== null && !calm ? { animationDelay: `${pinDelay}ms`, ...playState(paused) } : undefined}
                                            >
                                                {day.pin !== null && (
                                                    <span className="font-sans text-stage-12 font-bold leading-none">{day.pin}</span>
                                                )}
                                                {day.state === 'outside' && (
                                                    <span
                                                        data-testid="map-outside-dot"
                                                        data-year-map-dot=""
                                                        className={cn(OUTSIDE_DOT, big ? 'h-[5px] w-[5px]' : 'h-1 w-1')}
                                                    />
                                                )}
                                                {day.star && (
                                                    <Star
                                                        data-testid="map-star"
                                                        aria-hidden="true"
                                                        strokeWidth={1.75}
                                                        className={cn('absolute h-3 w-3 fill-current text-semantic-star', big ? STAR_AT.big : STAR_AT.small)}
                                                    />
                                                )}
                                            </span>
                                        ))}
                                    </div>
                                );
                            })}
                        </div>
                        <div data-testid="map-legend" className="mt-2.5 flex items-center justify-between gap-6 font-sans text-stage-12 text-muted">
                            <span>{t('recap.yearMap.legend')}</span>
                            <span className="flex items-center">
                                {legendItems.map(({ item, key, sample }) => (
                                    <span key={item} data-testid="map-legend-item" data-item={item} className="ml-3.5 inline-flex items-center gap-1.5">
                                        {item === 'star' ? (
                                            <Star aria-hidden="true" strokeWidth={1.75} className="h-3 w-3 fill-current text-semantic-star" />
                                        ) : item === 'outside' ? (
                                            <span aria-hidden="true" className="flex h-[11px] w-[11px] items-center justify-center">
                                                <span data-year-map-dot="" className={cn(OUTSIDE_DOT, 'h-1 w-1')} />
                                            </span>
                                        ) : (
                                            <span aria-hidden="true" data-year-map-day="" data-state={item} className={cn('h-[11px] w-[11px] rounded-full', sample)} />
                                        )}
                                        {t(key)}
                                    </span>
                                ))}
                            </span>
                        </div>
                    </div>

                    {pins.length > 0 && (
                        <ol
                            data-testid="map-pins"
                            // Up to three: as wide as the calendar card, never wider (the cards' text must not
                            // widen the map). From four: the slide's content width, centred under the calendar.
                            className={cn('grid gap-3.5', widePins ? 'w-full' : 'w-0 min-w-full', cardsMotion.className)}
                            style={{ ...cardsMotion.style, gridTemplateColumns: `repeat(${Math.max(pins.length, MIN_PIN_COLUMNS)}, minmax(0, 1fr))` }}
                        >
                            {pins.map((pin) => {
                                // A count or a time is a detail of its label: it sits on the date line, in label order.
                                const details = pin.labels.flatMap(({ detail }) => (detail === undefined ? [] : [typeof detail === 'string' ? detail : t(detail.key, detail.params)]));
                                return (
                                    <li
                                        key={pin.date}
                                        data-testid="map-pin"
                                        className="rounded-md border border-memories-paper bg-memories-paper px-4 py-3"
                                    >
                                        {/* The clip: every item leads with a 28 px slot (a detail's joiner sits in it), and the
                                            row reaches one slot past this box's left edge, so the first item of every row loses
                                            its slot and no row begins with a joiner at any width. Nothing here takes focus, so
                                            the clip keeps no room for a focus mark. */}
                                        <div data-testid="map-pin-line-clip" className="min-w-0 overflow-hidden">
                                            <p className="-ml-7 flex flex-wrap items-center gap-y-0.5 font-sans text-stage-12 text-muted">
                                                {/* Number and date: one unit, a number never ends a row without its date. */}
                                                <span className="flex items-center gap-2 whitespace-nowrap pl-7">
                                                    <span
                                                        data-testid="map-pin-number"
                                                        data-year-map-pin-number=""
                                                        className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-recap-ink font-bold text-inverse"
                                                    >
                                                        {pin.number}
                                                    </span>
                                                    <span data-testid="map-pin-date" className="whitespace-nowrap">{monthDay(pin.date, t)}</span>
                                                </span>
                                                {/* Each detail with its decorative joiner in its leading slot, one nowrap unit; the line may wrap between units. */}
                                                {details.map((detail, i) => (
                                                    <span key={i} data-testid="map-pin-unit" className="relative flex items-center whitespace-nowrap pl-7">
                                                        <span
                                                            data-testid="map-pin-joiner"
                                                            aria-hidden="true"
                                                            className="absolute inset-y-0 left-0 flex w-7 items-center justify-center"
                                                        >
                                                            {joiner.trim()}
                                                        </span>
                                                        <span data-testid="map-pin-detail" className="whitespace-nowrap">{detail}</span>
                                                    </span>
                                                ))}
                                            </p>
                                        </div>
                                        {/* One block per label, no joiner: a line breaks between labels, never inside a word of one. */}
                                        <div className="mt-1.5">
                                            {pin.labels.map((label, i) => (
                                                <p key={i} data-testid="map-pin-label" className="font-display text-stage-15 font-semibold text-primary">
                                                    {t(label.key, label.params)}
                                                </p>
                                            ))}
                                        </div>
                                        {pin.quote !== null ? (
                                            <HerText
                                                as="p"
                                                text={pin.quote}
                                                nickname={nickname}
                                                className="phrase-break mt-1 line-clamp-3 text-pretty text-stage-14 leading-relaxed text-secondary [&_.underline]:whitespace-nowrap"
                                            />
                                        ) : pin.quiet ? (
                                            <p data-testid="map-pin-note" className="phrase-break mt-1 line-clamp-4 text-balance font-display text-stage-14 leading-relaxed text-secondary">
                                                {t('recap.yearMap.pin.quietNote')}
                                            </p>
                                        ) : null}
                                    </li>
                                );
                            })}
                        </ol>
                    )}
                </div>
            </div>
        </SlideFrame>
    );
};
