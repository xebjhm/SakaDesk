/**
 * The year poster itself (spec §8.2, R4 decisions §3–4): a 448 × 560 design-px node, purely
 * presentational, drawn from the fits computed outside (`posterFits`: `fitPoster` for full-bleed,
 * `fitPaper` for paper); it draws the lines each fit carries and never cuts the text itself.
 * It draws the layout it is given; when paper cannot hold the sentence, giving it full-bleed is the
 * caller's part (`shownLayout`). The root's `data-fits` is the word of the fit that is drawn
 * (`fit.fits` or `paper.fits`), for the tests and the gallery's shooter.
 * Full-bleed: the photo fills the poster, a navy scrim on the text's side (or at the foot for
 * rows) and her words over it. Paper: the photo in a box with a print shadow, her words in ink
 * beside it. Both end in the shared foot (`PosterFoot`): the year and the group, her name with the
 * date (or, for her phrase, how often she said it), the 53 weekly bars and the tagline. The root's
 * `data-style` is "sentence", as the other member poster styles name theirs.
 *
 * Soft focus: the photo drawn is `photoSrc` when given (the soft bitmap the caller made once,
 * `useSoftFocus`, for every copy it mounts), else the original; the bitmap keeps the photo's frame,
 * so the crop is the same. The text never moves when Soft focus toggles. The
 * root has no radius and no shadow: those are the preview wrapper's.
 *
 * Forced colours (Windows High Contrast) never restyle it: the poster is artwork, like an image,
 * so the root sets `forced-color-adjust: none` and the preview shows exactly what Save writes
 * (no system backplates under the text, the scrim kept). The preview wrapper keeps its own outline.
 */
import { forwardRef } from 'react';
import { useTranslation } from '../../../../i18n';
import { cn } from '../../../../utils/classnames';
import type { RecapPhoto } from '../api';
import { sentenceDate } from '../recapCopy';
import type { PaperFit, PosterFit } from './fitPoster';
import { PosterFoot } from './PosterFoot';
import { posterNickname, type PosterLayout } from './posterFits';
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
    /** Soft focus is on (the root's `data-soft`); the bitmap itself comes as `photoSrc`. */
    soft?: boolean;
    /**
     * The bitmap drawn in place of `photo.media_url` (the soft copy, `useSoftFocus(...).urlOf`): it
     * keeps the photo's frame, so the same crop applies. `undefined` or null draws the original.
     */
    photoSrc?: string | null;
    weekly: readonly number[];
    /** The full-bleed placement and the paper one, from `posterFits`; each carries the lines it draws. */
    fit: PosterFit;
    paper: PaperFit;
    /** The photo drawn could not be loaded (`<img>` `error`). */
    onPhotoError?: () => void;
}

const SCRIM: Record<'right' | 'left' | 'bottom', string> = {
    right: 'bg-recap-poster-scrim-right',
    left: 'bg-recap-poster-scrim-left',
    bottom: 'bg-recap-poster-scrim-bottom',
};

export const PosterView = forwardRef<HTMLDivElement, PosterViewProps>(({
    layout, photo, date, phraseCount = null, year, serviceId, memberName, nickname, showNickname, nicknameFallback = false, soft = false, photoSrc = null,
    weekly, fit, paper, onPhotoError,
}, ref) => {
    const { t } = useTranslation();
    const full = layout === 'full';
    // The one rule the fits and the measurer use for the nickname as drawn.
    const drawnNickname = posterNickname({ nickname, showNickname, nicknameFallback });
    const src = photoSrc ?? (photo.media_url || null);
    const side = full ? (fit.side ?? 'bottom') : 'right';
    const mode = full ? fit.mode : 'vertical';
    const counted = typeof phraseCount === 'number';
    const dateLine = counted ? t('recap.poster.saidTimes', { count: phraseCount }) : date !== null ? sentenceDate(date, t) : null;
    const img = (objectPosition: string) => (src === null ? null : (
        <img
            data-testid="poster-photo"
            alt=""
            src={src}
            className="absolute inset-0 h-full w-full object-cover"
            style={{ objectPosition }}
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
            data-style="sentence"
            data-soft={soft ? 'true' : 'false'}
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

            <PosterFoot
                tone={full ? 'dark' : 'paper'}
                year={year}
                serviceId={serviceId}
                memberName={memberName}
                nickname={nickname}
                showNickname={showNickname}
                nicknameFallback={nicknameFallback}
                detail={dateLine}
                weekly={weekly}
            />
        </div>
    );
});
PosterView.displayName = 'PosterView';
