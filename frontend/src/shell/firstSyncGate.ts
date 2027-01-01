/**
 * The first-sync gate: whether the user stays on the first-sync screen.
 *
 * A signed-in group is locked until its first sync is complete. This module
 * alone turns the backend's `GET /api/sync/first-status` answer and the list of
 * signed-in groups into that decision; `useFirstSyncGate` fetches and logs.
 *
 * @module firstSyncGate
 */

export type FirstSyncStatus = 'complete' | 'pending' | 'unknown' | 'folder_missing';

export interface FirstStatusResponse {
    configured: boolean;
    folder_missing: boolean;
    /** Every group the backend knows; `left_out_rooms` means something only for `complete`. */
    services: Record<string, { status: FirstSyncStatus; left_out_rooms: number }>;
}

export interface GateDecision {
    state: 'checking' | 'open' | 'locked' | 'folder_missing';
    /**
     * Locked groups, in `connectedServices` order. In `folder_missing`: the
     * groups that were locked before, which stay locked once the folder is back
     * unless an answer says `complete`.
     */
    services: string[];
    /** Signed-in groups whose first sync is complete with rooms still owed (> 0 only). */
    leftOutRooms: Record<string, number>;
}

/**
 * Decide the gate.
 *
 * `previous` is the decision made before this one in the same session. A group
 * locked there leaves the locked list only on a `complete` answer or when it is
 * no longer signed in: `unknown`, a failed request or no answer keep it. A
 * `folder_missing` decision is also kept while there is no usable answer.
 * Without `previous`, `unknown` never locks and a failed request opens.
 */
export function decideGate({ status, failed, connectedServices, isConfigured, previous }: {
    /** The latest answer; null = no answer yet. */
    status: FirstStatusResponse | null;
    /** The last request failed (`status` is then not read). */
    failed: boolean;
    /** The signed-in groups, also those that cannot sync just now (`signedInServices` of the auth context). */
    connectedServices: string[];
    isConfigured: boolean;
    previous?: GateDecision;
}): GateDecision {
    // The setup wizard is showing.
    if (!isConfigured) return { state: 'open', services: [], leftOutRooms: {} };

    const answer = failed ? null : status;
    const held = new Set(previous?.services);
    const services = connectedServices.filter(service => {
        const answered = answer?.services[service]?.status;
        if (answered === 'complete') return false;
        return answered === 'pending' || held.has(service);
    });

    const leftOutRooms: Record<string, number> = {};
    for (const service of connectedServices) {
        const entry = answer?.services[service];
        const rooms = answer
            ? (entry?.status === 'complete' ? entry.left_out_rooms : 0)
            : previous?.leftOutRooms[service] ?? 0;
        if (rooms > 0) leftOutRooms[service] = rooms;
    }

    const folderMissing = answer ? answer.folder_missing : previous?.state === 'folder_missing';
    let state: GateDecision['state'] = 'open';
    if (folderMissing) state = 'folder_missing';
    else if (services.length > 0) state = 'locked';
    else if (!status && !failed) state = 'checking';

    return { state, services, leftOutRooms };
}
