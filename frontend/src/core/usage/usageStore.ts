import { create } from 'zustand';
import { clientLog } from '../../utils/clientLog';
import {
    fetchUsageStatus, postInviteLater, postUsageDelete, postUsageOff, postUsageOn, postUsageUse,
    type UsageEntry, type UsageFailure, type UsageFeature, type UsageResult, type UsageStatus,
} from './usageApi';
import { utcWeek } from './usageWeek';

/**
 * The page's one copy of the app usage status (`GET /api/usage-notes/status`), and what the page
 * tells the backend about use. The backend owns the choice; every changing request answers with
 * the new status.
 *
 * Only while the status says that notes exist and are on does `noteUse` or `noteProblem` send
 * anything: each value once per run and week, as the backend's flags are kept by week and the app
 * can run for weeks in the tray. Until the first status is read, what is used waits in memory with its
 * week; when the status says off, or the week is over by then, it is dropped.
 */
interface UsageState {
    /** Null until it was read once. */
    status: UsageStatus | null;
    /** The invitation was answered in this run: it does not come back, whatever became of the request. */
    inviteAnswered: boolean;
    /** Goes up with every change that worked and every read that differs or follows a change without an answer, so that what the page shows is read again. */
    revision: number;
}

export const useUsageStore = create<UsageState>()(() => ({ status: null, inviteAnswered: false, revision: 0 }));

/** Whether the invitation to app usage notes is due: the backend asks for it and it was not answered in this run. */
export const usageInviteDue = (s: UsageState): boolean =>
    !!s.status && s.status.available && s.status.invite && !s.status.on && !s.inviteAnswered;

/** The wait before each new try to store "Not now". */
export const INVITE_RETRY_MS: readonly number[] = [5_000, 60_000, 600_000];

/** The wait before each new try to read the status while it was never read. */
export const STATUS_RETRY_MS: readonly number[] = [2_000, 10_000, 60_000];

/** What was used before the first status, each with the week it was used in. */
const waiting = new Map<string, { entry: UsageEntry; week: number }>();
const told = new Set<string>();
let reading: Promise<void> | null = null;
let statusTries = 0;
let statusTimer: ReturnType<typeof setTimeout> | undefined;
/** How many changes were asked for; the last one is the newest. */
let changes = 0;
/** Settles when the newest change has its answer: the next one is sent only then. */
let queue: Promise<void> = Promise.resolve();
/** A change of this queue went unanswered or had a newer one behind it: the status is read when it is empty. */
let inDoubt = false;
/** A change got no answer: the next status read raises `revision`, whatever it says. */
let unanswered = false;
/** Goes up with every reset: what began before one writes nothing and starts no timer after it. */
let era = 0;
let inviteTimer: ReturnType<typeof setTimeout> | undefined;

const now = () => utcWeek(Date.now());
const keyOf = (entry: UsageEntry, week: number) => `${week}|${'feature' in entry ? entry.feature : entry.problem}`;

function tell(entry: UsageEntry): void {
    const key = keyOf(entry, now());
    if (told.has(key)) return;
    told.add(key);
    void postUsageUse(entry);
}

/** `raise`: `revision` goes up also when the status is the same as before. */
function apply(status: UsageStatus, raise: boolean): void {
    const { status: before, revision } = useUsageStore.getState();
    const differs = before !== null
        && (before.on !== status.on || before.forgetWaiting !== status.forgetWaiting || before.unreadable !== status.unreadable);
    const on = status.available && status.on;
    if (!on) told.clear(); // Turned on again later, the backend starts without flags.
    // The backend books a use in the week it is told of it: one from an earlier week is not sent.
    else for (const { entry, week } of waiting.values()) if (week === now()) tell(entry);
    waiting.clear();
    // Last: whoever listens finds the above done.
    useUsageStore.setState({ status, revision: revision + (raise || differs ? 1 : 0) });
}

/** A status that was never read is asked for a few times more; later reads start with Settings. */
function tryFirstReadAgain(): void {
    if (statusTimer !== undefined) return;
    const delay = STATUS_RETRY_MS[statusTries];
    if (delay === undefined) {
        clientLog('poll_gave_up', { key: 'usage_status', count: statusTries });
        return;
    }
    statusTries += 1;
    statusTimer = setTimeout(() => {
        statusTimer = undefined;
        void readUsageStatus();
    }, delay);
}

/** Reads the status. A read that a change overtakes is dropped; a failed one keeps what is known. */
export function readUsageStatus(): Promise<void> {
    if (reading) return reading;
    const startedIn = era;
    const run = fetchUsageStatus().then((result) => {
        if (startedIn !== era || reading !== run) return;
        reading = null;
        if (result.outcome === 'ok') {
            clearTimeout(statusTimer);
            statusTimer = undefined;
            const raise = unanswered;
            unanswered = false;
            apply(result.value, raise);
        } else if (result.outcome === 'failed') {
            clientLog('poll_failed', { key: 'usage_status', reason: result.reason });
            if (useUsageStore.getState().status === null) tryFirstReadAgain();
        }
    });
    reading = run;
    return run;
}

/** `superseded`: answered, but a newer change was already waiting behind it (or, in tests, a reset cut it off). */
export type UsageChange = 'ok' | 'superseded' | UsageFailure;

/**
 * One changing request. They run one after the other for the whole page, in the order they were asked
 * for, whichever tab instance asked: two at once could reach the backend in another order than their
 * answers reach the page.
 */
async function change(send: () => Promise<UsageResult<UsageStatus>>): Promise<UsageChange> {
    changes += 1;
    const mine = changes;
    const before = queue;
    let settled!: () => void;
    queue = new Promise((resolve) => { settled = resolve; });
    const startedIn = era;
    await before;
    try {
        if (startedIn !== era) return 'superseded';
        // A read that began before the change, or while it ran, may hold what was true before it.
        reading = null;
        const result = await send();
        if (startedIn !== era) return 'superseded';
        reading = null;
        const newest = mine === changes;
        const known = useUsageStore.getState().status;
        const reason = result.outcome === 'ok' ? null : result.outcome === 'failed' ? result.reason : 'failed';
        // Without an answer the change may have been made all the same.
        if (reason === 'timeout' || reason === 'unreachable') unanswered = true;
        if (result.outcome === 'ok') apply(result.value, true);
        else if (reason === 'unavailable' && known) apply({ ...known, available: false, on: false, invite: false }, false);
        else inDoubt = true;
        if (!newest) inDoubt = true;
        else if (inDoubt) {
            inDoubt = false;
            void readUsageStatus();
        }
        return reason ?? (newest ? 'ok' : 'superseded');
    } finally {
        // Whatever was thrown above, the next change is not held up.
        settled();
    }
}

/** `schema`: the one of the note that is on screen. */
export const turnUsageOn = (schema: number) => change(() => postUsageOn(schema));
export const turnUsageOff = () => change(postUsageOff);
export const deleteUsageNotes = () => change(postUsageDelete);

/** The invitation was answered: it goes at once and stays away; the backend is told until it has it. */
export function answerInvite(): void {
    if (useUsageStore.getState().inviteAnswered) return;
    useUsageStore.setState({ inviteAnswered: true });
    const startedIn = era;
    const send = async (attempt: number) => {
        const result = await postInviteLater();
        if (startedIn !== era) return;
        if (result.outcome !== 'failed' || result.reason === 'unavailable') return;
        const delay = INVITE_RETRY_MS[attempt];
        if (delay === undefined) {
            clientLog('poll_gave_up', { key: 'usage_invite', count: attempt });
            return;
        }
        inviteTimer = setTimeout(() => void send(attempt + 1), delay);
    };
    void send(0);
}

function note(entry: UsageEntry): void {
    const { status } = useUsageStore.getState();
    if (status === null) waiting.set(keyOf(entry, now()), { entry, week: now() });
    else if (status.available && status.on) tell(entry);
}

export const noteUse = (feature: UsageFeature): void => note({ feature });
export const noteProblem = (problem: 'page_crash'): void => note({ problem });

/** Test-only: the next test starts as a new run; what is still in flight is cut off. */
export function resetUsageNotes(): void {
    clearTimeout(inviteTimer);
    clearTimeout(statusTimer);
    statusTimer = undefined;
    statusTries = 0;
    queue = Promise.resolve();
    inDoubt = false;
    unanswered = false;
    waiting.clear();
    told.clear();
    reading = null;
    era += 1;
    useUsageStore.setState({ status: null, inviteAnswered: false, revision: 0 });
}
