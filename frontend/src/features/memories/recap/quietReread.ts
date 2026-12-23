import type { PollResult } from '../../../utils/pollJson';
import { REFRESH_WHILE_MS } from '../shared/useMemoriesQuery';

/**
 * Whether a finished, unanswered recap read failed fast in a way that can heal by itself, so it is
 * worth one quiet re-read after the calm wait (`REFRESH_WHILE_MS`) before a failure is shown: a
 * network failure, a skipped poll, or a 5xx answer (a 503 while the index is stale during a
 * sync). Any other answer that is not accepted (a 4xx, or a 3xx the fetch did not follow) is the
 * server's answer to this very request and would come back the same, and a timeout has already
 * kept the fan waiting its whole limit, so these are shown at once. Pure.
 */
export function healsBySelf(res: PollResult<unknown>): boolean {
    if (res.status === 'ok' || res.status === 'aborted' || res.status === 'timeout') return false;
    if (res.status === 'rejected') return res.httpStatus >= 500;
    return true;
}

/** Which read an answer belongs to: 0 the first, 1 the quiet re-read (`recap_load` `attempt`). */
export type ReadAttempt = 0 | 1;

/**
 * The one recipe for a recap read that may heal by itself: `read` is asked as attempt 0; when its
 * answer {@link healsBySelf} and `quiet` is set (the default; a caller that shows no failure,
 * only logs it, passes false), it is asked once more after `REFRESH_WHILE_MS` as attempt 1.
 * `onAnswer` gets every answer of a read still wanted (never an `aborted` one, never one that
 * ends after the cancel), with its attempt and whether the quiet re-read follows (`again`), so the
 * caller logs each answer and shows a failure only when `again` is false. Returns the cancel
 * (an effect's cleanup): it aborts the read in flight and clears a pending wait; when it drops a
 * pending wait, `onWaitCancelled` runs once, so the caller can log that the re-read never ran.
 */
export function readWithQuietReread<T>(
    read: (signal: AbortSignal) => Promise<PollResult<T>>,
    onAnswer: (res: PollResult<T>, attempt: ReadAttempt, again: boolean) => void,
    onWaitCancelled: () => void,
    quiet = true,
): () => void {
    const controller = new AbortController();
    let wait: ReturnType<typeof setTimeout> | undefined;
    const ask = (attempt: ReadAttempt) => {
        void read(controller.signal).then((res) => {
            // An answer that ends after the cancel (unmount, another service or year) is dropped.
            if (controller.signal.aborted || res.status === 'aborted') return;
            const again = quiet && attempt === 0 && healsBySelf(res);
            onAnswer(res, attempt, again);
            if (again) {
                wait = setTimeout(() => {
                    wait = undefined;
                    ask(1);
                }, REFRESH_WHILE_MS);
            }
        });
    };
    ask(0);
    return () => {
        controller.abort();
        if (wait === undefined) return;
        clearTimeout(wait);
        wait = undefined;
        onWaitCancelled();
    };
}
