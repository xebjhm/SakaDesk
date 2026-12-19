/**
 * The Title page style (posters spec §3.2): the year as a book's title page. Her photo fills the
 * upper 325 px (cropped by the poster's her-box rule), then on paper the eyebrow "{group} ・
 * MEMORIES", the year, up to three facts and one line of hers (`titleLine`; left out when null);
 * the shared foot without the weekly bars. Presentational; `photoSrc` is the soft bitmap when Soft
 * focus is on.
 */
import React, { forwardRef } from 'react';
import { useTranslation } from '../../../../../i18n';
import { cn } from '../../../../../utils/classnames';
import { splitNickname } from '../../../../messages/utils/nickname';
import { shownNickname } from '../../../shared/nicknameMask';
import type { RecapPhoto, RecapPosterFact } from '../../api';
import { POSTER, crop } from '../fitPoster';
import { posterNickname } from '../posterFits';
import { PosterFoot } from '../PosterFoot';
import { GROUP_MARK, groupMark, withMarks } from '../posterMarks';
import { factCopy, factSize } from '../posterStyles';
import { TITLE } from './styleGeometry';

export interface TitlePageProps {
    photo: RecapPhoto;
    photoSrc?: string | null;
    soft?: boolean;
    year: number;
    serviceId: string;
    memberName: string;
    nickname: string;
    showNickname: boolean;
    nicknameFallback?: boolean;
    facts: readonly RecapPosterFact[];
    line: string | null;
    onPhotoError?: () => void;
}

export const TitlePage = forwardRef<HTMLDivElement, TitlePageProps>(({
    photo, photoSrc = null, soft = false, year, serviceId, memberName, nickname, showNickname, nicknameFallback = false, facts, line, onPhotoError,
}, ref) => {
    const { t } = useTranslation();
    const drawn = shownNickname(posterNickname({ nickname, showNickname, nicknameFallback }));
    const c = crop(photo, POSTER.W, TITLE.PHOTO_H, 0.5, POSTER.TARGET_Y.vertical);
    const src = photoSrc ?? (photo.media_url || null);
    const lines = facts.slice(0, 3).map((f) => { const copy = factCopy(f); return t(copy.key, copy.params); });
    const size = factSize(lines);
    return (
        <div
            ref={ref}
            data-testid="poster-view"
            data-recap-poster=""
            data-style="title_page"
            data-soft={soft ? 'true' : 'false'}
            className="relative h-[560px] w-[448px] overflow-hidden bg-memories-paper text-primary [forced-color-adjust:none]"
        >
            <div data-poster-block="photo" className="absolute left-0 top-0 w-[448px] overflow-hidden" style={{ height: TITLE.PHOTO_H }}>
                {src !== null && (
                    <img data-testid="poster-photo" alt="" src={src} className="absolute inset-0 h-full w-full object-cover" style={{ objectPosition: c.objectPosition }} onError={onPhotoError} />
                )}
            </div>
            <p data-testid="poster-title-eyebrow" data-poster-block="eyebrow" className="absolute left-[26px] right-[26px] truncate font-sans text-stage-11 font-semibold leading-none tracking-recap-poster-mark text-accent-strong" style={{ top: TITLE.EYEBROW_Y }}>
                {withMarks(t('recap.poster.titleEyebrow', { group: GROUP_MARK }), groupMark(serviceId))}
            </p>
            <p data-testid="poster-title-year" data-poster-block="year" className="absolute left-[26px] font-display text-stage-46 font-semibold leading-none" style={{ top: TITLE.YEAR_Y }}>
                {year}
            </p>
            <ul data-poster-block="facts" className="absolute flex flex-col" style={{ left: TITLE.FACTS_X, top: TITLE.FACTS_Y, width: TITLE.FACTS_W }}>
                {lines.map((text, i) => (
                    <li key={i} data-testid="poster-fact" className={cn('truncate whitespace-nowrap font-sans leading-snug', size === 12 ? 'text-stage-12' : 'text-stage-11')}>{text}</li>
                ))}
            </ul>
            {line !== null && (
                <p data-testid="poster-title-line" data-poster-block="line" lang="ja" className="absolute left-[26px] right-[26px] whitespace-nowrap font-display text-stage-14 leading-tight" style={{ top: TITLE.LINE_Y }}>
                    {splitNickname(line).map((part, i) => (part.placeholder
                        ? <span key={i} className="font-semibold">{drawn}</span>
                        : <React.Fragment key={i}>{part.text}</React.Fragment>))}
                </p>
            )}
            <PosterFoot tone="paper" year={year} serviceId={serviceId} memberName={memberName} nickname={nickname} showNickname={showNickname} nicknameFallback={nicknameFallback} detail={null} weekly={null} />
        </div>
    );
});
TitlePage.displayName = 'TitlePage';
