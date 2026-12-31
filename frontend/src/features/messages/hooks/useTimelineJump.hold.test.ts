import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import type { VirtuosoHandle } from 'react-virtuoso';
import type { Message } from '../../../types';
import { buildTimeline } from '../timeline/buildTimeline';
import { useTimelineJump, HOLD_FRAMES, MAX_HOLD_CORRECTIONS } from './useTimelineJump';

vi.mock('../../../utils/clientLog', () => ({ clientLog: vi.fn() }));
import { clientLog } from '../../../utils/clientLog';

const msg = (id: number, ts: string): Message =>
    ({ id, timestamp: ts, type: 'text', is_favorite: false, content: `m${id}` });
const messages = [msg(1, '2022-01-15T01:00:00Z'), msg(2, '2024-03-15T01:00:00Z'), msg(3, '2026-11-03T01:00:00Z')];

/**
 * A list whose target row measures `errors[n]` on the n-th measure (the last value repeats).
 * The hold starts when `startHold()` is called, and `settled` resolves when it has ended.
 */
function setup(errors: Array<number | null>, scroller: HTMLElement | null = null) {
    const scrollToIndex = vi.fn();
    const ref = { current: { scrollToIndex } as unknown as VirtuosoHandle };
    const queue = [...errors];
    const measure = vi.fn((): number | null => (queue.length > 1 ? queue.shift()! : queue[0]));
    const holds: Array<() => void> = [];
    const holdDelay = () => new Promise<void>((resolve) => { holds.push(resolve); });
    let frames = 0;
    const nextFrame = () => { frames += 1; return Promise.resolve(); };
    const hook = renderHook(({ resetKey }: { resetKey: string }) => useTimelineJump({
        virtuosoRef: ref,
        timeline: buildTimeline(messages, []),
        isUnread: () => false,
        resetKey,
        getScroller: () => scroller,
        deps: { nextFrame, measure, now: () => 0, reducedMotion: () => true, holdDelay },
    }), { initialProps: { resetKey: 'a' } });
    /** Lets the hold run to its end (every frame resolves in a microtask). */
    const settled = async () => { for (let i = 0; i < (HOLD_FRAMES + 20) * 4; i++) await Promise.resolve(); };
    return { jumpTo: hook.result.current, scrollToIndex, measure, holds, startHold: () => holds[holds.length - 1](), settled, frames: () => frames, ...hook };
}

const heldLogs = () => vi.mocked(clientLog).mock.calls.filter(([, f]) => (f as { outcome?: string }).outcome === 'held');

beforeEach(() => vi.mocked(clientLog).mockClear());

describe('a landed jump holds its row', () => {
    it('does nothing more when the row stays in place', async () => {
        const s = setup([0]);
        await expect(s.jumpTo({ kind: 'message', id: 2 })).resolves.toBe('landed');
        s.startHold();
        await s.settled();
        expect(s.scrollToIndex).toHaveBeenCalledTimes(1);
        expect(heldLogs()).toEqual([]);
    });

    it('scrolls back when late layout pushes the row away, and logs it once', async () => {
        // Landing measures 0 twice; during the hold the row has moved 400 px, then is back.
        const s = setup([0, 0, 400, 0]);
        await expect(s.jumpTo({ kind: 'message', id: 2 })).resolves.toBe('landed');
        expect(s.scrollToIndex).toHaveBeenCalledTimes(1);
        s.startHold();
        await s.settled();
        expect(s.scrollToIndex).toHaveBeenCalledTimes(2);
        expect(heldLogs()).toEqual([['timeline_jump', { target: 'message', corrections: 1, outcome: 'held', path: 'instant' }]]);
    });

    it('scrolls back when the row is no longer rendered', async () => {
        const s = setup([0, 0, null, 0]);
        await s.jumpTo({ kind: 'message', id: 2 });
        s.startHold();
        await s.settled();
        expect(s.scrollToIndex).toHaveBeenCalledTimes(2);
    });

    it('stops after a bounded number of corrections', async () => {
        const s = setup([0, 0, 400]);
        await s.jumpTo({ kind: 'message', id: 2 });
        s.startHold();
        await s.settled();
        expect(s.scrollToIndex).toHaveBeenCalledTimes(1 + MAX_HOLD_CORRECTIONS);
        expect(heldLogs()).toHaveLength(1);
    });

    it('lets go as soon as the user scrolls', async () => {
        const scroller = document.createElement('div');
        const s = setup([0, 0, 400], scroller);
        await s.jumpTo({ kind: 'message', id: 2 });
        scroller.dispatchEvent(new Event('wheel'));
        s.startHold();
        await s.settled();
        expect(s.scrollToIndex).toHaveBeenCalledTimes(1);
        expect(heldLogs()).toEqual([]);
    });

    it('lets go when the room changes', async () => {
        const s = setup([0, 0, 400]);
        await s.jumpTo({ kind: 'message', id: 2 });
        s.rerender({ resetKey: 'b' });
        s.startHold();
        await s.settled();
        expect(s.scrollToIndex).toHaveBeenCalledTimes(1);
    });

    it('lets go when a newer jump starts', async () => {
        const s = setup([0, 0, 0, 0, 400]);
        await s.jumpTo({ kind: 'message', id: 2 });
        await s.jumpTo({ kind: 'message', id: 3 });
        s.holds[0]();
        await s.settled();
        // One scroll per jump; the first jump's hold never corrects.
        expect(s.scrollToIndex).toHaveBeenCalledTimes(2);
    });
});
