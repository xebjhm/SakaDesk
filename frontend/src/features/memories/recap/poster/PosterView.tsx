/**
 * The year poster itself (spec §8.2, R4 decisions §3–4): a 448 × 560 design-px node, purely
 * presentational, drawn from the fits computed outside (`posterFits`: `fitPoster` for full-bleed,
 * `fitPaper` for paper); it draws the lines each fit carries and never cuts the text itself.
 * It draws the layout it is given; when paper cannot hold the sentence, giving it full-bleed is the
 * caller's part (`shownLayout`). The root's `data-fits` is the word of the fit that is drawn
 * (`fit.fits` or `paper.fits`), for the tests and the gallery's shooter.
 * Full-bleed: the photo fills the poster, a navy scrim on the text's side (or at the foot for
 * rows) and her words over it. Paper: the photo in a box with a print shadow, her words in ink
 * beside it. Both end in the same foot: the year and the group (and "with <nickname>" when shown;
 * never for the fallback word a fan without a nickname is drawn with) on one line that ends in an
 * ellipsis when it is too long, so the foot's height never grows,
 * her name with the date (or, for her phrase, how often she said it), the 53 weekly bars, and the
 * Japanese tagline with the product name.
 *
 * Blur: the photo drawn is `frosted`, the frosted copy the caller made once (`useFrosted`) for
 * every copy of the poster it mounts; it is centred (a blurred centre square has no crop to keep).
 * The original never enters this node (no `src`, no background): while `frosted` is null (pending,
 * or frosting failed), or is not a `data:image/` URL, or is the original's own URL, no photo is
 * drawn. The text never moves when blur toggles. The
 * root has no radius and no shadow: those are the preview wrapper's.
 *
 * Forced colours (Windows High Contrast) never restyle it: the poster is artwork, like an image,
 * so the root sets `forced-color-adjust: none` and the preview shows exactly what Save writes
 * (no system backplates under the text, the scrim kept). The preview wrapper keeps its own outline.
 */
import React, { forwardRef } from 'react';
import { useTranslation } from '../../../../i18n';
import { getServiceDisplayName } from '../../../../data/services';
import { cn } from '../../../../utils/classnames';
import type { RecapPhoto } from '../api';
import { sentenceDate } from '../recapCopy';
import type { PaperFit, PosterFit } from './fitPoster';
import { posterNickname, posterWithNickname, type PosterLayout } from './posterFits';
import { PosterText } from './posterText';

export type { PosterLayout } from './posterFits';

export interface PosterViewProps {
    layout: PosterLayout;
    photo: RecapPhoto;
    /** Sentence mode: its date (`YYYY-MM-DD`). Phrase mode: null, and `phraseCount` is set. */
    date: string | null;
    phraseCount?: number | null;
    year: number;
    /** The service id (group name in the footer). */
    serviceId: string;
    memberName: string;
    /** The word drawn for the fan: their nickname as entered, or the fallback word (`nicknameFallback`). */
    nickname: string;
    showNickname: boolean;
    /** `nickname` is the fallback word (no nickname set): always drawn, and no "with" line in the foot. */
    nicknameFallback?: boolean;
    blur: boolean;
    /**
     * The frosted copy of `photo` (`useFrosted(...).url`): drawn under blur only when it is a
     * `data:image/` URL other than `photo.media_url`; anything else (null included) draws no
     * photo. Ignored without blur.
     */
    frosted: string | null;
    weekly: readonly number[];
    /** The full-bleed placement and the paper one, from `posterFits`; each carries the lines it draws. */
    fit: PosterFit;
    paper: PaperFit;
    /** The photo drawn could not be loaded (`<img>` `error`). */
    onPhotoError?: () => void;
}

/** Weeks in the foot's bars, their height and the faint floor of an empty week (poster px). */
const WEEKS = 53;
const BAR_H = 22;
const BAR_MIN = 2;

const SCRIM: Record<'right' | 'left' | 'bottom', string> = {
    right: 'bg-recap-poster-scrim-right',
    left: 'bg-recap-poster-scrim-left',
    bottom: 'bg-recap-poster-scrim-bottom',
};

/** Private-use marks standing in for the nickname and the group in a translated line, so each can be wrapped. */
const NICK_MARK = '\uE000';
const GROUP_MARK = '\uE001';

/** `text` with each mark replaced by its node (the strings around them kept as they are). */
function withMarks(text: string, marks: Record<string, React.ReactNode>): React.ReactNode[] {
    return text.split(/([\uE000\uE001])/u).filter((part) => part !== '')
        .map((part, i) => <React.Fragment key={i}>{part in marks ? marks[part] : part}</React.Fragment>);
}

/** The frosted copy when it can only be one (a `data:image/` URL that is not the original), else null. */
function frostedOnly(frosted: string | null, original: string): string | null {
    return frosted !== null && frosted.startsWith('data:image/') && frosted !== original ? frosted : null;
}

export const PosterView = forwardRef<HTMLDivElement, PosterViewProps>(({
    layout, photo, date, phraseCount = null, year, serviceId, memberName, nickname, showNickname, nicknameFallback = false, blur, frosted,
    weekly, fit, paper, onPhotoError,
}, ref) => {
    const { t } = useTranslation();
    const full = layout === 'full';
    // The one rule the fits and the measurer use for the nickname as drawn.
    const drawnNickname = posterNickname({ nickname, showNickname, nicknameFallback });
    const footNickname = posterWithNickname({ nickname, showNickname, nicknameFallback });
    // Blurred: a frosted data URL or nothing; never the original (not even one handed back as its frost).
    const src = blur ? frostedOnly(frosted, photo.media_url) : photo.media_url || null;
    const side = full ? (fit.side ?? 'bottom') : 'right';
    const mode = full ? fit.mode : 'vertical';

    // Each locale's strings carry their own separator; the group and the nickname are Japanese text.
    const yearLine = withMarks(t('recap.poster.footYear', { year, group: GROUP_MARK }), {
        [GROUP_MARK]: <span lang="ja">{getServiceDisplayName(serviceId)}</span>,
    });
    const withNickname = footNickname.trim() !== ''
        ? withMarks(t('recap.poster.withNickname', { nickname: NICK_MARK }), { [NICK_MARK]: <span lang="ja">{footNickname}</span> })
        : null;
    const counted = typeof phraseCount === 'number';
    const dateLine = counted ? t('recap.poster.saidTimes', { count: phraseCount }) : date !== null ? sentenceDate(date, t) : null;
    // The bars and their scale read the same 53 weeks (a longer list is cut, a shorter one padded).
    const weeks = Array.from({ length: WEEKS }, (_, i) => weekly[i] ?? 0);
    const most = Math.max(0, ...weeks);

    const img = (objectPosition: string) => (src === null ? null : (
        <img
            data-testid="poster-photo"
            alt=""
            src={src}
            className="absolute inset-0 h-full w-full object-cover"
            style={{ objectPosition: blur ? 'center' : objectPosition }}
            onError={onPhotoError}
        />
    ));

    return (
        <div
            ref={ref}
            data-testid="poster-view"
            data-recap-poster=""
            data-layout={layout}
            data-fits={(full ? fit.fits : paper.fits) ? 'true' : 'false'}
            data-mode={mode}
            data-side={side}
            data-blur={blur ? 'true' : 'false'}
            className={cn('relative h-[560px] w-[448px] overflow-hidden [forced-color-adjust:none]', full ? 'bg-recap-black' : 'bg-memories-paper')}
        >
            {full ? (
                <>
                    {img(fit.crop.objectPosition)}
                    <div aria-hidden data-testid="poster-scrim" className={cn('absolute inset-0', SCRIM[side])} />
                    <PosterText
                        mode={fit.mode}
                        lines={fit.lines}
                        nickname={drawnNickname}
                        size={fit.size}
                        dark
                        className="absolute"
                        style={{ left: fit.text.x, top: fit.text.y, ...(fit.mode === 'horizontal' ? { width: fit.text.w } : {}) }}
                    />
                </>
            ) : (
                <>
                    <div
                        data-testid="poster-photo-box"
                        className="absolute overflow-hidden rounded-recap-poster-photo shadow-recap-print"
                        style={{ left: paper.photo.x, top: paper.photo.y, width: paper.photo.w, height: paper.photo.h }}
                    >
                        {img(paper.crop.objectPosition)}
                    </div>
                    <PosterText
                        mode="vertical"
                        lines={paper.lines}
                        nickname={drawnNickname}
                        size={paper.size}
                        dark={false}
                        className="absolute"
                        style={{ left: paper.text.x, top: paper.text.y }}
                    />
                </>
            )}

            <div data-testid="poster-foot" className={cn('absolute bottom-[18px] left-[26px] right-[26px]', full ? 'text-recap-on-dark' : 'text-primary')}>
                {/* One line, an ellipsis past the margin: the foot's height, which the fits assume, holds for any nickname. */}
                <p className={cn('truncate font-sans text-stage-11 font-semibold tracking-recap-poster-foot', !full && 'text-accent-strong')}>
                    {yearLine}
                    {withNickname && <>{' '}{withNickname}</>}
                </p>
                {/* Her name on a tight line (the reference's 1.25), the date or "said N times" on its baseline at the right. */}
                <div data-testid="poster-name-row" className="mt-1 flex items-baseline justify-between">
                    <p lang="ja" className="font-display text-stage-25 font-semibold leading-tight">{memberName}</p>
                    {dateLine !== null && (
                        <p data-testid="poster-date" className={cn('font-display text-stage-12', !full && 'text-secondary')}>
                            {dateLine}
                        </p>
                    )}
                </div>
                <div aria-hidden data-testid="poster-bars" className="mt-3 flex h-[22px] items-end gap-0.5">
                    {weeks.map((c, i) => {
                        const height = most > 0 ? Math.max(BAR_MIN, Math.round((BAR_H * c) / most)) : BAR_MIN;
                        const tone = full
                            ? (c > 0 ? 'bg-recap-on-dark-strong' : 'bg-recap-on-dark-soft')
                            : (c > 0 ? 'bg-recap-heat-3' : 'bg-recap-heat-1');
                        return <span key={i} data-testid="poster-bar" className={cn('flex-1 rounded-xs', tone)} style={{ height }} />;
                    })}
                </div>
                <div className={cn('mt-2 flex justify-between font-sans text-stage-11 tracking-recap-poster-mark', !full && 'text-secondary')}>
                    <span lang="ja">{t('recap.poster.tagline')}</span>
                    <span lang="en">SakaDesk</span>
                </div>
            </div>
        </div>
    );
});
PosterView.displayName = 'PosterView';
