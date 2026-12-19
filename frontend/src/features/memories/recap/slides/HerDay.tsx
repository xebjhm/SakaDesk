/**
 * When in the day she writes (Ref §B.2): her day from 5:00 to 4:00 as 24 columns under the day
 * sky, the peak hour as the title, her usual hours and greetings in a few lines, and up to three
 * of her habitual phrases on cards. The picture carries the slide; the counts stay in the lines.
 */
import React from 'react';
import { Trans, useTranslation } from '../../../../i18n';
import { cn } from '../../../../utils/classnames';
import type { HerDayData } from '../api';
import {
    clockOfMinutes, herDayDrawable, herDayGreetCopy, herDayMataCopy, herDayNoPhraseCopy, herDayTimeCopy, herDayTitleCopy, type CopyLine,
} from '../recapCopy';
import type { SlideProps } from './common';
import { heldReveal, playState } from './style';
import { Eyebrow, SlideSub, SlideTitle, Stamp } from './kit/chrome';
import { HerText } from './kit/HerText';
import { HOUR_ORDER, barHeight, hourTick, markedHours } from './kit/hours';
import { SlideFrame } from './kit/SlideFrame';
import { useDataFallbacks } from './kit/useDataFallbacks';

/** The bars grow one column after another, this far apart; the cards come in after the last. */
const BAR_STEP_MS = 30;
const CARDS_DELAY_MS = HOUR_ORDER.length * BAR_STEP_MS + 400;
/** Columns from here on stand on the dark end of the sky (from 20:00), so their ticks turn light. */
const FIRST_DARK_COLUMN = 15;

/**
 * Her greeting inside a narration sentence (`<ja>…</ja>` in the string): her word, never
 * translated, in Japanese and the reading serif. The words are fixed greetings without a
 * nickname placeholder, so they need nothing of `HerText` but its voice.
 */
const HerWord: React.FC<{ children?: React.ReactNode }> = ({ children }) => (
    <span lang="ja" className="font-reading">{children}</span>
);

/** A narration line that may carry her greeting. */
const Line: React.FC<{ line: CopyLine; testId: string }> = ({ line, testId }) => (
    <span data-testid={testId} className="block">
        <Trans i18nKey={line.key} values={line.params} components={{ ja: <HerWord /> }} />
    </span>
);

export const HerDay: React.FC<SlideProps<HerDayData>> = ({ data: served, nickname, reducedMotion, paused, still }) => {
    const { t } = useTranslation();
    const calm = reducedMotion || still;
    // What could not be drawn as served is left out (never "NaN"); say so once per visit, by code only.
    const { data, fallbacks } = herDayDrawable(served);
    useDataFallbacks('her_day', fallbacks);
    const title = herDayTitleCopy(data, t);
    const time = herDayTimeCopy(data);
    const greet = herDayGreetCopy(data);
    const mata = herDayMataCopy(data);
    const noPhrase = herDayNoPhraseCopy(data);
    const marked = markedHours(data.hours, data.peak_hour, data.phrases);
    // The chart is one picture: its summary is the title and her hours, as the narration says them.
    const summary = [title && t(title.key, title.params), time && t(time.key, time.params)]
        .filter(Boolean).join(' ').replace(/\n/g, ' ');
    const cards = heldReveal(calm, paused, CARDS_DELAY_MS);

    return (
        <SlideFrame variant="day" slideKey="her_day">
            <div className="absolute left-[72px] top-[84px] w-[620px]">
                <Eyebrow>{t('recap.herDay.eyebrow')}</Eyebrow>
                {title && <SlideTitle className="phrase-break text-pretty mt-4">{t(title.key, title.params)}</SlideTitle>}
                <SlideSub className="phrase-break text-pretty text-stage-16">
                    {time && <span data-testid="day-time" className="block">{t(time.key, time.params)}</span>}
                    {greet && <Line line={greet} testId="day-greet" />}
                    {mata && <Line line={mata} testId="day-mata" />}
                    {noPhrase && <span data-testid="day-no-phrase" className="block">{t(noPhrase.key)}</span>}
                </SlideSub>
            </div>

            {data.phrases.length > 0 && (
                <ul
                    data-testid="day-phrases"
                    className={cn('absolute right-[64px] top-[74px] flex flex-col items-end gap-3.5', cards.className)}
                    style={cards.style}
                >
                    {data.phrases.map((phrase, i) => (
                        <li
                            key={`${phrase.hour}-${i}`}
                            data-testid="day-phrase"
                            className="max-w-[500px] rounded-lg bg-memories-paper px-5 py-3.5 shadow-recap-print"
                        >
                            {phrase.hour !== null && (
                                <Stamp size={12} className="block font-semibold">
                                    <span data-testid="day-phrase-hour">{clockOfMinutes(phrase.hour * 60)}</span>
                                </Stamp>
                            )}
                            <p className="flex items-baseline">
                                <HerText
                                    as="span"
                                    text={phrase.text}
                                    nickname={nickname}
                                    className="phrase-break text-pretty text-stage-22 font-semibold text-primary [&_.underline]:whitespace-nowrap"
                                />
                                <span data-testid="day-phrase-count" className="ml-2.5 shrink-0 whitespace-nowrap font-sans text-stage-13 text-muted">
                                    {t('recap.herDay.phraseCount', { count: phrase.count })}
                                </span>
                            </p>
                        </li>
                    ))}
                </ul>
            )}

            <div
                role="img"
                aria-label={summary}
                data-testid="day-chart"
                className="absolute bottom-[64px] left-[72px] right-[72px] flex h-[290px] items-end gap-2.5"
            >
                {HOUR_ORDER.map((hour, i) => {
                    const isMarked = marked.has(hour);
                    return (
                        <div key={hour} className="flex min-w-0 flex-1 flex-col items-stretch">
                            <div
                                data-testid="day-bar"
                                data-day-bar=""
                                data-hour={hour}
                                data-marked={String(isMarked)}
                                className={cn(
                                    'w-full rounded-recap-bar',
                                    isMarked ? 'bg-recap-on-dark shadow-recap-print' : 'border border-recap-on-dark-strong bg-recap-on-dark-mid',
                                    !calm && 'origin-bottom animate-recap-grow motion-reduce:animate-none',
                                )}
                                style={{
                                    height: `${barHeight(data.hours, hour)}px`,
                                    ...(calm ? undefined : { animationDelay: `${i * BAR_STEP_MS}ms`, ...playState(paused) }),
                                }}
                            />
                            <span
                                data-testid="day-tick"
                                className={cn(
                                    'mt-2.5 text-center font-sans text-stage-11',
                                    i < FIRST_DARK_COLUMN ? 'text-muted' : 'text-recap-on-dark-strong',
                                )}
                            >
                                {hourTick(hour)}
                            </span>
                        </div>
                    );
                })}
            </div>
        </SlideFrame>
    );
};
