import { describe, it, expect } from 'vitest';
import { memberListEmptyState } from './memberListEmptyState';

const base = { loading: false, loadFailed: false, hasRooms: false, signedIn: true, syncing: false };

describe('memberListEmptyState', () => {
    it.each([
        ['loading before anything else', { loading: true, loadFailed: true, signedIn: false, syncing: true }, 'loading'],
        ['a failed load before the sign-in', { loadFailed: true, signedIn: false }, 'load_failed'],
        ['no sign-in before a sync', { signedIn: false, syncing: true }, 'signed_out'],
        ['a sync', { syncing: true }, 'syncing'],
        ['a sync while the sign-in is unknown', { signedIn: undefined, syncing: true }, 'syncing'],
        ['signed in, nothing runs, no rooms', {}, 'no_subscription'],
        ['an unknown sign-in', { signedIn: undefined }, 'unknown'],
        ['rooms, whatever else holds', { hasRooms: true, loadFailed: true, signedIn: false }, null],
    ] as const)('%s', (_name, given, expected) => {
        expect(memberListEmptyState({ ...base, ...given })).toBe(expected);
    });
});
