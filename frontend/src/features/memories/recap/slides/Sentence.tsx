/**
 * The recap's closing picture (Ref §B.11): one sentence of hers set vertically in white over the
 * year's hero photo, with her name and the message's date. The sentence is the backend's pick
 * (`recap_slides_fan.the_sentence`, which holds the full order): her best-scored line not shown
 * on another slide, else her most-said phrase not shown elsewhere with how many times she wrote it
 * this year (phrase mode: no date, no message), else that best line or phrase even though another
 * slide shows it; a sentence or photo the fan chose on the poster page replaces the pick.
 * A landscape hero (or one of unknown size) fills the stage; a portrait one stands at the left over
 * a blurred copy of itself. The text takes the side of a landscape hero away from her face
 * (`kit/textSide.ts`, the backend's own geometry): on the left, the text sits at left 84, both scrims
 * are mirrored and the name moves to the bottom-right; a portrait hero, or one without a face box
 * or without a size, keeps the text right. Each side drawn is logged once per visit (`layout`).
 * Nothing here can be pressed: the fan swaps or picks the sentence and photo on the poster page.
 *
 * White text on any photo: the column scrim rises along one eased curve from nothing, a fixed
 * distance beyond the text's inner edge whatever its width, to the stage's edge on the text's
 * side; a soft corner eases out from the other bottom corner under the name, the date or count
 * line and the ★ label, whose block is at most `metaWidth` wide (a longer line truncates).
 * Together they keep the text at 4.5 : 1 or more on a pure white photo (`SENTENCE_SCRIM`,
 * `tokens/recap.ts`; mirrored, the same curves and proofs hold); the rest of the photo, the top
 * included, is left alone. The text shadow is a finish.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Star } from 'lucide-react';
import { useTranslation } from '../../../../i18n';
import { cn } from '../../../../utils/classnames';
import { SENTENCE_SCRIM, sentenceColumnScrim } from '../../../../design/tokens/recap';
import { logRecapPlay } from '../../memoriesLog';
import type { RecapPhoto, SentenceData } from '../api';
import { sentenceBlock, sentenceMeta } from '../recapCopy';
import { SENTENCE_INSET } from './kit/stage';
import type { SlideProps } from './common';
import { heldAt } from './style';
import { HerVertical } from './kit/HerText';
import { isLandscape } from './kit/objpos';
import { SlideFrame } from './kit/SlideFrame';
import { StagePhoto } from './kit/StagePhoto';
import { sentenceLayout, TEXT_SIDES, type TextSide } from './kit/textSide';
import { useDataFallbacks } from './kit/useDataFallbacks';
import { useSlideClockAt } from './kit/useSlideClock';
import { vsplit } from './kit/vsplit';

/** The first column (the rightmost) appears this long after the slide, each next one this much later. */
export const COLUMNS_AFTER_MS = 400;
export const COLUMN_STEP_MS = 250;
/** The name, date and label follow the last column by this much. */
const META_AFTER_MS = 300;

/**
 * Where her face should land (Ref §B.11.1): on the landscape, the aim the side rule measured from
 * (a third in from the left with the text right, two thirds with the text left); .5 / .4 on the portrait.
 */
const landscapeFace = (side: TextSide) => ({ fx: TEXT_SIDES[side].aim, fy: 0.42 });
const PORTRAIT_FACE = { fx: 0.5, fy: 0.4 } as const;
/** The portrait hero's box (Ref §B.11.1 `img.fg`). */
const PORTRAIT_W = 600;

/**
 * The hero, full-bleed or portrait over its blurred copy. The copy is a plain decorative image:
 * when the photo fails it hides itself and leaves the logging to the `StagePhoto` beside it.
 */
const Hero: React.FC<{ photo: RecapPhoto; side: TextSide; push: { className?: string; style?: React.CSSProperties } }> = ({ photo, side, push }) => {
    const landscape = isLandscape(photo);
    const [backdropFailed, setBackdropFailed] = useState<string | null>(null);
    return (
        <div data-testid="sentence-hero" data-layout={landscape ? 'landscape' : 'portrait'} data-side={side} className="absolute inset-0 overflow-hidden">
            {/* The push-in on an inner box, so the hero's own box never moves. */}
            <div data-testid="sentence-push" className={cn('absolute inset-0', push.className)} style={push.style}>
                {landscape ? (
                    <StagePhoto photo={photo} boxW={1280} boxH={800} {...landscapeFace(side)} />
                ) : (
                    <>
                        {backdropFailed !== photo.media_url && photo.media_url !== '' && (
                            <img
                                data-testid="sentence-backdrop"
                                src={photo.media_url}
                                alt=""
                                aria-hidden="true"
                                draggable={false}
                                onError={() => setBackdropFailed(photo.media_url)}
                                className="absolute inset-0 h-full w-full scale-125 object-cover blur-recap-hero brightness-75"
                            />
                        )}
                        <div data-testid="sentence-portrait" className="absolute left-0 top-0 h-[800px] w-[600px] mask-recap-fade">
                            <StagePhoto photo={photo} boxW={PORTRAIT_W} boxH={800} {...PORTRAIT_FACE} />
                        </div>
                    </>
                )}
            </div>
        </div>
    );
};

export const Sentence: React.FC<SlideProps<SentenceData>> = ({ data, recap, nickname, reducedMotion, paused, still }) => {
    const { t } = useTranslation();
    const at = useSlideClockAt();
    const calm = reducedMotion || still;
    const { lines, size } = useMemo(() => vsplit(data.sentence.text, nickname), [data.sentence.text, nickname]);
    const block = sentenceBlock(lines, size, nickname);
    const meta = sentenceMeta(data, t);
    const placement = useMemo(() => sentenceLayout(data.photo), [data.photo]);
    const left = placement.side === 'left';
    // Each side it draws, once per visit, by code: a photo changed while mounted logs its new side
    // (React's StrictMode runs the effect twice on one mount; the set keeps that to one line).
    const sidesLogged = useRef(new Set<string>());
    useEffect(() => {
        const code = `${left ? 'left' : 'right'}:${placement.fallback ?? ''}`;
        if (sidesLogged.current.has(code)) return;
        sidesLogged.current.add(code);
        logRecapPlay('layout', {
            key: 'sentence',
            reason: left ? 'text_left' : 'text_right',
            ...(placement.fallback ? { fallback: placement.fallback } : {}),
        });
    }, [left, placement.fallback]);

    // What the slide could not draw as served is drawn plain or wraps; said once per visit, by code only.
    useDataFallbacks('sentence', [...meta.fallbacks, block.tall ? 'long_sentence' : null]);

    const animate = (delayMs: number, className: string) => ({
        className: calm ? undefined : cn(className, 'motion-reduce:animate-none'),
        style: heldAt(calm, paused, at, delayMs),
    });
    const push = animate(0, 'animate-recap-push');
    const metaMotion = animate(COLUMNS_AFTER_MS + (lines.length - 1) * COLUMN_STEP_MS + META_AFTER_MS, 'animate-reveal');
    // From the feather's start, a fixed distance beyond the text's inner edge, to the stage's edge on its side.
    const span = block.width + SENTENCE_INSET;
    const scrimWidth = Math.ceil(span + SENTENCE_SCRIM.columnFeather);

    return (
        <SlideFrame variant="black" slideKey="sentence">
            <Hero photo={data.photo} side={placement.side} push={push} />

            {/* The text column's scrim, then the soft corner under the name. Nothing across the top. */}
            {/* Both mirrored on their own box with the text on the left: the gradient and its contrast proof are the right side's. */}
            <div
                data-testid="sentence-scrim-column"
                aria-hidden="true"
                className={cn('absolute bottom-0 top-0', left ? 'left-0 -scale-x-100' : 'right-0')}
                style={{ width: `${scrimWidth}px`, backgroundImage: sentenceColumnScrim(span) }}
            />
            <div data-testid="sentence-scrim-corner" aria-hidden="true" className={cn('absolute inset-0 bg-recap-scrim-corner', left && '-scale-x-100')} />

            <HerVertical
                lines={lines}
                nickname={nickname}
                size={size}
                // At most 650 tall: a column taller than that (a long run `vsplit` never cuts, such as
                // thirty ー) wraps into one more column instead of leaving the stage, and a run with no
                // break point is broken at the block's edge (`break-words`, as the poster's rows). The
                // extra column can stand outside the column scrim (a known limit).
                className={cn('absolute top-[84px] max-h-[650px] break-words font-semibold text-recap-on-dark text-shadow-recap', left ? 'left-[84px]' : 'right-[84px]')}
                line={(i) => animate(COLUMNS_AFTER_MS + i * COLUMN_STEP_MS, 'animate-reveal')}
            />

            {/* SENTENCE_SCRIM.metaWidth wide, the box the corner is known to cover; a longer line truncates. Opposite the text, aligned to its own inset. */}
            <div
                data-testid="sentence-meta-box"
                className={cn('absolute bottom-[44px] text-recap-on-dark text-shadow-recap', left ? 'right-[56px] text-right' : 'left-[56px]')}
                style={{ width: `${SENTENCE_SCRIM.metaWidth}px` }}>
                <div data-testid="sentence-meta" className={metaMotion.className} style={metaMotion.style}>
                    {meta.starred && (
                        <p data-testid="sentence-starred" className={cn('mb-3 flex items-center gap-2 font-sans text-stage-15 tracking-stage-meta', left && 'justify-end')}>
                            {/* Decorative: the label beside it carries the word. */}
                            <Star aria-hidden="true" strokeWidth={1.75} className="h-4 w-4 shrink-0 fill-current text-semantic-star" />
                            <span data-testid="sentence-starred-text" className="min-w-0 truncate">{t('recap.sentence.starred')}</span>
                        </p>
                    )}
                    {/* Her name is Japanese text: in a Chinese UI its kanji keep their Japanese forms. */}
                    <p data-testid="sentence-name" lang="ja" className="truncate font-display text-stage-25 font-semibold">{recap.member.name}</p>
                    {meta.date && (
                        <p data-testid="sentence-date" className="mt-1 truncate font-sans text-stage-15 tracking-stage-meta">{meta.date}</p>
                    )}
                    {meta.count && (
                        <p data-testid="sentence-count" className="mt-1 truncate font-display text-stage-15">{t(meta.count.key, meta.count.params)}</p>
                    )}
                </div>
            </div>
        </SlideFrame>
    );
};
