import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { clientLog } from '../../utils/clientLog';
import type { VolumeGraph } from './useAmplifiedVolume';
import { createVoiceKeeper, type VoiceKeeperHost } from './voiceKeeper';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));

const SRC = '/api/content/media/hinatazaka46/声.m4a';
const OTHER_SRC = '/api/content/media/hinatazaka46/声2.m4a';

/** The list as the keeper sees it. */
const list = { room: 'room', rows: ['msg-1', 'msg-2'], mounted: [] as string[], distance: 0 as number | null, hasHolder: true };
let holder: HTMLElement;
let host: VoiceKeeperHost;

const set = (el: HTMLMediaElement, props: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(props)) Object.defineProperty(el, key, { configurable: true, writable: true, value });
};

/** A row with a playing voice. As in a browser, `pause()` ends `paused === false`; its event is sent by the test. */
function playingRow(rowKey = 'msg-1', src = SRC) {
    const row = document.createElement('div');
    row.id = rowKey;
    const el = document.createElement('audio');
    el.setAttribute('src', src);
    set(el, { paused: false, ended: false, currentTime: 12, playbackRate: 1.5, pause: vi.fn(() => set(el, { paused: true })), load: vi.fn() });
    row.appendChild(el);
    document.body.appendChild(row);
    return { row, el };
}
/** The row's own, silent <audio> after the list mounted the row again. */
function ownAudio(rowKey = 'msg-1') {
    const row = document.createElement('div');
    row.id = rowKey;
    const own = document.createElement('audio');
    row.appendChild(own);
    document.body.appendChild(row);
    return own;
}
function graph(): VolumeGraph {
    return { context: new AudioContext(), gain: null, source: null, levels: { volume: 0.8, isMuted: false, mutedVolume: null, savedVolume: 0.8 } };
}
/** An open keeper that holds the voice of msg-1. */
function holding() {
    const keeper = createVoiceKeeper(host);
    keeper.open('room');
    const { row, el } = playingRow();
    const g = graph();
    expect(keeper.offer(el, () => g)).toBe(true);
    row.remove();
    vi.mocked(clientLog).mockClear();
    return { keeper, el, g };
}
const lines = () => vi.mocked(clientLog).mock.calls.map(([event, fields]) => { expect(event).toBe('media_playback'); return fields; });

/** Stopped for good: released, its context closed, out of the document, and one line. */
function expectStopped({ keeper, el, g }: ReturnType<typeof holding>, line: Record<string, unknown>) {
    expect(keeper.holds()).toBe(false);
    expect(el.pause).toHaveBeenCalled();
    expect(el.hasAttribute('src')).toBe(false);
    expect(el.load).toHaveBeenCalledTimes(1);
    expect(el.isConnected).toBe(false);
    expect(g.context!.close).toHaveBeenCalledTimes(1);
    expect(lines()).toEqual([{ surface: 'voice', ...line }]);
    // Nothing more comes from it.
    for (const type of ['pause', 'ended', 'error', 'timeupdate']) el.dispatchEvent(new Event(type));
    keeper.check();
    expect(lines()).toHaveLength(1);
}

beforeEach(() => {
    vi.mocked(clientLog).mockClear();
    Object.assign(list, { room: 'room', rows: ['msg-1', 'msg-2'], mounted: [], distance: 0, hasHolder: true });
    holder = document.createElement('div');
    document.body.appendChild(holder);
    host = {
        holder: () => (list.hasHolder ? holder : null),
        shownRoom: () => list.room,
        hasRow: (key) => list.rows.includes(key),
        isRowMounted: (key) => list.mounted.includes(key),
        distance: () => list.distance,
        reachPx: 800,
    };
});
afterEach(() => { document.body.innerHTML = ''; });

describe('offer', () => {
    it('moves a playing voice into the holder and leaves it playing', () => {
        const keeper = createVoiceKeeper(host);
        keeper.open('room');
        const { el } = playingRow();
        expect(keeper.offer(el, graph)).toBe(true);
        expect(el.parentElement).toBe(holder);
        expect(el.pause).not.toHaveBeenCalled();
        expect(el.getAttribute('src')).toBe(SRC);
        expect(keeper.holds()).toBe(true);
        expect(lines()).toEqual([{ surface: 'voice', phase: 'row_left', outcome: 'kept' }]);
    });

    it.each([['paused', { paused: true }], ['ended', { ended: true }], ['failed', { error: { code: 2 } }]])('leaves a voice that is %s to its player, without a line', (_name, props) => {
        const keeper = createVoiceKeeper(host);
        keeper.open('room');
        const { row, el } = playingRow();
        set(el, props);
        const detach = vi.fn(graph);
        expect(keeper.offer(el, detach)).toBe(false);
        expect(detach).not.toHaveBeenCalled();
        expect(el.parentElement).toBe(row);
        expect(clientLog).not.toHaveBeenCalled();
    });

    it.each([
        ['room_changed', () => { list.room = 'other'; }],
        ['message_gone', () => { list.rows = ['msg-2']; }],
        ['list_closed', () => { list.hasHolder = false; }],
    ])('refuses with %s', (reason, change) => {
        const keeper = createVoiceKeeper(host);
        keeper.open('room');
        const { row, el } = playingRow();
        change();
        const detach = vi.fn(graph);
        expect(keeper.offer(el, detach)).toBe(false);
        expect(detach).not.toHaveBeenCalled();
        expect(el.parentElement).toBe(row);
        expect(lines()).toEqual([{ surface: 'voice', outcome: 'stopped', reason }]);
    });

    it('refuses before the list is open and after it was closed', () => {
        const keeper = createVoiceKeeper(host);
        expect(keeper.offer(playingRow().el, graph)).toBe(false);
        keeper.open('room');
        keeper.close();
        expect(keeper.offer(playingRow().el, graph)).toBe(false);
        expect(lines()).toEqual(Array(2).fill({ surface: 'voice', outcome: 'stopped', reason: 'list_closed' }));
    });

    it('holds one voice at a time', () => {
        const first = holding();
        const { el } = playingRow('msg-2', OTHER_SRC);
        expect(first.keeper.offer(el, graph)).toBe(true);
        expect(first.el.isConnected).toBe(false);
        expect(first.g.context!.close).toHaveBeenCalledTimes(1);
        expect([...holder.children]).toEqual([el]);
    });
});

describe('what stops a held voice', () => {
    it('its row further than the reach outside the view, and not before', () => {
        const held = holding();
        list.distance = 800;
        held.keeper.check();
        expect(held.keeper.holds()).toBe(true);
        list.distance = 801;
        held.keeper.check();
        expectStopped(held, { outcome: 'stopped', reason: 'scrolled_away' });
    });

    it('looks on the voice\'s own timeupdate too', () => {
        const held = holding();
        list.distance = 2000;
        held.el.dispatchEvent(new Event('timeupdate'));
        expectStopped(held, { outcome: 'stopped', reason: 'scrolled_away' });
    });

    it('a place the list cannot tell', () => {
        const held = holding();
        list.distance = null;
        held.keeper.check();
        expectStopped(held, { outcome: 'stopped', reason: 'place_unknown' });
    });

    it('its message leaving the room', () => {
        const held = holding();
        held.keeper.checkMessage();
        expect(held.keeper.holds()).toBe(true);
        list.rows = ['msg-2'];
        held.keeper.checkMessage();
        expectStopped(held, { outcome: 'stopped', reason: 'message_gone' });
    });

    it('its row mounted without a player that took it', () => {
        const held = holding();
        list.mounted = ['msg-1'];
        held.keeper.check();
        expectStopped(held, { outcome: 'stopped', reason: 'row_without_player' });
    });

    it('a room switch', () => {
        const held = holding();
        list.room = 'other';
        held.keeper.close();
        expectStopped(held, { outcome: 'stopped', reason: 'room_changed' });
    });

    it('the list closing', () => {
        const held = holding();
        held.keeper.close();
        expectStopped(held, { outcome: 'stopped', reason: 'list_closed' });
    });

    it('a pause by something else', () => {
        const held = holding();
        held.el.pause();
        held.el.dispatchEvent(new Event('pause'));
        expectStopped(held, { outcome: 'stopped', reason: 'paused' });
    });

    it('a media error, with its code', () => {
        const held = holding();
        set(held.el, { error: { code: 2 } });
        held.el.dispatchEvent(new Event('error'));
        expectStopped(held, { outcome: 'stopped', reason: 'error', error_code: 2 });
    });

    it('its end, which sends `pause` first', () => {
        const held = holding();
        set(held.el, { ended: true, paused: true });
        held.el.dispatchEvent(new Event('pause'));
        expectStopped(held, { outcome: 'ended' });
    });
});

describe('peek and take', () => {
    it('shows and gives back the voice that plays the source', () => {
        const { keeper, el, g } = holding();
        expect(keeper.peek(OTHER_SRC)).toBeNull();
        expect(keeper.peek(SRC)).toEqual({ currentTime: 12, playbackRate: 1.5, levels: g.levels });
        const own = ownAudio();
        expect(keeper.take(own, SRC, true)).toEqual({ el, graph: g });
        expect(own.nextElementSibling).toBe(el);
        expect(el.pause).not.toHaveBeenCalled();
        expect(g.context!.close).not.toHaveBeenCalled();
        expect(keeper.holds()).toBe(false);
        expect(lines()).toEqual([{ surface: 'voice', phase: 'row_back', outcome: 'resumed' }]);
        // It is the row's again: the keeper no longer listens to it.
        list.distance = 5000;
        for (const type of ['timeupdate', 'pause']) el.dispatchEvent(new Event(type));
        expect(lines()).toHaveLength(1);
        expect(el.isConnected).toBe(true);
    });

    it('leaves the voice alone for another row', () => {
        const { keeper } = holding();
        expect(keeper.take(ownAudio('msg-2'), OTHER_SRC, false)).toBeNull();
        expect(keeper.holds()).toBe(true);
        expect(clientLog).not.toHaveBeenCalled();
    });

    it('stops a voice handed over after the new player rendered (row_rebuilt)', () => {
        const held = holding();
        expect(held.keeper.take(ownAudio(), SRC, false)).toBeNull();
        expectStopped(held, { outcome: 'stopped', reason: 'row_rebuilt' });
    });

    it('stops the voice when its own row comes with another source', () => {
        const held = holding();
        expect(held.keeper.take(ownAudio(), OTHER_SRC, false)).toBeNull();
        expectStopped(held, { outcome: 'stopped', reason: 'row_without_player' });
    });

    it.each([['paused', { paused: true }, { outcome: 'stopped', reason: 'paused' }], ['ended', { paused: true, ended: true }, { outcome: 'ended' }]])('does not give back a voice that has just %s, before its event', (_name, props, line) => {
        const held = holding();
        set(held.el, props);
        expect(held.keeper.peek(SRC)).toBeNull();
        expect(held.keeper.take(ownAudio(), SRC, false)).toBeNull();
        expectStopped(held, line);
    });
});
