/**
 * The first thing she wrote to the fan this year (Ref §B.1): the day as a large numeral and a
 * title on the left; on the right her avatar and name over her words in a chat bubble, sized to
 * their drawn length, with the date and time stamped under it.
 */
import React from 'react';
import { useTranslation } from '../../../../i18n';
import { cn } from '../../../../utils/classnames';
import { Avatar } from '../../../../design/primitives';
import type { FirstWordsData } from '../api';
import {
    bubbleSize, clockOfTime, firstWordsDate, firstWordsSubCopy, firstWordsTitleCopy, monthDaySlash, type BubbleSize,
} from '../recapCopy';
import type { SlideProps } from './common';
import { playState } from './style';
import { Eyebrow, SlideSub, SlideTitle, Stamp } from './kit/chrome';
import { useDataFallbacks } from './kit/useDataFallbacks';
import { HerText } from './kit/HerText';
import { SlideFrame } from './kit/SlideFrame';

const BUBBLE_TEXT: Record<BubbleSize, string> = {
    46: 'text-stage-46', 38: 'text-stage-38', 30: 'text-stage-30', 22: 'text-stage-22',
};

export const FirstWords: React.FC<SlideProps<FirstWordsData>> = ({ data, recap, nickname, reducedMotion, paused, still }) => {
    const { t } = useTranslation();
    const title = firstWordsTitleCopy(data, recap.year);
    const sub = recap.period ? firstWordsSubCopy(data, recap.period, t) : null;
    const time = clockOfTime(data.time);
    const date = firstWordsDate(data.date, t);
    // A date it cannot read is drawn as served; say so once per visit, by code only.
    useDataFallbacks('first_words', [date.fallback]);
    // The bubble scales in from its tail corner (bottom left); no motion when still or reduced.
    const animate = !(reducedMotion || still);

    return (
        <SlideFrame variant="warm" slideKey="first_words">
            <div className="absolute left-[72px] top-[118px] w-[500px]">
                <Eyebrow>{t('recap.firstWords.eyebrow')}</Eyebrow>
                <p data-testid="first-date" className="mb-5 mt-5 whitespace-nowrap font-display text-stage-84 font-light text-accent-strong">
                    {date.text}
                    <span data-testid="first-time" className="ml-4 text-stage-30 text-muted">{time}</span>
                </p>
                <SlideTitle size={34}>{t(title.key, title.params)}</SlideTitle>
                {sub && <SlideSub><span data-testid="first-sub">{t(sub.key, sub.params)}</span></SlideSub>}
            </div>

            <div className="absolute bottom-0 left-[610px] right-[64px] top-0 flex flex-col items-start justify-center">
                <div data-testid="first-who" className="mb-4 flex items-center gap-3.5">
                    <Avatar
                        src={recap.member.avatar_url ?? undefined}
                        name={recap.member.name}
                        decorative
                        className="h-[54px] w-[54px] text-stage-22"
                    />
                    {/* Her name is Japanese text: in a Chinese UI its kanji keep their Japanese forms. */}
                    <span data-testid="first-name" lang="ja" className="font-sans text-stage-15 text-secondary">{recap.member.name}</span>
                </div>
                <div
                    data-testid="first-bubble"
                    className={cn(
                        'max-w-[600px] rounded-recap-bubble bg-card px-9 py-7 shadow-recap-card',
                        animate && 'origin-bottom-left animate-fan-in motion-reduce:animate-none',
                    )}
                    style={animate ? playState(paused) : undefined}
                >
                    <HerText
                        as="p"
                        text={data.text}
                        nickname={nickname}
                        className={cn('phrase-break break-words text-pretty font-medium text-primary [&_.underline]:whitespace-nowrap', BUBBLE_TEXT[bubbleSize(data.text, nickname)], 'leading-relaxed')}
                    />
                </div>
                <Stamp className="mt-3 block">
                    <span data-testid="first-stamp">{t('recap.firstWords.stamp', { date: monthDaySlash(data.date), time })}</span>
                </Stamp>
            </div>
        </SlideFrame>
    );
};
