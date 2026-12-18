/**
 * The year poster itself (spec §8.2, R4 decisions §3–4): a 448 × 560 design-px node, purely
 * presentational, drawn from a fit computed outside (`fitPoster` for full-bleed, `fitPaper` for
 * paper). Full-bleed: the photo fills the poster, a navy scrim on the text's side (or at the foot
 * for rows) and her words over it. Paper: the photo in a box with a print shadow, her words in ink
 * beside it. Both end in the same foot: the year and the group (and "with <nickname>" when shown),
 * her name with the date (or, for her phrase, how often she said it), the 53 weekly bars, and the
 * Japanese tagline with the product name.
 *
 * Blur: the photo drawn is the frosted copy (`useFrosted`); the original never enters this node
 * (no `src`, no background), and until the frosted copy is ready, or when frosting is unsupported,
 * no photo is drawn. The root has no radius and no shadow: those are the preview wrapper's.
 */
import { forwardRef, useMemo } from 'react';
import { useTranslation } from '../../../../i18n';
import { getServiceDisplayName } from '../../../../data/services';
import { cn } from '../../../../utils/classnames';
import type { RecapPhoto } from '../api';
import { sentenceDate } from '../recapCopy';
import { vsplit } from '../slides/kit/vsplit';
import type { PaperFit, PosterFit } from './fitPoster';
import { PosterText } from './posterText';
import { useFrosted } from './useFrosted';

export type PosterLayout = 'full' | 'paper';

export interface PosterViewProps {
    layout: PosterLayout;
    photo: RecapPhoto;
    /** Her words, placeholder kept. */
    text: string;
    /** Sentence mode: its date (`YYYY-MM-DD`). Phrase mode: null, and `phraseCount` is set. */
    date: string | null;
    phraseCount?: number | null;
    year: number;
    /** The service id (group name in the footer). */
    serviceId: string;
    memberName: string;
    /** The fan's nickname as entered; '' when none. */
    nickname: string;
    showNickname: boolean;
    blur: boolean;
    weekly: readonly number[];
    /**
     * The full-bleed placement (from `fitPoster`) and the paper one (from `fitPaper`), both fitted
     * to `vsplit(text, showNickname ? nickname : '').lines`: the columns the paper layout draws.
     */
    fit: PosterFit;
    paper: PaperFit;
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

/** A private-use mark standing in for the nickname in the translated "with" phrase, so it can be wrapped. */
const NICK_MARK = '\uE000';

export const PosterView = forwardRef<HTMLDivElement, PosterViewProps>(({
    layout, photo, text, date, phraseCount = null, year, serviceId, memberName, nickname, showNickname, blur, weekly, fit, paper,
}, ref) => {
    const { t } = useTranslation();
    const full = layout === 'full';
    const drawnNickname = showNickname ? nickname : '';
    const frosted = useFrosted(photo.media_url, blur);
    // Blurred: the frosted copy or nothing; never the original.
    const src = blur ? frosted : photo.media_url || null;
    // Paper sets her words in columns whatever the full-bleed fit chose.
    const columns = useMemo(() => (full ? [] : vsplit(text, drawnNickname).lines), [full, text, drawnNickname]);
    const side = full ? (fit.side ?? 'bottom') : 'right';
    const mode = full ? fit.mode : 'vertical';

    const withNickname = showNickname && nickname.trim() !== ''
        ? t('recap.poster.withNickname', { nickname: NICK_MARK }).split(NICK_MARK)
        : null;
    const counted = typeof phraseCount === 'number';
    const dateLine = counted ? t('recap.poster.saidTimes', { count: phraseCount }) : date !== null ? sentenceDate(date, t) : null;
    const most = Math.max(0, ...weekly);

    const img = (objectPosition: string) => (src === null ? null : (
        <img data-testid="poster-photo" alt="" src={src} className="absolute inset-0 h-full w-full object-cover" style={{ objectPosition }} />
    ));

    return (
        <div
            ref={ref}
            data-testid="poster-view"
            data-layout={layout}
            data-mode={mode}
            data-side={side}
            data-blur={blur ? 'true' : 'false'}
            className={cn('relative h-[560px] w-[448px] overflow-hidden', full ? 'bg-recap-black' : 'bg-memories-paper')}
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
                        lines={columns}
                        nickname={drawnNickname}
                        size={paper.size}
                        dark={false}
                        className="absolute"
                        style={{ left: paper.text.x, top: paper.text.y }}
                    />
                </>
            )}

            <div data-testid="poster-foot" className={cn('absolute bottom-[18px] left-[26px] right-[26px]', full ? 'text-recap-on-dark' : 'text-primary')}>
                <p className={cn('font-sans text-stage-11 font-semibold tracking-recap-poster-foot', !full && 'text-accent-strong')}>
                    {t('recap.poster.footYear', { year, group: getServiceDisplayName(serviceId) })}
                    {withNickname && (
                        <>
                            {' ・ '}
                            {withNickname[0]}
                            <span lang="ja">{nickname}</span>
                            {withNickname.slice(1).join('')}
                        </>
                    )}
                </p>
                <div className="relative mt-1">
                    <p lang="ja" className="font-display text-stage-25 font-semibold">{memberName}</p>
                    {dateLine !== null && (
                        <p data-testid="poster-date" className={cn('absolute bottom-1 right-0 font-display text-stage-12', !full && 'text-secondary')}>
                            {dateLine}
                        </p>
                    )}
                </div>
                <div aria-hidden data-testid="poster-bars" className="mt-3 flex h-[22px] items-end gap-0.5">
                    {Array.from({ length: WEEKS }, (_, i) => {
                        const c = weekly[i] ?? 0;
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
