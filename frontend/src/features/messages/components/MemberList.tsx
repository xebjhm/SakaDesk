import React, { useEffect, useRef, useState } from 'react';
import { cn } from '../../../utils/classnames';
import { Users, CloudOff, LogIn, MessageCircle, RefreshCw } from 'lucide-react';
import type { MemberInfo } from '../../../types';
import { formatName, getShortName } from '../../../utils';
import { UI_CONSTANTS } from '../../../config/uiConstants';
import { Avatar, Badge, Button, EmptyState, IconButton, Spinner } from '../../../design/primitives';
import { useTranslation } from '../../../i18n';
import { useFeatureActive } from '../../../design/featureActive';
import { computeUnreadByPath } from '../utils/unreadCap';
import { memberListEmptyState } from '../utils/memberListEmptyState';
import { persisted } from '../../../core/persistence/persisted';
import { useVisiblePolling } from '../../../hooks/useVisiblePolling';
import { clientLog } from '../../../utils/clientLog';
import { shallowEqualRecord } from '../../../utils/shallowEqualRecord';
import { pollJson, pollLogKey, SIDEBAR_POLL_TIMEOUT_MS, useUnmountSignal } from '../../../utils/pollJson';
import { fetchProfileImages, memberImageUrl, PROFILE_IMAGE_KINDS, type ProfileImagesByKind } from '../profileImages';
import { resizedAvatarUrl } from '../mediaUrl';
import { useAvatarWidth } from '../hooks/useAvatarWidth';
import { logDialogLoad } from '../../../design/dialog/dialogLog';
import { Portal } from '../../../core/common/Portal';
import { InlineToast } from '../../../core/common/InlineToast';
import { useInlineToast } from '../../../core/common/useInlineToast';
import { MemberContextMenu } from './MemberContextMenu';
import { ProfileImageViewer } from './ProfileImageViewer';

interface GroupInfo {
    id: string;
    name: string;
    service?: string;
    dir_name: string;
    group_path: string;  // Full path to group directory
    member_count: number;
    is_group_chat: boolean;
    is_active?: boolean;
    is_graduated?: boolean;
    server_unread_count?: number | null; // Server's last-synced unread (phone -> Windows); null = unknown
    thumbnail?: string; // Group thumbnail
    thumbnail_local?: string | null; // Archived local copy of the group thumbnail, if any
    last_message_id?: number;
    total_messages?: number;
    members: MemberInfo[];
}

interface SidebarProps {
    onSelectGroup: (groupDir: string, isGroupChat: boolean, displayName: string) => void;
    selectedGroupDir?: string;
    activeService?: string; // Filter groups by service
    isSyncing?: boolean;
    readStateVersion?: number; // Increments when read state changes, triggers sidebar refresh
    onSyncNow?: () => void; // Manual sync trigger
    /** Kept mounted behind another feature: no polling and no sync-end load until shown again (it then loads at once). */
    paused?: boolean;
    /** The stored sign-in of `activeService` cannot be read just now: the sync pill says so. */
    signInUnreadable?: boolean;
    /** `activeService` has a sign-in that works; undefined: not known. An empty list then says what to do. */
    signedIn?: boolean;
    /** Opens the sign-in dialog of `activeService`. */
    onSignIn?: () => void;
    /** A sync of `activeService` runs or is queued (`isSyncing`: of whichever group's progress is on show). */
    groupSyncing?: boolean;
    /** Rooms the latest full sync of `activeService` could not save; the next one tries them again. */
    roomsOwed?: number;
}

function formatRelativeTime(isoTime: string, t: (key: string, opts?: Record<string, unknown>) => string): string {
    const diff = Date.now() - new Date(isoTime).getTime();
    const minutes = Math.floor(diff / 60000);
    if (minutes < 1) return t('time.justNow');
    if (minutes < 60) return t('time.minutesAgo', { count: minutes });
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return t('time.hoursAgo', { count: hours });
    const days = Math.floor(hours / 24);
    return t('time.daysAgo', { count: days });
}

/** The label is worded in whole minutes, so it needs a fresh reading once a minute. */
const LAST_SYNCED_TICK_MS = 60_000;

/**
 * "Last synced … ago"; `partial` when that sync left something for the next one. It re-renders itself every `LAST_SYNCED_TICK_MS` (the member list is memoised
 * and an unchanged server answer sets no state, so nothing else would advance it). It sits still
 * while its feature is hidden and reads afresh when shown again.
 */
const LastSyncedLabel: React.FC<{ isoTime: string; partial?: boolean }> = ({ isoTime, partial = false }) => {
    const { t } = useTranslation();
    const active = useFeatureActive();
    const [, setTick] = useState(0);
    useEffect(() => {
        if (!active) return undefined;
        setTick((n) => n + 1);
        const timer = setInterval(() => setTick((n) => n + 1), LAST_SYNCED_TICK_MS);
        return () => clearInterval(timer);
    }, [active]);
    return <>{t(partial ? 'sync.lastSyncedPartial' : 'sync.lastSynced', { time: formatRelativeTime(isoTime, t) })}</>;
};

/** Drawn size of a member tile avatar (h-16 w-16), in CSS px. */
const AVATAR_CSS_PX = 64;
/** Inactive (offline) members: softened, no contrast cut. Image only, never the ring. */
const INACTIVE_IMG = 'opacity-75 saturate-50';
/** Graduated members: light sepia. Image only, never the ring. */
const GRADUATED_IMG_STYLE: React.CSSProperties = { filter: 'sepia(0.3) saturate(0.6) contrast(0.9)' };

/** Sticky section heading (online / offline / graduated), styled as a small pill. */
const SectionHeading: React.FC<{ children: React.ReactNode }> = ({ children }) => (
    <div className="sticky top-0 z-20 flex justify-center py-2">
        <h2 className="rounded-pill bg-pill px-3 py-1 text-caption font-semibold text-secondary shadow-pill">{children}</h2>
    </div>
);

/**
 * `/api/content/groups`: legacy array, or object with groups + last_sync (the last sync that left
 * nothing out). `last_partial_sync` holds only the services whose latest sync left something out,
 * `given_up_files` only those with media files the service did not provide (how many).
 */
type GroupsResponse = GroupInfo[] | {
    groups: GroupInfo[]; last_sync?: Record<string, string>; last_partial_sync?: Record<string, string>;
    given_up_files?: Record<string, number>;
};

const MemberListComponent: React.FC<SidebarProps> = ({ onSelectGroup, selectedGroupDir, activeService, isSyncing, readStateVersion, onSyncNow, paused, signInUnreadable = false, signedIn, onSignIn, groupSyncing = false, roomsOwed = 0 }) => {
    const { t } = useTranslation();
    const [groups, setGroups] = useState<GroupInfo[]>([]);
    // Resized variant matched to the screen: 64 CSS px × device pixel ratio, rounded up to an allowed width.
    const avatarPx = useAvatarWidth(AVATAR_CSS_PX);
    const [unreadCounts, setUnreadCounts] = useState<Record<string, number>>({});
    const [lastSyncMap, setLastSyncMap] = useState<Record<string, string>>({});
    const [partialSyncMap, setPartialSyncMap] = useState<Record<string, string>>({});
    const [givenUpMap, setGivenUpMap] = useState<Record<string, number>>({});
    const [loading, setLoading] = useState(true);
    // The last groups load failed for real (rejected / failed) while no list was
    // shown: render the error state with Retry, not "No conversations".
    const [loadError, setLoadError] = useState(false);
    // A sync of this group ended and the list has not been read since: whether it brought rooms is
    // not known yet, so an empty list still says "syncing". Set during render, so no frame says more.
    const [listOutdated, setListOutdated] = useState(false);
    const [wasGroupSyncing, setWasGroupSyncing] = useState(groupSyncing);
    // MessagesFeature stays mounted across a group switch, so this component is
    // not remounted: on an activeService change drop the previous service's list
    // and badges during render (before anything paints) and show the spinner until
    // the new service's load answers. lastSyncMap, partialSyncMap and givenUpMap are
    // keyed by service and hold every service's value, so they stay.
    const [shownService, setShownService] = useState(activeService);
    if (shownService !== activeService) {
        setShownService(activeService);
        setListOutdated(false);
        setGroups([]);
        setUnreadCounts({});
        setLoading(true);
        setLoadError(false);
    }
    if (wasGroupSyncing !== groupSyncing) {
        setWasGroupSyncing(groupSyncing);
        setListOutdated(!groupSyncing && shownService === activeService);
    }
    const givenUpFiles = (activeService && givenUpMap[activeService]) || 0;
    // Lines the idle pill shows under "Last synced"; the list keeps room for them while syncing too.
    const pillExtraLines = (givenUpFiles > 0 ? 1 : 0) + (signInUnreadable ? 1 : 0);
    const [menu, setMenu] = useState<{ x: number; y: number; path: string } | null>(null);
    const [viewer, setViewer] = useState<ProfileImagesByKind | null>(null);

    const imagesToast = useInlineToast();
    // Only the latest "View images" request may open the viewer (or say that it failed or found none).
    const imagesRequestId = useRef(0);
    const openImages = (path: string) => {
        const requestId = ++imagesRequestId.current;
        imagesToast.hide();
        fetchProfileImages(path)
            .then(k => {
                // A newer "View images" request superseded this one.
                if (requestId !== imagesRequestId.current) { logDialogLoad('profile_images', 'cancelled'); return; }
                const count = PROFILE_IMAGE_KINDS.reduce((n, kind) => n + (k[kind]?.length ?? 0), 0);
                if (count === 0) {
                    logDialogLoad('profile_images', 'skipped', undefined, 'empty');
                    imagesToast.show(t('profileImages.none'));
                    return;
                }
                setViewer(k);
                logDialogLoad('profile_images', 'ok', count);
            })
            .catch(() => {
                if (requestId !== imagesRequestId.current) { logDialogLoad('profile_images', 'cancelled'); return; }
                logDialogLoad('profile_images', 'error');
                imagesToast.show(t('profileImages.viewFailed'));
            });
    };

    const unmountSignal = useUnmountSignal();

    // The service the list currently shows: a late response for another one is dropped.
    const activeServiceRef = useRef(activeService);
    activeServiceRef.current = activeService;
    // The list as last rendered, read after an await (the closure's `groups` is stale by then).
    const groupsRef = useRef(groups);
    // Last logged sidebar_load failure (service:status:outcome); cleared on success.
    const lastFailureLog = useRef<string | null>(null);
    groupsRef.current = groups;
    const listOutdatedRef = useRef(listOutdated);
    listOutdatedRef.current = listOutdated;
    // An unchanged answer is logged once per streak (sidebar_load outcome=unchanged), not every tick.
    const unchangedLogged = useRef(false);
    const serviceKey = (base: string, service: string | undefined) => `${base}_${service ?? 'all'}`;

    /**
     * `replace`: event-driven load (mount, service switch, post-sync refresh) that
     * supersedes a request still in flight; interval ticks skip while one is pending.
     */
    const loadGroups = async (replace = false) => {
        const service = activeService;
        // Only a request made after the sync ended tells what it brought.
        const afterSync = listOutdatedRef.current;
        const url = service
            ? `/api/content/groups?service=${encodeURIComponent(service)}`
            : '/api/content/groups';
        const result = await pollJson<GroupsResponse>(serviceKey('groups', service), url, {
            signal: unmountSignal(),
            timeoutMs: SIDEBAR_POLL_TIMEOUT_MS,
            replace,
        });
        // Skipped: a request is already in flight and will update the state.
        // Aborted: unmounted or superseded; the newer request sets the state.
        if (result.status === 'skipped' || result.status === 'aborted') return;
        if (service !== activeServiceRef.current) { // switched service meanwhile
            clientLog('poll_skipped', { key: pollLogKey(serviceKey('groups', service)), reason: 'stale_service' });
            return;
        }
        if (result.status === 'ok') {
            const data = result.data;
            // Support both old format (array) and new format (object with groups + last_sync)
            const groupList = Array.isArray(data) ? data : data.groups;
            // An unchanged list sets no state: no re-sort and no re-render on each tick (UI health P-F1).
            if (JSON.stringify(groupList) !== JSON.stringify(groupsRef.current)) {
                setGroups(groupList);
                unchangedLogged.current = false;
            } else if (!unchangedLogged.current) {
                unchangedLogged.current = true;
                clientLog('sidebar_load', { ...(service ? { service } : {}), outcome: 'unchanged' });
            }
            setLoadError(false);
            lastFailureLog.current = null;
            if (!Array.isArray(data) && data.last_sync) {
                const lastSync = data.last_sync;
                setLastSyncMap(prev => (shallowEqualRecord(prev, lastSync) ? prev : lastSync));
            }
            if (!Array.isArray(data)) {
                const partialSync = data.last_partial_sync ?? {};
                setPartialSyncMap(prev => (shallowEqualRecord(prev, partialSync) ? prev : partialSync));
                const givenUp = data.given_up_files ?? {};
                setGivenUpMap(prev => (shallowEqualRecord(prev, givenUp) ? prev : givenUp));
            }
            checkUnread(groupList, replace);
        } else if (result.status === 'rejected' || result.status === 'failed') {
            // pollJson logged the failure itself; this records what the user sees.
            // With a list on screen keep it (the next tick retries); with none, an
            // empty "No conversations" would read as data loss, so show the error.
            const hasList = groupsRef.current.length > 0;
            const outcome = hasList ? 'kept_list' : 'error_state';
            // Once per failure streak and outcome, not on every poll tick.
            const logKey = `${service ?? 'all'}:${result.status}:${outcome}`;
            if (lastFailureLog.current !== logKey) {
                lastFailureLog.current = logKey;
                clientLog('sidebar_load', {
                    ...(service ? { service } : {}),
                    reason: result.status,
                    outcome,
                });
            }
            if (!hasList) setLoadError(true);
        }
        // A timeout is not an answer: keep the spinner (an empty list would read
        // as data loss) until a later tick succeeds or fails for real.
        if (result.status !== 'timeout') {
            setLoading(false);
            if (afterSync) setListOutdated(false);
        }
    };

    const retryLoad = () => {
        clientLog('sidebar_load', { ...(activeService ? { service: activeService } : {}), outcome: 'retry' });
        setLoadError(false);
        setLoading(true);
        void loadGroups(true);
    };

    const checkUnread = async (groupList: GroupInfo[], replace = false) => {
        const service = activeService;
        // Build a map of path -> full read state from localStorage
        // Read state includes both lastReadId AND revealedIds for accurate counting
        const readStates: Record<string, { lastReadId: number; revealedIds: number[] }> = {};

        groupList.forEach(g => {
            try {
                const info = getGroupDisplayInfo(g);
                const key = `read_state_${info.path}`;
                const saved = persisted.getConv<{ value?: string }>(key, {}).value ?? null;
                if (saved) {
                    const parsed = JSON.parse(saved);
                    readStates[info.path] = {
                        lastReadId: parsed.lastReadId || 0,
                        revealedIds: parsed.revealedIds || []
                    };
                } else {
                    readStates[info.path] = { lastReadId: 0, revealedIds: [] };
                }
            } catch { }
        });

        // Fetch accurate unread counts from backend (single source of truth)
        // Backend calculates: unread = messages where (id > lastReadId AND id NOT IN revealedIds)
        try {
            const url = activeService
                ? `/api/content/unread_counts?service=${encodeURIComponent(activeService)}`
                : '/api/content/unread_counts';
            const result = await pollJson<Record<string, number>>(serviceKey('unread_counts', service), url, {
                signal: unmountSignal(),
                timeoutMs: SIDEBAR_POLL_TIMEOUT_MS,
                replace,
                init: {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(readStates),
                },
            });
            // Skipped / aborted / failed: keep the last known counts (the failure
            // breadcrumb is logged by pollJson); the next poll tick retries.
            if (result.status !== 'ok') return;
            if (service !== activeServiceRef.current) { // switched service meanwhile
                clientLog('poll_skipped', { key: pollLogKey(serviceKey('unread_counts', service)), reason: 'stale_service' });
                return;
            }
            const backendCounts = result.data;

            // Key unread by unique conversation PATH, not by group id: talk-room
            // ids are only unique within a service, so a shared id (e.g. 79 in two
            // services) would collide and bleed one conversation's badge onto the
            // other. capUnreadToServer inside the helper still clears reads done on
            // the official mobile app (phone -> Windows).
            const counts = computeUnreadByPath(
                groupList.map(g => ({
                    path: getGroupDisplayInfo(g).path,
                    serverUnread: g.server_unread_count,
                })),
                backendCounts,
            );

            setUnreadCounts(prev => (shallowEqualRecord(prev, counts) ? prev : counts));
        } catch (err) {
            console.error('Failed to fetch unread counts:', err);
            // Keep the last known counts: they were correct one poll ago, while
            // clearing them made every badge flicker off on a single hiccup.
        }
    };

    useVisiblePolling(
        trigger => { void loadGroups(trigger === 'immediate'); },
        UI_CONSTANTS.polling.sidebarMs,
        [activeService],
        { enabled: !paused },
    );

    // Refresh when a sync ends: the one on show, or this group's own (they can differ, and a group
    // switch is no end of a sync). Only a true -> false transition counts: mount is
    // already covered by the polling hook's immediate load, and a second request
    // would start a concurrent cold scan on the backend. Paused, the load waits:
    // resuming the poll loads at once.
    const wasSyncing = useRef({ isSyncing, groupSyncing, activeService });
    useEffect(() => {
        const was = wasSyncing.current;
        wasSyncing.current = { isSyncing, groupSyncing, activeService };
        const groupSyncEnded = was.groupSyncing && !groupSyncing && was.activeService === activeService;
        // The group's own end may come one render earlier: its request already tells what that sync brought.
        const shownSyncEnded = was.isSyncing === true && isSyncing === false && !listOutdatedRef.current;
        if (shownSyncEnded || groupSyncEnded) {
            if (paused) {
                clientLog('sidebar_load', { ...(activeService ? { service: activeService } : {}), outcome: 'deferred', reason: 'hidden' });
            } else {
                void loadGroups(true);
            }
        }
    }, [isSyncing, groupSyncing, activeService]);

    useEffect(() => {
        if (groups.length > 0) checkUnread(groups, true);
    }, [selectedGroupDir, readStateVersion]);

    // The backend is the single source of truth for group-vs-member
    // classification: `is_group_chat` already folds in the verified communal
    // channel list AND the member_count > 1 heuristic (see backend
    // content.py GROUP_CHAT_IDS). member_count > 1 is kept only as a defensive
    // fallback for older API responses that predate the is_group_chat field.
    const isGroupChatCheck = (group: GroupInfo) =>
        group.is_group_chat || group.member_count > 1;

    const getGroupDisplayInfo = (group: GroupInfo) => {
        const groupChat = isGroupChatCheck(group);

        if (groupChat) {
            return {
                displayName: formatName(group.name),
                shortName: getShortName(group.name),
                path: group.group_path,  // Use full group path from API
                isGroupChat: true,
                avatar: group.thumbnail_local || group.thumbnail || null, // Prefer archived copy, then group thumbnail from metadata
                isActive: group.is_active ?? true
            };
        } else {
            const member = group.members[0];
            return {
                displayName: formatName(member?.name || group.name),
                shortName: getShortName(member?.name || group.name),
                path: member?.path || group.group_path,  // Use member's full path from API
                isGroupChat: false,
                // Priority: Group Thumbnail (from messages.json member meta) > Thumbnail > Portrait > Phone;
                // each image prefers its archived local copy over the CDN URL
                avatar: memberImageUrl(member, 'group_thumbnail') || memberImageUrl(member, 'thumbnail') || member?.portrait || memberImageUrl(member, 'phone_image') || null,
                isActive: group.is_active ?? true
            };
        }
    };

    const sortGroups = (groups: GroupInfo[]) => {
        return [...groups].sort((a, b) => {
            const aIsGroupChat = isGroupChatCheck(a);
            const bIsGroupChat = isGroupChatCheck(b);
            if (aIsGroupChat !== bIsGroupChat) {
                return aIsGroupChat ? 1 : -1;
            }
            return parseInt(a.id) - parseInt(b.id);
        });
    };

    // Filter groups by activeService if provided
    const filteredGroups = activeService
        ? groups.filter(g => !g.service || g.service === activeService)
        : groups;

    const onlineGroups = sortGroups(filteredGroups.filter(g => g.is_active !== false && !g.is_graduated));
    const offlineGroups = sortGroups(filteredGroups.filter(g => g.is_active === false && !g.is_graduated));
    const graduatedGroups = sortGroups(filteredGroups.filter(g => g.is_graduated && !g.is_group_chat));

    const empty = memberListEmptyState({ loading, loadFailed: loadError, hasRooms: groups.length > 0, signedIn, syncing: groupSyncing || listOutdated, roomsOwed });

    const renderGroupGrid = (groupList: GroupInfo[], isGraduated = false) => (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(72px,1fr))] gap-x-2 gap-y-4">
            {groupList.map(group => {
                const info = getGroupDisplayInfo(group);
                const isSelected = selectedGroupDir === info.path;
                const unreadCount = unreadCounts[info.path] || 0;

                return (
                    <button
                        key={group.id}
                        type="button"
                        aria-current={isSelected ? 'true' : undefined}
                        onClick={() => onSelectGroup(info.path, info.isGroupChat, info.displayName)}
                        onContextMenu={info.isGroupChat ? undefined : (e) => {
                            e.preventDefault();
                            setMenu({ x: e.clientX, y: e.clientY, path: info.path });
                        }}
                        className="group relative flex flex-col items-center gap-1 rounded-card py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                        title={isGraduated ? t('memberList.graduatedTooltip') : undefined}
                    >
                        {/* Muted look (graduated / inactive) and the hover zoom sit on the image only,
                            so the selection ring and its white gap are never filtered or scaled.
                            The selected avatar does not zoom. */}
                        {info.isGroupChat && !info.avatar ? (
                            <span className={cn(
                                'flex h-16 w-16 items-center justify-center rounded-pill bg-sunken text-secondary',
                                'transition-shadow duration-fast ease-standard',
                                isSelected ? 'ring-2 ring-accent ring-offset-2 ring-offset-surface shadow-accent-halo' : 'group-hover:shadow-card',
                            )}>
                                <Users className={cn('h-6 w-6', !info.isActive && INACTIVE_IMG)} />
                            </span>
                        ) : (
                            <Avatar
                                src={resizedAvatarUrl(info.avatar, avatarPx)}
                                name={info.displayName}
                                decorative
                                size="lg"
                                selected={isSelected}
                                className={cn('h-16 w-16', !isSelected && 'group-hover:shadow-card')}
                                imgClassName={cn(
                                    !isGraduated && !info.isActive && INACTIVE_IMG,
                                    !isSelected && 'transition-transform duration-fast ease-standard group-hover:scale-105',
                                )}
                                imgStyle={isGraduated ? GRADUATED_IMG_STYLE : undefined}
                            />
                        )}

                        <Badge count={unreadCount} className="absolute right-1 top-0 z-10" />

                        <span lang="ja" className={cn(
                            'line-clamp-2 max-w-full text-center text-caption transition-colors duration-fast ease-standard',
                            isSelected ? 'font-semibold text-accent-strong' : 'text-secondary group-hover:text-primary',
                        )}>
                            {info.displayName}
                        </span>
                    </button>
                );
            })}
        </div>
    );

    return (
        <div className="relative flex h-full w-80 flex-col min-[1600px]:w-[376px] min-[1920px]:w-[432px]">
            {/* Title row */}
            <div className="relative flex items-center justify-center px-4 py-3">
                <h1 className="text-title font-semibold text-primary">{t('memberList.title')}</h1>
                <div className="absolute right-4 flex items-center gap-2">
                    {isSyncing && <Spinner size="sm" tone="accent" decorative />}
                </div>
            </div>

            {/* Group grid. pb-16 (64 px) = the floating sync pill (32 px: py-1 + the h-6 button) + its bottom-3 offset (12 px) + a 20 px gap; change them together. pb-20 / pb-24: the pill has one / two extra lines. */}
            <div className={`flex-1 overflow-y-auto px-2 ${pillExtraLines === 2 ? 'pb-24' : pillExtraLines === 1 ? 'pb-20' : 'pb-16'}`}>
                {roomsOwed > 0 && empty === null && (
                    <p data-testid="rooms-owed" className="px-4 py-1 text-center text-caption text-secondary">{t('memberList.roomsOwed', { count: roomsOwed })}</p>
                )}
                {empty === 'loading' ? (
                    <div className="flex flex-col items-center gap-2 p-6 text-center text-small text-secondary">
                        <Spinner size="md" tone="accent" decorative />
                        <span>{t('memberList.loadingConversations')}</span>
                    </div>
                ) : empty === 'load_failed' ? (
                    <EmptyState
                        icon={<CloudOff />}
                        title={t('memberList.loadFailedTitle')}
                        description={t('memberList.loadFailedBody')}
                        action={<Button variant="secondary" size="sm" onClick={retryLoad}>{t('common.retry')}</Button>}
                    />
                ) : empty === 'signed_out' ? (
                    <EmptyState
                        icon={<LogIn />}
                        title={t('memberList.emptySignedOutTitle')}
                        description={t('memberList.emptySignedOutBody')}
                        action={onSignIn && <Button variant="secondary" size="sm" onClick={onSignIn}>{t('login.connectAccount')}</Button>}
                    />
                ) : empty === 'syncing' ? (
                    <EmptyState icon={<RefreshCw />} title={t('memberList.emptySyncingTitle')} description={t('memberList.emptySyncingBody')} />
                ) : empty === 'rooms_owed' || empty === 'no_subscription' ? (
                    <EmptyState
                        icon={<MessageCircle />}
                        title={t(empty === 'rooms_owed' ? 'memberList.emptyRoomsOwedTitle' : 'memberList.emptyNoSubscriptionTitle')}
                        description={empty === 'rooms_owed' ? t('memberList.roomsOwed', { count: roomsOwed }) : t('memberList.emptyNoSubscriptionBody')}
                        action={onSyncNow && <Button variant="secondary" size="sm" onClick={onSyncNow}>{t('sync.syncNow')}</Button>}
                    />
                ) : empty === 'unknown' ? (
                    <div className="p-6 text-center text-small text-secondary">
                        {t('memberList.noConversations')}
                    </div>
                ) : null}

                {onlineGroups.length > 0 && (
                    <>
                        <SectionHeading>{t('memberList.online')}</SectionHeading>
                        {renderGroupGrid(onlineGroups)}
                    </>
                )}

                {offlineGroups.length > 0 && (
                    <div className="mt-4">
                        <SectionHeading>{t('memberList.offline')}</SectionHeading>
                        {renderGroupGrid(offlineGroups)}
                    </div>
                )}

                {/* Graduated Section - only shown when members have local backup */}
                {graduatedGroups.length > 0 && (
                    <div className="mt-4">
                        <SectionHeading>{t('memberList.graduated')}</SectionHeading>
                        {renderGroupGrid(graduatedGroups, true)}
                    </div>
                )}
            </div>

            {/* Floating sync pill */}
            <div data-testid="sync-pill" className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center">
                <div data-tour="sync" className="pointer-events-auto inline-flex items-center gap-1 rounded-pill bg-pill py-1 pl-3 pr-1 text-caption text-secondary shadow-pill">
                    {isSyncing ? (
                        <span className="flex items-center gap-1 py-1 pr-2 font-semibold text-accent">
                            <Spinner size="sm" tone="current" decorative />
                            {t('sync.syncing')}
                        </span>
                    ) : (
                        <>
                            <span className={onSyncNow ? undefined : 'pr-2'}>
                                {activeService && partialSyncMap[activeService]
                                    ? <LastSyncedLabel isoTime={partialSyncMap[activeService]} partial />
                                    : activeService && lastSyncMap[activeService]
                                    ? <LastSyncedLabel isoTime={lastSyncMap[activeService]} />
                                    : t('sync.notSynced')}
                                {givenUpFiles > 0 && (
                                    <span data-testid="sync-given-up" className="block">
                                        {t('sync.givenUpFiles', { count: givenUpFiles })}
                                    </span>
                                )}
                                {signInUnreadable && (
                                    <span data-testid="sync-sign-in-unreadable" className="block">
                                        {t('sync.signInUnreadable')}
                                    </span>
                                )}
                            </span>
                            {onSyncNow && (
                                <IconButton
                                    size="sm"
                                    shape="circle"
                                    className="h-6 w-6"
                                    aria-label={t('sync.syncNow')}
                                    title={t('sync.syncNow')}
                                    icon={<RefreshCw className="h-3 w-3" />}
                                    onClick={onSyncNow}
                                />
                            )}
                        </>
                    )}
                </div>
            </div>

            <InlineToast message={imagesToast.message} className="absolute inset-x-4 top-14 z-20 mx-auto text-center" />
            {menu && (
                <MemberContextMenu x={menu.x} y={menu.y} onViewImages={() => openImages(menu.path)} onClose={() => setMenu(null)} />
            )}
            {viewer && (
                // Portaled: the sidebar's transformed ancestor would otherwise trap the fixed viewer.
                <Portal>
                    <ProfileImageViewer images={viewer} initialKind="thumbnail" onClose={() => setViewer(null)} />
                </Portal>
            )}
        </div>
    );
};

/** Memoised: its parent re-renders for chat state the sidebar does not show. */
export const MemberList = React.memo(MemberListComponent);
