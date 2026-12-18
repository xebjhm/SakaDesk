import React, { useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { useTranslation } from '../../../i18n';
import { useDelayedLoading } from '../../../design/loading';
import { Avatar, Figure, Skeleton } from '../../../design/primitives';
import { cn } from '../../../utils/classnames';
import { resizedAvatarUrl } from '../../messages/mediaUrl';
import { useAvatarWidth } from '../../messages/hooks/useAvatarWidth';
import { PhotoCard } from '../shared/PhotoCard';
import type { MemoirHeaderPayload } from '../types';
import { voiceChip } from './binderModel';

/** The photo's width in CSS px (`w-28`; 112 × 144 as in the approved mock-up). */
const AVATAR_PX = 112;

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
        <PhotoCard index={0} className="hidden shrink-0 md:inline-block">
            {src && failed !== src
                ? <img src={src} alt="" onError={() => setFailed(src)} className="block h-36 w-28 rounded-xs object-cover" />
                : <span className="flex h-36 w-28 items-center justify-center"><Avatar name={name} size="xl" decorative /></span>}
        </PhotoCard>
    );
};

/**
 * The memoir's member hero (spec 3.2, 5.1; DESIGN_SYSTEM "Memories paper"): her photo as a tilted
 * `PhotoCard` (dropped below md), her serif name (`h2`, `lang="ja"`), "together for N days" as the
 * page's key `Figure` (in the accent), then one quiet line of facts, each only when it exists:
 * the names fact (a text button to the names tab), the voice time ({@link voiceChip}) and, when
 * the host routes to it, the 24 hours link; a dot sits only between two present facts. A value
 * that is null (0 or unknown) is not drawn. At the right, when her binder has cards, its progress
 * as an ink `Figure` over a thin bar (the fill is state, in the accent); the block drops below lg.
 */
export const MemoirHeader: React.FC<MemoirHeaderProps> = ({ header, progress = null, onNames, onDay24 }) => {
    const { t } = useTranslation();
    const { subscription_days: days, nickname_count: names, voice_seconds: voice } = header.chips;
    const voiceCopy = voiceChip(voice);
    const facts: { key: string; node: React.ReactNode }[] = [];
    if (names !== null) {
        facts.push({
            key: 'names',
            node: <button type="button" onClick={onNames} className={FACT_BUTTON}>{t('memories.memoir.chipNames', { count: names })}</button>,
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
    return (
        <header className="flex shrink-0 items-center gap-6 px-4 py-4">
            <Photo url={header.avatar_url} name={header.name} />
            <div className="flex min-w-0 flex-1 flex-col gap-2">
                <h2 lang="ja" className="truncate font-display text-memories-page-title font-semibold text-primary">{header.name}</h2>
                {days !== null && (
                    <span data-testid="memoir-together">
                        <Figure value={days} phrase={t('memories.paper.togetherDays', { count: days })} size="sm" />
                    </span>
                )}
                <p data-testid="memoir-facts" className="flex flex-wrap items-center gap-x-2 text-small text-secondary">
                    {facts.map((fact, i) => (
                        <React.Fragment key={fact.key}>
                            {i > 0 && <span aria-hidden="true" data-fact-dot="">{dot}</span>}
                            {fact.node}
                        </React.Fragment>
                    ))}
                </p>
            </div>
            {progress && progress.total > 0 && (
                <div data-testid="memoir-progress" className="hidden shrink-0 flex-col items-end gap-2 lg:flex">
                    <span className="text-small text-secondary">{t('memories.memoir.tabBinder')}</span>
                    <Figure
                        value={progress.earned}
                        phrase={t('memories.memoir.progress', { earned: progress.earned, total: progress.total })}
                        size="sm"
                        tone="ink"
                    />
                    <div
                        role="progressbar"
                        aria-valuemin={0}
                        aria-valuemax={progress.total}
                        aria-valuenow={progress.earned}
                        aria-label={t('memories.memoir.tabBinder')}
                        className="h-1.5 w-40 overflow-hidden rounded-pill bg-sunken"
                    >
                        {/* runtime progress: the width is data, not a design value */}
                        <div className="h-full rounded-pill bg-accent" style={{ width: `${(100 * progress.earned) / progress.total}%` }} />
                    </div>
                </div>
            )}
        </header>
    );
};

/**
 * The hero's place while it loads (the same layout), so the tabs and binder do not jump: paper
 * `Skeleton`s (the photo's place as a circle, dropped below md like the photo, then the name, the
 * together line and the facts line) under `role="status"` with an `sr-only` `loading.label`
 * (visible under reduced motion, where the skeletons hold still). The boxes hold the layout from
 * the first render and pulse only from the reveal delay.
 */
export const MemoirHeaderPlaceholder: React.FC = () => {
    const { t } = useTranslation();
    const label = t('loading.label');
    // The boxes hold the layout at once; they pulse only from the reveal delay (no flash on a fast load).
    const still = !useDelayedLoading(true) && 'animate-none';
    return (
        <div data-testid="memoir-header-loading" role="status" aria-busy="true" aria-label={label} className="relative flex shrink-0 items-center gap-6 px-4 py-4">
            <Skeleton shape="circle" tone="paper" className={cn('hidden h-28 w-28 shrink-0 md:block', still)} />
            <span aria-hidden="true" className="flex min-w-0 flex-1 flex-col gap-3">
                <Skeleton shape="line" tone="paper" className={cn('h-10 w-56', still)} />
                <Skeleton shape="line" tone="paper" className={cn('h-8 w-48', still)} />
                <Skeleton shape="line" tone="paper" className={cn('h-5 w-72', still)} />
            </span>
            {/* Under reduced motion the skeletons hold still: the label then shows. */}
            <span className="sr-only shrink-0 text-small text-secondary motion-reduce:not-sr-only">{label}</span>
        </div>
    );
};
