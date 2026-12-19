/**
 * How she calls the fan (Ref §B.5): her form of address large on the left, a title that says
 * which form it is and what the payload counts of it, what she asked about the fan (with the
 * topics as labels) or a line about her words, how often she wrote only the fan's name; on the
 * right up to six of her lines in bubbles, in date order. Every form, count and line is served:
 * this draws them in the served order and never re-counts.
 */
import React, { useEffect, useMemo } from 'react';
import {
    Activity, ArrowRight, BedDouble, Sun, ThumbsUp, Tv, Utensils, type LucideIcon,
} from 'lucide-react';
import { Trans, useTranslation } from '../../../../i18n';
import { cn } from '../../../../utils/classnames';
import { splitNickname } from '../../../messages/utils/nickname';
import { logRecapPlay } from '../../memoriesLog';
import type { RecapAskTopic, YouData } from '../api';
import {
    monthDaySlash, youAskPills, youBubbleFit, youBubbles, youCall, youCallSize, youCallWraps, youOnlyNameCopy, youSubCopy, youTitleCopy,
    type YouBubbleItem, type YouCallSize,
} from '../recapCopy';
import type { SlideProps } from './common';
import { heldReveal, playState } from './style';
import { Eyebrow, SlideSub, SlideTitle, Stamp } from './kit/chrome';
import { HerText } from './kit/HerText';
import { SlideFrame } from './kit/SlideFrame';

const CALL_TEXT: Record<YouCallSize, string> = {
    72: 'text-stage-72', 60: 'text-stage-60', 46: 'text-stage-46', 42: 'text-stage-42', 38: 'text-stage-38',
};

/** The ask topics' icons (Ref §D.3); `like` is a thumb, never a heart (the heart is the oshi's). */
const ASK_ICON: Record<RecapAskTopic, LucideIcon> = {
    eat: Utensils, doing: Activity, sleep: BedDouble, like: ThumbsUp, watch: Tv, day: Sun,
};

/** The bubbles pop in one after another, this far apart, after the call has come in. */
const BUBBLE_STEP_MS = 120;
const BUBBLES_AFTER_MS = 300;

/** Her lines' Japanese break rules in a box: between phrases, never inside the nickname. */
const HER_BOX = 'phrase-break text-pretty [&_.underline]:whitespace-nowrap';

/**
 * Where each bubble leans (Ref §B.5): the odd ones to the left edge tilted back, the even ones to
 * the right edge tilted forward, and every third indented 44 px when it stays one line with the
 * indent (`youBubbleFit`). An indented bubble is 44 px narrower than the column, so even a line
 * wider than estimated wraps inside the column instead of pushing out of it. Static decoration.
 */
function bubbleLean(i: number, indent: boolean): string {
    const odd = i % 2 === 0;
    return cn(odd ? 'self-start -rotate-1' : 'self-end rotate-1', indent ? 'ml-11 max-w-[calc(100%-44px)]' : 'max-w-full');
}

/**
 * One of her forms inside a narration string (`<f1>` / `<f2>`): her word, the nickname drawn and
 * marked, inheriting the string's size. Whole on its line; a call past its floor may break only
 * where the nickname meets her own letters (`<wbr>`), so a bracket never stands alone and the
 * nickname never splits.
 */
const HerForm: React.FC<{ text: string; nickname: string; whole: boolean; children?: React.ReactNode }> = ({ text, nickname, whole }) => {
    if (whole) return <HerText as="span" text={text} nickname={nickname} className="whitespace-nowrap" />;
    return (
        <>
            {splitNickname(text).map((piece, i) => (
                <React.Fragment key={i}>
                    {i > 0 && <wbr />}
                    <HerText as="span" text={piece.text} nickname={nickname} className="whitespace-nowrap" />
                </React.Fragment>
            ))}
        </>
    );
};

/** The `<b>` of a narration line: the count it states, in ink. */
const Bold: React.FC<{ children?: React.ReactNode }> = ({ children }) => (
    <b className="font-semibold text-primary">{children}</b>
);

/**
 * A title's clause (`<c>`): kept whole on its line, so a line breaks between clauses; a clause
 * wider than the column (a long Latin nickname) wraps inside itself.
 */
const Clause: React.FC<{ children?: React.ReactNode }> = ({ children }) => (
    <span data-testid="you-clause" className="inline-block max-w-full">{children}</span>
);

/** A clause (`<c>…</c>`) or one of her forms (`<f1></f1>` / `<f2></f2>`) in a title string. */
const TITLE_TAG = /<c>([\s\S]*?)<\/c>|<(f1|f2)><\/\2>/g;

/**
 * Draws a title string made of clauses. Not through `<Trans>`: its parser turns the `\n` between
 * two clauses (a whitespace-only text node) into a space, and the title's line break is that `\n`
 * (the title keeps `\n` breaks, `whitespace-pre-line`). The strings hold only these two tags and
 * text; the count and month are already interpolated by `t`.
 */
function titleNodes(text: string, form: (tag: 'f1' | 'f2') => React.ReactNode): React.ReactNode[] {
    const nodes: React.ReactNode[] = [];
    let last = 0;
    for (const match of text.matchAll(TITLE_TAG)) {
        const at = match.index ?? 0;
        if (at > last) nodes.push(text.slice(last, at));
        nodes.push(
            match[1] !== undefined
                ? <Clause key={at}>{titleNodes(match[1], form)}</Clause>
                : <React.Fragment key={at}>{form(match[2] as 'f1' | 'f2')}</React.Fragment>,
        );
        last = at + match[0].length;
    }
    if (last < text.length) nodes.push(text.slice(last));
    return nodes;
}

/**
 * The brackets beside the shift's arrow (`<t>`): set in their half-width forms (OpenType `halt`),
 * so the gaps around the arrow are its own margin, a word gap, and not two bracket spaces as well.
 */
const TightBracket: React.FC<{ children?: React.ReactNode }> = ({ children }) => (
    <span className="[font-feature-settings:'halt']">{children}</span>
);

/** A pill count's unit (`<small>`): quieter than the number. */
const PillUnit: React.FC<{ children?: React.ReactNode }> = ({ children }) => (
    <small className="ml-0.5 text-stage-11 font-normal text-muted">{children}</small>
);

/** The shift's arrow in the big call (`<arrow>`): an icon sized to the call, not a glyph. */
const CallArrow: React.FC<{ children?: React.ReactNode }> = () => (
    <ArrowRight data-testid="you-call-arrow" aria-hidden="true" strokeWidth={1.75} className="mx-3 inline h-[0.7em] w-[0.7em] align-middle" />
);

const Bubble: React.FC<{
    item: YouBubbleItem; index: number; nickname: string; size: 22 | 18; lines: 1 | 2; indent: boolean;
    calm: boolean; paused: boolean;
}> = ({ item, index, nickname, size, lines, indent, calm, paused }) => (
    // The lean is on the outer box, the pop on the inner one, so the animation never drops the tilt.
    // As wide as the column allows (less the indent), so a served line of 26 columns stays on one line.
    <li data-testid="you-bubble" data-kind={item.kind} className={bubbleLean(index, indent)}>
        <div
            className={cn(
                'rounded-recap-ask border-2 bg-card px-5 pb-4 pt-3.5 shadow-recap-ask',
                item.kind === 'only' ? 'border-dashed border-recap-heat-2' : 'border-recap-heat-2',
                !calm && 'animate-pop motion-reduce:animate-none',
            )}
            style={calm ? undefined : { animationDelay: `${BUBBLES_AFTER_MS + index * BUBBLE_STEP_MS}ms`, ...playState(paused) }}
        >
            <Stamp size={12} className="block">
                <span data-testid="you-stamp">{monthDaySlash(item.date)}</span>
            </Stamp>
            <HerText
                as="p"
                text={item.text}
                nickname={nickname}
                className={cn(
                    'mt-0.5 font-medium text-primary', HER_BOX,
                    size === 22 ? 'text-stage-22' : 'text-stage-18', 'leading-normal',
                    lines === 1 ? 'line-clamp-1' : 'line-clamp-2',
                )}
            />
        </div>
    </li>
);

export const You: React.FC<SlideProps<YouData>> = ({ data, recap, nickname, reducedMotion, paused, still }) => {
    const { t } = useTranslation();
    const calm = reducedMotion || still;
    const call = useMemo(() => youCall(data, nickname), [data, nickname]);
    const title = youTitleCopy(data, recap.year, t);
    const sub = youSubCopy(data);
    const onlyName = youOnlyNameCopy(data);
    const { pills, unknown } = youAskPills(data);
    const bubbles = useMemo(() => youBubbles(data), [data]);
    const fit = useMemo(() => youBubbleFit(bubbles.items.map((b) => b.text), nickname), [bubbles, nickname]);

    const fallbacks = [
        call?.fallback ?? (call === null ? 'no_forms' : null),
        title?.fallback ?? null,
        unknown ? 'unknown_topic' : null,
        bubbles.fallback,
        fit.tight ? 'bubbles_tall' : null,
    ].filter((r): r is string => r !== null).join(',');
    useEffect(() => {
        // What the slide could not draw as served is drawn in its plain form; say so once per visit, by code only.
        for (const reason of fallbacks ? fallbacks.split(',') : []) logRecapPlay('data_fallback', { key: 'you', reason });
    }, [fallbacks]);

    const callMotion = heldReveal(calm, paused);
    const formsOf = (forms: string[], whole = true) => ({
        f1: <HerForm text={forms[0] ?? ''} nickname={nickname} whole={whole} />,
        f2: <HerForm text={forms[1] ?? ''} nickname={nickname} whole={whole} />,
    });
    const callSize = call ? youCallSize(call.length) : null;
    const callWraps = call ? youCallWraps(call.length) : false;

    return (
        <SlideFrame variant="you" slideKey="you">
            <div className="absolute left-[72px] top-[96px] w-[470px]">
                <Eyebrow>{t('recap.you.eyebrow')}</Eyebrow>
                {call && callSize && (
                    <p
                        data-testid="you-call"
                        data-size={callSize}
                        data-wraps={callWraps}
                        className={cn(
                            'mb-4 mt-6 font-reading font-semibold leading-tight text-accent-strong [text-spacing-trim:trim-start]',
                            CALL_TEXT[callSize],
                            // Fitted to 430 px it stays on one line; past the floor it may wrap.
                            !callWraps && 'whitespace-nowrap',
                            callMotion.className,
                        )}
                        style={callMotion.style}
                    >
                        <Trans i18nKey={call.key} components={{ ...formsOf(call.forms, !callWraps), arrow: <CallArrow />, t: <TightBracket /> }} />
                    </p>
                )}
                {title && (
                    <SlideTitle size={30} className="phrase-break text-pretty [text-spacing-trim:trim-start]">
                        <span data-testid="you-title">
                            {titleNodes(t(title.key, title.params), (tag) => formsOf(title.forms)[tag])}
                        </span>
                    </SlideTitle>
                )}
                <SlideSub className="phrase-break text-pretty">
                    <span data-testid={data.asks ? 'you-asks' : 'you-sub'}>
                        <Trans i18nKey={sub.key} values={sub.params} components={{ b: <Bold /> }} />
                    </span>
                </SlideSub>
                {pills.length > 0 && (
                    <ul data-testid="you-pills" className="mt-8 flex flex-wrap gap-2">
                        {pills.map((topic) => {
                            const Icon = ASK_ICON[topic.key];
                            return (
                                <li
                                    key={topic.key}
                                    data-testid="you-pill"
                                    data-topic={topic.key}
                                    className="inline-flex items-center gap-1.5 rounded-pill border border-recap-cell-line bg-card px-3.5 py-2 font-sans text-stage-13 text-secondary"
                                >
                                    <Icon aria-hidden="true" strokeWidth={1.75} className="h-4 w-4" />
                                    <span>{t(`recap.you.topic.${topic.key}`)}</span>
                                    <span data-testid="you-pill-count" className="whitespace-nowrap font-semibold text-primary">
                                        <Trans i18nKey="recap.you.topicCount" values={{ count: topic.n }} components={{ small: <PillUnit /> }} />
                                    </span>
                                </li>
                            );
                        })}
                    </ul>
                )}
                {onlyName && (
                    <SlideSub className="phrase-break text-pretty">
                        <span data-testid="you-only-name">
                            <Trans i18nKey={onlyName.key} values={onlyName.params} components={{ b: <Bold /> }} />
                        </span>
                    </SlideSub>
                )}
            </div>

            <ul
                data-testid="you-bubbles"
                data-size={fit.size}
                className="absolute bottom-[60px] left-[570px] right-[50px] top-[86px] flex flex-col justify-center gap-5"
            >
                {bubbles.items.map((item, i) => (
                    <Bubble
                        key={`${item.date}-${i}`}
                        item={item}
                        index={i}
                        nickname={nickname}
                        size={fit.size}
                        lines={fit.lines}
                        indent={fit.indent[i]}
                        calm={calm}
                        paused={paused}
                    />
                ))}
            </ul>
        </SlideFrame>
    );
};
