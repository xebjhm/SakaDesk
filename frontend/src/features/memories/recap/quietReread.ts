import type { PollResult } from '../../../utils/pollJson';

/**
 * Whether a finished, unanswered recap read can heal by itself, so it is worth one quiet re-read
 * after the calm wait (`REFRESH_WHILE_MS`) before a failure is shown: a timeout, a network failure,
 * a skipped poll, or an answer outside the 4xx range (a 503 while the index is stale during a sync).
 * A 4xx answer would fail the same, so it is shown at once. Pure.
 */
export function healsBySelf(res: PollResult<unknown>): boolean {
    if (res.status === 'ok' || res.status === 'aborted') return false;
    if (res.status === 'rejected') return res.httpStatus < 400 || res.httpStatus >= 500;
    return true;
}
