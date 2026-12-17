/**
 * The recap's closing picture (Ref §B.11): one sentence of hers set vertically in white over the
 * year's hero photo, with her name and the message's date. The sentence is the backend's pick
 * (`recap_slides_fan.the_sentence`): her best-scored line not shown earlier, or, failing that, her
 * most-said phrase with how many times she wrote it this year (phrase mode: no date, no message).
 * A landscape hero (or one of unknown size) fills the stage; a portrait one stands at the left over
 * a blurred copy of itself. R2 never flips: her face is not known yet, so the text is always on the
 * right. The two picker actions arrive with R4; nothing here can be pressed.
 *
 * White text on any photo: the column scrim begins its feather a fixed distance left of the text,
 * whatever the text's width, and the foot scrim lies under the name; each alone keeps the text
 * readable on a pure white photo (`SENTENCE_SCRIM`, `tokens/recap.ts`). The text shadow is a finish.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { Star } from 'lucide-react';
import { useTranslation } from '../../../../i18n';
import { cn } from '../../../../utils/classnames';
import { SENTENCE_SCRIM } from '../../../../design/tokens/recap';
import { logRecapPlay } from '../../memoriesLog';
import type { RecapPhoto, SentenceData } from '../api';
import { SENTENCE_RIGHT, sentenceBlock, sentenceMeta } from '../recapCopy';
import type { SlideProps } from './common';
import { heldAt } from './style';
import { HerVertical } from './kit/HerText';
import { isLandscape } from './kit/objpos';
import { SlideFrame } from './kit/SlideFrame';
import { StagePhoto } from './kit/StagePhoto';
import { useSlideClockAt } from './kit/useSlideClock';
import { vsplit } from './kit/vsplit';

/** The first column (the rightmost) appears this long after the slide, each next one this much later. */
export const COLUMNS_AFTER_MS = 400;
export const COLUMN_STEP_MS = 250;
/** The name, date and label follow the last column by this much. */
const META_AFTER_MS = 300;

/** Where her face should land (Ref §B.11.1): a third in from the left on the landscape, .5 / .4 on the portrait. */
const LANDSCAPE_FACE = { fx: 0.34, fy: 0.42 } as const;
const PORTRAIT_FACE = { fx: 0.5, fy: 0.4 } as const;
/** The portrait hero's box (Ref §B.11.1 `img.fg`). */
const PORTRAIT_W = 600;

/**
 * The hero, full-bleed or portrait over its blurred copy. The copy is a plain decorative image:
 * when the photo fails it hides itself and leaves the logging to the `StagePhoto` beside it.
 */
const Hero: React.FC<{ photo: RecapPhoto; push: { className?: string; style?: React.CSSProperties } }> = ({ photo, push }) => {
    const landscape = isLandscape(photo);
    const [backdropFailed, setBackdropFailed] = useState<string | null>(null);
    return (
        <div data-testid="sentence-hero" data-layout={landscape ? 'landscape' : 'portrait'} className="absolute inset-0 overflow-hidden">
            {/* The push-in on an inner box, so the hero's own box never moves. */}
            <div data-testid="sentence-push" className={cn('absolute inset-0', push.className)} style={push.style}>
                {landscape ? (
                    <StagePhoto photo={photo} boxW={1280} boxH={800} {...LANDSCAPE_FACE} />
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

    const fallbacks = [...meta.fallbacks, ...(block.tall ? ['long_sentence'] : [])].join(',');
    useEffect(() => {
        // What the slide could not draw as served is drawn plain or wraps; say so by code only.
        for (const reason of fallbacks ? fallbacks.split(',') : []) logRecapPlay('data_fallback', { key: 'sentence', reason });
    }, [fallbacks]);

    const animate = (delayMs: number, className: string) => ({
        className: calm ? undefined : cn(className, 'motion-reduce:animate-none'),
        style: heldAt(calm, paused, at, delayMs),
    });
    const push = animate(0, 'animate-recap-push');
    const metaMotion = animate(COLUMNS_AFTER_MS + (lines.length - 1) * COLUMN_STEP_MS + META_AFTER_MS, 'animate-reveal');
    // From the text's left edge back to the feather's start, and on to the stage's right edge.
    const scrimWidth = Math.ceil(block.width + SENTENCE_RIGHT + SENTENCE_SCRIM.columnFeather);

    return (
        <SlideFrame variant="black" slideKey="sentence">
            <Hero photo={data.photo} push={push} />

            {/* Behind the progress bar; then the text column and the foot. */}
            <div aria-hidden="true" className="absolute inset-x-0 top-0 h-[120px] bg-recap-scrim-top" />
            <div
                data-testid="sentence-scrim-column"
                aria-hidden="true"
                className="absolute bottom-0 right-0 top-0 bg-recap-scrim-side"
                style={{ width: `${scrimWidth}px` }}
            />
            <div
                data-testid="sentence-scrim-foot"
                aria-hidden="true"
                className="absolute inset-x-0 bottom-0 h-[400px] bg-recap-scrim-bottom"
            />

            <HerVertical
                lines={lines}
                nickname={nickname}
                size={size}
                // At most 650 tall: a column longer than the backend serves wraps instead of leaving the stage.
                className="absolute right-[84px] top-[84px] max-h-[650px] font-semibold text-recap-on-dark text-shadow-recap"
                line={(i) => animate(COLUMNS_AFTER_MS + i * COLUMN_STEP_MS, 'animate-reveal')}
            />

            {/* 440 wide at most, so it stays clear of a five-column sentence (its left edge is at 759 or more). */}
            <div className="absolute bottom-[44px] left-[56px] max-w-[440px] text-recap-on-dark text-shadow-recap">
                <div data-testid="sentence-meta" className={metaMotion.className} style={metaMotion.style}>
                    {meta.starred && (
                        <p data-testid="sentence-starred" className="mb-3 flex items-center gap-2 font-sans text-stage-14 tracking-stage-meta">
                            <Star
                                role="img"
                                aria-label={t('recap.sentence.starLabel')}
                                strokeWidth={1.75}
                                className="h-4 w-4 shrink-0 fill-current text-semantic-star"
                            />
                            <span>{t('recap.sentence.starred')}</span>
                        </p>
                    )}
                    <p data-testid="sentence-name" className="font-display text-stage-25 font-semibold">{recap.member.name}</p>
                    {meta.date && (
                        <p data-testid="sentence-date" className="mt-1 font-sans text-stage-14 tracking-stage-meta">{meta.date}</p>
                    )}
                    {meta.count && (
                        <p data-testid="sentence-count" className="mt-1 font-display text-stage-15">{t(meta.count.key, meta.count.params)}</p>
                    )}
                </div>
            </div>
        </SlideFrame>
    );
};
