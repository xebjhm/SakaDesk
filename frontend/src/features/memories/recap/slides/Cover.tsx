/**
 * The recap's opening gate (Ref §B.0): her photo in a 560 px column fading into the paper, the
 * year, the title, the period, and the ▶ that starts the show. The cover never advances on its
 * own: the player draws no bar, Pause or step zones over it, and its ▶ (or Space / →) calls
 * `onStart`. With `onPoster` (a recap with a poster), a quieter Poster button after ▶ opens the
 * poster page. With `cover.video`, `CoverVideo` plays the ★ clip over the photo (see there).
 */
import React, { useRef } from 'react';
import { Play } from 'lucide-react';
import { Trans, useTranslation } from '../../../../i18n';
import { cn } from '../../../../utils/classnames';
import { getServiceDisplayName } from '../../../../data/services';
import { Button } from '../../../../design/primitives';
import type { CoverData } from '../api';
import { coverHintCopy, coverPeriodCopy, coverTailCopy, filmMonth } from '../recapCopy';
import type { SlideProps } from './common';
import { heldReveal } from './style';
import { Eyebrow, SlideTitle } from './kit/chrome';
import { SlideFrame } from './kit/SlideFrame';
import { StagePhoto } from './kit/StagePhoto';
import { CoverVideo, COVER_FOCUS, COVER_H, COVER_W } from './CoverVideo';
import { useDataFallbacks } from './kit/useDataFallbacks';

/** The film strip's span inside the text column (left 40, right 48) and its gap, in design px. */
const FILM_W = 720 - 40 - 48;
const FILM_GAP = 8;
const FILM_MAX = 100;
/** The reveal stagger of the text column (eyebrow → year → title → meta → button) and of the film. */
const STEP_MS = 90;
const FILM_STEP_MS = 60;

/**
 * Her name in the title (`<name></name>` in the string): Japanese text, so its kanji keep their
 * Japanese forms in a Chinese UI. The name is this component's own prop, never a value the
 * string interpolates, so `<Trans>` never parses it as markup; the tag's children are ignored.
 */
const HerName: React.FC<{ name: string; children?: React.ReactNode }> = ({ name }) => (
    // `font-display` again on the span: a lang rule sets its own face, and only a face class on the
    // same element brings the title's serif back (index.css), in its Japanese forms.
    <span data-testid="cover-name" lang="ja" className="font-display">{name}</span>
);

export const Cover: React.FC<SlideProps<CoverData>> = ({ data, recap, serviceId, reducedMotion, paused, still, onStart, onPoster, showMs }) => {
    const { t } = useTranslation();
    // The ▶ takes focus back when the clip's badge goes away under it (`CoverVideo` `onGone`).
    const startRef = useRef<HTMLButtonElement>(null);
    const calm = reducedMotion || still;
    const motion = (order: number) => heldReveal(calm, paused, order * STEP_MS);
    const { period } = recap;
    const periodLine = period ? coverPeriodCopy(period, t) : null;
    const tail = period ? coverTailCopy(period, recap.phase, recap.year, t) : null;
    // A span it cannot count takes the plain form; say so once per visit, by code only.
    useDataFallbacks('cover', [periodLine?.fallback ?? null]);
    // The player hands its gate the show's time (`showMs`); outside the player there is none.
    const hint = coverHintCopy(showMs ?? 0);
    const n = data.film.length;
    // Thumbs share the strip; a short strip stops at 100 px and sits left (Ref §B.0).
    const thumbW = n ? Math.min(FILM_MAX, (FILM_W - FILM_GAP * (n - 1)) / n) : 0;

    const eyebrow = motion(0);
    const year = motion(1);
    const title = motion(2);
    const meta = motion(3);
    const action = motion(4);

    return (
        <SlideFrame variant="paper" slideKey="cover">
            {data.photo ? (
                <div data-testid="cover-photo" className="absolute left-0 top-0 h-[800px] w-[560px] mask-recap-fade">
                    <StagePhoto photo={data.photo} boxW={COVER_W} boxH={COVER_H} fx={COVER_FOCUS.fx} fy={COVER_FOCUS.fy} />
                </div>
            ) : (
                // No photo: the column stays, as a still wash of the group's colour (Ref Decisions §3, row 11).
                <div data-testid="cover-panel" aria-hidden="true" className="absolute left-0 top-0 h-[800px] w-[560px] overflow-hidden bg-recap-tint mask-recap-fade">
                    <div className="absolute -left-[140px] -top-[120px] aspect-square w-[420px] rounded-full bg-expressive-orb-1" />
                    <div className="absolute -bottom-[160px] left-[180px] aspect-square w-[360px] rounded-full bg-expressive-orb-2" />
                </div>
            )}

            <div className="absolute left-[600px] right-[64px] top-[92px]">
                <div className={eyebrow.className} style={eyebrow.style}>
                    <Eyebrow>{t('recap.cover.eyebrow', { group: getServiceDisplayName(serviceId) })}</Eyebrow>
                </div>
                <p
                    data-testid="cover-year"
                    className={cn('mt-3 font-display text-stage-132 font-light tracking-stage-tight text-accent-strong', year.className)}
                    style={year.style}
                >
                    {t('recap.cover.year', { year: recap.year })}
                </p>
                <div className={cn('mt-5', title.className)} style={title.style}>
                    <SlideTitle size={46}>
                        <Trans i18nKey="recap.cover.title" components={{ name: <HerName name={recap.member.name} /> }} />
                    </SlideTitle>
                </div>
                {(periodLine || tail) && (
                    <div className={cn('mt-4 font-display text-stage-16 text-secondary', meta.className)} style={meta.style}>
                        {periodLine && <p data-testid="cover-period">{t(periodLine.key, periodLine.params)}</p>}
                        {tail && <p data-testid="cover-tail">{t(tail.key, tail.params)}</p>}
                    </div>
                )}
                <div className={cn('mt-8 flex items-center', action.className)} style={action.style}>
                    <Button
                        ref={startRef}
                        variant="primary"
                        onClick={onStart}
                        className="pointer-events-auto min-h-0 rounded-pill px-7 py-4 text-stage-16 font-medium [&>span]:gap-3"
                    >
                        <Play aria-hidden="true" className="h-4 w-4 fill-current" strokeWidth={1.75} />
                        {t('recap.cover.play')}
                    </Button>
                    <p data-testid="cover-hint" className="ml-4 font-sans text-stage-14 text-muted">{t(hint.key, hint.params)}</p>
                    {/* The poster shortcut: after ▶ in the tab order, pushed right and quieter than it. */}
                    {onPoster && (
                        <Button variant="ghost" size="sm" onClick={onPoster} data-testid="cover-poster" className="pointer-events-auto ml-auto text-stage-14">
                            {t('recap.cover.poster')}
                        </Button>
                    )}
                </div>
            </div>

            {/* After the text column, so ▶ stays first in the tab order; drawn later, the clip sits above the photo or panel. */}
            {/* Keyed by the clip: a new clip starts over with a fresh element and state. */}
            {data.video && (
                <CoverVideo
                    key={data.video.media_url}
                    video={data.video}
                    reducedMotion={reducedMotion}
                    still={still}
                    paused={paused}
                    onGone={() => startRef.current?.focus()}
                />
            )}

            {n > 0 && (
                <ol data-testid="cover-film" className="absolute bottom-[44px] left-[600px] right-[48px] flex gap-2">
                    {data.film.map(({ month, photo }, i) => {
                        const fade = heldReveal(calm, paused, 5 * STEP_MS + i * FILM_STEP_MS);
                        return (
                            <li
                                key={`${month}-${photo.message_id}`}
                                className={cn('min-w-0 max-w-[100px] flex-1', i % 2 === 0 ? '-rotate-[1.2deg]' : 'translate-y-[3px] rotate-[1deg]')}
                            >
                                <figure className={fade.className} style={fade.style}>
                                    <StagePhoto
                                        photo={photo}
                                        boxW={thumbW}
                                        boxH={thumbW * 1.18}
                                        className="aspect-[1/1.18] h-auto w-full rounded-xs shadow-recap-print"
                                    />
                                    <figcaption className="mt-1.5 font-sans text-stage-11 tracking-stage-meta text-muted">
                                        {filmMonth(month, recap.year, t)}
                                    </figcaption>
                                </figure>
                            </li>
                        );
                    })}
                </ol>
            )}
        </SlideFrame>
    );
};
