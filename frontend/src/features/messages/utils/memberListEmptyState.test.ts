import { describe, it, expect } from 'vitest';
import { memberListEmptyState } from './memberListEmptyState';

const base = { loading: false, loadFailed: false, hasRooms: false, signedIn: true, syncing: false, roomsOwed: 0 };

describe('memberListEmptyState', () => {
    it.each([
        ['loading before anything else', { loading: true, loadFailed: true, signedIn: false, syncing: true }, 'loading'],
        ['a failed load before the sign-in', { loadFailed: true, signedIn: false }, 'load_failed'],
        ['no sign-in before a sync', { signedIn: false, syncing: true }, 'signed_out'],
        ['a sync', { syncing: true }, 'syncing'],
        ['a sync while the sign-in is unknown', { signedIn: undefined, syncing: true }, 'syncing'],
        ['a sync before rooms that are owed', { syncing: true, roomsOwed: 2 }, 'syncing'],
        ['no sign-in before rooms that are owed', { signedIn: false, roomsOwed: 2 }, 'signed_out'],
        ['rooms that are owed before an account without rooms', { roomsOwed: 2 }, 'rooms_owed'],
        ['signed in, nothing runs, no rooms', {}, 'no_subscription'],
        ['an unknown sign-in', { signedIn: undefined }, 'unknown'],
        ['rooms, whatever else holds', { hasRooms: true, loadFailed: true, signedIn: false, roomsOwed: 2 }, null],
    ] as const)('%s', (_name, given, expected) => {
        expect(memberListEmptyState({ ...base, ...given })).toBe(expected);
    });
});
