/**
 * What the first-sync screen shows while the gate is locked: one group and its state.
 *
 * The group is chosen first. The text, the main button and the group that "sign in again" and "sign
 * out" mean all come from this one result, so they always speak of the same group.
 *
 * @module firstSyncScreen
 */

import type { SyncProgress } from '../features/messages/MessagesFeature';
import { isSyncActive } from '../utils/syncFormatters';

/** The codes of a failed sync that a new login answers. */
export const SESSION_CODES: ReadonlySet<string> = new Set(['session_expired', 'refresh_failed']);

/** How a group's own latest run stands. `none`: nothing is known about one. */
export type FirstSyncRun = 'none' | 'running' | 'complete' | 'failed' | 'session';

/** Reads that from the group's own progress (`byService` of the progress store). */
export function firstSyncRunOf(progress: SyncProgress | undefined): FirstSyncRun {
    if (!progress || progress.state === 'idle') return 'none';
    if (progress.state === 'error') return SESSION_CODES.has(progress.detail_code ?? '') ? 'session' : 'failed';
    return isSyncActive(progress) ? 'running' : 'complete';
}

/** One group that the gate holds. */
export interface LockedGroup {
    service: string;
    /** `lost`: only a new login helps. `pending`: neither, e.g. its token is being renewed. */
    connection: 'connected' | 'pending' | 'lost';
    /** Its first sync was started while it has been locked; if not, an ended `run` is an earlier one. */
    ran: boolean;
    run: FirstSyncRun;
}

export interface FirstSyncScreen {
    /** The group on show. */
    service: string;
    /**
     * - `running`: it syncs, or the followed sequence is between two groups.
     * - `checking`: its run ended, and whether that completed the first sync is still being read.
     * - `failed`: its run failed or was stopped; it can be tried again.
     * - `ended`: its run ended without an error and it is still locked; it can be tried again.
     * - `sign_in`: it needs a new login.
     * - `waiting`: it starts by itself, now or once its sign-in works.
     */
    state: 'running' | 'checking' | 'failed' | 'ended' | 'sign_in' | 'waiting';
}

function stateOf({ connection, ran, run }: LockedGroup, checked: boolean): FirstSyncScreen['state'] {
    if (connection === 'lost') return 'sign_in';
    if (run === 'running') return 'running';
    // It can not be started now, so there is nothing to try again, whatever its last run said.
    if (connection === 'pending' || !ran) return 'waiting';
    if (run === 'session') return 'sign_in';
    if (run === 'complete') return checked ? 'ended' : 'checking';
    // Also `none`: a started run that nothing is known about any more.
    return 'failed';
}

/**
 * Chooses the group on show and its state; null when no group is locked.
 *
 * While a sequence is followed it is the group that the sequence is at. Else the first of: a group
 * that moves on by itself now (it syncs, is being checked, or is about to start); one that waits for
 * the user; one that waits for its sign-in. Of several, the active one, else the first in gate order.
 */
export function firstSyncScreen({ groups, followed, activeService, checked }: {
    /** The locked groups, in gate order. */
    groups: readonly LockedGroup[];
    /** The blocking sequence that is followed now, with the group it is at (null: not known yet); null without one. */
    followed: { current: string | null } | null;
    activeService: string | null;
    /** The gate was read again after the last run ended. */
    checked: boolean;
}): FirstSyncScreen | null {
    const first = (candidates: readonly LockedGroup[]): string | undefined =>
        (candidates.find(({ service }) => service === activeService) ?? candidates[0])?.service;
    if (followed) {
        const service = groups.find((group) => group.service === followed.current)?.service ?? first(groups);
        return service === undefined ? null : { service, state: 'running' };
    }
    const rankOf = (group: LockedGroup): number => {
        const state = stateOf(group, checked);
        if (state === 'waiting') return group.connection === 'connected' ? 0 : 2;
        return state === 'running' || state === 'checking' ? 0 : 1;
    };
    for (const rank of [0, 1, 2]) {
        const service = first(groups.filter((group) => rankOf(group) === rank));
        const group = groups.find((candidate) => candidate.service === service);
        if (group) return { service: group.service, state: stateOf(group, checked) };
    }
    return null;
}
