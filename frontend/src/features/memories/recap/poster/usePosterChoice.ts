/**
 * The poster page's choice machine (spec §8.3–8.4, R4 decisions §2): what the page shows of the
 * fan's choice, and how a press is stored. The payload stays the only source of truth.
 *
 * - **A press shows at once.** A swap (Another sentence / photo) or a picked sentence is shown
 *   through an override, held only between the press and the answer; Reset drops it.
 * - **Latest press wins.** A press is stored with a `PUT` (Reset, or both parts the app's: a
 *   `DELETE`) after {@link CHOICE_DEBOUNCE_MS} of quiet, the latest press only; then the recap is
 *   refetched and handed to `onRecap`. Every press (and unmount) bumps a sequence number: a write
 *   answer, a write failure or a refetch that belongs to an older press is dropped, and a newer
 *   write aborts the older one.
 * - **A failed write reverts** the screen to the payload and calls `onChoiceError(true)` (a press
 *   calls `onChoiceError(false)`). A write that **timed out** may still have been stored
 *   (`features/memories/api.ts`): the recap is refetched and decides; only when it lacks the press
 *   (or cannot be fetched) does the screen revert and say so.
 * - **A picked photo waits for its face.** It stays off screen (the old photo is held) until the
 *   payload carries it as final; while its face is still being analysed (`face: null` in a
 *   `partial` recap) the recap is asked for again after {@link AWAIT_RETRY_MS}, at most
 *   {@link AWAIT_RETRIES} times, then the photo is shown as it is. Every wait that begins ends
 *   in exactly one `photo_wait` line, with the retries used as `count`: `settled` (the payload
 *   carries it as final), `gave_up` (out of retries, or a refetch failed), or `cancelled` (a newer
 *   press or pick superseded it, Reset, a failed write, or unmount).
 * - **Unmount** writes a press still waiting for its debounce (fire and forget, a failure logged),
 *   lets a write in flight finish, and never refetches: a late refetch would take over the
 *   `recap_member` poll that `RecapEntry` uses for the next member.
 *
 * Every decision and every failed write leaves a `recap_poster` line (`swap`, `pick`, `reset`,
 * `choice_failed`, `photo_wait`) with ids and codes only. A refetch that fails after a stored
 * write leaves only `pollJson`'s own `poll_failed` line (the choice is stored; the next open shows
 * it), plus `photo_wait` `gave_up` when a photo was waiting.
 */
import { useEffect, useRef, useState } from 'react';
import { MemoriesFetchError, MemoriesTimeoutError, deleteRecapChoice, putRecapChoice } from '../../api';
import { logRecapPoster } from '../../memoriesLog';
import { fetchMemberRecap, type RecapPayload, type RecapPhoto, type RecapSentence } from '../api';
import { safeMemberId } from '../safeMemberId';
import { choiceBody, samePhoto, sameSentence, slideSentence, type PosterSentence } from './posterSelect';

/** Presses within this many ms are stored once (the latest). */
export const CHOICE_DEBOUNCE_MS = 400;
/** A picked photo whose face is still being analysed is asked for again after this long… */
export const AWAIT_RETRY_MS = 1500;
/** …at most this many times per pick; then it is shown as it is. */
export const AWAIT_RETRIES = 4;

/** The stored choice: each part the fan's, or null for the app's pick. */
interface Draft { photo: RecapPhoto | null; sentence: RecapSentence | null }
/** What a press shows before the payload carries it. */
interface Shown { photo?: RecapPhoto; sentence?: PosterSentence }
/** A picked photo not yet final in the payload, and the photo shown meanwhile. */
interface Awaiting { photo: RecapPhoto; held: RecapPhoto }

/** The choice the payload carries (the `sentence` slide applies it; `poster.chosen` says which parts). */
function fromPayload(r: RecapPayload): Draft {
    const s = slideSentence(r);
    return {
        photo: r.poster!.chosen.photo ? s.photo : null,
        sentence: r.poster!.chosen.sentence && s.sentence.message_id !== null ? (s.sentence as RecapSentence) : null,
    };
}

/** Store `next` (a `DELETE` when both parts are the app's). */
function writeChoice(service: string, year: number, memberPath: string, next: Draft, signal: AbortSignal): Promise<void> {
    return next.photo === null && next.sentence === null
        ? deleteRecapChoice(service, year, memberPath, signal)
        : putRecapChoice(service, year, memberPath, choiceBody(next.photo, next.sentence), signal);
}

/** A failed write as a log code: `timeout`, the server's reason code or HTTP status, else `network`. */
function writeErrorCode(e: unknown): string {
    if (e instanceof MemoriesTimeoutError) return 'timeout';
    if (e instanceof MemoriesFetchError) return e.code ?? String(e.httpStatus);
    return 'network';
}

/** Whether `r` carries `d` as its stored choice: each part null ↔ not chosen, set ↔ chosen and the same. */
function carries(r: RecapPayload, d: Draft): boolean {
    const got = fromPayload(r);
    const photoOk = d.photo === null ? got.photo === null : got.photo !== null && samePhoto(got.photo, d.photo);
    const sentenceOk = d.sentence === null ? got.sentence === null : got.sentence !== null && sameSentence(got.sentence, d.sentence);
    return photoOk && sentenceOk;
}

export interface PosterChoiceInput {
    /** The member's recap; its `poster` is not null. */
    recap: RecapPayload;
    service: string;
    memberPath: string;
    /** Commit a refetched payload to `RecapEntry`'s member load. */
    onRecap: (next: RecapPayload) => void;
    /** The photo shown while the fan has chosen none (the page's opening pick, decided once). */
    appPhoto: RecapPhoto;
    /** A write failed (true: the page shows its line), or a press cleared that (false). */
    onChoiceError: (failed: boolean) => void;
}

export interface PosterChoice {
    /** The sentence and photo shown: a press's override, else the payload's choice or the app's pick. */
    shownSentence: PosterSentence;
    shownPhoto: RecapPhoto;
    /** A picked photo is waiting for its face (its "preparing" line shows). */
    awaiting: boolean;
    /** Show and store this sentence (Another sentence), logged `swap`. */
    swapSentence: (sentence: RecapSentence) => void;
    /** Show and store this photo (Another photo), logged `swap`. */
    swapPhoto: (photo: RecapPhoto) => void;
    /** Back to the app's pick (a `DELETE`), logged `reset`. */
    reset: () => void;
    /** The picker's entry points, logged `pick`: a photo waits for its face, a sentence shows at once. */
    pickPhoto: (photo: RecapPhoto) => void;
    pickSentence: (sentence: RecapSentence) => void;
}

export function usePosterChoice({ recap, service, memberPath, onRecap, appPhoto, onChoiceError }: PosterChoiceInput): PosterChoice {
    const memberId = safeMemberId(recap.member.id);
    const [draft, setDraft] = useState<Draft>(() => fromPayload(recap));
    const [override, setOverride] = useState<Shown | null>(null);
    const [awaiting, setAwaiting] = useState<Awaiting | null>(null);
    // Latest press wins: every press (and unmount) bumps it; an answer for an older one is dropped.
    const seq = useRef(0);
    const timer = useRef<ReturnType<typeof setTimeout>>();
    const retryTimer = useRef<ReturnType<typeof setTimeout>>();
    const retries = useRef(0);
    // The photo wait as the timers see it (state lags a render): its end is logged once.
    const awaitingRef = useRef<Awaiting | null>(null);
    const writing = useRef<AbortController | null>(null);
    const refetching = useRef<AbortController | null>(null);
    // The choice waiting for its debounce: unmount still writes it.
    const pendingRef = useRef<Draft | null>(null);
    // What the timers and the unmount cleanup read (the props of the latest render).
    const live = useRef({ service, year: recap.year, memberPath, onRecap, onChoiceError, memberId });
    useEffect(() => { live.current = { service, year: recap.year, memberPath, onRecap, onChoiceError, memberId }; });
    // The payload a failed write reverts to.
    const recapRef = useRef(recap);
    useEffect(() => { recapRef.current = recap; });

    // What is shown: a press's override, else the payload's (the fan's choice, or the app's pick).
    const base = slideSentence(recap);
    const shownSentence = override?.sentence ?? base.sentence;
    const shownPhoto = override?.photo ?? awaiting?.held ?? (recap.poster!.chosen.photo ? base.photo : appPhoto);

    const log = (phase: Parameters<typeof logRecapPoster>[0], extra: Parameters<typeof logRecapPoster>[1] = {}) =>
        logRecapPoster(phase, { ...extra, member_id: memberId });

    /** Start a photo wait (a wait it replaces ends `cancelled`). */
    function beginWait(next: Awaiting) {
        endWait('cancelled');
        retries.current = 0;
        awaitingRef.current = next;
        setAwaiting(next);
    }
    /**
     * End the photo wait, if one runs: its one `photo_wait` line (`outcome`, the retries used), then
     * cleared, so a second call for the same wait logs nothing.
     */
    function endWait(outcome: 'settled' | 'gave_up' | 'cancelled') {
        if (awaitingRef.current) {
            logRecapPoster('photo_wait', { outcome, count: retries.current, member_id: live.current.memberId });
        }
        awaitingRef.current = null;
        setAwaiting(null);
    }

    /**
     * Ask for the recap again: the payload, `failed` (`pollJson` logged why), or `stale` when a
     * newer press (or unmount) owns the screen and nothing may be shown.
     */
    async function fetchLatest(mine: number): Promise<RecapPayload | 'failed' | 'stale'> {
        refetching.current?.abort();
        const ctl = new AbortController();
        refetching.current = ctl;
        const { service: svc, year, memberPath: path } = live.current;
        const res = await fetchMemberRecap(svc, year, path, ctl.signal);
        if (mine !== seq.current || res.status === 'aborted') return 'stale';
        return res.status === 'ok' ? res.data : 'failed';
    }

    /** Show the refetched payload: it is the only source of the choice. */
    function adopt(next: RecapPayload) {
        live.current.onRecap(next);
        setOverride(null);
        setDraft(fromPayload(next));
    }

    /** Ask for the recap again and show it, unless a newer press (or unmount) owns the screen. */
    async function refetch(mine: number) {
        const got = await fetchLatest(mine);
        if (got === 'stale') return;
        // A failed refetch: the choice is stored and the next open shows it; a picked photo stops waiting.
        if (got === 'failed') endWait('gave_up');
        else adopt(got);
    }

    /** A write that failed: the screen goes back to `to` and says so. */
    function revert(to: RecapPayload) {
        live.current.onChoiceError(true);
        setOverride(null);
        endWait('cancelled');
        setDraft(fromPayload(to));
    }

    async function send(next: Draft, mine: number) {
        writing.current?.abort();
        const ctl = new AbortController();
        writing.current = ctl;
        const { service: svc, year, memberPath: path } = live.current;
        try {
            await writeChoice(svc, year, path, next, ctl.signal);
        } catch (e) {
            if (ctl.signal.aborted || mine !== seq.current) return;
            logRecapPoster('choice_failed', { error_code: writeErrorCode(e), member_id: live.current.memberId });
            if (!(e instanceof MemoriesTimeoutError)) {
                revert(recapRef.current);
                return;
            }
            // A timed-out write may still have been stored (api.ts): the refetched payload decides.
            const got = await fetchLatest(mine);
            if (got === 'stale') return;
            if (got === 'failed') revert(recapRef.current);
            else if (carries(got, next)) adopt(got);
            else {
                live.current.onRecap(got);
                revert(got);
            }
            return;
        }
        // Unmounted or superseded: never refetch.
        if (mine !== seq.current) return;
        await refetch(mine);
    }
    /** Show `show` at once and store `next` after the debounce (the latest press only). */
    function commit(next: Draft, show: Shown) {
        setDraft(next);
        setOverride((o) => ({ ...o, ...show }));
        live.current.onChoiceError(false);
        const mine = ++seq.current;
        clearTimeout(timer.current);
        clearTimeout(retryTimer.current);
        pendingRef.current = next;
        timer.current = setTimeout(() => {
            pendingRef.current = null;
            void send(next, mine);
        }, CHOICE_DEBOUNCE_MS);
    }

    // A picked photo: final once the payload carries it with its face (or faces cannot come).
    useEffect(() => {
        if (!awaiting) return;
        const shown = slideSentence(recap).photo;
        const carried = samePhoto(shown, awaiting.photo);
        const analysing = carried && shown.face === null && recap.faces === 'partial';
        if (analysing && retries.current < AWAIT_RETRIES) {
            retries.current += 1;
            const mine = seq.current;
            clearTimeout(retryTimer.current);
            retryTimer.current = setTimeout(() => { void refetch(mine); }, AWAIT_RETRY_MS);
            return;
        }
        // Final, out of retries, or not the awaited photo any more (stale, or a newer press won).
        endWait(!carried ? 'cancelled' : analysing ? 'gave_up' : 'settled');
    // Decided when a payload arrives, never when the pick itself sets `awaiting`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [recap]);

    // Unmount: no refetch ever again; a press still waiting for its debounce is written now.
    useEffect(() => () => {
        seq.current += 1;
        clearTimeout(timer.current);
        clearTimeout(retryTimer.current);
        refetching.current?.abort();
        // A photo wait still running ends with the page (no state is touched, only the log).
        if (awaitingRef.current) {
            logRecapPoster('photo_wait', { outcome: 'cancelled', count: retries.current, member_id: live.current.memberId });
            awaitingRef.current = null;
        }
        const pending = pendingRef.current;
        pendingRef.current = null;
        if (pending) {
            const { service: svc, year, memberPath: path } = live.current;
            // Fire and forget, but never silently: no state is touched after unmount, only the log.
            const memberIdNow = live.current.memberId;
            writeChoice(svc, year, path, pending, new AbortController().signal).catch((e: unknown) => {
                logRecapPoster('choice_failed', { error_code: writeErrorCode(e), member_id: memberIdNow });
            });
        }
    }, []);

    const swapSentence = (other: RecapSentence) => {
        log('swap', { reason: 'sentence' });
        commit({ ...draft, sentence: other }, { sentence: other });
    };
    const swapPhoto = (other: RecapPhoto) => {
        log('swap', { reason: 'photo' });
        commit({ ...draft, photo: other }, { photo: other });
    };
    const reset = () => {
        log('reset');
        commit({ photo: null, sentence: null }, {});
        setOverride(null);
        endWait('cancelled');
    };
    const pickPhoto = (photo: RecapPhoto) => {
        log('pick', { reason: 'photo' });
        beginWait({ photo, held: shownPhoto });
        commit({ ...draft, photo }, {});
        // No override for a picked photo: it shows once the payload carries it as final.
        setOverride((o) => (o ? { sentence: o.sentence } : o));
    };
    const pickSentence = (sentence: RecapSentence) => {
        log('pick', { reason: 'sentence' });
        commit({ ...draft, sentence }, { sentence });
    };

    return { shownSentence, shownPhoto, awaiting: awaiting !== null, swapSentence, swapPhoto, reset, pickPhoto, pickSentence };
}
