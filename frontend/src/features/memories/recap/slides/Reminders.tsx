/**
 * The small things she reminded the fan of (Ref §B.6): a title on the left, and on the right one
 * card per topic in served order (the backend ranks them) with its icon, its label, how many
 * times she said it, and one of her lines with its date. Three cards: the third spans both
 * columns; one or two: one row at the height of the larger layouts' rows. Her line sits in the
 * vertical middle between the head and the date, its size by what the card can hold.
 */
import React, { useEffect, useMemo } from 'react';
import {
    CalendarDays, Coffee, GlassWater, HeartHandshake, HeartPulse, Moon, ThermometerSnowflake, Umbrella, type LucideIcon,
} from 'lucide-react';
import { Trans, useTranslation } from '../../../../i18n';
import { cn } from '../../../../utils/classnames';
import { logRecapPlay } from '../../memoriesLog';
import type { RecapCareTopic, RemindersData } from '../api';
import { monthDay, reminderCards, reminderLineSize, type ReminderLineSize } from '../recapCopy';
import type { SlideProps } from './common';
import { heldReveal } from './style';
import { Eyebrow, SlideSub, SlideTitle, Stamp } from './kit/chrome';
import { HerText } from './kit/HerText';
import { SlideFrame } from './kit/SlideFrame';

/** The reminder topics' icons (Ref §D.3). */
const CARE_ICON: Record<RecapCareTopic, LucideIcon> = {
    umbrella: Umbrella, water: GlassWater, warm: ThermometerSnowflake, monday: CalendarDays,
    easy: Coffee, sleep: Moon, health: HeartPulse, side: HeartHandshake,
};

const LINE_TEXT: Record<ReminderLineSize, string> = { 25: 'text-stage-25', 22: 'text-stage-22', 18: 'text-stage-18' };

/** The cards are dealt in one after another, this far apart. */
const CARD_STEP_MS = 100;
/** The cards' grid holds two rows (top 84, bottom 60, a 16 px gap); one or two cards keep that row's height. */
const SINGLE_ROW_CARD = 'h-[320px]';

/** The small word after a count (`<small>` in the string). */
const CountWord: React.FC<{ children?: React.ReactNode }> = ({ children }) => (
    <small className="ml-1 font-sans text-stage-13 text-muted">{children}</small>
);

export const Reminders: React.FC<SlideProps<RemindersData>> = ({ data, nickname, reducedMotion, paused, still }) => {
    const { t } = useTranslation();
    const calm = reducedMotion || still;
    const { cards, fallbacks } = useMemo(() => reminderCards(data), [data]);
    const fallbackKey = fallbacks.join(',');
    useEffect(() => {
        // A topic this app cannot name is left out, and cards past four are not drawn; say so by code only.
        for (const reason of fallbackKey ? fallbackKey.split(',') : []) logRecapPlay('data_fallback', { key: 'reminders', reason });
    }, [fallbackKey]);
    const twoRows = cards.length >= 3;

    return (
        <SlideFrame variant="warm" slideKey="reminders">
            <div className="absolute left-[72px] top-[118px] w-[400px]">
                <Eyebrow>{t('recap.reminders.eyebrow')}</Eyebrow>
                <SlideTitle size={38} className="phrase-break mt-5 text-balance">{t('recap.reminders.title')}</SlideTitle>
                <SlideSub className="phrase-break text-pretty">{t('recap.reminders.sub')}</SlideSub>
            </div>

            <ol
                data-testid="reminder-cards"
                className={cn(
                    'absolute bottom-[60px] left-[500px] right-[60px] top-[84px] grid grid-cols-2 gap-4',
                    twoRows ? 'auto-rows-fr' : 'content-center',
                )}
            >
                {cards.map((card, i) => {
                    const Icon = CARE_ICON[card.topic];
                    const wide = cards.length === 1 || (cards.length === 3 && i === 2);
                    const deal = heldReveal(calm, paused, i * CARD_STEP_MS);
                    return (
                        <li
                            key={card.topic}
                            data-testid="reminder-card"
                            data-topic={card.topic}
                            data-wide={wide}
                            className={cn(
                                'flex min-h-0 flex-col rounded-recap-card bg-card px-6 pb-5 pt-5 shadow-recap-card',
                                wide && 'col-span-2',
                                !twoRows && SINGLE_ROW_CARD,
                                deal.className,
                            )}
                            style={deal.style}
                        >
                            <p className="flex items-center gap-2.5 font-sans text-stage-15 font-medium text-secondary">
                                <Icon aria-hidden="true" strokeWidth={1.75} className="h-[26px] w-[26px] shrink-0" />
                                <span data-testid="reminder-label" className="min-w-0 flex-1 text-balance break-words">{t(`recap.reminders.topic.${card.topic}`)}</span>
                                <span data-testid="reminder-count" className="shrink-0 whitespace-nowrap font-display text-stage-30 font-normal text-accent-strong">
                                    <Trans i18nKey="recap.reminders.count" values={{ count: card.n }} components={{ small: <CountWord /> }} />
                                </span>
                            </p>
                            {/* The space between the head and the date; her line in its middle. */}
                            <div data-testid="reminder-body" className="flex min-h-0 flex-1 flex-col justify-center py-3">
                                <HerText
                                    as="p"
                                    text={card.text}
                                    nickname={nickname}
                                    className={cn(
                                        'line-clamp-4 font-medium text-primary phrase-break text-pretty [&_.underline]:whitespace-nowrap',
                                        LINE_TEXT[reminderLineSize(card.text, nickname, wide)], 'leading-relaxed',
                                    )}
                                />
                            </div>
                            <Stamp size={12} className="block">
                                <span data-testid="reminder-date">{monthDay(card.date, t)}</span>
                            </Stamp>
                        </li>
                    );
                })}
            </ol>
        </SlideFrame>
    );
};
