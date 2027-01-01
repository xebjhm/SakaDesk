import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import type { GateDecision } from '../firstSyncGate';
import { useFirstSyncStart } from './useFirstSyncStart';

const locked = (...services: string[]): GateDecision => ({ state: 'locked', services, leftOutRooms: {} });
const OPEN: GateDecision = { state: 'open', services: [], leftOutRooms: {} };

describe('useFirstSyncStart', () => {
    const start = vi.fn(async (_services: string[]) => undefined);
    type Props = { gate: GateDecision; held?: boolean; followedSequence?: string[] | null };
    const mount = (initialProps: Props) => renderHook(
        ({ gate, held = false, followedSequence = null }: Props) => useFirstSyncStart({ gate, held, followedSequence, start }),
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

    it('starts a group that stayed locked again after a sign-in', () => {
        const { result, rerender } = mount({ gate: locked('a') });
        result.current.allowStart('a');
        rerender({ gate: locked('a') });
        expect(starts()).toEqual([['a'], ['a']]);
    });
});
