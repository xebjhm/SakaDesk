/**
 * The poster page's choice machine (recap 2.0 spec §8.3–8.4): what the page shows of the
 * fan's choice, and how a press is stored. The payload stays the only source of truth.
 *
 * - **A press shows at once.** A swap (Another sentence / photo), a picked sentence or Reset is
 *   shown through an override, held only between the press and the answer. Reset shows the app's
 *   pick at once: the app's photo (`appPhoto`) and the first entry of `poster.sentences` (the
 *   backend puts the app's pick first, her phrase in phrase mode; `NO_SENTENCE` for an empty
 *   list); `hasChoice` follows the press, so Reset's own button goes at once and comes back only
 *   when a failed write reverts.
 * - **Latest press wins.** A press is stored with a `PUT` (Reset, or both parts the app's: a
 *   `DELETE`) after {@link CHOICE_DEBOUNCE_MS} of quiet, the latest press only; then the recap is
 *   refetched and handed to `onRecap`. Every press (and unmount) bumps a sequence number: a write
 *   answer, a write failure or a refetch that belongs to an older press is dropped, and a newer
 *   write aborts the older one.
 * - **A press on its way** (`settling`): true from a press until the payload that answers it is
 *   adopted, the screen reverts, or the refetch after a stored write fails. The page holds Save on
 *   it while her phrase is shown and the payload does not hold its count yet (the count line is
 *   part of the poster).
 * - **A failed write reverts** the screen to the payload and calls `onChoiceError('failed')` (a
 *   press calls `onChoiceError(null)`). A write that **timed out** may still have been stored
 *   (`features/memories/api.ts`): the recap is refetched and decides; when it lacks the press the
 *   screen reverts and says `failed`, and when that fetch fails too it reverts and says
 *   `unconfirmed`, because the write may have been stored.
 * - **A picked photo waits for its face.** It stays off screen (the old photo is held) until the
 *   payload carries it as final; while its face is still being analysed (`face: null` in a
 *   `partial` recap) the recap is asked for again after {@link AWAIT_RETRY_MS}, at most
 *   {@link AWAIT_RETRIES} times, then the photo is shown as it is. Every wait that begins ends
 *   in exactly one `photo_wait` line, with the retries used as `count`: `settled` (the payload
 *   carries it as final), `gave_up` (out of retries, or a refetch failed), or `cancelled` (a newer
 *   photo swap or pick superseded it, Reset, a failed write, the payload after the write does
 *   not carry the photo (with `choice_unapplied` when the write was stored), or unmount). When
 *   the refetch after its stored write fails, the payload still holds the earlier photo: the
 *   screen keeps showing it, `photoBehind` is set and `onChoiceError('unshown')` is called (one
 *   `photo_unshown` line), so the page never saves the earlier photo as the chosen one; the next
 *   press (a new pick, a swap, Reset) or an adopted payload clears it.
 * - **Flush** (Watch again): a press still waiting for its debounce is sent now, and the answer
 *   of the latest press's write is awaited (bounded by the write's own timeout, and after a
 *   timed-out write also by the deciding refetch's): `clean` (nothing was pressed since the
 *   payload, and the store holds nothing the payload lacks), `stored` (the store holds, or may
 *   hold, what the payload lacks: the latest press, or an earlier one whose refetch failed, whose
 *   write a newer press aborted, or whose timed-out write no refetch decided; the caller reloads
 *   the payload) or `failed` (the screen reverted and says so).
 * - **Unmount** aborts an older write still in flight and writes a press still waiting for its
 *   debounce (fire and forget); otherwise it lets a write in flight finish. It never refetches: a
 *   late refetch would take over the `recap_member` poll that `RecapEntry` uses for the next
 *   member. A write that fails after unmount (the one sent then, or one in flight) still logs
 *   `choice_failed`; one superseded by a newer press does not.
 *
 * Every decision and every failed write leaves a `recap_poster` line with ids and codes only:
 * `swap`, `pick`, `reset`, `choice_failed`, `photo_wait`, `choice_decided` (which way the refetched
 * payload decided a timed-out write: `stored`, `not_stored`, or `unknown` when it could not be
 * fetched) and `choice_unapplied` (a stored part the rebuilt payload does not carry: `reason`
 * `photo` or `sentence`). A refetch that fails after a stored write leaves `pollJson`'s own
 * `poll_failed` line, or `poll_timeout` when it timed out (the choice is stored; the next open
 * shows it), plus `photo_wait` `gave_up` when a photo was waiting and `photo_unshown` when that
 * photo is not on screen. A refetched payload without a poster is handed up and nothing more is
 * done with it (`RecapEntry` then leaves the poster page), with a `no_poster` line.
 */
import { useEffect, useRef, useState } from 'react';
import { MemoriesFetchError, MemoriesTimeoutError, deleteRecapChoice, putRecapChoice } from '../../api';
import { logRecapPoster } from '../../memoriesLog';
import { fetchMemberRecap, type RecapPayload, type RecapPhoto, type RecapSentence } from '../api';
import { safeMemberId } from '../safeMemberId';
import { NO_SENTENCE, choiceBody, samePhoto, sameSentence, slideSentence, type PosterSentence } from './posterSelect';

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
    if (!r.poster) return { photo: null, sentence: null };
    const s = slideSentence(r);
    return {
        photo: r.poster.chosen.photo ? s.photo : null,
        sentence: r.poster.chosen.sentence && s.sentence.message_id !== null ? (s.sentence as RecapSentence) : null,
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

/**
 * Why the screen does not show the fan's latest press: `failed` (the write did not stick: the
 * server refused it, the network dropped it, or a timed-out write is missing from the refetched
 * payload), `unconfirmed` (it timed out and the refetch failed too, so it may have been stored),
 * or `unshown` (a picked photo was stored but the refetch that would show it failed: the earlier
 * photo is still drawn).
 */
export type ChoiceError = 'failed' | 'unconfirmed' | 'unshown';

export interface PosterChoiceInput {
    /** The member's recap; its `poster` is not null. */
    recap: RecapPayload;
    service: string;
    memberPath: string;
    /** Commit a refetched payload to `RecapEntry`'s member load. */
    onRecap: (next: RecapPayload) => void;
    /** The photo shown while the fan has chosen none (the page's opening pick, decided once). */
    appPhoto: RecapPhoto;
    /** The screen does not show the latest press (the page shows the line of that kind), or a press cleared it (null). */
    onChoiceError: (error: ChoiceError | null) => void;
}

/** How a flush ended: the payload is current, the store holds (or may hold) a press the payload lacks, or the latest write failed. */
export type FlushResult = 'clean' | 'stored' | 'failed';

export interface PosterChoice {
    /** The sentence and photo shown: a press's override, else the payload's choice or the app's pick. */
    shownSentence: PosterSentence;
    shownPhoto: RecapPhoto;
    /** A picked photo is waiting for its face (its "preparing" line shows). */
    awaiting: boolean;
    /**
     * A press is on its way to the payload: from the press until the payload that answers it is
     * adopted, the screen reverts, or the refetch after a stored write gives up.
     */
    settling: boolean;
    /** The choice the page holds has a part of the fan's (Reset is offered): the latest press, else the payload. */
    hasChoice: boolean;
    /**
     * A picked photo was stored but could not be shown (its refetch failed): the photo drawn is the
     * earlier one, not the fan's choice. Cleared by the next press or an adopted payload.
     */
    photoBehind: boolean;
    /** Send a press still waiting for its debounce and await the latest write's answer (Watch again). */
    flush: () => Promise<FlushResult>;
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
    // A press is on its way to the payload (`PosterChoice.settling`). State, not a ref: the page
    // holds Save on it while her phrase is shown without its count.
    const [settling, setSettling] = useState(false);
    // A stored photo pick whose refetch failed (`PosterChoice.photoBehind`).
    const [photoBehind, setPhotoBehind] = useState(false);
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
    // Mounted: a write failing after unmount is told apart from one superseded by a newer press.
    const alive = useRef(true);
    // The latest press not yet adopted, and its write's answer (`flush` awaits it): null when the
    // payload holds what the page shows.
    const unsettled = useRef<{ mine: number; done: Promise<boolean>; settle: (stored: boolean) => void } | null>(null);
    // The store may hold a press the payload lacks: a write was stored, or may have been (one a
    // newer press aborted in flight, a timed-out one no refetch has decided), and no payload
    // fetched since has been adopted. `flush` then answers `stored`, so Watch again reloads.
    const ahead = useRef(false);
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

    /** The latest press's write answered: `flush` may go on (`stored`) or not. */
    function settle(mine: number, stored: boolean) {
        const u = unsettled.current;
        if (!u || u.mine !== mine) return;
        u.settle(stored);
        if (!stored) unsettled.current = null;
    }

    /**
     * Show the refetched payload: it is the only source of the choice. A payload without a poster
     * is only handed up (`RecapEntry` leaves the page) and logged `no_poster`; nothing here can read it.
     */
    function adopt(next: RecapPayload) {
        ahead.current = false;
        setSettling(false);
        setPhotoBehind(false);
        live.current.onRecap(next);
        if (!next.poster) {
            logRecapPoster('no_poster', { member_id: live.current.memberId });
            return;
        }
        unsettled.current = null;
        setOverride(null);
        setDraft(fromPayload(next));
    }

    /** One `choice_unapplied` line per stored part the rebuilt payload does not carry. */
    function logUnapplied(got: RecapPayload, stored: Draft) {
        const carried = fromPayload(got);
        const photoOk = stored.photo === null ? carried.photo === null : carried.photo !== null && samePhoto(carried.photo, stored.photo);
        const sentenceOk = stored.sentence === null
            ? carried.sentence === null
            : carried.sentence !== null && sameSentence(carried.sentence, stored.sentence);
        if (!photoOk) logRecapPoster('choice_unapplied', { reason: 'photo', member_id: live.current.memberId });
        if (!sentenceOk) logRecapPoster('choice_unapplied', { reason: 'sentence', member_id: live.current.memberId });
    }

    /**
     * Ask for the recap again and show it, unless a newer press (or unmount) owns the screen.
     * After a stored write (`stored`), a part the payload does not carry leaves a breadcrumb.
     */
    async function refetch(mine: number, stored?: Draft) {
        const got = await fetchLatest(mine);
        if (got === 'stale') return;
        // A failed refetch: the choice is stored and the next open shows it; a picked photo stops
        // waiting, and so does Save (the page shows what it has). A picked photo the payload does
        // not carry yet stays off screen: the page says so and holds Save (`photoBehind`).
        if (got === 'failed') {
            const waited = awaitingRef.current;
            const behind = waited !== null && !samePhoto(slideSentence(recapRef.current).photo, waited.photo);
            endWait('gave_up');
            setSettling(false);
            if (behind) {
                logRecapPoster('photo_unshown', { member_id: live.current.memberId });
                setPhotoBehind(true);
                live.current.onChoiceError('unshown');
            }
        } else {
            if (stored) logUnapplied(got, stored);
            adopt(got);
        }
    }

    /** A write that did not stick: the screen goes back to `to` and says so. */
    function revert(to: RecapPayload, error: ChoiceError = 'failed') {
        live.current.onChoiceError(error);
        setOverride(null);
        setSettling(false);
        setPhotoBehind(false);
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
            // Aborted in flight or timed out, the write may still have reached the store.
            if (ctl.signal.aborted || e instanceof MemoriesTimeoutError) ahead.current = true;
            // Superseded (a newer press aborted it, or owns the screen): its failure is not the fan's.
            if (ctl.signal.aborted) return;
            if (!alive.current) {
                // Unmounted while in flight: no screen to revert, but never silently.
                logRecapPoster('choice_failed', { error_code: writeErrorCode(e), member_id: live.current.memberId });
                return;
            }
            if (mine !== seq.current) return;
            logRecapPoster('choice_failed', { error_code: writeErrorCode(e), member_id: live.current.memberId });
            if (!(e instanceof MemoriesTimeoutError)) {
                revert(recapRef.current);
                settle(mine, false);
                return;
            }
            // A timed-out write may still have been stored (api.ts): the refetched payload decides.
            const got = await fetchLatest(mine);
            if (got === 'stale') return;
            const decided = got === 'failed' ? 'unknown' : carries(got, next) ? 'stored' : 'not_stored';
            logRecapPoster('choice_decided', { outcome: decided, member_id: live.current.memberId });
            // Undecided: `ahead` stays set, the store may hold it.
            if (got === 'failed') revert(recapRef.current, 'unconfirmed');
            else if (decided === 'stored') {
                settle(mine, true);
                adopt(got);
                return;
            } else {
                // Not stored, and `got` is the store's own answer: nothing is ahead of it.
                ahead.current = false;
                live.current.onRecap(got);
                revert(got);
            }
            settle(mine, false);
            return;
        }
        // Stored, whoever owns the screen now: the payload lacks it until one fetched after it is adopted.
        ahead.current = true;
        // Unmounted or superseded: never refetch.
        if (mine !== seq.current) return;
        settle(mine, true);
        await refetch(mine, next);
    }
    /** Show `show` at once and store `next` after the debounce (the latest press only). */
    function commit(next: Draft, show: Shown) {
        setDraft(next);
        setOverride((o) => ({ ...o, ...show }));
        setSettling(true);
        setPhotoBehind(false);
        live.current.onChoiceError(null);
        const mine = ++seq.current;
        // The older press's answer no longer matters to a flush (this one supersedes it).
        unsettled.current?.settle(false);
        let release!: (stored: boolean) => void;
        const done = new Promise<boolean>((resolve) => { release = resolve; });
        unsettled.current = { mine, done, settle: release };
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
    // Mounted again (StrictMode's simulated unmount and remount in development): alive again, or
    // every later failure would take the "failed after unmount" path and never revert or settle.
    useEffect(() => {
        alive.current = true;
        return () => {
            alive.current = false;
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
                // The pending press supersedes a write still in flight, as `send` does.
                writing.current?.abort();
                const { service: svc, year, memberPath: path } = live.current;
                // Fire and forget, but never silently: no state is touched after unmount, only the log.
                const memberIdNow = live.current.memberId;
                writeChoice(svc, year, path, pending, new AbortController().signal).catch((e: unknown) => {
                    logRecapPoster('choice_failed', { error_code: writeErrorCode(e), member_id: memberIdNow });
                });
            }
        };
    }, []);

    const swapSentence = (other: RecapSentence) => {
        log('swap', { reason: 'sentence' });
        commit({ ...draft, sentence: other }, { sentence: other });
    };
    const swapPhoto = (other: RecapPhoto) => {
        log('swap', { reason: 'photo' });
        // A photo wait it supersedes ends now (no stale "preparing" line during the round trip).
        endWait('cancelled');
        commit({ ...draft, photo: other }, { photo: other });
    };
    const reset = () => {
        log('reset');
        endWait('cancelled');
        // The app's pick at once: its photo, and the first of the poster's sentences (its pick).
        commit({ photo: null, sentence: null }, {});
        setOverride({ photo: appPhoto, sentence: recap.poster!.sentences[0] ?? NO_SENTENCE });
    };
    /** See {@link PosterChoice.flush}. */
    const flush = async (): Promise<FlushResult> => {
        const u = unsettled.current;
        // Nothing pressed since the payload; `stored` all the same while the store may be ahead of it.
        if (!u) return ahead.current ? 'stored' : 'clean';
        const pending = pendingRef.current;
        if (pending) {
            pendingRef.current = null;
            clearTimeout(timer.current);
            void send(pending, u.mine);
        }
        return (await u.done) ? 'stored' : 'failed';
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

    const hasChoice = draft.photo !== null || draft.sentence !== null;
    return {
        shownSentence, shownPhoto, awaiting: awaiting !== null, settling, hasChoice, photoBehind, flush, swapSentence, swapPhoto, reset, pickPhoto, pickSentence,
    };
}
