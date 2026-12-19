/**
 * The Twelve months style (posters spec §3.4): the month-best photos (the cover's film strip) in a
 * 4 × 3 grid, January first, each with its month label; every month without a photo (none that
 * month, before the subscription, still to come: `monthTiles`) is one quiet tile, a tan paper
 * (`bg-recap-letter`, its fill drawn at `opacity-60`) with no outline and no shadow, its label
 * kept. A month whose photo has no file to draw (an empty URL), or that the caller has taken out
 * because it cannot be loaded (`onPhotoError(photo)` names the photo; the page then hands the tile
 * as `paper`), is that same quiet tile, so the preview shows what Save writes. No sentence; the
 * shared foot with the weekly bars. `srcOf` gives a photo's soft bitmap when Soft focus is on.
 */
import { forwardRef } from 'react';
import { useTranslation } from '../../../../../i18n';
import { cn } from '../../../../../utils/classnames';
import type { RecapPhoto } from '../../api';
import { monthLabel } from '../../recapCopy';
import { POSTER, crop } from '../fitPoster';
import { PosterFoot } from '../PosterFoot';
import { GROUP_MARK, groupMark, withMarks } from '../posterMarks';
import type { MonthTile } from '../posterStyles';
import { TWELVE } from './styleGeometry';

/** The box each month's photo covers (the soft bitmap is made for it). */
export const TWELVE_TILE_BOX = { w: TWELVE.TILE_W, h: TWELVE.TILE_H } as const;

export interface TwelveMonthsProps {
    tiles: readonly MonthTile[];
    srcOf?: (photo: RecapPhoto) => string | null;
    soft?: boolean;
    weekly: readonly number[];
    year: number;
    serviceId: string;
    memberName: string;
    nickname: string;
    showNickname: boolean;
    nicknameFallback?: boolean;
    /** A tile's photo could not be loaded on screen: which one. */
    onPhotoError?: (photo: RecapPhoto) => void;
}

export const TwelveMonths = forwardRef<HTMLDivElement, TwelveMonthsProps>(({
    tiles, srcOf, soft = false, weekly, year, serviceId, memberName, nickname, showNickname, nicknameFallback = false, onPhotoError,
}, ref) => {
    const { t } = useTranslation();
    return (
        <div
            ref={ref}
            data-testid="poster-view"
            data-recap-poster=""
            data-style="twelve_months"
            data-soft={soft ? 'true' : 'false'}
            className="relative h-[560px] w-[448px] overflow-hidden bg-memories-paper text-primary [forced-color-adjust:none]"
        >
            <p data-poster-block="eyebrow" className="absolute left-[26px] right-[26px] truncate font-sans text-stage-11 font-semibold leading-none tracking-recap-poster-mark text-accent-strong" style={{ top: TWELVE.EYEBROW_Y }}>
                {withMarks(t('recap.poster.titleEyebrow', { group: GROUP_MARK }), groupMark(serviceId))}
            </p>
            <p data-poster-block="year" className="absolute left-[26px] font-display text-stage-34 font-semibold leading-none" style={{ top: TWELVE.YEAR_Y }}>{year}</p>
            {tiles.map((tile, i) => {
                const left = POSTER.M + (i % TWELVE.COLS) * TWELVE.COL;
                const top = TWELVE.GRID_Y + Math.floor(i / TWELVE.COLS) * TWELVE.ROW;
                const label = monthLabel(tile.month, year, t);
                const src = tile.kind === 'photo' ? (srcOf?.(tile.photo) ?? (tile.photo.media_url || null)) : null;
                // A photo with nothing to draw is the quiet tile, as a month without one.
                const kind = tile.kind === 'photo' && src === null ? 'paper' : tile.kind;
                return (
                    <div key={tile.month} data-testid="poster-month" data-kind={kind} data-poster-block={`month-${tile.month}`} className="absolute" style={{ left, top, width: TWELVE.TILE_W }}>
                        <div
                            data-testid="poster-month-box"
                            className={cn('relative overflow-hidden rounded-recap-poster-photo', kind === 'photo' ? 'shadow-recap-print' : 'bg-recap-letter opacity-60')}
                            style={{ height: TWELVE.TILE_H }}
                        >
                            {tile.kind === 'photo' && src !== null && (
                                <img
                                    data-testid="poster-photo"
                                    alt=""
                                    src={src}
                                    className="absolute inset-0 h-full w-full object-cover"
                                    style={{ objectPosition: crop(tile.photo, TWELVE.TILE_W, TWELVE.TILE_H, 0.5, POSTER.TARGET_Y.vertical).objectPosition }}
                                    onError={() => onPhotoError?.(tile.photo)}
                                />
                            )}
                        </div>
                        <p className="mt-0.5 font-sans text-stage-11 leading-none text-secondary">
                            {label.numeral}{label.suffix && <small className="text-stage-11">{label.suffix}</small>}
                        </p>
                    </div>
                );
            })}
            <PosterFoot tone="paper" year={year} serviceId={serviceId} memberName={memberName} nickname={nickname} showNickname={showNickname} nicknameFallback={nicknameFallback} detail={null} weekly={weekly} />
        </div>
    );
});
TwelveMonths.displayName = 'TwelveMonths';
