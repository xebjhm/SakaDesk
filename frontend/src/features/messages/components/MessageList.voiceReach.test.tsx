import type React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { msg } from '../../../__tests__/messageListHelpers';
import { persisted } from '../../../core/persistence/persisted';
import { clientLog } from '../../../utils/clientLog';
import { notifyVisibleMessages } from '../hooks/useMessageVisibility';
import { buildTimeline } from '../timeline/buildTimeline';
import { PLAYING_VOICE_REACH_PX } from '../timeline/voiceReach';
import { MessageList } from './MessageList';

interface Rows { startIndex: number; endIndex: number }

interface StandInProps {
    groupCounts: number[];
    itemContent: (index: number, groupIndex: number) => React.ReactNode;
    scrollerRef?: (el: HTMLElement | null) => void;
    rangeChanged?: (range: Rows) => void;
    overscan?: number | { main: number; reverse: number };
}

const list = vi.hoisted(() => ({
    /** The props MessageList gave the list on its last render. */
    props: null as StandInProps | null,
    /** Mount exactly these rows (every row until first called). */
    mount: (_rows: Rows): void => {},
    /** The messages whose row was told to collapse its panels, in the order they were told. */
    collapsed: [] as number[],
}));

// A list with a scroller element, a sticky date header and a chosen set of mounted rows. The
// shared stand-in (__tests__/virtuosoMock) has none of them, and they are what this file is
// about. Like it, this one has no layout: positions are given per test (layOut).
vi.mock('react-virtuoso', async () => {
    const { forwardRef, useState } = await import('react');
    const GroupedVirtuoso = forwardRef<unknown, StandInProps>((props, _ref) => {
        const [mounted, setMounted] = useState<Rows | null>(null);
        list.props = props;
        list.mount = setMounted;
        const total = props.groupCounts.reduce((sum, count) => sum + count, 0);
        const rows: React.ReactNode[] = [];
        for (let i = 0; i < total; i += 1) {
            if (!mounted || (i >= mounted.startIndex && i <= mounted.endIndex)) rows.push(<div key={i}>{props.itemContent(i, 0)}</div>);
        }
        return (
            <div data-testid="scroller" ref={props.scrollerRef}>
                <div data-testid="virtuoso-top-item-list" />
                {rows}
            </div>
        );
    });
    GroupedVirtuoso.displayName = 'GroupedVirtuosoStandIn';
    return { GroupedVirtuoso };
});
// Every message is a voice with an open panel: one <audio> per row (a new element for a new
// message), and a row that subscribes to the collapse registry the way an open panel does.
vi.mock('./MessageBubble', async () => {
    const { useCallback } = await import('react');
    const { useCollapseOnOutOfView } = await import('../hooks/useMessageVisibility');
    const MessageBubble = ({ message }: { message: { id: number } }) => {
        const collapse = useCallback(() => { list.collapsed.push(message.id); }, [message.id]);
        useCollapseOnOutOfView(message.id, true, collapse);
        return <audio key={message.id} data-testid={`voice-${message.id}`} />;
    };
    return { MessageBubble };
});
vi.mock('../../../utils/clientLog', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../../utils/clientLog')>()),
    clientLog: vi.fn(),
}));

const five = [1, 2, 3, 4, 5].map(msg);

function room(memberId: string, extra: Partial<React.ComponentProps<typeof MessageList>> = {}) {
    return (
        <MessageList
            memberId={memberId}
            timeline={buildTimeline(five, [])}
            getSenderInfo={() => ({ name: 'n' })}
            isUnread={() => false}
            onReveal={vi.fn()}
            onLongPress={vi.fn()}
            {...extra}
        />
    );
}

const scroller = () => screen.getByTestId('scroller');
const voice = (id: number) => screen.getByTestId(`voice-${id}`);
const play = (id: number) => act(() => { voice(id).dispatchEvent(new Event('play')); });
const stop = (id: number, type = 'pause') => act(() => { voice(id).dispatchEvent(new Event(type)); });
const overscan = () => list.props?.overscan;

/**
 * Where the mounted rows are: the scroller spans 0..600, each given message row [top, bottom], and
 * the sticky date header ends at `headerBottom` (0: it hides nothing).
 */
type Layout = Record<number, [number, number]>;
function layOut(rows: Layout, headerBottom = 0) {
    scroller().getBoundingClientRect = () => ({ top: 0, bottom: 600 } as DOMRect);
    screen.getByTestId('virtuoso-top-item-list').getBoundingClientRect = () => ({ top: 0, bottom: headerBottom } as DOMRect);
    for (const [id, [top, bottom]] of Object.entries(rows)) {
        document.getElementById(`msg-${id}`)!.getBoundingClientRect = () => ({ top, bottom } as DOMRect);
    }
}

/** The list mounts exactly `range`, laid out as `rows`, and reports it; then the frame that resolves it. */
function reportRange(range: Rows, rows: Layout, headerBottom = 0) {
    act(() => list.mount(range));
    layOut(rows, headerBottom);
    act(() => list.props!.rangeChanged!(range));
    act(() => { vi.advanceTimersToNextFrame(); });
}

/** The mounted rows move to `rows` (no range change), with the scroll event and its frame. */
function scrollTo(rows: Layout, headerBottom = 0) {
    layOut(rows, headerBottom);
    fireEvent.scroll(scroller());
    act(() => { vi.advanceTimersToNextFrame(); });
}

const ALL: Rows = { startIndex: 0, endIndex: 4 };
/** All five rows: msg-3 and msg-4 in view, two rows above the view and one below it. */
const THREE_ON_TOP: Layout = { 1: [-500, -300], 2: [-300, 0], 3: [0, 300], 4: [300, 620], 5: [620, 800] };
/** The same rows 300 px further down: msg-2 and msg-3 in view, one row above the view and two below it. */
const TWO_ON_TOP: Layout = { 1: [-200, 0], 2: [0, 300], 3: [300, 600], 4: [600, 920], 5: [920, 1100] };

/** The sticky date header of the panel tests ends 40 px into the scroller. */
const HEADER = 40;
/**
 * All five rows under that header: msg-1 wholly above the scroller, msg-2 inside it but hidden
 * behind the header, msg-3 and msg-4 in view, msg-5 wholly below the scroller.
 */
const AROUND: Layout = { 1: [-300, -100], 2: [-100, 30], 3: [30, 330], 4: [330, 640], 5: [640, 800] };

const scrolledAway = () => vi.mocked(clientLog).mock.calls.filter(([, fields]) => fields?.reason === 'scrolled_away');

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
    vi.spyOn(persisted, 'getConv').mockReturnValue({});
    vi.spyOn(persisted, 'setConv').mockImplementation(() => {});
    vi.spyOn(persisted, 'setConvBeacon').mockImplementation(() => {});
    vi.mocked(clientLog).mockClear();
    list.props = null;
    list.collapsed.length = 0;
});
afterEach(() => {
    // Unmount while the store is still stubbed: the scroll save writes on unmount.
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe('MessageList keeps rows behind the scroll while a voice plays', () => {
    it('asks the list for 800 px behind the scroll once a voice plays, and for nothing extra before', () => {
        const { rerender } = render(room('room'));
        expect(overscan()).toBe(0);
        play(2);
        expect(PLAYING_VOICE_REACH_PX).toBe(800);
        expect(overscan()).toEqual({ main: 0, reverse: 800 });
        const kept = overscan();
        rerender(room('room', { highlightedRowKey: 'msg-1' }));
        expect(overscan()).toBe(kept);
    });

    it.each(['pause', 'ended', 'emptied', 'error'])('stops asking when the voice sends %s', (type) => {
        render(room('room'));
        play(2);
        stop(2, type);
        expect(overscan()).toBe(0);
    });

    it('ignores a video that plays, and the stop of a voice that is not the playing one', () => {
        render(room('room'));
        const video = document.createElement('video');
        document.getElementById('msg-2')!.appendChild(video);
        act(() => { video.dispatchEvent(new Event('play')); });
        expect(overscan()).toBe(0);

        play(3);
        stop(2);
        expect(overscan()).toEqual({ main: 0, reverse: 800 });
    });

    it('does not carry over to another room, nor back', () => {
        const { rerender } = render(room('room'));
        play(2);
        rerender(room('other'));
        expect(overscan()).toBe(0);
        rerender(room('room'));
        expect(overscan()).toBe(0);
    });
});

describe('MessageList: rows kept outside the view are not seen', () => {
    it('reports only the rows in view to the unread navigation', () => {
        const onRangeChanged = vi.fn();
        render(room('room', { onRangeChanged }));
        play(1);
        reportRange(ALL, THREE_ON_TOP);
        expect(onRangeChanged).toHaveBeenLastCalledWith({ startIndex: 2, endIndex: 3 });
    });

    it('saves the first row in view as the reading position, and follows a scroll that changes no range', () => {
        render(room('room'));
        play(1);
        reportRange(ALL, THREE_ON_TOP);
        act(() => { vi.advanceTimersByTime(500); });
        expect(persisted.setConv).toHaveBeenLastCalledWith('sakadesk_scroll_room', { value: '3' });

        scrollTo(TWO_ON_TOP);
        act(() => { vi.advanceTimersByTime(500); });
        expect(persisted.setConv).toHaveBeenLastCalledWith('sakadesk_scroll_room', { value: '2' });
    });

    it('reports a scroll that moved a row across an edge of the view, once', () => {
        const onRangeChanged = vi.fn();
        render(room('room', { onRangeChanged }));
        play(1);
        reportRange(ALL, THREE_ON_TOP);
        onRangeChanged.mockClear();

        scrollTo(TWO_ON_TOP);
        expect(onRangeChanged.mock.calls).toEqual([[{ startIndex: 1, endIndex: 2 }]]);

        scrollTo(TWO_ON_TOP);
        expect(onRangeChanged).toHaveBeenCalledTimes(1);
    });

    it('keeps following scrolls after the voice stopped, until no row is mounted outside the view', () => {
        const onRangeChanged = vi.fn();
        render(room('room', { onRangeChanged }));
        play(1);
        reportRange(ALL, THREE_ON_TOP);
        stop(1);
        onRangeChanged.mockClear();

        scrollTo(TWO_ON_TOP);
        expect(onRangeChanged.mock.calls).toEqual([[{ startIndex: 1, endIndex: 2 }]]);

        // The list picks its rows again, now without the extra ones.
        reportRange({ startIndex: 1, endIndex: 2 }, { 2: [0, 300], 3: [300, 600] });
        onRangeChanged.mockClear();
        scrollTo({ 2: [-400, -100], 3: [-100, 200] });
        expect(onRangeChanged).not.toHaveBeenCalled();
    });

    it('leaves the range end and scrolls alone when no voice has played', () => {
        const onRangeChanged = vi.fn();
        render(room('room', { onRangeChanged }));
        reportRange(ALL, THREE_ON_TOP);
        expect(onRangeChanged.mock.calls).toEqual([[{ startIndex: 2, endIndex: 4 }]]);
        act(() => { vi.advanceTimersByTime(500); });
        expect(persisted.setConv).toHaveBeenCalledTimes(1);

        scrollTo(TWO_ON_TOP);
        act(() => { vi.advanceTimersByTime(500); });
        expect(onRangeChanged).toHaveBeenCalledTimes(1);
        expect(persisted.setConv).toHaveBeenCalledTimes(1);
    });
});

describe('MessageList: panels while rows are kept for a voice', () => {
    it('collapses no panel of a mounted row: not above or below the scroller, not behind the date header', () => {
        const onRangeChanged = vi.fn();
        render(room('room', { onRangeChanged }));
        play(3);
        reportRange(ALL, AROUND, HEADER);
        expect(onRangeChanged).toHaveBeenLastCalledWith({ startIndex: 2, endIndex: 3 });
        expect(list.collapsed).toEqual([]);
    });

    it('goes on like that through scrolls and after the voice stopped while a row is kept outside, and a panel ends with its row', () => {
        render(room('room'));
        play(3);
        reportRange(ALL, AROUND, HEADER);
        stop(3);

        // 310 px on: the voice's own row, msg-3, goes behind the header, msg-2 above the scroller.
        scrollTo({ 1: [-610, -410], 2: [-410, -280], 3: [-280, 20], 4: [20, 330], 5: [330, 490] }, HEADER);
        expect(list.collapsed).toEqual([]);

        // The list unmounts msg-1; msg-2 is still kept above the scroller.
        reportRange({ startIndex: 1, endIndex: 4 }, { 2: [-410, -280], 3: [-280, 20], 4: [20, 330], 5: [330, 490] }, HEADER);
        expect(list.collapsed).toEqual([]);
        // Nothing collapsed the panels of msg-1, and the registry no longer knows it, as a call
        // that keeps no panel at all shows.
        notifyVisibleMessages(new Set());
        expect(list.collapsed).toEqual([2, 3, 4, 5]);
    });

    it('collapses the panels of a row behind the date header again once following has ended', () => {
        render(room('room'));
        play(3);
        reportRange(ALL, AROUND, HEADER);
        stop(3);
        expect(list.collapsed).toEqual([]);

        // The list drops the rows it kept outside the scroller. No voice plays and no row is
        // kept, so following ends: msg-2, behind the header, is treated as in any other room.
        reportRange({ startIndex: 1, endIndex: 3 }, { 2: [-100, 30], 3: [30, 330], 4: [330, 640] }, HEADER);
        expect(list.collapsed).toEqual([2]);
    });

    it('collapses the panels of every row before the first one in view when no voice has played', () => {
        render(room('room'));
        reportRange(ALL, AROUND, HEADER);
        expect(list.collapsed).toEqual([1, 2]);
    });
});

describe('MessageList breadcrumb for a playing voice whose row was unmounted', () => {
    const WITHOUT_FIRST_TWO: Layout = { 3: [0, 300], 4: [300, 620], 5: [620, 800] };

    it('logs scrolled_away once, and stops asking for extra rows', () => {
        render(room('room'));
        play(1);
        reportRange(ALL, THREE_ON_TOP);
        expect(scrolledAway()).toEqual([]);

        reportRange({ startIndex: 2, endIndex: 4 }, WITHOUT_FIRST_TWO);
        expect(scrolledAway()).toEqual([['media_playback', { surface: 'voice', outcome: 'stopped', reason: 'scrolled_away' }]]);
        expect(overscan()).toBe(0);

        reportRange({ startIndex: 3, endIndex: 4 }, { 4: [0, 320], 5: [320, 500] });
        expect(scrolledAway()).toHaveLength(1);
    });

    it('logs nothing when the voice had stopped before its row left', () => {
        render(room('room'));
        play(1);
        stop(1, 'ended');
        reportRange({ startIndex: 2, endIndex: 4 }, WITHOUT_FIRST_TWO);
        expect(scrolledAway()).toEqual([]);
    });

    it('logs nothing on a room switch', () => {
        const { rerender } = render(room('room'));
        play(1);
        rerender(room('other'));
        reportRange({ startIndex: 2, endIndex: 4 }, WITHOUT_FIRST_TWO);
        rerender(room('room'));
        reportRange({ startIndex: 2, endIndex: 4 }, WITHOUT_FIRST_TWO);
        expect(scrolledAway()).toEqual([]);
    });

    it('logs nothing when the message left the room, or its <audio> was replaced in a mounted row', () => {
        const { rerender } = render(room('room'));
        play(1);
        rerender(room('room', { timeline: buildTimeline(five.slice(1), []) }));
        reportRange({ startIndex: 0, endIndex: 3 }, { 2: [0, 300], 3: [300, 600] });
        expect(scrolledAway()).toEqual([]);
        expect(overscan()).toBe(0);

        play(3);
        voice(3).remove();
        reportRange({ startIndex: 0, endIndex: 3 }, { 2: [0, 300], 3: [300, 600] });
        expect(scrolledAway()).toEqual([]);
        expect(overscan()).toBe(0);
    });
});
