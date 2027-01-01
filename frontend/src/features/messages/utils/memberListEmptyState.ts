/**
 * What the member list shows when it has no rooms. `unknown`: it cannot say why (whether the group
 * is signed in is not known). Null: there are rooms to show.
 */
export type MemberListEmptyState = 'loading' | 'load_failed' | 'signed_out' | 'syncing' | 'no_subscription' | 'unknown';

/**
 * The one place that decides it. The first that applies wins: loading, a list that could not be
 * loaded, no sign-in, a sync of this group, and only then an account without rooms.
 */
export function memberListEmptyState({ loading, loadFailed, hasRooms, signedIn, syncing }: {
    loading: boolean;
    loadFailed: boolean;
    hasRooms: boolean;
    /** Undefined: not known. */
    signedIn: boolean | undefined;
    /** A sync of this group runs or is queued. */
    syncing: boolean;
}): MemberListEmptyState | null {
    if (loading) return 'loading';
    if (hasRooms) return null;
    if (loadFailed) return 'load_failed';
    if (signedIn === false) return 'signed_out';
    if (syncing) return 'syncing';
    return signedIn ? 'no_subscription' : 'unknown';
}
