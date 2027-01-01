/**
 * What the member list shows when it has no rooms. `unknown`: it cannot say why (whether the group
 * is signed in is not known). Null: there are rooms to show.
 */
export type MemberListEmptyState = 'loading' | 'load_failed' | 'signed_out' | 'syncing' | 'rooms_owed' | 'no_subscription' | 'unknown';

/**
 * The one place that decides it. The first that applies wins: loading, a list that could not be
 * loaded, no sign-in, a sync of this group, rooms that are still owed, and only then an account
 * without rooms.
 */
export function memberListEmptyState({ loading, loadFailed, hasRooms, signedIn, syncing, roomsOwed }: {
    loading: boolean;
    loadFailed: boolean;
    hasRooms: boolean;
    /** Undefined: not known. */
    signedIn: boolean | undefined;
    /** A sync of this group runs or is queued, or has ended and the list has not been read since. */
    syncing: boolean;
    /** Rooms the latest full sync could not save. */
    roomsOwed: number;
}): MemberListEmptyState | null {
    if (loading) return 'loading';
    if (hasRooms) return null;
    if (loadFailed) return 'load_failed';
    if (signedIn === false) return 'signed_out';
    if (syncing) return 'syncing';
    if (roomsOwed > 0) return 'rooms_owed';
    return signedIn ? 'no_subscription' : 'unknown';
}
