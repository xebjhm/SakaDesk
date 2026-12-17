/**
 * What the reader starred this year (Ref §B.10): the served total large with its ★, a title that
 * says how many moments they kept, the kinds they starred, and up to six tiles (her ★ photos, then
 * her ★ lines) in the served order. The ★ are the reader's own doing: nothing here says what she
 * meant, and the tiles are some of the moments, never ranked and never said to be all of them.
 */
import React, { useEffect, useMemo } from 'react';
import { Image as ImageIcon, MessageSquare, Mic, Star, Video, type LucideIcon } from 'lucide-react';
import { Trans, useTranslation } from '../../../../i18n';
import { cn } from '../../../../utils/classnames';
import { logRecapPlay } from '../../memoriesLog';
import type { RecapMessageType, StarsData } from '../api';
import {
    formatCount, starKindCopy, starKinds, starTextStep, starTiles, starsFallbacks, starsTitleCopy, starsTotalSize,
    type StarTextSize, type StarTile, type StarsTotalSize,
} from '../recapCopy';
import type { SlideProps } from './common';
import { playState } from './style';
import { Eyebrow, SlideTitle } from './kit/chrome';
import { HerText } from './kit/HerText';
import { SlideFrame } from './kit/SlideFrame';
import { StagePhoto } from './kit/StagePhoto';

/** The kinds' icons (Ref §D.3 names none for them; these are the app's message-type glyphs). */
const KIND_ICON: Record<RecapMessageType, LucideIcon> = { picture: ImageIcon, video: Video, voice: Mic, text: MessageSquare };

const TOTAL_TEXT: Record<StarsTotalSize, string> = {
    170: 'text-stage-170', 132: 'text-stage-132', 84: 'text-stage-84', 72: 'text-stage-72', 60: 'text-stage-60',
};
const LINE_TEXT: Record<StarTextSize, string> = {
    22: 'text-stage-22', 18: 'text-stage-18', 16: 'text-stage-16', 15: 'text-stage-15',
};
/** The clamps `starTextClamp` derives from the tile's text room (6 at 22, 7 at 18, 8 at 16, 9 at 15). */
const LINE_CLAMP: Record<number, string> = { 6: 'line-clamp-6', 7: 'line-clamp-7', 8: 'line-clamp-8', 9: 'line-clamp-9' };

/**
 * The tile area is left 520, right 56, top 70, bottom 56 (704 × 674). Four to six tiles stand in
 * two rows of 224 × 329 (two rows and a 16 px gap fill the height), each row centred: 2 + 2,
 * 3 + 2, 3 + 3, one row drawn per entry of `rowsOf`. Three tiles or fewer stand in one centred row,
 * capped at 4 : 5 (224 × 280), so a lone row never stretches to the area's full height. The photo
 * fills the tile inside its 8 px edge.
 */
const TILE_W = 224;
const ROWS_TILE_H = 329;
const ROW_TILE_H = 280;
const TILE_EDGE = 8;
const ROW_MAX = 3;
/** Rows of tiles by count: one row up to three, then the first row takes three (two of four). */
const rowsOf = (n: number): number[] => (n <= ROW_MAX ? [n] : n === 4 ? [2, 2] : [ROW_MAX, n - ROW_MAX]);

/** The tiles fall in one after another, this far apart, once the total has come in. */
const TILE_STEP_MS = 80;
const TILES_AFTER_MS = 300;

/**
 * The ★ (Ref §D.3): filled, always the fixed star colour, never the group's. Decorative unless it
 * carries a word (`label`): in the eyebrow it stands for "your stars".
 */
const StarMark: React.FC<{ className?: string; label?: string; children?: React.ReactNode }> = ({ className, label }) => (
    <Star
        data-testid="star-mark"
        strokeWidth={1.75}
        {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
        className={cn('shrink-0 fill-current text-semantic-star', className)}
    />
);

const Tile: React.FC<{ tile: StarTile; index: number; row: boolean; nickname: string; calm: boolean; paused: boolean }> = ({
    tile, index, row, nickname, calm, paused,
}) => {
    const step = starTextStep(tile.kind === 'text' ? tile.text : '', nickname);
    return (
        // The lean is on the outer box, the entrance on the inner one, so the animation never drops the tilt.
        <li
            data-testid="star-tile"
            data-kind={tile.kind}
            className={cn(
                'min-h-0 min-w-0 w-[224px]',
                row ? 'h-[280px]' : 'h-[329px]',
                index % 2 === 0 ? '-rotate-[1.4deg]' : 'rotate-[1.2deg]',
            )}
        >
            <div
                className={cn(
                    'relative h-full w-full bg-memories-paper shadow-recap-print',
                    tile.kind === 'photo' ? 'p-2' : 'flex flex-col justify-center px-4 pb-4 pt-8',
                    !calm && 'animate-fan-in motion-reduce:animate-none',
                )}
                style={calm ? undefined : { animationDelay: `${TILES_AFTER_MS + index * TILE_STEP_MS}ms`, ...playState(paused) }}
            >
                {tile.kind === 'photo' ? (
                    <StagePhoto
                        photo={tile.photo}
                        boxW={TILE_W - 2 * TILE_EDGE}
                        boxH={(row ? ROW_TILE_H : ROWS_TILE_H) - 2 * TILE_EDGE}
                        className="bg-memories-washi"
                    />
                ) : (
                    // Her words are the tile: the largest size at which every served line sits whole (so
                    // phrase breaking never has to cut a phrase), clamped at what the tile's text room holds.
                    <HerText
                        as="p"
                        text={tile.text}
                        nickname={nickname}
                        className={cn(
                            'text-primary phrase-break text-pretty [&_.underline]:whitespace-nowrap',
                            LINE_TEXT[step.size], 'leading-relaxed', LINE_CLAMP[step.clamp],
                        )}
                    />
                )}
                <span className="absolute right-2.5 top-2 flex rounded-pill bg-memories-paper p-1 shadow-recap-print">
                    <StarMark className="h-[18px] w-[18px]" />
                </span>
            </div>
        </li>
    );
};

export const Stars: React.FC<SlideProps<StarsData>> = ({ data, nickname, reducedMotion, paused, still }) => {
    const { t, i18n } = useTranslation();
    const calm = reducedMotion || still;
    const { kinds } = useMemo(() => starKinds(data), [data]);
    const { tiles } = useMemo(() => starTiles(data), [data]);
    const fallbacks = useMemo(() => starsFallbacks(data), [data]);
    useEffect(() => {
        // What the slide could not draw as served, or a total at odds with the rest: by code only.
        for (const reason of fallbacks) logRecapPlay('data_fallback', { key: 'stars', reason });
    }, [fallbacks]);

    const title = starsTitleCopy(data);
    const total = formatCount(data.total, i18n.language);
    const rows = rowsOf(tiles.length);
    const row = rows.length === 1;

    return (
        <SlideFrame variant="warm" slideKey="stars">
            <div className="absolute left-[72px] top-[118px] w-[420px]">
                <Eyebrow>
                    <span data-testid="stars-eyebrow">
                        <Trans
                            i18nKey="recap.stars.eyebrow"
                            components={{ star: <StarMark label={t('recap.stars.starLabel')} className="inline-block h-[1.15em] w-[1.15em] align-text-bottom" /> }}
                        />
                    </span>
                </Eyebrow>
                <p data-testid="stars-total-line" className="mt-4 flex items-baseline whitespace-nowrap">
                    <span
                        data-testid="stars-total"
                        className={cn('font-display font-light tracking-stage-tight text-accent-strong', TOTAL_TEXT[starsTotalSize(total)])}
                    >
                        {total}
                    </span>
                    <StarMark className="ml-3 h-16 w-16" />
                </p>
                <SlideTitle size={30} className="mt-5 phrase-break text-pretty">{t(title.key, title.params)}</SlideTitle>
                {/* Each kind leads with its icon, so a gap parts them: a joining dot would dangle where English wraps. */}
                {kinds.length > 0 && (
                    <p data-testid="star-kinds" className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-1 font-sans text-stage-15 text-secondary">
                        {kinds.map((kind) => {
                            const Icon = KIND_ICON[kind.type];
                            const copy = starKindCopy(kind);
                            return (
                                <span key={kind.type} data-testid="star-kind" data-kind={kind.type} className="inline-flex items-center gap-1.5 whitespace-nowrap">
                                    <Icon aria-hidden="true" strokeWidth={1.75} className="h-4 w-4" />
                                    {t(copy.key, copy.params)}
                                </span>
                            );
                        })}
                    </p>
                )}
            </div>

            <div
                data-testid="star-tiles"
                data-layout={row ? 'row' : 'rows'}
                data-rows={rows.join('+')}
                className="absolute bottom-[56px] left-[520px] right-[56px] top-[70px] flex flex-col items-center justify-center gap-4"
            >
                {rows.map((count, r) => {
                    const first = rows.slice(0, r).reduce((sum, n) => sum + n, 0);
                    return (
                        <ol key={r} data-testid="star-row" className="flex items-center justify-center gap-4">
                            {tiles.slice(first, first + count).map((tile, j) => (
                                <Tile
                                    key={tile.kind === 'photo' ? `p-${tile.photo.message_id}-${first + j}` : `t-${tile.date}-${first + j}`}
                                    tile={tile}
                                    index={first + j}
                                    row={row}
                                    nickname={nickname}
                                    calm={calm}
                                    paused={paused}
                                />
                            ))}
                        </ol>
                    );
                })}
            </div>
        </SlideFrame>
    );
};
