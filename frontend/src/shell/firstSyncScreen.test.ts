import { describe, it, expect } from 'vitest';
import { firstSyncRunOf, firstSyncScreen, type FirstSyncScreen, type LockedGroup } from './firstSyncScreen';

const A = { service: 'a', connection: 'connected', ran: true, run: 'failed' } as const;
const B = { ...A, service: 'b' } as const;
const show = (groups: LockedGroup[], over: Partial<Parameters<typeof firstSyncScreen>[0]> = {}) =>
    firstSyncScreen({ groups, followed: null, activeService: 'a', checked: true, ...over });

describe('firstSyncScreen: one group', () => {
    it.each<[string, Partial<LockedGroup>, FirstSyncScreen['state']]>([
        ['about to start', { ran: false, run: 'none' }, 'waiting'],
        ['not started, with the end of an earlier run', { ran: false, run: 'complete' }, 'waiting'],
        ['not started, with the failure of an earlier run', { ran: false, run: 'session' }, 'waiting'],
        ['syncing in the background', { ran: false, run: 'running' }, 'running'],
        ['failed', {}, 'failed'],
        ['started, and nothing known about it any more', { run: 'none' }, 'failed'],
        ['ended without an error', { run: 'complete' }, 'ended'],
        ['ended for its login', { run: 'session' }, 'sign_in'],
        ['its token is being renewed', { connection: 'pending', ran: false, run: 'none' }, 'waiting'],
        ['failed, and now its token is being renewed', { connection: 'pending' }, 'waiting'],
        ['ended, and now its token is being renewed', { connection: 'pending', run: 'complete' }, 'waiting'],
        ['needs a login, never started', { connection: 'lost', ran: false, run: 'none' }, 'sign_in'],
        ['failed, and now needs a login', { connection: 'lost' }, 'sign_in'],
    ])('%s', (_name, facts, state) => {
        expect(show([{ ...A, ...facts }])).toEqual({ service: 'a', state });
    });

    it('an ended run is checked before it is called ended; a failure shows at once', () => {
        expect(show([{ ...A, run: 'complete' }], { checked: false })?.state).toBe('checking');
        expect(show([A], { checked: false })?.state).toBe('failed');
    });

    it('nothing locked shows nothing', () => {
        expect(show([])).toBeNull();
        expect(show([], { followed: { current: 'a' } })).toBeNull();
    });
});

describe('firstSyncScreen: two groups', () => {
    it.each<[string, LockedGroup[], string, FirstSyncScreen]>([
        ['each failed in its way: the active one', [A, { ...B, connection: 'lost', run: 'session' }], 'a', { service: 'a', state: 'failed' }],
        ['the same, the other one active', [A, { ...B, connection: 'lost', run: 'session' }], 'b', { service: 'b', state: 'sign_in' }],
        ['neither is active: gate order', [A, B], 'c', { service: 'a', state: 'failed' }],
        ['one left whose login is needed', [{ ...B, connection: 'lost', run: 'session' }], 'a', { service: 'b', state: 'sign_in' }],
        ['one left that failed', [B], 'a', { service: 'b', state: 'failed' }],
        ['one syncs: that one', [A, { ...B, run: 'running' }], 'a', { service: 'b', state: 'running' }],
        ['one is about to start: that one', [{ ...A, connection: 'lost' }, { ...B, ran: false, run: 'none' }], 'a', { service: 'b', state: 'waiting' }],
        ['one waits for its token: the one the user can act on', [{ ...A, connection: 'pending' }, B], 'a', { service: 'b', state: 'failed' }],
        ['both wait for their token', [{ ...A, connection: 'pending' }, { ...B, connection: 'pending' }], 'b', { service: 'b', state: 'waiting' }],
    ])('%s', (_name, groups, activeService, expected) => {
        expect(show(groups, { activeService })).toEqual(expected);
    });

    it('a run that is being checked stays on show before another group has its turn', () => {
        expect(show([{ ...A, run: 'complete' }, { ...B, connection: 'lost' }], { activeService: 'b', checked: false }))
            .toEqual({ service: 'a', state: 'checking' });
    });

    it('a followed sequence runs, also between two groups, and shows the group it is at', () => {
        const ended = { ...A, run: 'complete' } as const;
        expect(show([ended, B], { followed: { current: 'b' } })).toEqual({ service: 'b', state: 'running' });
        expect(show([ended, B], { followed: { current: null } })).toEqual({ service: 'a', state: 'running' });
        // The one it is at has just left the gate.
        expect(show([B], { followed: { current: 'a' } })).toEqual({ service: 'b', state: 'running' });
    });
});

describe('firstSyncRunOf', () => {
    it.each([
        [undefined, 'none'],
        [{ state: 'idle' }, 'none'],
        [{ state: 'running' }, 'running'],
        [{ state: 'queued' }, 'running'],
        [{ state: 'complete', detail_code: 'incomplete' }, 'complete'],
        [{ state: 'error', detail_code: 'network' }, 'failed'],
        [{ state: 'error' }, 'failed'],
        [{ state: 'error', detail_code: 'session_expired' }, 'session'],
        [{ state: 'error', detail_code: 'refresh_failed' }, 'session'],
    ] as const)('%o is %s', (progress, run) => {
        expect(firstSyncRunOf(progress)).toBe(run);
    });
});
