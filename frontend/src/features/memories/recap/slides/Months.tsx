/**
 * The year month by month (Ref §B.4): one photo and one line of hers per month. While it plays,
 * each month has the stage to itself for 1.5 s — her photo in the cover's 560 px column, the big
 * month numeral, her line, and a strip of every month below — then the months close as one grid
 * for the slide's last 2 s. Paused, `still` or under reduced motion the grid shows at once, so
 * every month can be read; resuming continues with the month the pause stopped at.
 *
 * The slide's clock (`useSlideClock` over `monthsClock`) and the registry's duration come from
 * the same constants, so the grid always takes exactly the last 2 s of the player's timer. The
 * grid is always in the DOM (it is what assistive technology reads); the playing view is
 * decorative and fades under it.
 */
import React, { useCallback, useEffect } from 'react';
import { useTranslation } from '../../../../i18n';
import { cn } from '../../../../utils/classnames';
import { logRecapPlay } from '../../memoriesLog';
import type { MonthsData, RecapPhoto } from '../api';
import { isMonth, monthLabel, monthsEyebrowCopy, monthsSummaryCopy } from '../recapCopy';
import type { SlideProps } from './common';
import { Eyebrow, SlideTitle } from './kit/chrome';
import { HerText } from './kit/HerText';
import { monthsPhaseAt, monthsShown, nextMonthsChange } from './kit/monthsClock';
import { SlideFrame } from './kit/SlideFrame';
import { StagePhoto } from './kit/StagePhoto';
import { useSlideClock } from './kit/useSlideClock';

/** The grid has six columns from seven months on; up to six it is one row (Ref §B.4.1). */
const GRID_COLUMNS = 6;
/** A grid figure never grows past this (design px), however few the months. */
const FIGURE_MAX_W = 180;
/** A figure's shape (Ref §B.4.1: `aspect-ratio 1 / 1.18`). */
const FIGURE_RATIO = 1.18;
/** The playing photo column: the cover's (Ref §B.0), her face a little above the middle. */
const PLAY_W = 560;
const PLAY_H = 800;
const PLAY_FACE_Y = 0.4;
/**
 * The text column of the playing view: from 600 to 64 px short of the right edge. The eyebrow, the
 * month block and the strip all keep to it, so they share one right edge.
 */
const TEXT_LEFT = 600;
const TEXT_RIGHT = 64;
/** The strip spans the text column; thumbs share it, 8 px apart, at most 100 px wide (the cover film's thumb). */
const STRIP_W = 1280 - TEXT_LEFT - TEXT_RIGHT;
const STRIP_GAP = 8;
const STRIP_MAX = 100;

/** Every fade on the slide: the months' crossfade, the strip's steps, and the grid coming and going. */
const FADE = 'transition-opacity duration-glide ease-standard motion-reduce:transition-none';

/**
 * A month's label as `monthLabel` makes it for the language: the numeral and, when there is one,
 * the small word after it (zh / ja `4月`; English the name alone, `Apr`). Read as one word.
 */
const MonthName: React.FC<{ month: number; year: number; suffixClass: string; testId?: string; className?: string }> = ({
    month, year, suffixClass, testId, className,
}) => {
    const { t } = useTranslation();
    const { numeral, suffix } = monthLabel(month, year, t);
    return (
        <p data-testid={testId} className={className}>
            {numeral}
            {suffix && <span className={suffixClass}>{suffix}</span>}
        </p>
    );
};

/** The tile a month without a photo shows: a still wash of the group's colour (Ref §B.4.4 `.noph`). */
const Tile: React.FC<{ testId: string; className?: string; orbs?: boolean }> = ({ testId, className, orbs }) => (
    <div data-testid={testId} aria-hidden="true" className={cn('overflow-hidden bg-recap-tint', className)}>
        {orbs && (
            <>
                <div className="absolute -left-[140px] -top-[120px] aspect-square w-[420px] rounded-full bg-expressive-orb-1" />
                <div className="absolute -bottom-[160px] left-[180px] aspect-square w-[360px] rounded-full bg-expressive-orb-2" />
            </>
        )}
    </div>
);

/** A month's photo filling `className`'s box, or its tile. */
const MonthPhoto: React.FC<{ photo: RecapPhoto | null; boxW: number; boxH: number; fy?: number; tileTestId: string; className: string }> = ({
    photo, boxW, boxH, fy, tileTestId, className,
}) => (photo
    ? <StagePhoto photo={photo} boxW={boxW} boxH={boxH} fx={0.5} fy={fy} className={className} />
    : <Tile testId={tileTestId} className={className} />);

export const Months: React.FC<SlideProps<MonthsData>> = ({ data, recap, nickname, reducedMotion, paused, still }) => {
    const { t, i18n } = useTranslation();
    // A year has twelve months: more cells than that are malformed, and drawn as the first twelve.
    const tooMany = data.cells.length > monthsShown(data.cells.length);
    const cells = tooMany ? data.cells.slice(0, monthsShown(data.cells.length)) : data.cells;
    const shownData = tooMany ? { ...data, cells } : data;
    const n = cells.length;
    const next = useCallback((ms: number) => nextMonthsChange(ms, n), [n]);
    // Still and reduced motion never start the clock; a pause holds it where it stopped.
    const elapsed = useSlideClock(!still && !reducedMotion && !paused, next);
    const calm = still || reducedMotion || paused;
    const clockPhase = monthsPhaseAt(elapsed, n);
    const current = calm || clockPhase.kind === 'grid' ? null : clockPhase.index;
    const showGrid = current === null;

    const badMonths = cells.some((c) => !isMonth(c.month));
    useEffect(() => {
        // A month the slide cannot name is drawn as its bare number; say so once per visit, by code only.
        if (badMonths) logRecapPlay('data_fallback', { key: 'months', reason: 'bad_month' });
    }, [badMonths]);
    useEffect(() => {
        if (tooMany) logRecapPlay('data_fallback', { key: 'months', reason: 'bad_cells' });
    }, [tooMany]);

    const eyebrow = monthsEyebrowCopy(shownData);
    const eyebrowText = t(eyebrow.key, eyebrow.params);
    const summary = monthsSummaryCopy(shownData, recap.year, i18n.language);
    const columns = n > GRID_COLUMNS ? GRID_COLUMNS : Math.max(1, n);
    // The month the playing view holds under the grid: where a pause stopped (so resuming fades
    // straight back to it), or the last month once the months have played.
    const shown = clockPhase.kind === 'month' ? clockPhase.index : Math.max(0, n - 1);
    const thumbW = n ? Math.min(STRIP_MAX, (STRIP_W - STRIP_GAP * (n - 1)) / n) : 0;
    const herLine = 'phrase-break text-pretty [&_.underline]:whitespace-nowrap';

    return (
        <SlideFrame variant="paper" slideKey="months">
            <div data-testid="months" data-phase={showGrid ? 'grid' : 'month'} data-month={current ?? undefined} className="absolute inset-0">
                {/* Playing: one month at a time, decorative (the grid below is what is read). */}
                <div data-testid="months-play" aria-hidden="true" className="absolute inset-0">
                    {cells.map((cell, i) => (
                        <div
                            key={`photo-${i}`}
                            data-testid="months-play-photo"
                            data-current={String(i === shown)}
                            className={cn('absolute left-0 top-0 h-[800px] w-[560px] mask-recap-fade', FADE, i === shown ? 'opacity-100' : 'opacity-0')}
                        >
                            {cell.photo
                                ? <StagePhoto photo={cell.photo} boxW={PLAY_W} boxH={PLAY_H} fx={0.5} fy={PLAY_FACE_Y} />
                                : <Tile testId="months-play-panel" className="relative h-full w-full" orbs />}
                        </div>
                    ))}

                    <div className="absolute left-[600px] right-[64px] top-[92px]">
                        <Eyebrow>{eyebrowText}</Eyebrow>
                    </div>
                    {/* The month block sits in the middle of the space between the eyebrow and the
                        strip's tallest thumbnails (bottom 44 + 118 + caption), whatever its line's length. */}
                    {cells.map((cell, i) => (
                        <div
                            key={`month-${i}`}
                            data-testid="months-play-month"
                            data-current={String(i === shown)}
                            className={cn(
                                'absolute bottom-[200px] left-[600px] right-[64px] top-[130px] flex flex-col justify-center',
                                FADE,
                                i === shown ? 'opacity-100' : 'opacity-0',
                            )}
                        >
                            <MonthName
                                month={cell.month}
                                year={recap.year}
                                testId="months-play-numeral"
                                suffixClass="ml-2 text-stage-34"
                                className="font-display text-stage-132 font-light tracking-stage-tight text-accent-strong"
                            />
                            {cell.line && (
                                <HerText
                                    as="p"
                                    text={cell.line.text}
                                    nickname={nickname}
                                    className={cn('mt-8 line-clamp-4 text-stage-30 text-primary', herLine)}
                                />
                            )}
                        </div>
                    ))}

                    {n > 0 && (
                        <ol data-testid="months-strip" className="absolute bottom-[44px] left-[600px] right-[64px] flex items-end gap-2">
                            {cells.map((cell, i) => {
                                const state = i < shown ? 'past' : i === shown ? 'current' : 'future';
                                return (
                                    <li
                                        key={`thumb-${i}`}
                                        data-testid="months-thumb"
                                        data-state={state}
                                        // Told apart without colour: the current month's frame rises and is ringed
                                        // (its caption stays on the strip's baseline), the months to come are
                                        // faded, the months played stay whole.
                                        className={cn(
                                            'min-w-0 max-w-[100px] flex-1',
                                            FADE,
                                            state === 'future' ? 'opacity-40' : 'opacity-100',
                                        )}
                                    >
                                        <div
                                            data-testid="months-thumb-frame"
                                            data-months-frame=""
                                            className={cn(
                                                'relative aspect-[1/1.18] w-full rounded-xs shadow-recap-print transition-transform duration-glide ease-standard motion-reduce:transition-none',
                                                state === 'current' && '-translate-y-2 ring-2 ring-accent',
                                            )}
                                        >
                                            <MonthPhoto
                                                photo={cell.photo}
                                                boxW={thumbW}
                                                boxH={thumbW * FIGURE_RATIO}
                                                tileTestId="months-thumb-tile"
                                                // One step stronger than the grid's tint: at 40 % a month to come
                                                // without a photo keeps its shape on the paper.
                                                className="absolute inset-0 h-full w-full rounded-xs bg-recap-heat-1"
                                            />
                                        </div>
                                        <MonthName
                                            month={cell.month}
                                            year={recap.year}
                                            testId="months-thumb-label"
                                            suffixClass=""
                                            className={cn('mt-1.5 font-sans text-stage-11 tracking-stage-meta', state === 'current' ? 'font-semibold text-primary' : 'text-muted')}
                                        />
                                    </li>
                                );
                            })}
                        </ol>
                    )}
                </div>

                {/* The grid: every month together, on paper over the playing view. */}
                <div
                    data-testid="months-grid"
                    className={cn('absolute inset-0 bg-memories-paper', FADE, showGrid ? 'opacity-100' : 'opacity-0')}
                >
                    {/* Ref §B.4.1's padding (60 56 36) as the column's place on the grid. */}
                    <div className="absolute bottom-[36px] left-[56px] right-[56px] top-[60px] flex flex-col">
                    <Eyebrow>{eyebrowText}</Eyebrow>
                    <SlideTitle size={30} className="mt-2.5">{t('recap.months.title')}</SlideTitle>
                    <ol
                        data-testid="months-grid-list"
                        aria-label={t(summary.key, summary.params)}
                        className="mt-6 grid flex-1 content-center justify-center gap-3.5"
                        style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, ${FIGURE_MAX_W}px))` }}
                    >
                        {cells.map((cell, i) => (
                            <li key={`cell-${i}`} data-testid="months-cell" className="min-w-0">
                                <div className="relative aspect-[1/1.18] w-full overflow-hidden rounded-sm bg-recap-tint shadow-recap-print">
                                    <MonthPhoto
                                        photo={cell.photo}
                                        boxW={FIGURE_MAX_W}
                                        boxH={FIGURE_MAX_W * FIGURE_RATIO}
                                        fy={0.25}
                                        tileTestId="months-tile"
                                        className="absolute inset-0 h-full w-full"
                                    />
                                    {/* The scrim keeps the white numeral readable on a photo; the tile is light and calm, so
                                        its numeral is the group's ink instead and needs none. */}
                                    {cell.photo && <div aria-hidden="true" className="absolute inset-x-0 top-0 h-16 bg-recap-scrim-top" />}
                                    <MonthName
                                        month={cell.month}
                                        year={recap.year}
                                        testId="months-numeral"
                                        suffixClass="ml-0.5 text-stage-12"
                                        className={cn(
                                            'absolute left-2.5 top-1.5 font-display text-stage-25 font-normal',
                                            cell.photo ? 'text-recap-on-dark text-shadow-recap' : 'text-accent-strong',
                                        )}
                                    />
                                </div>
                                {cell.line && (
                                    <div data-testid="months-caption" className="mt-2">
                                        <HerText
                                            as="p"
                                            text={cell.line.text}
                                            nickname={nickname}
                                            className={cn('line-clamp-2 text-stage-12 text-secondary', herLine)}
                                        />
                                    </div>
                                )}
                            </li>
                        ))}
                    </ol>
                    </div>
                </div>
            </div>
        </SlideFrame>
    );
};
