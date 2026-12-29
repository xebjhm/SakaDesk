import type React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { msg } from '../../../__tests__/messageListHelpers';
import { KeepMounted } from '../../../core/layout/KeepMounted';
import { persisted } from '../../../core/persistence/persisted';
import { clientLog } from '../../../utils/clientLog';
import { buildTimeline } from '../timeline/buildTimeline';
import { MessageList } from './MessageList';

interface Rows { startIndex: number; endIndex: number }

interface StandInProps {
    groupCounts: number[];
    itemContent: (index: number, groupIndex: number) => React.ReactNode;
    scrollerRef?: (el: HTMLElement | null) => void;
    rangeChanged?: (range: Rows) => void;
    overscan?: unknown;
}

const list = vi.hoisted(() => ({
    /** The props MessageList gave the list on its last render. */
    props: null as StandInProps | null,
    /** Mount exactly these rows (every row until first called). */
    mount: (_rows: Rows): void => {},
    /** What `getState` answers: every header and row 200 px high. */
    ranges: [] as { startIndex: number; endIndex: number; size: number }[],
    /** The messages whose row was told to collapse its panels, in the order they were told. */
    collapsed: [] as number[],
}));

// A list with a scroller element, a sticky date header, sizes and a chosen set of mounted rows.
// The shared stand-in (__tests__/virtuosoMock) has none of them, and they are what this file is
// about. Like it, this one has no layout: positions are given per test (layOut, scrollTo).
vi.mock('react-virtuoso', async () => {
    const { forwardRef, useImperativeHandle, useState } = await import('react');
    const GroupedVirtuoso = forwardRef<unknown, StandInProps>((props, ref) => {
        const [mounted, setMounted] = useState<Rows | null>(null);
        list.props = props;
        list.mount = setMounted;
        useImperativeHandle(ref, () => ({
            getState: (callback: (state: unknown) => void) => callback({ ranges: list.ranges, scrollTop: 0 }),
        }));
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
// Every message is a voice in the real player, with an open panel: a row that subscribes to the
// collapse registry the way an open panel does.
vi.mock('./MessageBubble', async () => {
    const { useCallback } = await import('react');
    const { useCollapseOnOutOfView } = await import('../hooks/useMessageVisibility');
    const { VoicePlayer } = await import('../../../core/media/VoicePlayer');
    const MessageBubble = ({ message }: { message: { id: number } }) => {
        const collapse = useCallback(() => { list.collapsed.push(message.id); }, [message.id]);
        useCollapseOnOutOfView(message.id, true, collapse);
        const src = `/api/content/media/hinatazaka46/${message.id}.m4a`;
        return <VoicePlayer key={src} src={src} />;
    };
    return { MessageBubble };
});
vi.mock('../../../utils/clientLog', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../../utils/clientLog')>()),
    clientLog: vi.fn(),
}));

/** Five voices, each on a day of its own: in the list's sizes a header comes before each row. */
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
const holder = () => screen.getByTestId('voice-holder');
const frame = () => act(() => { vi.advanceTimersToNextFrame(); });

/** The voice of message `id` starts to play. jsdom plays nothing, so its state is modelled here. */
function play(id: number): HTMLAudioElement {
    const el = document.querySelector<HTMLAudioElement>(`#msg-${id} audio[src]`)!;
    const setPaused = (value: boolean) => Object.defineProperty(el, 'paused', { configurable: true, value });
    setPaused(false);
    el.pause = vi.fn(() => setPaused(true));
    act(() => { el.dispatchEvent(new Event('play')); });
    return el;
}

/** The list scrolls to `scrollTop` (a view of 600 px), then the frame in which that is looked at. */
function scrollTo(scrollTop: number) {
    Object.defineProperty(scroller(), 'clientHeight', { configurable: true, value: 600 });
    scroller().scrollTop = scrollTop;
    fireEvent.scroll(scroller());
    frame();
}

/** Where the mounted rows are: the scroller spans 0..600, the sticky date header ends at `headerBottom`. */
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
    frame();
}

const mount = (startIndex: number, endIndex: number) => act(() => list.mount({ startIndex, endIndex }));
const ALL: Rows = { startIndex: 0, endIndex: 4 };
/** msg-3 and msg-4 in view, two rows above the view and one below it. */
const THREE_ON_TOP: Layout = { 1: [-500, -300], 2: [-300, 0], 3: [0, 300], 4: [300, 620], 5: [620, 800] };
const TWO_ON_TOP: Layout = { 1: [-200, 0], 2: [0, 300], 3: [300, 600], 4: [600, 920], 5: [920, 1100] };
/** The sticky date header of the panel tests; msg-2 is inside the scroller but hidden behind it. */
const HEADER = 40;
const AROUND: Layout = { 1: [-300, -100], 2: [-100, 30], 3: [30, 330], 4: [330, 640], 5: [640, 800] };

const voiceLines = () => vi.mocked(clientLog).mock.calls.filter(([event]) => event === 'media_playback').map(([, fields]) => fields);
const KEPT = { surface: 'voice', phase: 'row_left', outcome: 'kept' };
const stopped = (reason: string) => ({ surface: 'voice', outcome: 'stopped', reason });

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
    vi.spyOn(persisted, 'getConv').mockReturnValue({});
    vi.spyOn(persisted, 'setConv').mockImplementation(() => {});
    vi.spyOn(persisted, 'setConvBeacon').mockImplementation(() => {});
    vi.mocked(clientLog).mockClear();
    list.props = null;
    list.ranges = [{ startIndex: 0, endIndex: Infinity, size: 200 }];
    list.collapsed.length = 0;
});
afterEach(() => {
    // Unmount while the store is still stubbed: the scroll save writes on unmount.
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe('MessageList: a playing voice whose row the list unmounted', () => {
    // Row i is at 200 + 400 * i .. 400 + 400 * i: msg-1 at 200..400, msg-5 at 1800..2000.

    it('goes on up to 800 px above the view, across days, and stops beyond', () => {
        render(room('room'));
        const el = play(1);
        mount(3, 4);
        expect(holder().firstElementChild).toBe(el);
        scrollTo(1200);
        expect(holder().firstElementChild).toBe(el);
        expect(el.pause).not.toHaveBeenCalled();
        expect(voiceLines()).toEqual([KEPT]);

        scrollTo(1201);
        expect(holder()).toBeEmptyDOMElement();
        expect(el.pause).toHaveBeenCalled();
        expect(el.hasAttribute('src')).toBe(false);
        scrollTo(1500);
        expect(voiceLines()).toEqual([KEPT, stopped('scrolled_away')]);
    });

    it('goes on up to 800 px below the view, and stops beyond', () => {
        render(room('room'));
        scrollTo(1400);
        const el = play(5);
        mount(0, 1);
        scrollTo(400);
        expect(holder().firstElementChild).toBe(el);
        scrollTo(399);
        expect(holder()).toBeEmptyDOMElement();
        expect(voiceLines()).toEqual([KEPT, stopped('scrolled_away')]);
    });

    describe('when messages are inserted above it, some on days that have several', () => {
        /** Message `id` is number `id % 10` of day `id / 10`, like 43: the third of day 4. */
        const onDay = (id: number) => ({ ...msg(id), timestamp: `2026-01-0${Math.floor(id / 10)}T12:0${id % 10}:00Z` });
        const timelineOf = (ids: number[]) => buildTimeline(ids.map(onDay), []);
        // msg-43 is row 5 under the 3rd day header: 8 heights above it, at 1600..1800.
        const BEFORE = timelineOf([21, 31, 32, 41, 42, 43]);
        // With day 1 and a second message on day 2: row 7 under the 4th header, 11 heights, at 2200..2400.
        const AFTER = timelineOf([11, 21, 22, 31, 32, 41, 42, 43]);

        /** msg-43 is held with the list at `scrollTop`, then the messages come in: no scroll, no range change. */
        function insertAbove(scrollTop: number) {
            const { rerender } = render(room('room', { timeline: BEFORE }));
            const el = play(43);
            mount(0, 1);
            scrollTo(scrollTop);
            expect(holder().firstElementChild).toBe(el);
            rerender(room('room', { timeline: AFTER }));
            frame();
            return el;
        }

        it('goes on while its new place is within 800 px, and stops one pixel further', () => {
            const el = insertAbove(800);
            expect(holder().firstElementChild).toBe(el);
            expect(voiceLines()).toEqual([KEPT]);
            scrollTo(799);
            expect(holder()).toBeEmptyDOMElement();
            expect(voiceLines()).toEqual([KEPT, stopped('scrolled_away')]);
        });

        it('stops without a scroll when the insertion itself puts it out of reach', () => {
            const el = insertAbove(799);
            expect(holder()).toBeEmptyDOMElement();
            expect(el.hasAttribute('src')).toBe(false);
            expect(voiceLines()).toEqual([KEPT, stopped('scrolled_away')]);
        });
    });

    it('is looked at after a range change too, without a scroll event', () => {
        render(room('room'));
        play(1);
        mount(3, 4);
        Object.defineProperty(scroller(), 'clientHeight', { configurable: true, value: 600 });
        scroller().scrollTop = 1201;
        act(() => list.props!.rangeChanged!({ startIndex: 3, endIndex: 4 }));
        frame();
        expect(voiceLines()).toEqual([KEPT, stopped('scrolled_away')]);
    });

    it('is taken back by its row, still playing', () => {
        render(room('room'));
        const el = play(1);
        mount(3, 4);
        mount(0, 1);
        expect(document.querySelector('#msg-1 audio[src]')).toBe(el);
        expect(holder()).toBeEmptyDOMElement();
        scrollTo(0);
        expect(el.pause).not.toHaveBeenCalled();
        expect(voiceLines()).toEqual([KEPT, { surface: 'voice', phase: 'row_back', outcome: 'resumed' }]);
    });

    it('stops when the list has no sizes', () => {
        render(room('room'));
        play(1);
        list.ranges = [];
        mount(3, 4);
        scrollTo(500);
        expect(holder()).toBeEmptyDOMElement();
        expect(voiceLines()).toEqual([KEPT, stopped('place_unknown')]);
    });

    it('is not kept when it had stopped before its row left', () => {
        render(room('room'));
        const el = play(1);
        act(() => { el.pause(); el.dispatchEvent(new Event('pause')); });
        mount(3, 4);
        expect(holder()).toBeEmptyDOMElement();
        expect(voiceLines()).toEqual([]);
    });

    it.each([['held', true], ['in its row', false]])('stops on a room switch (%s)', (_where, away) => {
        const { rerender } = render(room('room'));
        const el = play(1);
        if (away) mount(3, 4);
        vi.mocked(clientLog).mockClear();
        rerender(room('other', { timeline: buildTimeline([msg(6)], []) }));
        expect(el.hasAttribute('src')).toBe(false);
        expect(holder()).toBeEmptyDOMElement();
        expect(voiceLines()).toEqual([stopped('room_changed')]);
    });

    it.each([['held', true], ['in its row', false]])('stops when the list closes (%s)', (_where, away) => {
        const { unmount } = render(room('room'));
        const el = play(1);
        if (away) mount(3, 4);
        vi.mocked(clientLog).mockClear();
        unmount();
        expect(el.hasAttribute('src')).toBe(false);
        expect(voiceLines()).toEqual([stopped('list_closed')]);
    });

    it.each([['some messages are left', five.slice(1)], ['none is left', []]])('stops when its message leaves the room (%s)', (_name, left) => {
        const { rerender } = render(room('room'));
        const el = play(1);
        mount(3, 4);
        vi.mocked(clientLog).mockClear();
        rerender(room('room', { timeline: buildTimeline(left, []) }));
        expect(el.hasAttribute('src')).toBe(false);
        expect(voiceLines()).toEqual([stopped('message_gone')]);
    });

    it('stops in view when a message inserted above rebuilds its row', () => {
        const { rerender } = render(room('room', { timeline: buildTimeline(five.slice(1), []) }));
        const el = play(3);
        rerender(room('room'));
        expect(document.querySelector('#msg-3 audio[src]')).not.toBe(el);
        expect(el.hasAttribute('src')).toBe(false);
        expect(holder()).toBeEmptyDOMElement();
        expect(voiceLines()).toEqual([KEPT, stopped('row_rebuilt')]);
    });

    it('stops when Messages is left for another feature', () => {
        const kept = (active: boolean) => <KeepMounted active={active}>{room('room')}</KeepMounted>;
        const { rerender } = render(kept(true));
        const el = play(1);
        mount(3, 4);
        rerender(kept(false));
        expect(el.pause).toHaveBeenCalledTimes(1);
        act(() => { el.dispatchEvent(new Event('pause')); });
        expect(holder()).toBeEmptyDOMElement();
        expect(voiceLines()).toEqual([KEPT, { outcome: 'paused', reason: 'feature_hidden', count: 1 }, stopped('paused')]);
    });
});

// What "in view" means does not depend on a voice: the list keeps no extra rows for it.
describe.each([['no voice plays', null], ['a voice plays in its row', ALL], ['a voice is held', { startIndex: 1, endIndex: 4 }]])('MessageList: what the user sees while %s', (_name, voice) => {
    /** Renders the room; `voice` says which rows are left once msg-1 plays (null: it does not). */
    function open(extra: Partial<React.ComponentProps<typeof MessageList>> = {}) {
        render(room('room', extra));
        if (!voice) return;
        play(1);
        act(() => list.mount(voice));
        expect(holder().childElementCount).toBe(voice === ALL ? 0 : 1);
    }
    const range = voice ?? ALL;
    /** `layout` without the rows that are not mounted. */
    const mounted = (layout: Layout): Layout => Object.fromEntries(Object.entries(layout).filter(([id]) => Number(id) > range.startIndex));

    it('asks the list for no extra rows', () => {
        open();
        expect(list.props).not.toHaveProperty('overscan');
    });

    it('leaves the range end and scrolls alone', () => {
        const onRangeChanged = vi.fn();
        open({ onRangeChanged });
        reportRange(range, mounted(THREE_ON_TOP));
        expect(onRangeChanged.mock.calls).toEqual([[{ startIndex: 2, endIndex: 4 }]]);
        act(() => { vi.advanceTimersByTime(500); });
        expect(persisted.setConv).toHaveBeenCalledTimes(1);

        layOut(mounted(TWO_ON_TOP));
        fireEvent.scroll(scroller());
        frame();
        act(() => { vi.advanceTimersByTime(500); });
        expect(onRangeChanged).toHaveBeenCalledTimes(1);
        expect(persisted.setConv).toHaveBeenCalledTimes(1);
    });

    it('collapses the panels of every mounted row before the first one in view', () => {
        open();
        reportRange(range, mounted(AROUND), HEADER);
        // A panel of an unmounted row (msg-1 while its voice is held) has ended with its row.
        expect(list.collapsed).toEqual(range === ALL ? [1, 2] : [2]);
    });
});
