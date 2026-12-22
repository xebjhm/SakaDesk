/**
 * The two slides of the multi-member opening (spec §9.6); `Opening.tsx` plays them. Both sit on
 * the stage's warm ground in a centred column, in the stage's type ladder (`kit/chrome.tsx`).
 * The last slide carries the personal poster's title and button when it is offered
 * (`personal/OpeningPersonal.tsx`).
 */
import React from 'react';
import { Heart, Sparkle } from 'lucide-react';
import { useTranslation } from '../../../../i18n';
import { cn } from '../../../../utils/classnames';
import type { RecapOverview } from '../api';
import { OpeningPersonalButton } from '../personal/OpeningPersonal';
import {
    STAR_LABEL_MAX_PX, STAR_LABEL_SHARE, STAR_MAX_PX, STAR_SHARE, TITLE_ROWS_ONE_COLUMN, starGrid, starMembers, titledMembers,
} from '../openingMembers';
import type { SlideProps } from './common';
import { heldReveal } from './style';
import { SlideSub, SlideTitle } from './kit/chrome';
import { SlideFrame } from './kit/SlideFrame';

/** Stagger between two stars or two title rows; capped so a long list still lands quickly. */
const STAGGER_MS = 120;
const STAGGER_CAP = 12;

/** The opening's column: 960 × 616 design px, centred on the 1280 × 800 stage below the player's bar. */
const COLUMN = 'absolute left-[160px] top-[104px] flex h-[616px] w-[960px] flex-col items-center justify-center text-center';

/** 「わたしの{year}」: every member as an equal-size star, in star order. No counts, no ranks. */
export const OpeningStars: React.FC<SlideProps<RecapOverview>> = ({ data, recap, reducedMotion, paused, still }) => {
    const { t } = useTranslation();
    const stars = starMembers(data);
    const firstId = data.opening.first_message?.member_id ?? null;
    // The first-message label's line is kept free under every star once any star has it, so the
    // stars of a row stay on one line (a cell centres its content).
    const firstShown = stars.some((m) => m.member_id === firstId);
    const { cols, rows } = starGrid(stars.length);
    const calm = reducedMotion || still;
    // The list is a size container: every cell is 1/cols x 1/rows of it, and the star and
    // captions are sized in container units (capped in stage px), so all stars fit the column
    // for any roster.
    const gridVars = {
        '--star-cols': String(cols),
        '--star-rows': String(rows),
        '--star-size': `min(${(STAR_SHARE * 100) / rows}cqh, ${55 / cols}cqw, ${STAR_MAX_PX}px)`,
        '--star-label': `min(${STAR_LABEL_MAX_PX}px, ${(STAR_LABEL_SHARE * 100) / rows}cqh)`,
    } as React.CSSProperties;
    return (
        <SlideFrame variant="warm" slideKey="o1_stars">
            <div className={COLUMN}>
                <SlideTitle size={46}>{t('recap.opening.starsTitle', { year: recap.year })}</SlideTitle>
                <ul
                    aria-label={t('recap.opening.starsLabel')}
                    data-cols={cols}
                    data-rows={rows}
                    style={gridVars}
                    // Takes the free height and width (`recap-star-grid` caps both per row and column so
                    // a few stars stay compact); size containment means the content never stretches
                    // it past the column.
                    className="recap-star-grid mt-8 grid min-h-0 w-full flex-1 gap-x-2"
                >
                    {stars.map((m, i) => {
                        const r = heldReveal(calm, paused, Math.min(i, STAGGER_CAP) * STAGGER_MS);
                        return (
                            <li
                                key={m.member_id}
                                data-testid="opening-star"
                                data-member={m.member_id}
                                // Clips its height only: the first-message chip may pass its sides.
                                className={cn('flex min-h-0 min-w-0 flex-col items-center justify-center overflow-y-clip overflow-x-visible', r.className)}
                                style={r.style}
                            >
                                {/* Equal size for everyone: a star never grows with message volume. */}
                                <Sparkle aria-hidden="true" className="recap-star-size shrink-0 fill-current text-primary" />
                                <span className="recap-star-label flex max-w-full items-center gap-1">
                                    <span lang="ja" className="truncate text-secondary">{m.name}</span>
                                    {m.oshi && (
                                        <Heart role="img" aria-label={t('recap.entry.oshi')} className="size-em shrink-0 fill-semantic-oshi text-semantic-oshi-solid" />
                                    )}
                                </span>
                                {/* One whole line, centred on her star and wider than the cell when it must (a
                                    large roster): the chip line under every other star is empty, so it
                                    covers no neighbour's label, and the column's side margins keep it on
                                    the stage. */}
                                {firstId === m.member_id && (
                                    <span className="recap-star-label whitespace-nowrap text-muted">{t('recap.opening.firstChip')}</span>
                                )}
                                {firstShown && firstId !== m.member_id && <span aria-hidden="true" className="recap-star-label">{'\u00a0'}</span>}
                            </li>
                        );
                    })}
                </ul>
                <SlideSub>{t('recap.opening.starsNarration')}</SlideSub>
                <OpeningPersonalButton slideKey="o1_stars" />
            </div>
        </SlideFrame>
    );
};

/** Role titles: one chip per titled member, in star order (never ordered by a score). */
export const OpeningTitles: React.FC<SlideProps<RecapOverview>> = ({ data, reducedMotion, paused, still }) => {
    const { t } = useTranslation();
    const rows = titledMembers(data);
    const columns = rows.length > TITLE_ROWS_ONE_COLUMN ? 2 : 1;
    const calm = reducedMotion || still;
    return (
        <SlideFrame variant="warm" slideKey="o2_titles">
            <div className={COLUMN}>
                <SlideTitle size={46}>{t('recap.opening.titlesTitle')}</SlideTitle>
                <ul
                    data-testid="opening-titles"
                    data-columns={columns}
                    className={cn('mt-10 w-full', columns === 2 ? 'grid grid-cols-2 gap-x-10 gap-y-6' : 'flex flex-col items-center gap-6')}
                >
                    {rows.map((m, i) => {
                        const r = heldReveal(calm, paused, Math.min(i, STAGGER_CAP) * STAGGER_MS);
                        return (
                            <li
                                key={m.member_id}
                                data-testid="opening-title"
                                // An odd last title of two columns is centred under both.
                                className={cn('flex min-w-0 flex-col items-center gap-2', columns === 2 && i === rows.length - 1 && i % 2 === 0 && 'col-span-2', r.className)}
                                style={r.style}
                            >
                                <span lang="ja" className="max-w-full truncate font-display text-stage-22 text-primary">{m.name}</span>
                                <span className="max-w-full rounded-pill bg-expressive-soft px-4 py-1 font-sans text-stage-16 text-secondary">{t(m.title_key!)}</span>
                            </li>
                        );
                    })}
                </ul>
                <SlideSub className="mt-10">{t('recap.opening.titlesNarration')}</SlideSub>
                <OpeningPersonalButton slideKey="o2_titles" />
            </div>
        </SlideFrame>
    );
};
