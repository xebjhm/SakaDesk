import { describe, it, expect } from 'vitest';
import { decideGate, type FirstStatusResponse, type FirstSyncStatus, type GateDecision } from './firstSyncGate';

function s(statuses: Record<string, FirstSyncStatus>, leftOut: Record<string, number> = {}): FirstStatusResponse {
    return {
        configured: true,
        folder_missing: Object.values(statuses).includes('folder_missing'),
        services: Object.fromEntries(Object.entries(statuses).map(
            ([id, status]) => [id, { status, left_out_rooms: leftOut[id] ?? 0 }],
        )),
    };
}

function decide(status: FirstStatusResponse | null, connectedServices: string[], previous?: GateDecision, failed = false) {
    return decideGate({ status, failed, connectedServices, isConfigured: true, previous });
}

describe('decideGate', () => {
    it('locks on a connected group that is pending', () => {
        expect(decide(s({ a: 'pending', b: 'complete' }), ['a', 'b']))
            .toMatchObject({ state: 'locked', services: ['a'] });
    });

    it('lists locked groups in connected order', () => {
        expect(decide(s({ a: 'pending', b: 'pending' }), ['b', 'a']).services).toEqual(['b', 'a']);
    });

    it('does not lock for a pending group that is not signed in', () => {
        expect(decide(s({ a: 'pending' }), [])).toMatchObject({ state: 'open', services: [] });
    });

    it('does not lock on unknown', () => {
        expect(decide(s({ a: 'unknown' }), ['a'])).toMatchObject({ state: 'open', services: [] });
    });

    it('is checking until the first answer and open when the request failed', () => {
        expect(decide(null, ['a']).state).toBe('checking');
        expect(decide(null, ['a'], undefined, true).state).toBe('open');
    });

    it('reports a missing folder before anything else', () => {
        expect(decide(s({ a: 'folder_missing', b: 'folder_missing' }), ['a', 'b']).state).toBe('folder_missing');
        expect(decide(s({ a: 'folder_missing' }), []).state).toBe('folder_missing');
    });

    it('is open while the app is not configured', () => {
        expect(decideGate({ status: s({ a: 'pending' }), failed: false, connectedServices: ['a'], isConfigured: false }))
            .toMatchObject({ state: 'open', services: [] });
        expect(decideGate({ status: null, failed: false, connectedServices: ['a'], isConfigured: false }).state)
            .toBe('open');
    });

    it('lists rooms still owed for groups that were let in', () => {
        const answer = s({ a: 'complete', b: 'complete', c: 'pending' }, { a: 2, c: 5 });
        expect(decide(answer, ['a', 'b', 'c']).leftOutRooms).toEqual({ a: 2 });
    });

    describe('after the gate has locked', () => {
        const locked = decide(s({ a: 'pending' }), ['a']);

        it('stays locked when the status turns unknown', () => {
            const next = decide(s({ a: 'unknown' }), ['a'], locked);
            expect(next).toMatchObject({ state: 'locked', services: ['a'] });
            expect(decide(s({ a: 'unknown' }), ['a'], next).state).toBe('locked');
        });

        it('stays locked when the request fails', () => {
            expect(decide(null, ['a'], locked, true)).toMatchObject({ state: 'locked', services: ['a'] });
        });

        it('opens on complete', () => {
            expect(decide(s({ a: 'complete' }), ['a'], locked)).toMatchObject({ state: 'open', services: [] });
        });

        it('opens when the group signs out', () => {
            expect(decide(s({ a: 'unknown' }), [], locked).state).toBe('open');
            expect(decide(null, [], locked, true).state).toBe('open');
        });

        it('shows a missing folder, and is still locked after it', () => {
            const missing = decide(s({ a: 'folder_missing' }), ['a'], locked);
            expect(missing.state).toBe('folder_missing');
            expect(decide(null, ['a'], missing, true).state).toBe('folder_missing');
            expect(decide(s({ a: 'unknown' }), ['a'], missing)).toMatchObject({ state: 'locked', services: ['a'] });
        });
    });
});
