import React, { useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { useTranslation } from '../../../i18n';
import { useDelayedLoading } from '../../../design/loading';
import { Avatar, Figure, InfoTip, Skeleton } from '../../../design/primitives';
import { cn } from '../../../utils/classnames';
import { resizedAvatarUrl } from '../../messages/mediaUrl';
import { useAvatarWidth } from '../../messages/hooks/useAvatarWidth';
import { PhotoCard } from '../shared/PhotoCard';
import type { MemoirHeaderPayload } from '../types';
import { voiceChip } from './binderModel';

/** The photo's width in CSS px (`w-28`; the photo is drawn 112 × 144, `h-36 w-28`). */
const AVATAR_PX = 112;

/** The hero's box, shared with its placeholder so the tabs never jump: compact below lg (no photo). */
const HERO_BOX = 'flex shrink-0 items-center gap-6 px-4 py-2 lg:py-4';
/** Her name and the together figure: one row below lg (the compact hero), stacked from lg. */
const HERO_TITLE = 'flex min-w-0 flex-wrap items-baseline gap-x-4 gap-y-2 lg:flex-col lg:items-start';

/** A fact that opens something: quiet text, darker on hover, the focus ring on keyboard focus. */
const FACT_BUTTON = cn(
    'inline-flex items-center gap-0.5 rounded-xs transition-colors duration-fast ease-standard hover:text-primary',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
);

interface MemoirHeaderProps {
    header: MemoirHeaderPayload;
    /** Her binder's earned / total (the member list's `progress`): the right block. Null or a 0 total draws none. */
    progress?: { earned: number; total: number } | null;
    /** The names fact: opens the 被叫名字 tab (spec 5.2). */
    onNames: () => void;
    /** The 24 hours link: opens the `day24` tab (spec 14.1). Without it the link is not drawn. */
    onDay24?: () => void;
}

/** Her photo on the paper; her initial in a circle when there is no photo or it does not load. */
const Photo: React.FC<{ url: string | null; name: string }> = ({ url, name }) => {
    const width = useAvatarWidth(AVATAR_PX);
    const src = resizedAvatarUrl(url, width);
    // a new photo gets a new try (the failed flag belongs to one src)
    const [failed, setFailed] = useState<string | null>(null);
    return (
        <PhotoCard index={0} className="hidden shrink-0 lg:inline-block">
            {src && failed !== src
                ? <img src={src} alt="" onError={() => setFailed(src)} className="block h-36 w-28 rounded-xs object-cover" />
                : <span className="flex h-36 w-28 items-center justify-center"><Avatar name={name} size="xl" decorative /></span>}
        </PhotoCard>
    );
};

/**
 * The memoir's member hero (spec 3.2, 5.1; DESIGN_SYSTEM "Memories paper"): her photo as a tilted
 * `PhotoCard`, her serif name (`h2`, `lang="ja"`), "together for N days" as the
 * page's key `Figure` (in the accent) with a neutral `InfoTip` right after it, level with the bottom of
 * the line (its note opens below the line, never over it), that says how the days
 * are counted (only the subscribed days; the anniversary cards follow the calendar from the first
 * day), both only when there is a day count, then one quiet line of facts, each only when it exists:
 * the names fact (a text button to the names tab), the voice time ({@link voiceChip}) and, when
 * the host routes to it, the 24 hours link (the two facts that open something carry the same
 * chevron); a dot sits only between two present facts, and no facts draw no line. No row of the
 * line begins or ends with a dot at any width: each dot is drawn in a slot that leads its fact
 * (one flex item per fact), and the row reaches one slot past a clipping wrapper on the left, so
 * the first fact of every row has its slot cut off. A value
 * that is null (0 or unknown) is not drawn. At the right, when her binder has cards, its progress
 * as an ink `Figure` over a thin bar (the fill is state, in the accent, clamped at 100 %, as is its
 * `aria-valuenow`; forced colours redraw it in system colours via `data-memoir-progress`). The block
 * is read once, through the bar (named by the label, its value text the figure's phrase); the drawn
 * label and figure are hidden from assistive technology. Below lg the hero is compact: the photo
 * and the right block drop, her name and the together figure (with its hint) share one row and the padding
 * tightens, so the timeline keeps room above its rail.
 */
export const MemoirHeader: React.FC<MemoirHeaderProps> = ({ header, progress = null, onNames, onDay24 }) => {
    const { t } = useTranslation();
    const { subscription_days: days, nickname_count: names, voice_seconds: voice } = header.chips;
    const voiceCopy = voiceChip(voice);
    const facts: { key: string; node: React.ReactNode }[] = [];
    if (names !== null) {
        facts.push({
            key: 'names',
            node: (
                <button type="button" onClick={onNames} className={FACT_BUTTON}>
                    {t('memories.memoir.chipNames', { count: names })}
                    <ChevronRight aria-hidden="true" className="h-3.5 w-3.5" />
                </button>
            ),
        });
    }
    if (voiceCopy) facts.push({ key: 'voice', node: <span>{t(voiceCopy.key, voiceCopy.params)}</span> });
    if (onDay24) {
        facts.push({
            key: 'day24',
            node: (
                <button type="button" onClick={onDay24} className={FACT_BUTTON}>
                    {t('memories.day24.tab')}
                    <ChevronRight aria-hidden="true" className="h-3.5 w-3.5" />
                </button>
            ),
        });
    }
    const dot = t('memories.paper.dot');
    // The value said to assistive technology stays inside 0..total, like the drawn fill.
    const progressNow = progress ? Math.min(progress.total, Math.max(0, progress.earned)) : 0;
    const progressPhrase = progress ? t('memories.memoir.progress', { earned: progress.earned, total: progress.total }) : '';
    return (
        <header data-testid="memoir-hero" className={HERO_BOX}>
            <Photo url={header.avatar_url} name={header.name} />
            <div className="flex min-w-0 flex-1 flex-col gap-2">
                <div data-testid="memoir-hero-title" className={HERO_TITLE}>
                    <h2 lang="ja" className="min-w-0 max-w-full truncate font-display text-memories-page-title font-semibold text-primary">{header.name}</h2>
                    {days !== null && (
                        // The figure and its hint are one flex item: the row wraps the name and the pair, never between them.
                        // The hint sits at the bottom of the figure's box (level with the phrase's small words), so its
                        // note opens below the line; the figure gives the item its baseline, so the row does not move.
                        <span data-testid="memoir-together" className="inline-flex items-end gap-1">
                            <Figure value={days} phrase={t('memories.paper.togetherDays', { count: days })} size="sm" />
                            <InfoTip label={t('memories.memoir.daysInfoLabel')} data-testid="memoir-together-info">
                                {t('memories.memoir.daysInfoNote')}
                            </InfoTip>
                        </span>
                    )}
                </div>
                {facts.length > 0 && (
                    // The clip: its 4 px padding (cancelled by the same margin) keeps the facts' focus marks
                    // whole: the 2 px ring and, in forced colours, the 2 px outline at a 2 px offset that
                    // `focus-visible:outline-none` leaves (4 px past the button). The 20 px dot slot still falls outside.
                    <div className="-m-1 min-w-0 overflow-hidden p-1">
                        <p data-testid="memoir-facts" className="-ml-5 flex flex-wrap items-center text-small text-secondary">
                            {facts.map((fact, i) => (
                                <span key={fact.key} className="relative flex items-center pl-5">
                                    {i > 0 && (
                                        <span aria-hidden="true" data-fact-dot="" className="absolute inset-y-0 left-0 flex w-5 items-center justify-center">
                                            {dot}
                                        </span>
                                    )}
                                    {fact.node}
                                </span>
                            ))}
                        </p>
                    </div>
                )}
            </div>
            {progress && progress.total > 0 && (
                <div data-testid="memoir-progress" className="hidden shrink-0 flex-col items-end gap-2 lg:flex">
                    <span aria-hidden="true" className="text-small text-secondary">{t('memories.memoir.tabBinder')}</span>
                    <span aria-hidden="true">
                        <Figure value={progress.earned} phrase={progressPhrase} size="sm" tone="ink" />
                    </span>
                    <div
                        role="progressbar"
                        aria-valuemin={0}
                        aria-valuemax={progress.total}
                        aria-valuenow={progressNow}
                        aria-valuetext={progressPhrase}
                        aria-label={t('memories.memoir.tabBinder')}
                        data-memoir-progress=""
                        className="h-1.5 w-40 overflow-hidden rounded-pill bg-sunken"
                    >
                        {/* runtime progress: the width is data, not a design value */}
                        <div
                            data-testid="memoir-progress-fill"
                            className="h-full rounded-pill bg-accent"
                            style={{ width: `${Math.min(100, Math.max(0, (100 * progress.earned) / progress.total))}%` }}
                        />
                    </div>
                </div>
            )}
        </header>
    );
};

/**
 * The hero's place while it loads, in the hero's own box at each breakpoint, so the tabs and binder
 * do not jump: paper `Skeleton`s (the photo card's 128 × 160 box from lg, dropped below lg like the
 * photo; then the name, the together line and the facts line at their line heights) under
 * `role="status"` with an `sr-only` `loading.label` (visible under reduced motion, where the
 * skeletons hold still). The boxes hold the layout from the first render and pulse only from the
 * reveal delay.
 */
export const MemoirHeaderPlaceholder: React.FC = () => {
    const { t } = useTranslation();
    const label = t('loading.label');
    // The boxes hold the layout at once; they pulse only from the reveal delay (no flash on a fast load).
    const still = !useDelayedLoading(true) && 'animate-none';
    return (
        <div data-testid="memoir-header-loading" role="status" aria-busy="true" aria-label={label} className={cn('relative', HERO_BOX)}>
            <Skeleton shape="block" tone="paper" className={cn('hidden h-40 w-32 shrink-0 lg:block', still)} />
            <span aria-hidden="true" className="flex min-w-0 flex-1 flex-col gap-2">
                <span className={HERO_TITLE}>
                    <Skeleton shape="line" tone="paper" className={cn('h-11 w-56', still)} />
                    <Skeleton shape="line" tone="paper" className={cn('h-10 w-48', still)} />
                </span>
                <Skeleton shape="line" tone="paper" className={cn('h-5 w-72', still)} />
            </span>
            {/* Under reduced motion the skeletons hold still: the label then shows. */}
            <span className="sr-only shrink-0 text-small text-secondary motion-reduce:not-sr-only">{label}</span>
        </div>
    );
};
