import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Flower2 } from 'lucide-react';
import { useTranslation } from '../../../i18n';
import type { CorePageProps, MemoriesRoute } from '../MemoriesFeature';
import { fetchMemoirCards, fetchMemoirHeader, fetchMemoirMembers } from '../api';
import { MemoriesStatus } from '../shared/memoriesStatus';
import { cn } from '../../../utils/classnames';
import { MEMBER_PANE_WIDTH, MemberPane, type MemberPaneItem } from '../shared/MemberPane';
import { memberPaneStatus } from '../shared/memberPaneStatus';
import { PageHeader } from '../shared/PageHeader';
import { PaperGround } from '../shared/PaperGround';
import { TextTabs } from '../shared/TextTabs';
import { useMemoriesQuery } from '../shared/useMemoriesQuery';
import { logMemoriesSkip } from '../memoriesLog';
import type { BinderCard, MemoirMember } from '../types';
import { Day24View } from '../day24/Day24View';
import { Binder } from './Binder';
import { CardDetail } from './CardDetail';
import { SentLetter } from './SentLetter';
import { MemoirHeader, MemoirHeaderPlaceholder } from './MemoirHeader';
import { NameMoments } from './NameMoments';
import { Timeline } from './Timeline';

export type MemoirRoute = Extract<MemoriesRoute, { page: 'memoir' }>;
type MemoirTab = NonNullable<MemoirRoute['tab']>;

interface MemoirPageProps extends Omit<CorePageProps, 'route'> {
    route: MemoirRoute;
}

/** A rail row's trailing detail: her own 「earned / total」 (no unit; never 「0 / N」) and the graduation marker. */
const Trailing: React.FC<{ member: MemoirMember }> = ({ member }) => {
    const { t } = useTranslation();
    const { earned, total } = member.progress;
    const progress = earned > 0 ? t('memories.paper.railProgress', { earned, total }) : null;
    if (!progress && !member.graduated) return null;
    return (
        <span className="flex items-center gap-1">
            {progress}
            {member.graduated && (
                <Flower2
                    data-testid="memoir-graduated"
                    role="img"
                    aria-label={t('memories.shelves.graduation.title')}
                    className="h-3.5 w-3.5 text-muted"
                />
            )}
        </span>
    );
};

/**
 * The binder of the selected person, with its card detail. `cardKey` (a notification deep link)
 * opens that earned card's detail once the binder is loaded, once per link: `link` is the route
 * object the key came with, and every toast click makes a new one, so a repeat click opens the
 * card again while a re-render does not. Each link also reloads the binder first, so a toast for
 * a member whose binder is already on screen still finds a card she earned since it was loaded.
 * A key that is not an earned card of hers logs `memories_skip` `card_missing` (again on a repeat
 * click) and shows the binder.
 */
const BinderPane: React.FC<{ service: string; memberPath: string; name: string; oshi: boolean; cardKey?: string; link: object }> = ({
    service, memberPath, name, oshi, cardKey, link,
}) => {
    // A deep link refetches even when her binder is already loaded: a card earned since then
    // (e.g. an anniversary across midnight) must be found. A re-render keeps the same link object.
    const binder = useMemoriesQuery('binder', (signal) => fetchMemoirCards(service, memberPath, signal), [service, memberPath, cardKey ? link : null], {
        count: (d) => d.progress.earned,
    });
    const [open, setOpen] = useState<{ path: string; card: BinderCard } | null>(null);
    const card = open?.path === memberPath ? open.card : null;

    const focused = useRef<object | null>(null);
    const data = binder.status === 'ready' ? binder.data : null;
    useEffect(() => {
        if (!cardKey || !data) return;
        if (focused.current === link) return;
        focused.current = link;
        const hit = data.shelves.flatMap((s) => s.cards).find((c) => c.key === cardKey && c.date);
        if (hit) setOpen({ path: memberPath, card: hit });
        else logMemoriesSkip('binder', 'card_missing');
    }, [data, memberPath, cardKey, link]);

    if (binder.status !== 'ready' || !binder.data) {
        return <MemoriesStatus query={binder} view="binder" />;
    }
    return (
        <>
            <Binder
                binder={binder.data}
                sender={{ name, oshi }}
                onOpen={(c) => { if (c.date) setOpen({ path: memberPath, card: c }); }}
            />
            {card?.letter && <SentLetter service={service} name={name} letter={card.letter} onClose={() => setOpen(null)} />}
            {card && !card.letter && (
                <CardDetail service={service} memberPath={memberPath} name={name} oshi={oshi} card={card} onClose={() => setOpen(null)} />
            )}
        </>
    );
};

/**
 * The member memoir (spec 5; paper, spec 3.2) on the Memories paper (`PaperGround`). Its header's
 * subtitle counts the people once the list is loaded. Left: every person, oshi first, on the
 * paper rail (`MemberPane variant="rail"`), each with her own binder count 「earned / total」
 * (never a comparison between people) and, for a graduated member, a small memorial marker in
 * neutral ink (skeleton rows while the list loads; with a routed person its error / timeout line
 * and Retry too). Without a `memberPath` the first person is shown. Right: her hero
 * (`MemoirHeader`, with her binder progress from the list) over the 生写真帳 / タイムライン text
 * tabs (`TextTabs`, `route.tab`, default the binder): the `Binder` or the `Timeline` with its
 * month rail. The hero's names fact routes to the `names` tab (`NameMoments`) and its 24 hours
 * link to the `day24` tab (`Day24View`), neither tab pressed on either; the names tab's back link
 * returns to the binder. A person picked on the left keeps the timeline or day24 tab. The binder,
 * the names list and her 24 hours scroll inside the pane; the timeline keeps its rail fixed at the
 * bottom and scrolls the month above it.
 */
export const MemoirPage: React.FC<MemoirPageProps> = ({ service, route, go }) => {
    const { t } = useTranslation();
    const list = useMemoriesQuery('memoir_members', (signal) => fetchMemoirMembers(service, signal), [service], {
        count: (d) => d.members.length,
    });
    const members = list.data?.members;
    const memberPath = route.memberPath ?? members?.[0]?.member_path;
    const tab: MemoirTab = route.tab ?? 'binder';
    const selected = members?.find((m) => m.member_path === memberPath);

    const items: MemberPaneItem[] = useMemo(() => (members ?? []).map((m) => ({
        key: m.member_path, memberPath: m.member_path, name: m.name, avatarUrl: m.avatar_url, oshi: m.oshi,
        trailing: <Trailing member={m} />,
    })), [members]);

    const header = useMemoriesQuery(
        'memoir',
        (signal) => (memberPath ? fetchMemoirHeader(service, memberPath, signal) : Promise.resolve(null)),
        [service, memberPath],
        { count: (d) => (d ? Object.values(d.chips).filter((v) => v !== null).length : 0) },
    );

    const pickMember = (key: string | null) => {
        if (!key || key === memberPath) return;
        go({ page: 'memoir', memberPath: key, ...(tab === 'timeline' || tab === 'day24' ? { tab } : {}) });
    };
    const pickTab = (next: MemoirTab) => {
        if (next !== tab) go({ page: 'memoir', memberPath, tab: next });
    };

    // A routed person loads at once; without one the pane waits for the list's first person.
    let pane: React.ReactNode = null;
    if (!memberPath && list.status !== 'ready') {
        pane = <MemoriesStatus query={list} view="memoir_members" />;
    } else if (memberPath) {
        const name = header.data?.name ?? selected?.name ?? '';
        pane = (
            <>
                {header.status === 'ready' && header.data
                    ? (
                        <MemoirHeader
                            header={header.data}
                            progress={selected?.progress ?? null}
                            onNames={() => go({ page: 'memoir', memberPath, tab: 'names' })}
                            onDay24={() => go({ page: 'memoir', memberPath, tab: 'day24' })}
                        />
                    )
                    : header.status === 'error'
                        ? <MemoriesStatus query={header} view="memoir" />
                        : <MemoirHeaderPlaceholder />}
                <div className="shrink-0 px-4 pb-2">
                    <TextTabs
                        label={t('memories.paper.memoirViews')}
                        tabs={[
                            { id: 'binder', label: t('memories.memoir.tabBinder') },
                            { id: 'timeline', label: t('memories.memoir.tabTimeline') },
                        ]}
                        selected={tab === 'binder' || tab === 'timeline' ? tab : null}
                        onSelect={(id) => pickTab(id as MemoirTab)}
                    />
                </div>
                {tab === 'binder' && (
                    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain">
                        <BinderPane
                            service={service}
                            memberPath={memberPath}
                            name={name}
                            oshi={selected?.oshi ?? false}
                            cardKey={route.cardKey}
                            link={route}
                        />
                    </div>
                )}
                {tab === 'timeline' && <Timeline key={memberPath} service={service} memberPath={memberPath} name={name} />}
                {tab === 'day24' && <Day24View key={memberPath} service={service} memberPath={memberPath} name={name} />}
                {tab === 'names' && (
                    <NameMoments
                        key={memberPath}
                        service={service}
                        memberPath={memberPath}
                        name={name}
                        onBack={() => go({ page: 'memoir', memberPath, tab: 'binder' })}
                    />
                )}
            </>
        );
    }

    return (
        <PaperGround data-testid="memories-page-memoir" data-service={service} className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <PageHeader
                service={service}
                title={t('memories.memoir.title')}
                subtitle={members ? t('memories.paper.memoirSubtitle', { count: members.length }) : undefined}
                onBack={() => go({ page: 'home' })}
            />
            <div className="flex min-h-0 flex-1">
                <MemberPane
                    variant="rail"
                    className={cn(MEMBER_PANE_WIDTH, 'shrink-0 border-r border-subtle')}
                    items={items}
                    selectedKey={memberPath ?? null}
                    onSelect={pickMember}
                    // Without a routed person the pane's body already shows the list's error (and Retry).
                    status={memberPath ? memberPaneStatus(list) : list.status === 'loading' ? 'loading' : 'ready'}
                    onRetry={list.retry}
                />
                <div className="flex min-h-0 min-w-0 flex-1 flex-col">{pane}</div>
            </div>
        </PaperGround>
    );
};
