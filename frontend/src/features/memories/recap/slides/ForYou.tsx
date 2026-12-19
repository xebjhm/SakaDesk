/**
 * Photos she said were for the fan (Ref §B.7): two or three prints side by side, each her photo
 * with the caption she sent it with and its date, in the served order. The backend picks them by
 * a fixed caption rule (her caption names the fan and gives the photo); the slide says only that.
 */
import React, { useEffect, useMemo } from 'react';
import { useTranslation } from '../../../../i18n';
import { cn } from '../../../../utils/classnames';
import { logRecapPlay } from '../../memoriesLog';
import type { ForYouData } from '../api';
import { forYouItems, monthDay } from '../recapCopy';
import type { SlideProps } from './common';
import { playState } from './style';
import { Eyebrow, SlideTitle, Stamp } from './kit/chrome';
import { HerText } from './kit/HerText';
import { SlideFrame } from './kit/SlideFrame';
import { StagePhoto } from './kit/StagePhoto';

/** The print's photo window (Ref §B.7), in design px; her face would land at (.5, .4) of it. */
const PHOTO_W = 304;
const PHOTO_H = 380;

/**
 * Each print's lean, first to third (Ref §B.7): back, a little down and forward, forward. Two
 * prints take the first two. Static decoration on the outer box: the entrance runs on the inner one.
 */
const PRINT_TILT = ['-rotate-2', 'translate-y-2.5 rotate-[0.8deg]', 'rotate-2'] as const;

/** The prints fan in one after another, this far apart. */
const PRINT_STEP_MS = 120;

export const ForYou: React.FC<SlideProps<ForYouData>> = ({ data, nickname, reducedMotion, paused, still }) => {
    const { t } = useTranslation();
    const calm = reducedMotion || still;
    const { items, fallback } = useMemo(() => forYouItems(data), [data]);
    useEffect(() => {
        // More gifts than prints: the first three are drawn; say so by code only.
        if (fallback) logRecapPlay('data_fallback', { key: 'for_you', reason: fallback });
    }, [fallback]);

    return (
        <SlideFrame variant="warm" slideKey="for_you">
            <div className="absolute left-[72px] right-[72px] top-[66px]">
                <Eyebrow>{t('recap.forYou.eyebrow')}</Eyebrow>
                <SlideTitle size={34} className="mt-3">{t('recap.forYou.title')}</SlideTitle>
            </div>

            <ol data-testid="for-you-prints" className="absolute bottom-[44px] left-[72px] right-[72px] top-[196px] flex items-center justify-center gap-10">
                {items.map((item, i) => (
                    <li key={`${item.photo.message_id}-${i}`} data-testid="for-you-print" className={cn('w-[328px]', PRINT_TILT[i])}>
                        <figure
                            className={cn(
                                'flex flex-col bg-memories-paper px-3 pb-4 pt-3 shadow-recap-print',
                                !calm && 'origin-bottom animate-fan-in motion-reduce:animate-none',
                            )}
                            style={calm ? undefined : { animationDelay: `${i * PRINT_STEP_MS}ms`, ...playState(paused) }}
                        >
                            {/* A photo that does not load leaves the paper window of the print, not a hole. */}
                            <StagePhoto
                                photo={item.photo}
                                boxW={PHOTO_W}
                                boxH={PHOTO_H}
                                fx={0.5}
                                fy={0.4}
                                className="h-[380px] w-[304px] bg-memories-washi"
                            />
                            {/* Three lines at most, cut at a line with its ellipsis; every print keeps
                                three lines' room, so the prints of a row stand at one height. */}
                            <HerText
                                as="p"
                                text={item.caption}
                                nickname={nickname}
                                className="mt-3 line-clamp-3 min-h-[78px] text-stage-16 leading-relaxed text-primary phrase-break text-pretty [&_.underline]:whitespace-nowrap"
                            />
                            <Stamp size={12} className="mt-2 block">
                                <span data-testid="for-you-date">{monthDay(item.date, t)}</span>
                            </Stamp>
                        </figure>
                    </li>
                ))}
            </ol>
        </SlideFrame>
    );
};
