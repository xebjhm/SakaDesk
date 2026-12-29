import React, { useRef, useCallback, useMemo, useEffect, useState } from 'react';
import { GroupedVirtuoso, type GroupedVirtuosoHandle, type GroupedVirtuosoProps, type ListRange, type TopItemListProps } from 'react-virtuoso';
import type { Message } from '../../../types';
import { useChatScroll } from '../hooks/useChatScroll';
import { useChatMediaBox } from '../hooks/useChatMediaBox';
import { KeepListPainted } from './listSnapshot';
import { MessageBubble } from './MessageBubble';
import { notifyVisibleMessages } from '../hooks/useMessageVisibility';
import { cn } from '../../../utils/classnames';
import { useTranslation } from '../../../i18n';
import { useDevicePixelRatio } from '../../../hooks/useDevicePixelRatio';
import { chatPictureThumbWidth } from '../mediaUrl';
import { DatePill } from '../../../design/primitives';
import { fromLocalDateStr } from '../../../utils/dateFormatters';
import { rowKeyOf, type RowKey, type Timeline, type TimelineItem } from '../timeline/buildTimeline';
import { bottomVisibleRowIndex, rangeReachesPastView, topVisibleRowIndex } from '../timeline/landing';
import { KEEP_BEHIND_SCROLL } from '../timeline/voiceReach';
import { clientLog } from '../../../utils/clientLog';
import type { Letter } from '../letters';

/**
 * Avatar click handler for a message. Member 0 is the room itself (messages
 * the API returns without an author), which has no profile card to open.
 * The group endpoint serialises member_id as a string (from the folder name),
 * so both 0 and "0" are treated as the room.
 */
export const avatarClickFor = (msg: Message, onAvatarClick?: () => void) =>
    String(msg.member_id) === '0' ? undefined : onAvatarClick;

interface ChatListProps {
    /** Shown after the newest message (the milestone card, spec §9). */
    footer?: React.ReactNode;
    /** Unique identifier for the current room/member */
    memberId: string;
    /** The room's timeline (nickname already applied, letters merged): the only index source */
    timeline: Timeline;
    /** Function to get sender info for a message */
    getSenderInfo: (msg: Message) => { name: string; avatar?: string };
    /** Function to check if a message is unread */
    isUnread: (msgId: number) => boolean;
    /** Callback when a message is revealed */
    onReveal: (msgId: number) => void;
    /** Callback for long-press on unread message */
    onLongPress: () => void;
    /**
     * The rows the user sees (none hidden behind the sticky date header, none kept mounted outside
     * the view for a playing voice), one frame after each range change, and after a scroll that
     * changed them while such rows are mounted.
     */
    onRangeChanged?: (range: { startIndex: number; endIndex: number }) => void;
    /** Ref to expose the list handle for external scroll control */
    virtuosoRef?: React.RefObject<GroupedVirtuosoHandle>;
    /** Receives Virtuoso's scroll element (the timeline jump glides it) */
    scrollerRef?: (el: HTMLElement | Window | null) => void;
    /** User's nickname (for translations of %%% messages) */
    userNickname?: string;
    /** Callback to toggle favorite status of a message */
    onToggleFavorite?: (messageId: number, currentState: boolean) => void;
    /** ★ changes of the open room not yet in `timeline` (MessagesFeature's favoriteOverrides). */
    favoriteOverrides?: ReadonlyMap<number, boolean>;
    /** Callback when avatar is clicked (for member profile popup) */
    onAvatarClick?: () => void;
    /** Active service ID for media URL construction */
    service?: string;
    /** Target message ID to jump to (from search navigation) */
    targetMessageId?: number | null;
    /** Callback to clear targetMessageId after it's consumed */
    onTargetMessageConsumed?: () => void;
    /** Jump to a message through the shared timeline jump (same-room and fresh-mount targets) */
    onJumpToMessage?: (id: number) => void;
    /** Row to flash after a jump landed on it */
    highlightedRowKey?: RowKey | null;
    /** Callback when a media item is clicked (for media viewer modal) */
    onMediaClick?: (mediaUrl: string, type: string, timestamp?: string) => void;
    /** Function to resolve the member directory path for a message (for transcription) */
    getMemberPath?: (msg: Message) => string | undefined;
    /** Renders the content of a sent-letter row */
    renderLetter?: (letter: Letter) => React.ReactNode;
    /** Opens the date-search calendar (clicking a date pill) */
    onOpenCalendar?: () => void;
}

/** Sticky day header of the timeline: a DatePill that opens the calendar. */
const TimelineDateHeader: React.FC<{ date: string; onOpenCalendar?: () => void }> = ({ date, onOpenCalendar }) => {
    const { t } = useTranslation();
    const day = fromLocalDateStr(date);
    // A message without a valid timestamp lands in an undated group: keep a 1 px header.
    if (!day) return <div className="h-px" />;
    return <DatePill date={day} onClick={onOpenCalendar} actionLabel={t('messageList.openCalendar')} />;
};

/**
 * The sticky band GroupedVirtuoso keeps the current day's header in: full width over the rows,
 * transparent around the pill. Click-through, so rows behind it (media, the reveal shelter, the
 * favourite star) stay clickable; the pill sets pointer-events back to auto.
 * Rows are `isolate`d (renderItem), so a row's own z-index (the unread shelter) stays inside the row
 * and can never paint over this band.
 */
const StickyHeaderBand: React.FC<TopItemListProps> = ({ style, children }) => (
    <div style={style} className="pointer-events-none">{children}</div>
);

/** What the list shows after the newest message (a milestone card); read by Virtuoso's Footer slot. */
const TimelineFooterContext = React.createContext<React.ReactNode>(null);

const TimelineFooter: React.FC = () => {
    const node = React.useContext(TimelineFooterContext);
    return node ? <>{node}</> : null;
};

const LIST_COMPONENTS: GroupedVirtuosoProps<unknown, unknown>['components'] = { TopItemList: StickyHeaderBand, Footer: TimelineFooter };

const DEFAULT_ITEM_HEIGHT = 80;

/** Media events after which a voice no longer plays. */
const VOICE_STOP_EVENTS = ['pause', 'ended', 'emptied', 'error'] as const;

const MessageListComponent: React.FC<ChatListProps> = ({
    footer,
    memberId,
    timeline,
    getSenderInfo,
    isUnread,
    onReveal,
    onLongPress,
    onRangeChanged,
    virtuosoRef: externalRef,
    scrollerRef,
    userNickname,
    onToggleFavorite,
    favoriteOverrides,
    onAvatarClick,
    service,
    targetMessageId,
    onTargetMessageConsumed,
    onJumpToMessage,
    highlightedRowKey,
    onMediaClick,
    getMemberPath,
    renderLetter,
    onOpenCalendar,
}) => {
    const { t } = useTranslation();
    const virtuosoKey = `virtuoso-${memberId}`;
    const internalRef = useRef<GroupedVirtuosoHandle>(null);
    const virtuosoRef = externalRef || internalRef;
    const scrollerElRef = useRef<HTMLElement | null>(null);
    // The scroller as state too: the chat media box follows its width.
    const [scrollerEl, setScrollerEl] = useState<HTMLElement | null>(null);
    const setScroller = useCallback((el: HTMLElement | Window | null) => {
        scrollerElRef.current = el instanceof HTMLElement ? el : null;
        setScrollerEl(scrollerElRef.current);
        scrollerRef?.(el);
    }, [scrollerRef]);
    const mediaBox = useChatMediaBox(scrollerEl);

    // The first row the user can see; rows hidden behind a sticky date header, or kept mounted
    // above the view while a voice plays, do not count.
    const topVisibleIndex = useCallback((range: ListRange) =>
        topVisibleRowIndex(scrollerElRef.current, range, (i) => timeline.rowKeyAt(i)), [timeline]);

    const {
        initialTopMostItemIndex: savedScrollIndex,
        handleRangeChanged,
    } = useChatScroll(memberId, timeline, topVisibleIndex);

    // Search navigation: the target's index seeds initialTopMostItemIndex on a fresh mount.
    const targetIndex = useMemo(() => {
        if (targetMessageId == null) return undefined;
        const idx = timeline.indexOfMessage(targetMessageId);
        return idx !== -1 ? idx : undefined;
    }, [targetMessageId, timeline]);

    // Fresh mounts already start at the target (initialTopMostItemIndex) and same-room
    // targets arrive on a mounted list; both call onJumpToMessage, the shared jump that
    // scrolls, verifies the landing and highlights it.
    useEffect(() => {
        if (targetIndex == null || targetMessageId == null) return;
        onJumpToMessage?.(targetMessageId);
        onTargetMessageConsumed?.();
    }, [targetIndex, targetMessageId, onJumpToMessage, onTargetMessageConsumed]);

    const initialTopMostItemIndex = targetIndex ?? savedScrollIndex;

    // What the user sees: Virtuoso's range minus rows hidden behind the sticky date header and rows
    // kept mounted outside the view. Like the scroll save, it is resolved one frame after
    // rangeChanged (so the DOM matches the range), once per frame, and only for the room that
    // reported it.
    const latest = useRef({ memberId, timeline, onRangeChanged, topVisibleIndex });
    latest.current = { memberId, timeline, onRangeChanged, topVisibleIndex };
    const pendingRangeRef = useRef<{ range: ListRange; memberId: string } | null>(null);
    /** The last range the list reported: what a scroll is resolved against while it is followed. */
    const renderedRangeRef = useRef<{ range: ListRange; memberId: string } | null>(null);
    const lastVisibleRef = useRef<{ startIndex: number; endIndex: number } | null>(null);
    const frameRef = useRef<number | null>(null);
    useEffect(() => () => {
        if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
    }, []);

    /**
     * The room a voice plays in. Only that room's list keeps rows mounted behind the scroll
     * (KEEP_BEHIND_SCROLL says how far, and where it keeps none), so a voice can go on playing
     * after its row left the view.
     */
    const [voiceRoom, setVoiceRoom] = useState<string | null>(null);
    /** The voice playing in the list: its element, its row and its room. */
    const voiceRef = useRef<{ el: HTMLAudioElement; rowKey: RowKey | null; memberId: string } | null>(null);
    /**
     * True from the moment a voice plays until a frame finds no voice playing and no row mounted
     * wholly outside the view. Meanwhile the list's range holds rows the user cannot see, and a
     * scroll can change what is in view without a range change: the range's end is resolved from
     * the DOM like its start, every scroll is resolved too, and no mounted row is told to
     * collapse its panels (resolveVisibleRange).
     */
    const followScrollRef = useRef(false);
    // A room switch unmounts the old room's rows without any media event: forget its voice.
    useEffect(() => {
        voiceRef.current = null;
        followScrollRef.current = false;
        setVoiceRoom(null);
    }, [memberId]);

    /**
     * Unread navigation and the panel auto-collapse registry (message rows only; letters have no
     * panels), and the breadcrumb for a playing voice whose row the list unmounted.
     *
     * Unread navigation gets the rows in view. The registry gets every row of the list's range
     * while scrolls are followed (followScrollRef, as this frame leaves it): no mounted row is
     * told to collapse its panels, neither a row kept outside the scroller's box nor a row
     * hidden behind the sticky date header, so a panel ends with its row when the list unmounts
     * it. Otherwise (no voice has played in the room, or following has ended) the registry gets
     * the range from the first row in view on, and the panels of the rows before it are collapsed.
     */
    const resolveVisibleRange = useCallback(() => {
        frameRef.current = null;
        const pending = pendingRangeRef.current;
        pendingRangeRef.current = null;
        const { memberId: room, timeline: current, onRangeChanged: report, topVisibleIndex: topOf } = latest.current;
        // Without a range change, this frame was asked for by a followed scroll.
        const rendered = pending ?? (followScrollRef.current ? renderedRangeRef.current : null);
        if (!rendered || rendered.memberId !== room) return;
        const { range } = rendered;

        const voice = voiceRef.current;
        if (voice && (voice.memberId !== room || !voice.el.isConnected)) {
            // Its <audio> is out of the document: the row was unmounted, and no media event of a
            // removed row reaches the list.
            voiceRef.current = null;
            setVoiceRoom(null);
            const index = voice.memberId === room && voice.rowKey ? current.indexOfRowKey(voice.rowKey) : -1;
            if (index !== -1 && (index < range.startIndex || index > range.endIndex)) {
                clientLog('media_playback', { surface: 'voice', outcome: 'stopped', reason: 'scrolled_away' });
            }
        }

        const startIndex = topOf(range);
        let endIndex = range.endIndex;
        if (followScrollRef.current) {
            const scroller = scrollerElRef.current;
            const rowKeyAt = (i: number) => current.rowKeyAt(i);
            endIndex = Math.max(startIndex, bottomVisibleRowIndex(scroller, range, rowKeyAt));
            if (!voiceRef.current && !rangeReachesPastView(scroller, range, rowKeyAt)) followScrollRef.current = false;
        }
        const last = lastVisibleRef.current;
        const visible = { startIndex, endIndex };
        lastVisibleRef.current = visible;
        // A scroll that moved no row across an edge of the view has nothing new to report.
        if (!pending && last && last.startIndex === startIndex && last.endIndex === endIndex) return;
        report?.(visible);
        // While scrolls are followed every row of the range keeps its panels. Otherwise the rows
        // before the first one in view lose theirs: they are hidden behind the sticky date header.
        const firstKept = followScrollRef.current ? range.startIndex : startIndex;
        const keepPanelIds = new Set<number>();
        for (let i = firstKept; i <= range.endIndex && i < current.items.length; i++) {
            const item = current.items[i];
            if (item.kind === 'message') keepPanelIds.add(item.message.id);
        }
        notifyVisibleMessages(keepPanelIds);
    }, []);

    // Range change: restore position (resolved inside useChatScroll), then what the user sees.
    const onRangeChange = useCallback((range: ListRange) => {
        handleRangeChanged(range);
        const reported = { range, memberId: latest.current.memberId };
        pendingRangeRef.current = reported;
        renderedRangeRef.current = reported;
        if (frameRef.current === null) frameRef.current = requestAnimationFrame(resolveVisibleRange);
    }, [handleRangeChanged, resolveVisibleRange]);

    // The list's own media and scroll events. Media events do not bubble, so they are caught on
    // their way down to the <audio>; a <video> is left alone.
    useEffect(() => {
        if (!scrollerEl) return;
        const onPlay = (event: Event) => {
            const el = event.target;
            if (!(el instanceof HTMLAudioElement)) return;
            const room = latest.current.memberId;
            const row = el.closest<HTMLElement>('[id^="msg-"]');
            voiceRef.current = { el, rowKey: row ? (row.id as RowKey) : null, memberId: room };
            followScrollRef.current = true;
            setVoiceRoom(room);
        };
        const onStop = (event: Event) => {
            if (voiceRef.current?.el !== event.target) return;
            voiceRef.current = null;
            setVoiceRoom(null);
        };
        // The reading position (useChatScroll) and what the user sees, against the last reported range.
        const onScroll = () => {
            const rendered = renderedRangeRef.current;
            if (!followScrollRef.current || !rendered || rendered.memberId !== latest.current.memberId) return;
            handleRangeChanged(rendered.range);
            if (frameRef.current === null) frameRef.current = requestAnimationFrame(resolveVisibleRange);
        };
        scrollerEl.addEventListener('play', onPlay, true);
        for (const type of VOICE_STOP_EVENTS) scrollerEl.addEventListener(type, onStop, true);
        scrollerEl.addEventListener('scroll', onScroll, { passive: true });
        return () => {
            scrollerEl.removeEventListener('play', onPlay, true);
            for (const type of VOICE_STOP_EVENTS) scrollerEl.removeEventListener(type, onStop, true);
            scrollerEl.removeEventListener('scroll', onScroll);
        };
    }, [scrollerEl, handleRangeChanged, resolveVisibleRange]);

    // One stable reveal callback per message id, calling the latest `onReveal`: an inline
    // `() => onReveal(msg.id)` was a new prop on every render and re-rendered every bubble.
    const onRevealRef = useRef(onReveal);
    useEffect(() => { onRevealRef.current = onReveal; }, [onReveal]);
    const revealCallbacks = useRef(new Map<number, () => void>());
    // The list is not remounted on a room switch: drop the old room's callbacks (cleared during
    // render so the new room's bubbles get callbacks that stay in the map).
    const revealRoomRef = useRef(memberId);
    if (revealRoomRef.current !== memberId) {
        revealRoomRef.current = memberId;
        revealCallbacks.current.clear();
    }
    const revealFor = (id: number) => {
        let fn = revealCallbacks.current.get(id);
        if (!fn) {
            fn = () => onRevealRef.current(id);
            revealCallbacks.current.set(id, fn);
        }
        return fn;
    };

    const dpr = useDevicePixelRatio();

    const renderItem = (item: TimelineItem) => {
        const rowKey = rowKeyOf(item);
        const rowClass = cn('isolate rounded-card px-4 pb-1', highlightedRowKey === rowKey && 'animate-landing');
        if (item.kind === 'letter') {
            return <div className={rowClass} id={rowKey}>{renderLetter?.(item.letter)}</div>;
        }
        const msg = item.message;
        const senderInfo = getSenderInfo(msg);
        return (
            <div className={rowClass} id={rowKey}>
                <MessageBubble
                    message={msg}
                    member_name={senderInfo.name}
                    member_avatar={senderInfo.avatar}
                    isUnread={isUnread(msg.id)}
                    onReveal={revealFor(msg.id)}
                    onLongPress={onLongPress}
                    onToggleFavorite={onToggleFavorite}
                    isFavorite={favoriteOverrides?.get(msg.id) ?? msg.is_favorite}
                    onAvatarClick={avatarClickFor(msg, onAvatarClick)}
                    onMediaClick={onMediaClick}
                    mediaThumbWidth={msg.type === 'picture' ? chatPictureThumbWidth(msg.width, msg.height, msg.media_file, dpr, mediaBox) : undefined}
                    mediaBox={mediaBox}
                    service={service}
                    memberPath={getMemberPath?.(msg)}
                    userNickname={userNickname}
                    runStart={item.runStart}
                />
            </div>
        );
    };

    if (timeline.items.length === 0) {
        return (
            <div className="flex flex-1 items-center justify-center text-muted">
                <p>{t('messageList.noMessages')}</p>
            </div>
        );
    }

    // One group per local day; GroupedVirtuoso keeps the current day's header stuck on top and
    // lets the next one push it away. Indices passed around are item indices (probe fact 3).
    return (
        <TimelineFooterContext.Provider value={footer ?? null}>
            {/* A revisited room shows its last painted list while Virtuoso positions the new one. */}
            <KeepListPainted roomKey={virtuosoKey} restore={targetMessageId == null}>
            <GroupedVirtuoso
                key={virtuosoKey}
                ref={virtuosoRef}
                scrollerRef={setScroller}
                className="sd-sheet-scroll"
                style={{ height: '100%' }}
                groupCounts={timeline.groupCounts}
                components={LIST_COMPONENTS}
                groupContent={(groupIndex) => (
                    <TimelineDateHeader date={timeline.groupDates[groupIndex]} onOpenCalendar={onOpenCalendar} />
                )}
                initialTopMostItemIndex={initialTopMostItemIndex}
                defaultItemHeight={DEFAULT_ITEM_HEIGHT}
                overscan={voiceRoom === memberId ? KEEP_BEHIND_SCROLL : 0}
                followOutput={(isAtBottom: boolean) => isAtBottom ? 'smooth' : false}
                rangeChanged={onRangeChange}
                itemContent={(index) => renderItem(timeline.items[index])}
            />
            </KeepListPainted>
        </TimelineFooterContext.Provider>
    );
};

/** Memoised: MessagesFeature re-renders for state the list does not show (dialogs, the header). */
export const MessageList = React.memo(MessageListComponent);
