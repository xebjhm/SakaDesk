/**
 * The foot every member poster style ends in (posters spec §3): the year and the group (and "with
 * <nickname>" when shown; never for the fallback word) on one line that ends in an ellipsis, so its
 * height never grows; her name with `detail` at its right (the Sentence style's date or "said N
 * times"; null for none); the 53 weekly bars when `weekly` is given (the Sentence and Twelve months
 * styles); the Japanese tagline with the product name: "a year on the same slope" (`recap.poster.tagline`)
 * for a 坂 group (`walksTheSlope(serviceId)`), else "a year walked together"
 * (`recap.poster.taglineTogether`). Anchored 18 px above the poster's bottom, so
 * leaving the bars out lowers its top from `POSTER.FOOT` (430) to 464.
 */
import React from 'react';
import { useTranslation } from '../../../../i18n';
import { cn } from '../../../../utils/classnames';
import { walksTheSlope } from '../slopeGroups';
import { posterWithNickname } from './posterFits';
import { GROUP_MARK, NICK_MARK, groupMark, withMarks } from './posterMarks';

/** Weeks in the foot's bars, their height and the faint floor of an empty week (poster px). */
const WEEKS = 53;
const BAR_H = 22;
const BAR_MIN = 2;

export interface PosterFootProps {
    tone: 'dark' | 'paper';
    year: number;
    serviceId: string;
    memberName: string;
    nickname: string;
    showNickname: boolean;
    nicknameFallback?: boolean;
    detail: string | null;
    weekly: readonly number[] | null;
}

export const PosterFoot: React.FC<PosterFootProps> = ({
    tone, year, serviceId, memberName, nickname, showNickname, nicknameFallback = false, detail, weekly,
}) => {
    const { t } = useTranslation();
    const dark = tone === 'dark';
    // Each locale's strings carry their own separator; the group and the nickname are Japanese text.
    const footNickname = posterWithNickname({ nickname, showNickname, nicknameFallback });
    const yearLine = withMarks(t('recap.poster.footYear', { year, group: GROUP_MARK }), groupMark(serviceId));
    const withNickname = footNickname.trim() !== ''
        ? withMarks(t('recap.poster.withNickname', { nickname: NICK_MARK }), { [NICK_MARK]: <span lang="ja">{footNickname}</span> })
        : null;
    // The bars and their scale read the same 53 weeks (a longer list is cut, a shorter one padded).
    const weeks = weekly === null ? null : Array.from({ length: WEEKS }, (_, i) => weekly[i] ?? 0);
    const most = weeks === null ? 0 : Math.max(0, ...weeks);
    const tagline = t(walksTheSlope(serviceId) ? 'recap.poster.tagline' : 'recap.poster.taglineTogether');
    return (
        <div data-testid="poster-foot" className={cn('absolute bottom-[18px] left-[26px] right-[26px]', dark ? 'text-recap-on-dark' : 'text-primary')}>
            {/* One line, an ellipsis past the margin: the foot's height, which the fits assume, holds for any nickname. */}
            <p className={cn('truncate font-sans text-stage-11 font-semibold tracking-recap-poster-foot', !dark && 'text-accent-strong')}>
                {yearLine}
                {withNickname && <>{' '}{withNickname}</>}
            </p>
            {/* Her name on a tight line (the reference's 1.25), the detail on its baseline at the right. */}
            <div data-testid="poster-name-row" className="mt-1 flex items-baseline justify-between">
                <p lang="ja" className="font-display text-stage-25 font-semibold leading-tight">{memberName}</p>
                {detail !== null && (
                    <p data-testid="poster-date" className={cn('whitespace-nowrap font-display text-stage-12', !dark && 'text-secondary')}>
                        {detail}
                    </p>
                )}
            </div>
            {weeks !== null && (
                <div aria-hidden data-testid="poster-bars" className="mt-3 flex h-[22px] items-end gap-0.5">
                    {weeks.map((c, i) => {
                        const height = most > 0 ? Math.max(BAR_MIN, Math.round((BAR_H * c) / most)) : BAR_MIN;
                        const tone = dark
                            ? (c > 0 ? 'bg-recap-on-dark-strong' : 'bg-recap-on-dark-soft')
                            : (c > 0 ? 'bg-recap-heat-3' : 'bg-recap-heat-1');
                        return <span key={i} data-testid="poster-bar" className={cn('flex-1 rounded-xs', tone)} style={{ height }} />;
                    })}
                </div>
            )}
            <div className={cn('mt-2 flex justify-between font-sans text-stage-11 tracking-recap-poster-mark', !dark && 'text-secondary')}>
                <span lang="ja">{tagline}</span>
                <span lang="en">SakaDesk</span>
            </div>
        </div>
    );
};
