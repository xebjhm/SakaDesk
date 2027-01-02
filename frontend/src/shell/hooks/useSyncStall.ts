// frontend/src/shell/hooks/useSyncStall.ts
import { useEffect, useMemo, useState } from 'react';
import { clientLog } from '../../utils/clientLog';
import type { SyncProgress } from '../../features/messages/MessagesFeature';

/**
 * What counts as movement: the phase, the counters (messages read within one conversation
 * included) and the words the panel shows. Elapsed time, ETA and speed are left out, as they
 * change while nothing gets done.
 */
const movementKey = (p: SyncProgress): string => JSON.stringify([
    p.phase, p.phase_number, p.completed, p.total, p.failed, p.read ?? 0, p.detail, p.detail_extra, p.detail_code,
]);

/**
 * True once a running sync has shown no movement (see `movementKey`) for `seconds`. Any movement
 * makes it false and starts the wait again; it is false in every other state. Logs `sync_stall`
 * once each time it turns true.
 */
export function useSyncStall(progress: SyncProgress, seconds = 60): boolean {
    const key = progress.state === 'running' ? movementKey(progress) : null;
    const phase = progress.phase || 'unknown';
    // A new object for every movement, so an earlier stall never carries over to it.
    const wait = useMemo(() => ({ key, seconds, phase }), [key, seconds, phase]);
    const [stalledWait, setStalledWait] = useState<object | null>(null);

    useEffect(() => {
        if (wait.key === null) return;
        const timer = setTimeout(() => {
            setStalledWait(wait);
            clientLog('sync_stall', { phase: wait.phase, seconds: wait.seconds });
        }, wait.seconds * 1000);
        return () => clearTimeout(timer);
    }, [wait]);

    return stalledWait === wait;
}
