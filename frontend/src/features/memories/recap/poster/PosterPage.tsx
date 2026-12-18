/**
 * The year poster page (spec §8, R4 decisions §2 and §5): the end of the story (or the cover's
 * Poster) opens it. Its heading, then the scaled poster preview and its controls side by side from
 * the `md` breakpoint, below the app's 960 px minimum window (one scrolling column below it): the layout switch (Full-bleed / Paper, each
 * with its caption), Another sentence / Another photo, a counter of where the shown sentence and
 * photo sit in the payload's lists ("your pick" outside them) with the placement note, the Blur and
 * Show my nickname switches, the Share version preset (blur on, nickname off), the line about her
 * original photo while blur is off, Save (the page's one primary), Reset to the app's pick (only
 * with a choice), Watch again and Back to the list. Esc goes back unless a dialog is open.
 *
 * The payload stays the only source of truth. A swap shows at once (an override held only between
 * the press and the answer), is stored with a `PUT` (or, for Reset, a `DELETE`) after
 * {@link CHOICE_DEBOUNCE_MS} of quiet, the latest press only, and the page then refetches the
 * recap and hands it to `onRecap`. A failed write reverts the screen and says so. A picked photo
 * (`pickRef`, the picker's entry point) keeps the old photo on screen until the payload carries
 * it as final: while that photo's face is still being analysed (`face: null` in a `partial` recap)
 * the page refetches after {@link AWAIT_RETRY_MS}, at most {@link AWAIT_RETRIES} times. On
 * unmount a pending press is still written (fire and forget), but nothing is refetched: a late
 * refetch would take over the `recap_member` poll that `RecapEntry` uses for the next member.
 *
 * The fits come from one `posterFits` call per photo with one measurer (`useMeasure`), and one
 * frosted copy (`useFrosted`) goes to both posters: the scaled preview and the unscaled export
 * copy, mounted in a portal on `document.body` (`aria-hidden`, outside any transformed ancestor,
 * with the group's colours). Save renders that copy to a 1080 × 1350 PNG named
 * `SakaDesk {year} {name}.png`; it is held while a frost is pending and refused when the photo
 * cannot be frosted (the original is never saved in its place). Every decision, failure and skip
 * leaves a `recap_poster` breadcrumb with ids, codes and counts only.
 */
import React, { useEffect, useId, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from '../../../../i18n';
import { Button, Pill, StatusBlock, Switch } from '../../../../design/primitives';
import { groupScopeStyle } from '../../../../design/groupScope';
import { serviceGroupId } from '../../../../config/serviceGroup';
import { MemoriesFetchError, MemoriesTimeoutError, deleteRecapChoice, putRecapChoice } from '../../api';
import { logRecapPoster } from '../../memoriesLog';
import { fetchMemberRecap, type RecapPayload, type RecapPhoto, type RecapSentence } from '../api';
import { POSTER_EXPORT_WIDTH, SaveError, canvasToPng, renderToCanvas, savePng } from '../posterImage';
import { safeMemberId } from '../safeMemberId';
import { POSTER, fitReason } from './fitPoster';
import { posterFits, posterNickname, type PosterLayout } from './posterFits';
import {
    choiceBody, counterIndex, nextPhoto, nextSentence, openingPhoto, samePhoto, sameSentence, slideSentence, type PosterSentence,
} from './posterSelect';
import { PosterView } from './PosterView';
import { useFrosted } from './useFrosted';
import { useMeasure } from './useMeasure';
import { usePosterScale } from './usePosterScale';

/** Presses within this many ms are stored once (the latest). */
export const CHOICE_DEBOUNCE_MS = 400;
/** A picked photo whose face is still being analysed is asked for again after this long… */
export const AWAIT_RETRY_MS = 1500;
/** …at most this many times per pick; then it is shown as it is. */
export const AWAIT_RETRIES = 4;

export type PosterSurface = 'end' | 'cover';

/** The picker's entry points (the "Pick…" dialog calls them; tests drive them through `pickRef`). */
export interface PosterPickHandle {
    /** Store `photo` as the fan's; the old photo stays until the payload carries it as final. */
    pickPhoto: (photo: RecapPhoto) => void;
    /** Store `sentence` as the fan's; it shows at once. */
    pickSentence: (sentence: RecapSentence) => void;
}

export interface PosterPageProps {
    /** The member's recap; its `poster` is not null. */
    recap: RecapPayload;
    service: string;
    memberPath: string;
    /** The fan's nickname as entered ('' when none). */
    nickname: string;
    surface: PosterSurface;
    /** Commit a refetched payload to `RecapEntry`'s member load. */
    onRecap: (next: RecapPayload) => void;
    onWatchAgain: () => void;
    /** `RecapEntry`'s way back: the member list, with focus on her row. */
    onBack: () => void;
    /** The picker's entry points ({@link PosterPickHandle}). */
    pickRef?: React.Ref<PosterPickHandle>;
}

/** The stored choice: each part the fan's, or null for the app's pick. */
interface Draft { photo: RecapPhoto | null; sentence: RecapSentence | null }
/** What a press shows before the payload carries it. */
interface Shown { photo?: RecapPhoto; sentence?: PosterSentence }
/** A picked photo not yet final in the payload, and the photo shown meanwhile. */
interface Awaiting { photo: RecapPhoto; held: RecapPhoto }
type PageError = 'render' | 'write' | 'choice';

const ERROR_KEY: Record<PageError, string> = {
    render: 'recap.poster.saveFailedRender',
    write: 'recap.poster.saveFailedWrite',
    choice: 'recap.poster.choiceFailed',
};

/** The choice the payload carries (the `sentence` slide applies it; `poster.chosen` says which parts). */
function fromPayload(r: RecapPayload): Draft {
    const s = slideSentence(r);
    return {
        photo: r.poster!.chosen.photo ? s.photo : null,
        sentence: r.poster!.chosen.sentence && s.sentence.message_id !== null ? (s.sentence as RecapSentence) : null,
    };
}

/** `r` as if no photo were chosen: the app's own opening photo is read from it. */
const appPick = (r: RecapPayload): RecapPayload => ({ ...r, poster: { ...r.poster!, chosen: { ...r.poster!.chosen, photo: false } } });

/** Store `next` (a `DELETE` when both parts are the app's). */
function writeChoice(service: string, year: number, memberPath: string, next: Draft, signal: AbortSignal): Promise<void> {
    return next.photo === null && next.sentence === null
        ? deleteRecapChoice(service, year, memberPath, signal)
        : putRecapChoice(service, year, memberPath, choiceBody(next.photo, next.sentence), signal);
}

const photoKey = (p: RecapPhoto) => `${p.member_path}\u0000${p.message_id}`;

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

export const PosterPage: React.FC<PosterPageProps> = ({
    recap, service, memberPath, nickname, surface, onRecap, onWatchAgain, onBack, pickRef,
}) => {
    const { t } = useTranslation();
    const headingId = useId();
    const layoutLabelId = useId();
    const fullCaptionId = useId();
    const paperCaptionId = useId();
    const shareHintId = useId();
    const headingRef = useRef<HTMLHeadingElement>(null);
    const previewBox = useRef<HTMLDivElement>(null);
    const exportRef = useRef<HTMLDivElement>(null);
    const scale = usePosterScale(previewBox);
    const poster = recap.poster!;
    const memberId = safeMemberId(recap.member.id);

    const [draft, setDraft] = useState<Draft>(() => fromPayload(recap));
    const [override, setOverride] = useState<Shown | null>(null);
    const [awaiting, setAwaiting] = useState<Awaiting | null>(null);
    const [blur, setBlur] = useState(false);
    const [showNick, setShowNick] = useState(true);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<PageError | null>(null);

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
    const live = useRef({ service, year: recap.year, memberPath, onRecap, onBack, memberId });
    useEffect(() => { live.current = { service, year: recap.year, memberPath, onRecap, onBack, memberId }; });
    // The payload a failed write reverts to.
    const recapRef = useRef(recap);
    useEffect(() => { recapRef.current = recap; });

    // What is shown: a press's override, else the payload's (the fan's choice, or the app's pick).
    const base = slideSentence(recap);
    const shownSentence = override?.sentence ?? base.sentence;
    const text = shownSentence.text;
    const measure = useMeasure(posterNickname({ nickname, showNickname: showNick }));
    const fitsOf = (p: RecapPhoto) => posterFits({ photo: p, text, nickname, showNickname: showNick }, measure);
    // Decided once, with the sentence the page opened on, so the photo never jumps on its own.
    const [opening] = useState(() => {
        const app = openingPhoto(appPick(recap), (p) => fitsOf(p).fit);
        const first = poster.chosen.photo ? base.photo : app;
        return { app, layout: (fitsOf(first).fit.coversFace ? 'paper' : 'full') as PosterLayout };
    });
    const [layout, setLayout] = useState<PosterLayout>(opening.layout);
    const shownPhoto = override?.photo ?? awaiting?.held ?? (poster.chosen.photo ? base.photo : opening.app);
    const { fit, paper } = useMemo(
        () => posterFits({ photo: shownPhoto, text, nickname, showNickname: showNick }, measure),
        [shownPhoto, text, nickname, showNick, measure],
    );
    const frost = useFrosted(shownPhoto.media_url, blur);

    const log = (phase: Parameters<typeof logRecapPoster>[0], extra: Parameters<typeof logRecapPoster>[1] = {}) =>
        logRecapPoster(phase, { ...extra, member_id: memberId });

    // Mount: the heading takes focus; `open` once (StrictMode runs effects twice).
    const opened = useRef(false);
    useEffect(() => {
        headingRef.current?.focus();
        if (opened.current) return;
        opened.current = true;
        logRecapPoster('open', { surface, member_id: live.current.memberId });
    // On mount only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // `layout` whenever the placement shown changes (the first one included).
    const layoutReason = layout === 'paper' ? 'paper' : fitReason(fit);
    const layoutSize = layout === 'paper' ? paper.size : fit.size;
    const loggedLayout = useRef('');
    useEffect(() => {
        const key = `${layoutReason}:${layoutSize}`;
        if (loggedLayout.current === key) return;
        loggedLayout.current = key;
        logRecapPoster('layout', { reason: layoutReason, size: layoutSize, member_id: live.current.memberId });
    }, [layoutReason, layoutSize]);

    // A photo that cannot be frosted: once per photo.
    const blurFailed = useRef(new Set<string>());
    useEffect(() => {
        if (!blur || frost.status !== 'failed') return;
        const key = photoKey(shownPhoto);
        if (blurFailed.current.has(key)) return;
        blurFailed.current.add(key);
        logRecapPoster('blur_failed', { member_id: live.current.memberId });
    }, [blur, frost.status, shownPhoto]);

    /** Start a photo wait, or end it (`outcome` logged once, with the retries it used). */
    function beginWait(next: Awaiting) {
        retries.current = 0;
        awaitingRef.current = next;
        setAwaiting(next);
    }
    function endWait(outcome?: 'settled' | 'gave_up') {
        if (awaitingRef.current && outcome) {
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
        setError('choice');
        setOverride(null);
        endWait();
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
        setError((e) => (e === 'choice' ? null : e));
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
        endWait(!carried ? undefined : analysing ? 'gave_up' : 'settled');
    // Decided when a payload arrives, never when the pick itself sets `awaiting`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [recap]);

    // Unmount: no refetch ever again; a press still waiting for its debounce is written now.
    useEffect(() => () => {
        seq.current += 1;
        clearTimeout(timer.current);
        clearTimeout(retryTimer.current);
        refetching.current?.abort();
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

    const other = nextSentence(poster.sentences, shownSentence);
    const otherPhoto = nextPhoto(poster.photos, shownPhoto);
    const canSwapPhoto = !samePhoto(otherPhoto, shownPhoto);

    const anotherSentence = () => {
        if (!other) return;
        log('swap', { reason: 'sentence' });
        commit({ ...draft, sentence: other }, { sentence: other });
    };
    const anotherPhoto = () => {
        if (!canSwapPhoto) return;
        log('swap', { reason: 'photo' });
        commit({ ...draft, photo: otherPhoto }, { photo: otherPhoto });
    };
    const reset = () => {
        log('reset');
        commit({ photo: null, sentence: null }, {});
        setOverride(null);
        endWait();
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
    useImperativeHandle(pickRef, () => ({ pickPhoto, pickSentence }));

    const leave = (then: () => void) => {
        log('close');
        then();
    };
    // Esc goes back, unless a dialog is open (it owns Esc).
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== 'Escape' || e.defaultPrevented) return;
            if (document.querySelector('[aria-modal="true"]')) return;
            e.preventDefault();
            logRecapPoster('close', { member_id: live.current.memberId });
            live.current.onBack();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, []);

    const shareVersion = () => {
        setBlur(true);
        setShowNick(false);
    };

    // Font fallbacks are logged once per code for the visit.
    const fontLogged = useRef(new Set<string>());
    async function save() {
        // Save clears only its own lines: a standing choice failure stays until a press or Reset.
        setError((e) => (e === 'choice' ? e : null));
        const node = exportRef.current;
        if (!node) {
            log('save_failed', { reason: 'render_failed', error_code: 'no_node' });
            setError('render');
            return;
        }
        setSaving(true);
        try {
            // Never capture an empty box: the export copy's picture is decoded first.
            const img = node.querySelector('img');
            if (img && typeof img.decode === 'function') await img.decode().catch(() => undefined);
            let canvas: HTMLCanvasElement;
            try {
                const r = await renderToCanvas(node, { width: POSTER_EXPORT_WIDTH });
                for (const f of r.fontFallbacks) {
                    if (fontLogged.current.has(f)) continue;
                    fontLogged.current.add(f);
                    log('font_fallback', {
                        fallback: f,
                        ...(f === 'font_truncated' && r.fontTruncation ? { count: r.fontTruncation.needed, dropped: r.fontTruncation.truncated } : {}),
                    });
                }
                canvas = r.canvas;
            } catch {
                log('save_failed', { reason: 'render_failed' });
                setError('render');
                return;
            }
            let blob: Blob;
            try {
                blob = await canvasToPng(canvas);
            } catch {
                log('save_failed', { reason: 'encode_failed' });
                setError('render');
                return;
            }
            try {
                const { outcome } = await savePng(blob, `SakaDesk ${recap.year} ${recap.member.name}.png`);
                log('save', { outcome });
            } catch (e) {
                const code = e instanceof SaveError ? e.code : 'export_network';
                if (code === 'export_cancelled') return;
                log('save_failed', { reason: 'write_failed', error_code: code });
                setError('write');
            }
        } finally {
            setSaving(false);
        }
    }

    const photoAt = counterIndex(poster.photos, shownPhoto, samePhoto);
    const sentenceAt = counterIndex(poster.sentences, shownSentence, sameSentence);
    const counter = t('recap.poster.counter', {
        photo: photoAt === null ? t('recap.poster.counterPhotoPick') : t('recap.poster.counterPhoto', { index: photoAt, total: poster.photos.length }),
        sentence: sentenceAt === null
            ? t('recap.poster.counterSentencePick')
            : t('recap.poster.counterSentence', { index: sentenceAt, total: poster.sentences.length }),
    });
    const note = layout !== 'full' ? null : fit.coversFace ? 'coversFace' : fit.mode === 'horizontal' ? 'horizontal' : null;
    const saveHeld = blur && frost.status === 'pending'
        ? t('recap.poster.preparingBlur')
        : blur && frost.status === 'failed' ? t('recap.poster.blurUnavailable') : undefined;
    const chosen = poster.chosen.sentence || poster.chosen.photo;

    const view = {
        layout,
        photo: shownPhoto,
        date: shownSentence.date,
        phraseCount: shownSentence.message_id === null ? base.phraseCount : null,
        year: recap.year,
        serviceId: service,
        memberName: recap.member.name,
        nickname,
        showNickname: showNick,
        blur,
        frosted: frost.url,
        weekly: poster.weekly,
        fit,
        paper,
    };

    return (
        <section aria-labelledby={headingId} data-testid="poster-page" className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-6">
            <h2 id={headingId} tabIndex={-1} ref={headingRef} className="font-display text-heading text-primary outline-none">{t('recap.poster.heading')}</h2>
            <div className="flex flex-col gap-6 md:min-h-0 md:flex-1 md:flex-row">
                {/* The preview column: its content box (the padding holds the photo's wait line) sets the scale. */}
                <div ref={previewBox} className="relative flex shrink-0 items-start justify-center pb-8 md:min-h-0 md:flex-1">
                    <figure aria-label={t('recap.poster.previewLabel')} className="relative">
                        <div
                            data-testid="poster-preview"
                            className="overflow-hidden rounded-recap-poster shadow-recap-card forced-colors:outline forced-colors:outline-1"
                            style={{ width: POSTER.W * scale, height: POSTER.H * scale }}
                        >
                            <div style={{ transform: `scale(${scale})`, transformOrigin: 'top left' }}>
                                <PosterView {...view} />
                            </div>
                        </div>
                        {awaiting && (
                            <StatusBlock
                                kind="loading"
                                variant="inline"
                                surface="recap_poster_photo"
                                label={t('recap.poster.preparingPhoto')}
                                className="absolute left-0 right-0 top-full mt-2 justify-center"
                            />
                        )}
                    </figure>
                </div>

                <div className="flex w-full max-w-sm flex-col gap-4">
                    <div role="group" aria-labelledby={layoutLabelId} className="flex flex-col gap-2">
                        <span id={layoutLabelId} className="text-small font-semibold text-primary">{t('recap.poster.layoutLabel')}</span>
                        <div className="grid grid-cols-2 gap-3">
                            <div className="flex flex-col items-start gap-1">
                                <Pill selected={layout === 'full'} aria-describedby={fullCaptionId} onClick={() => setLayout('full')}>
                                    {t('recap.poster.layoutFull')}
                                </Pill>
                                <p id={fullCaptionId} className="text-caption text-secondary">{t('recap.poster.layoutFullCaption')}</p>
                            </div>
                            <div className="flex flex-col items-start gap-1">
                                <Pill selected={layout === 'paper'} aria-describedby={paperCaptionId} onClick={() => setLayout('paper')}>
                                    {t('recap.poster.layoutPaper')}
                                </Pill>
                                <p id={paperCaptionId} className="text-caption text-secondary">{t('recap.poster.layoutPaperCaption')}</p>
                            </div>
                        </div>
                    </div>

                    <div className="flex flex-wrap gap-2">
                        <Button
                            variant="secondary"
                            size="sm"
                            onClick={anotherSentence}
                            disabledReason={other ? undefined : t('recap.poster.noOtherSentence')}
                        >
                            {t('recap.poster.anotherSentence')}
                        </Button>
                        <Button
                            variant="secondary"
                            size="sm"
                            onClick={anotherPhoto}
                            disabledReason={canSwapPhoto ? undefined : t('recap.poster.noOtherPhoto')}
                        >
                            {t('recap.poster.anotherPhoto')}
                        </Button>
                    </div>

                    <div className="flex flex-col gap-1">
                        <p data-testid="poster-status" aria-live="polite" className="text-small text-secondary">{counter}</p>
                        {note === 'horizontal' && <p className="text-small text-secondary">{t('recap.poster.noteHorizontal')}</p>}
                        {note === 'coversFace' && (
                            <div className="flex flex-col items-start gap-1">
                                <p className="text-small text-secondary">{t('recap.poster.noteCoversFace')}</p>
                                <Button variant="ghost" size="sm" onClick={() => setLayout('paper')}>{t('recap.poster.usePaper')}</Button>
                            </div>
                        )}
                    </div>

                    <div className="flex flex-col gap-3">
                        {/* A label row (as DayView's): clicking the text toggles the switch; its aria-label stays the name. */}
                        <label className="flex items-center justify-between gap-3">
                            <span aria-hidden="true" className="text-body text-primary">{t('recap.poster.blur')}</span>
                            <Switch aria-label={t('recap.poster.blur')} checked={blur} onCheckedChange={setBlur} />
                        </label>
                        <label className="flex items-center justify-between gap-3">
                            <span aria-hidden="true" className="text-body text-primary">{t('recap.poster.showNickname')}</span>
                            <Switch aria-label={t('recap.poster.showNickname')} checked={showNick} onCheckedChange={setShowNick} />
                        </label>
                    </div>

                    <div className="flex flex-col items-start gap-1">
                        <Button variant="secondary" size="sm" aria-describedby={shareHintId} onClick={shareVersion}>{t('recap.poster.shareVersion')}</Button>
                        <p id={shareHintId} className="text-caption text-secondary">{t('recap.poster.shareVersionHint')}</p>
                    </div>

                    {!blur && <p data-testid="poster-original-notice" className="text-small text-secondary">{t('recap.poster.originalNotice')}</p>}

                    <div className="flex flex-col items-start gap-2">
                        <Button variant="primary" loading={saving} disabledReason={saveHeld} onClick={() => { void save(); }}>
                            {t('recap.poster.save')}
                        </Button>
                        {/* Why Save is held, on screen beside it (DESIGN_SYSTEM: a blocked action names its wait) and
                            announced when it happens: a polite live region, always mounted, empty while Save is free. */}
                        <p data-testid="poster-save-held" role="status" aria-live="polite" className="text-small text-secondary">{saveHeld ?? ''}</p>
                        {chosen && <Button variant="ghost" onClick={reset}>{t('recap.poster.reset')}</Button>}
                    </div>

                    <div className="flex flex-wrap gap-2">
                        <Button variant="secondary" onClick={() => leave(onWatchAgain)}>{t('recap.poster.watchAgain')}</Button>
                        <Button variant="ghost" onClick={() => leave(onBack)}>{t('recap.poster.backToList')}</Button>
                    </div>

                    {error && (
                        <p data-testid="poster-error" role="alert" aria-live="assertive" className="text-small text-status-danger">{t(ERROR_KEY[error])}</p>
                    )}
                </div>
            </div>

            {createPortal(
                <div
                    aria-hidden="true"
                    data-testid="poster-export"
                    className="pointer-events-none fixed left-[-10000px] top-0"
                    style={groupScopeStyle(serviceGroupId(service))}
                >
                    <PosterView ref={exportRef} {...view} />
                </div>,
                document.body,
            )}
        </section>
    );
};
