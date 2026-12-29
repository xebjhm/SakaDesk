import React, { useEffect, useRef } from 'react';
import { Skeleton } from '../../design/primitives';
import { cn } from '../../utils/classnames';
import { useTranslation } from '../../i18n';
import type { MemoriesRoute } from './MemoriesFeature';
import { fetchHub } from './api';
import { CountdownCard } from './home/CountdownCard';
import { HubEntryCard, HubParkedCard } from './home/HubEntryCard';
import { HubGatheringLine } from './home/HubGatheringLine';
import { HubSlots } from './home/HubSlots';
import { HUB_CARDS, hubCardCounts, hubCardLine } from './home/hubCards';
import { OnThisDayCard } from './home/OnThisDayCard';
import { RecapHero } from './home/RecapHero';
import { RecapHubCard, type RecapCardState } from './home/RecapHubCard';
import { SameTimeLine } from './home/SameTimeLine';
import { MemoriesStatus } from './shared/memoriesStatus';
import { PageHeader } from './shared/PageHeader';
import { PaperGround } from './shared/PaperGround';
import { useMemoriesQuery } from './shared/useMemoriesQuery';

export type { RecapCardState } from './home/RecapHubCard';

interface MemoriesHomeProps {
    service: string;
    recap: RecapCardState;
    onOpenRecap: (year: number) => void;
    onRetry: () => void;
    go: (next: MemoriesRoute) => void;
    /**
     * The recap season (Dec 1 to Jan 31 JST) with the season's own year open: that recap is the hero
     * above the board, not a card in the grid. An older shelf year stays a card.
     */
    recapFirst?: boolean;
}

/**
 * The Memories home on paper (paper spec 3.1 and 4), a fixed viewport on a `PaperGround`:
 * the `PageHeader` (the eyebrow, the 54 px title, no Back) with the 同じ時刻 line and the "still
 * gathering" line under the title, then one board that scrolls inside the pane when it is short,
 * so every card stays reachable at the smallest window. On the board: in the recap season with the
 * season's own year open (`recapFirst`), that recap is the `RecapHero` (the year, Start the recap,
 * My year, the photo fan); then the today row (On This Day beside the countdown, 5/9 and 4/9 from
 * lg, one column below); the resurfaced capsule note; and the grid of entry cards, two columns
 * below lg and three from lg, in `HUB_CARDS` order (without the hero the recap card keeps its place
 * after the favourites, with its own shelf states, `RecapHubCard`). The entry cards are usable
 * while `/hub` loads or after it fails (they only lack their figures); the moment's place in the
 * today row shows the staged Memories load state (`MemoriesStatus`: its place reserved from mount,
 * a skeleton shaped like the On This Day card from the reveal delay, the Memories slow line at 3 s,
 * then the first-run explanation `memories.home.firstVerySlow` with an indeterminate bar at 10 s,
 * no Cancel since the cards stay usable), or its error / timeout with Retry. While the board on
 * screen is `refreshing` and still re-polled, the gathering line says so (`HubGatheringLine`, its
 * empty status region always mounted). A zero count shows no number; a parked card (the gacha)
 * wears a "Coming soon" corner label and is not a button; a `null` moment or countdown leaves its
 * card out. After the recap card's Retry, focus left on `<body>` goes to the control that replaces
 * it once the read ends (`data-recap-action`), or to the page heading when that has none.
 */
export const MemoriesHome: React.FC<MemoriesHomeProps> = ({ service, recap, onOpenRecap, onRetry, go, recapFirst = false }) => {
    const { t } = useTranslation();
    const hub = useMemoriesQuery('hub', (signal) => fetchHub(service, signal), [service], {
        count: (d) => (d.on_this_day ? 1 : 0),
        // A sync or its post-sync refresh is still running (first run: no birthdays yet, so no
        // countdown): ask again until the board is final.
        refreshWhile: (d) => d.refreshing === true,
    });
    const data = hub.data;
    const counts = hubCardCounts(data);

    let moment: React.ReactNode = null;
    if (hub.status !== 'ready') {
        // First load (up to 20 s on a first run): a card-shaped skeleton, the Memories slow line,
        // then why it takes long. No Cancel at 10 s (D-L1): the entry cards below already open.
        moment = (
            <MemoriesStatus
                query={hub}
                view="hub"
                skeleton={(
                    <div data-testid="memories-hub-moment-skeleton" className="w-full">
                        <Skeleton shape="block" className="h-36 w-full" />
                    </div>
                )}
                slowHint={t('memories.common.slow')}
                verySlowHint={t('memories.home.firstVerySlow')}
            />
        );
    } else if (data?.on_this_day) {
        moment = <OnThisDayCard moment={data.on_this_day} go={go} />;
    }

    const hero = recapFirst && recap.kind === 'open' ? recap : null;

    // The recap card's Retry is replaced by what the read brings (it leaves the DOM, so focus falls
    // to <body>). Once the read ends, focus that is still on <body> goes to the control that took its
    // place: the card's open button, the hero's Start the recap (in the season), Retry again when it
    // failed, or the page heading when nothing is open yet (the card has no control). Focus the fan
    // moved elsewhere meanwhile stays there.
    const groundRef = useRef<HTMLDivElement>(null);
    const recapFocusOwed = useRef(false);
    const retryRecap = () => {
        recapFocusOwed.current = true;
        onRetry();
    };
    useEffect(() => {
        if (!recapFocusOwed.current || recap.kind === 'loading') return;
        recapFocusOwed.current = false;
        const active = document.activeElement;
        if (active && active !== document.body) return;
        const ground = groundRef.current;
        (ground?.querySelector<HTMLElement>('[data-recap-action]') ?? ground?.querySelector<HTMLElement>('h1'))?.focus();
    }, [recap.kind]);
    const countdown = data?.countdown ?? null;

    return (
        <PaperGround ref={groundRef} data-testid="memories-home" data-service={service} className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <PageHeader service={service} title={t('memories.home.title')} titleSize="home">
                <SameTimeLine service={service} initial={data?.same_time ?? null} go={go} />
                <HubGatheringLine key={service} refreshing={hub.status === 'ready' && data?.refreshing === true} polling={hub.polling} capped={hub.pollCapped} />
            </PageHeader>
            {/* The one scroll container: in a short pane the hero, the today row and every card scroll together. */}
            <div data-testid="memories-hub-board" className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-6 pb-6 pt-1">
                {hero && <RecapHero service={service} recap={hero} onOpenRecap={onOpenRecap} go={go} />}
                {(moment || countdown) && (
                    <div data-testid="memories-hub-today" className="grid grid-cols-1 gap-3 lg:grid-cols-9">
                        {/* While loading, the moment's place is reserved from mount (`min-h-48`: the
                            skeleton and its padding, about the On This Day card), so the entry
                            cards never move at the reveal. */}
                        {moment && (
                            <div
                                data-testid="memories-hub-moment"
                                className={cn('flex flex-col', countdown ? 'lg:col-span-5' : 'lg:col-span-9', hub.status === 'loading' && 'min-h-48')}
                            >
                                {moment}
                            </div>
                        )}
                        {countdown && <CountdownCard countdown={countdown} go={go} className={moment ? 'lg:col-span-4' : 'lg:col-span-9'} />}
                    </div>
                )}
                {/* The capsule slot is mounted with or without a moment (the note stands alone). */}
                <HubSlots go={go} capsule={data?.capsule ?? null} />
                <div data-testid="memories-hub-grid" className="grid auto-rows-min grid-cols-2 gap-3 lg:grid-cols-3">
                    {HUB_CARDS.map((card) => {
                        if (card.action === 'recap') {
                            return hero ? null : <RecapHubCard key={card.id} recap={recap} onOpenRecap={onOpenRecap} onRetry={retryRecap} />;
                        }
                        if (card.parked) return <HubParkedCard key={card.id} card={card} />;
                        return <HubEntryCard key={card.id} card={card} line={hubCardLine(card, counts)} onOpen={() => go(card.route)} />;
                    })}
                </div>
            </div>
        </PaperGround>
    );
};
