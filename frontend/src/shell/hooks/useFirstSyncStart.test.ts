import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import type { GateDecision } from '../firstSyncGate';
import { useFirstSyncStart } from './useFirstSyncStart';

const locked = (...services: string[]): GateDecision => ({ state: 'locked', services, leftOutRooms: {} });
const OPEN: GateDecision = { state: 'open', services: [], leftOutRooms: {} };

describe('useFirstSyncStart', () => {
    const start = vi.fn(async (_services: string[]) => undefined);
    type Props = { gate: GateDecision; connected?: string[]; held?: boolean; followedSequence?: string[] | null };
    const mount = (initialProps: Props) => renderHook(
        ({ gate, connected = ['a', 'b'], held = false, followedSequence = null }: Props) => useFirstSyncStart({ gate, connectedServices: connected, held, followedSequence, start }),
        { initialProps },
    );
    const starts = () => start.mock.calls.map(([services]) => services);
    beforeEach(() => { start.mockClear(); });

    it('starts the locked groups once, and not again when the run ends with them still locked', () => {
        const { rerender } = mount({ gate: locked('a', 'b') });
        expect(starts()).toEqual([['a', 'b']]);
        rerender({ gate: locked('a', 'b'), followedSequence: ['a', 'b'] });
        rerender({ gate: locked('b'), followedSequence: ['a', 'b'] });
        rerender({ gate: locked('b') });
        rerender({ gate: locked('b') });
        expect(starts()).toEqual([['a', 'b']]);
    });

    it('waits while held', () => {
        const { rerender } = mount({ gate: locked('a'), held: true });
        expect(starts()).toEqual([]);
        rerender({ gate: locked('a') });
        expect(starts()).toEqual([['a']]);
    });

    it('takes a sequence found before the gate locked for the start of its groups', () => {
        const sequence = ['a'];
        const { rerender } = mount({ gate: OPEN, followedSequence: sequence });
        rerender({ gate: locked('a'), followedSequence: sequence });
        rerender({ gate: locked('a') });
        expect(starts()).toEqual([]);
    });

    it('starts a group locked during another sequence once that one has ended', () => {
        const sequence = ['a'];
        const { rerender } = mount({ gate: locked('a'), followedSequence: sequence });
        rerender({ gate: locked('a', 'b'), followedSequence: sequence });
        expect(starts()).toEqual([]);
        rerender({ gate: locked('a', 'b') });
        expect(starts()).toEqual([['b']]);
    });

    it('starts a group again after it left the gate and came back, also when its sequence still runs', () => {
        const sequence = ['a', 'b'];
        const { rerender } = mount({ gate: locked('a', 'b'), followedSequence: sequence });
        // Group a loses its session while b syncs, then signs in again.
        rerender({ gate: locked('b'), followedSequence: sequence });
        rerender({ gate: locked('a', 'b'), followedSequence: sequence });
        expect(starts()).toEqual([]);
        rerender({ gate: locked('a', 'b') });
        expect(starts()).toEqual([['a']]);
    });

    it('a group whose token is renewed for a moment during its sequence is not started again when that ends', () => {
        const sequence = ['a'];
        const { rerender } = mount({ gate: locked('a') });
        rerender({ gate: locked('a'), followedSequence: sequence });
        rerender({ gate: locked('a'), connected: [], followedSequence: sequence });
        rerender({ gate: locked('a'), followedSequence: sequence });
        rerender({ gate: locked('a') });
        expect(starts()).toEqual([['a']]);
    });

    it('a group still not connected when its sequence ends starts once it is', () => {
        const sequence = ['a'];
        const { rerender } = mount({ gate: locked('a') });
        rerender({ gate: locked('a'), followedSequence: sequence });
        rerender({ gate: locked('a'), connected: [], followedSequence: sequence });
        rerender({ gate: locked('a'), connected: [] });
        expect(starts()).toEqual([['a']]);
        rerender({ gate: locked('a') });
        expect(starts()).toEqual([['a'], ['a']]);
    });

    it('a locked group that is not connected starts once it is', () => {
        const { rerender } = mount({ gate: locked('a', 'b'), connected: ['a'] });
        expect(starts()).toEqual([['a']]);
        rerender({ gate: locked('a', 'b'), connected: ['a', 'b'] });
        expect(starts()).toEqual([['a'], ['b']]);
    });

    it('says which groups were started in this lock, also after the connection is lost', () => {
        const { result, rerender } = mount({ gate: locked('a'), connected: [] });
        expect(result.current.ran).toEqual([]);
        rerender({ gate: locked('a') });
        expect(result.current.ran).toEqual(['a']);
        rerender({ gate: locked('a'), connected: [] });
        expect(result.current.ran).toEqual(['a']);
        rerender({ gate: OPEN });
        rerender({ gate: locked('a'), connected: [] });
        expect(result.current.ran).toEqual([]);
    });

    it('a group that ran counts no longer once it left, also while another one stays locked', () => {
        const sequence = ['a'];
        const { result, rerender } = mount({ gate: locked('a', 'b'), connected: ['a'] });
        rerender({ gate: locked('a', 'b'), connected: ['a'], followedSequence: sequence });
        expect(result.current.ran).toEqual(['a']);
        rerender({ gate: locked('a', 'b'), connected: ['a'] });
        rerender({ gate: locked('b'), connected: ['a'] });
        expect(result.current.ran).toEqual([]);
        // b connects and runs itself.
        rerender({ gate: locked('b') });
        expect(starts()).toEqual([['a'], ['b']]);
        expect(result.current.ran).toEqual(['b']);
    });

    it('"try again" starts the locked groups that can sync, and says when there is none', () => {
        const { result, rerender } = mount({ gate: locked('a', 'b'), connected: ['a'] });
        expect(starts()).toEqual([['a']]);
        rerender({ gate: locked('a', 'b'), connected: ['a'], followedSequence: ['a'] });
        rerender({ gate: locked('a', 'b'), connected: ['a'] });
        expect(result.current.retry()).toBe(true);
        expect(starts()).toEqual([['a'], ['a']]);
        // It counts as the start of the group: the end of that run starts nothing by itself.
        rerender({ gate: locked('a', 'b'), connected: ['a'], followedSequence: ['a'] });
        rerender({ gate: locked('a', 'b'), connected: ['a'] });
        expect(starts()).toHaveLength(2);

        rerender({ gate: locked('a', 'b'), connected: [] });
        expect(result.current.retry()).toBe(false);
        expect(starts()).toHaveLength(2);
    });

    it('a start that only joined another sequence is made up for once that one has ended', () => {
        const { rerender } = mount({ gate: locked('b') });
        expect(starts()).toEqual([['b']]);
        rerender({ gate: locked('b'), followedSequence: ['a'] });
        expect(starts()).toEqual([['b']]);
        rerender({ gate: locked('b') });
        expect(starts()).toEqual([['b'], ['b']]);
    });

    it('starts a group that stayed locked again after a sign-in', () => {
        const { result, rerender } = mount({ gate: locked('a') });
        result.current.allowStart('a');
        rerender({ gate: locked('a') });
        expect(starts()).toEqual([['a'], ['a']]);
    });
});
