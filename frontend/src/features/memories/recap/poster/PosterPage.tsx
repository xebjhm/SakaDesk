/**
 * The year poster page (spec §8, R4 decisions §2 and §5): the end of the story (or the cover's
 * Poster) opens it. Its heading, then the scaled poster preview and its controls side by side from
 * the `md` breakpoint, below the app's 960 px minimum window (one scrolling column below it), all
 * three bounded (`max-w-5xl`) and centred as one group; the preview grows up to 1.25× where its
 * box allows (`usePosterScale`): the layout switch (Full-bleed / Paper, each with its caption),
 * Another sentence / Another photo / Pick…, a counter of where the shown sentence and photo sit in
 * the payload's lists ("your pick" outside them) with the placement note (both in one polite live
 * region), the Blur and Show my nickname switches, the Share version preset (blur on, nickname
 * off), the line about her original photo while blur is off, Save (the page's one primary), Reset
 * to the app's pick (only with a choice), Watch again and Back to the list. Esc goes back unless
 * something else owns it (the player's key guard, `keyIsOurs`: a dialog, a menu, a field, a held
 * key). When Reset or Use paper removes itself while focused, or Use paper leaves while focused
 * without its own press (a reverted write), focus moves to the first enabled action of the swaps'
 * row.
 *
 * A fan with no nickname (`nicknameFallback`) is drawn with the story's fallback word, on the
 * share version too (nothing private to mask), without the foot's "with" line; the Show my
 * nickname switch and the nickname part of the Share version hint are not shown.
 *
 * The payload stays the only source of truth. What the page shows of the fan's choice, and how a
 * press is stored (debounced writes, latest press wins, a timed-out write decided by the refetched
 * payload, a picked photo waiting for its face, flush, the unmount rule), is the choice machine's:
 * `usePosterChoice.ts`, whose doc states its rules. The page holds the photo the fan has not
 * chosen (decided once, on open), the layout, the toggles, the frost, saving and the markup.
 * "Pick…" (in the row of the two swaps) opens `PosterPicker`, whose choices go straight to the
 * machine's `pickPhoto` / `pickSentence`; the dialog shows her sentences with the nickname the
 * poster draws (`posterNickname`), so the share version masks them there too.
 *
 * Watch again with a press not yet in the payload (the latest one, or an earlier stored one the
 * payload never showed) waits for the latest write (`flush`; the button shows
 * its spinner): stored, the page asks `RecapEntry` to reload the member payload before the story
 * plays (`onWatchAgain(true)`); failed, the page stays with its error line.
 *
 * The fits come from one `posterFits` call per photo with one measurer (`useMeasure`), and one
 * frosted copy (`useFrosted`) goes to both posters: the scaled preview and the unscaled export
 * copy, mounted in a portal on `document.body` (`aria-hidden`, outside any transformed ancestor,
 * with the group's colours). Save renders that copy to a 1080 × 1350 PNG named
 * `SakaDesk {year} {name}.png`; it is held while a frost is pending, a picked photo is still
 * being prepared, or her phrase is shown before the payload holds its count (Reset in phrase
 * mode), refused when the photo cannot be frosted (the original is never saved in its place) and
 * refused when the photo cannot be decoded or read (never a poster without her photo; its own
 * line asks for another photo and goes when one is shown). A save
 * still running when the page ends (Back, Esc, the app's navigation) is cancelled: nothing is
 * handed to the WebView afterwards, and its `save` line says `cancelled`.
 * From the press until the save (or Watch again's wait) ends, every control that changes what the
 * poster shows is held, with the reason named for assistive tech. Every decision, failure and skip
 * leaves a `recap_poster` breadcrumb with ids, codes, counts and booleans only; `close` is logged
 * once however the page ends (app navigation and a year change included).
 *
 * The poster draws her sentence whole or not in that layout: when the paper layout cannot hold it
 * (`paper.fits`), full-bleed is drawn whatever `layout` says (`shownLayout`; the preview, the export
 * copy, the note and the log read the layout drawn), the Paper pill is held with its own reason,
 * the Full-bleed pill shows as selected and Use paper is not offered. `layout` keeps the fan's
 * choice, so a sentence that fits brings it back. The page opens in paper for a covered face only
 * when paper holds the opening sentence. The Paper pill's reason is also a line of the status
 * region, shown once, while paper cannot hold the sentence and the fan has Paper selected (after
 * the rows' note, if any) or her face is covered (in place of the line that recommends paper).
 * Each refusal leaves one `layout` line when it starts: `paper_unfit` (paper refused or not
 * offered for the length, on open too), `text_unfit` (not even the full-bleed rows hold it).
 */
import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from '../../../../i18n';
import { Button, Pill, StatusBlock, Switch } from '../../../../design/primitives';
import { groupScopeStyle } from '../../../../design/groupScope';
import { serviceGroupId } from '../../../../config/serviceGroup';
import { logRecapPoster } from '../../memoriesLog';
import type { RecapPayload, RecapPhoto } from '../api';
import { ImageUnreadableError, POSTER_EXPORT_WIDTH, SaveError, canvasToPng, renderToCanvas, savePng } from '../posterImage';
import { keyIsOurs } from '../recapKeys';
import { safeMemberId } from '../safeMemberId';
import { POSTER, fitReason } from './fitPoster';
import { posterFits, posterNickname, shownLayout, type PosterLayout } from './posterFits';
import { counterIndex, nextPhoto, nextSentence, openingPhoto, samePhoto, sameSentence, slideSentence } from './posterSelect';
import { PosterPicker } from './PosterPicker';
import { PosterView } from './PosterView';
import { useFrosted } from './useFrosted';
import { useMeasure } from './useMeasure';
import { usePosterChoice } from './usePosterChoice';
import { usePosterScale } from './usePosterScale';

// The choice machine's timings, importable from the page as before.
export { AWAIT_RETRIES, AWAIT_RETRY_MS, CHOICE_DEBOUNCE_MS } from './usePosterChoice';

export type PosterSurface = 'end' | 'cover';

export interface PosterPageProps {
    /** The member's recap; its `poster` is not null. */
    recap: RecapPayload;
    service: string;
    memberPath: string;
    /** The word drawn for the fan: their nickname, or the story's fallback word (`nicknameFallback`). */
    nickname: string;
    /** The fan set no nickname: `nickname` is the fallback word. */
    nicknameFallback?: boolean;
    surface: PosterSurface;
    /** Commit a refetched payload to `RecapEntry`'s member load. */
    onRecap: (next: RecapPayload) => void;
    /** Play the story again; `reload`: the member payload lacks a stored press, load it first. */
    onWatchAgain: (reload: boolean) => void;
    /** `RecapEntry`'s way back: the member list, with focus on her row. */
    onBack: () => void;
}

type PageError = 'render' | 'write' | 'photo' | 'choice' | 'choiceUnconfirmed';

const ERROR_KEY: Record<PageError, string> = {
    render: 'recap.poster.saveFailedRender',
    write: 'recap.poster.saveFailedWrite',
    photo: 'recap.poster.saveFailedPhoto',
    choice: 'recap.poster.choiceFailed',
    choiceUnconfirmed: 'recap.poster.choiceUnconfirmed',
};

/** The two lines a choice write leaves standing until the next press or Reset. */
const isChoiceError = (e: PageError | null): boolean => e === 'choice' || e === 'choiceUnconfirmed';

/** `r` as if no photo were chosen: the app's own opening photo is read from it. */
const appPick = (r: RecapPayload): RecapPayload => ({ ...r, poster: { ...r.poster!, chosen: { ...r.poster!.chosen, photo: false } } });

const photoKey = (p: RecapPhoto) => `${p.member_path}\u0000${p.message_id}`;

export const PosterPage: React.FC<PosterPageProps> = ({
    recap, service, memberPath, nickname, nicknameFallback = false, surface, onRecap, onWatchAgain, onBack,
}) => {
    const { t } = useTranslation();
    const headingId = useId();
    const layoutLabelId = useId();
    const fullCaptionId = useId();
    const paperCaptionId = useId();
    const shareHintId = useId();
    const sectionRef = useRef<HTMLElement>(null);
    const headingRef = useRef<HTMLHeadingElement>(null);
    const actionsRef = useRef<HTMLDivElement>(null);
    const previewBox = useRef<HTMLDivElement>(null);
    const exportRef = useRef<HTMLDivElement>(null);
    const scale = usePosterScale(previewBox);
    const poster = recap.poster!;
    const memberId = safeMemberId(recap.member.id);

    const [blur, setBlur] = useState(false);
    const [showNick, setShowNick] = useState(true);
    const [saving, setSaving] = useState(false);
    // Watch again is waiting for the latest press's write.
    const [leaving, setLeaving] = useState(false);
    const [error, setError] = useState<PageError | null>(null);
    const [picking, setPicking] = useState(false);

    // What the window listener reads (the props of the latest render).
    const live = useRef({ onBack, memberId });
    useEffect(() => { live.current = { onBack, memberId }; });
    const nick = { nickname, showNickname: showNick, nicknameFallback };
    // What is shown comes from the choice machine; the photo the fan has not chosen is decided once
    // here, with the sentence the page opened on, so it never jumps on its own.
    const measure = useMeasure(posterNickname(nick));
    const [opening] = useState(() => {
        const base = slideSentence(recap);
        const fitsOf = (p: RecapPhoto) => posterFits({ photo: p, text: base.sentence.text, ...nick }, measure);
        const app = openingPhoto(appPick(recap), (p) => fitsOf(p).fit);
        const first = poster.chosen.photo ? base.photo : app;
        // Paper when her words would cover her face, but only while paper holds the sentence whole.
        const firstFits = fitsOf(first);
        const wanted: PosterLayout = firstFits.fit.coversFace ? 'paper' : 'full';
        return { app, layout: shownLayout(wanted, firstFits.paper) };
    });
    const choice = usePosterChoice({
        recap, service, memberPath, onRecap, appPhoto: opening.app,
        onChoiceError: (error) => setError((e) => (error ? (error === 'unconfirmed' ? 'choiceUnconfirmed' : 'choice') : isChoiceError(e) ? null : e)),
    });
    const { shownSentence, shownPhoto } = choice;
    const base = slideSentence(recap);
    const text = shownSentence.text;
    const [layout, setLayout] = useState<PosterLayout>(opening.layout);
    const { fit, paper } = useMemo(
        () => posterFits({ photo: shownPhoto, text, nickname, showNickname: showNick, nicknameFallback }, measure),
        [shownPhoto, text, nickname, showNick, nicknameFallback, measure],
    );
    // The layout drawn: the fan's, but paper only while it holds the sentence whole. `layout` itself
    // is never overwritten, so a shorter sentence brings the fan's layout back.
    const shown = shownLayout(layout, paper);
    const frost = useFrosted(shownPhoto.media_url, blur);
    // The photo line is about the photo on screen: it goes when another one is shown.
    const shownPhotoKey = photoKey(shownPhoto);
    useEffect(() => { setError((e) => (e === 'photo' ? null : e)); }, [shownPhotoKey]);

    const log = (phase: Parameters<typeof logRecapPoster>[0], extra: Parameters<typeof logRecapPoster>[1] = {}) =>
        logRecapPoster(phase, { ...extra, member_id: memberId });

    // `close` exactly once per visit, however the page ends. Unmount (app navigation, a year
    // change) logs it in a microtask, after StrictMode's simulated remount has had its chance to
    // cancel it, so that simulated unmount logs nothing.
    const closed = useRef(false);
    const unmounting = useRef(false);
    // The save in flight (its abort handle and the variant being saved), or null. A save ends with
    // the page: `logClose` aborts it and logs it `cancelled`, and nothing reaches the WebView after.
    const saveRun = useRef<{ controller: AbortController; variant: { blur: boolean; nickname_shown: boolean } } | null>(null);
    const logClose = () => {
        if (closed.current) return;
        closed.current = true;
        const run = saveRun.current;
        if (run) {
            run.controller.abort();
            logRecapPoster('save', { outcome: 'cancelled', ...run.variant, member_id: live.current.memberId });
        }
        logRecapPoster('close', { member_id: live.current.memberId });
    };

    // Mount: the heading takes focus; `open` once (StrictMode runs effects twice).
    const opened = useRef(false);
    useEffect(() => {
        unmounting.current = false;
        headingRef.current?.focus();
        if (!opened.current) {
            opened.current = true;
            logRecapPoster('open', { surface, member_id: live.current.memberId });
        }
        return () => {
            unmounting.current = true;
            queueMicrotask(() => { if (unmounting.current) logClose(); });
        };
    // On mount only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // `layout` whenever the placement shown changes (the first one included).
    const layoutReason = shown === 'paper' ? 'paper' : fitReason(fit);
    const layoutSize = shown === 'paper' ? paper.size : fit.size;
    const loggedLayout = useRef('');
    useEffect(() => {
        const key = `${layoutReason}:${layoutSize}`;
        if (loggedLayout.current === key) return;
        loggedLayout.current = key;
        logRecapPoster('layout', { reason: layoutReason, size: layoutSize, member_id: live.current.memberId });
    }, [layoutReason, layoutSize]);

    // What the fits refused, once each time it starts: the paper layout for a sentence it cannot hold
    // (`paper_unfit`): full-bleed drawn in place of the paper layout the fan chose, or her face
    // covered in full-bleed where paper would have been the way out (on open too, when the page
    // would have opened in paper); and a sentence not even the full-bleed rows hold (`text_unfit`).
    const paperRefused = layout !== shown || (shown === 'full' && fit.coversFace && !paper.fits);
    const textUnfit = shown === 'full' && !fit.fits;
    const loggedUnfit = useRef({ paper: false, text: false });
    useEffect(() => {
        const was = loggedUnfit.current;
        loggedUnfit.current = { paper: paperRefused, text: textUnfit };
        if (paperRefused && !was.paper) logRecapPoster('layout', { reason: 'paper_unfit', member_id: live.current.memberId });
        if (textUnfit && !was.text) logRecapPoster('layout', { reason: 'text_unfit', size: fit.size, member_id: live.current.memberId });
    // `fit.size` is read when the refusal starts, not followed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [paperRefused, textUnfit]);

    // A photo that cannot be frosted: once per photo.
    const blurFailed = useRef(new Set<string>());
    useEffect(() => {
        if (!blur || frost.status !== 'failed') return;
        const key = photoKey(shownPhoto);
        if (blurFailed.current.has(key)) return;
        blurFailed.current.add(key);
        logRecapPoster('blur_failed', { member_id: live.current.memberId });
    }, [blur, frost.status, shownPhoto]);

    // A photo that cannot be loaded on screen: once per photo (both copies report it).
    const photoFailed = useRef(new Set<string>());
    const onPhotoError = () => {
        const key = photoKey(shownPhoto);
        if (photoFailed.current.has(key)) return;
        photoFailed.current.add(key);
        log('photo_error', { error_code: 'load_failed' });
    };

    const other = nextSentence(poster.sentences, choice.shownSentence);
    const otherPhoto = nextPhoto(poster.photos, shownPhoto);
    const canSwapPhoto = !samePhoto(otherPhoto, shownPhoto);
    const anotherSentence = () => { if (other) choice.swapSentence(other); };
    const anotherPhoto = () => { if (canSwapPhoto) choice.swapPhoto(otherPhoto); };
    const { pickPhoto, pickSentence } = choice;

    // Reset and "Use paper" remove their own button: focus then moves to the first enabled action
    // of the swaps' row (one rule for both).
    const refocus = useRef(false);
    /** Before a press that removes the pressed button: remember whether focus was on it. */
    const keepFocus = () => {
        const active = document.activeElement;
        refocus.current = active !== null && active.closest('[data-poster-reset], [data-poster-use-paper]') !== null;
    };
    const reset = () => {
        keepFocus();
        choice.reset();
    };
    const toPaper = () => {
        keepFocus();
        setLayout('paper');
    };
    // "Use paper" can also leave while it holds focus without its own press (a failed write reverts to
    // a sentence paper cannot hold, or to a photo her text no longer covers): the same rule then.
    const usePaperNode = useRef<HTMLButtonElement | null>(null);
    const usePaperRef = useCallback((el: HTMLButtonElement | null) => {
        // Detached while still in the document: focus on it now is focus about to be lost.
        if (el === null && usePaperNode.current !== null && document.activeElement === usePaperNode.current) refocus.current = true;
        usePaperNode.current = el;
    }, []);
    useEffect(() => {
        if (!refocus.current) return;
        refocus.current = false;
        const active = document.activeElement;
        if (active && active !== document.body && document.contains(active)) return;
        const buttons = Array.from(actionsRef.current?.querySelectorAll<HTMLButtonElement>('button') ?? []);
        (buttons.find((b) => b.getAttribute('aria-disabled') !== 'true' && !b.disabled) ?? buttons[0])?.focus();
    });

    const leave = (then: () => void) => {
        logClose();
        then();
    };
    // Esc goes back, unless something else owns it (the player's guard: a dialog, a menu, a field, a held key).
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== 'Escape' || !keyIsOurs(e, sectionRef.current)) return;
            e.preventDefault();
            logClose();
            live.current.onBack();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, []);

    // Watch again: a press not yet in the payload is stored first (and the payload reloaded).
    const watchAgain = async () => {
        setLeaving(true);
        const result = await choice.flush();
        // The page ended meanwhile (Back, Esc, the app's navigation): nothing more to do.
        if (closed.current) return;
        if (result === 'failed') {
            setLeaving(false);
            return;
        }
        leave(() => onWatchAgain(result === 'stored'));
    };

    const shareVersion = () => {
        setBlur(true);
        setShowNick(false);
    };

    // Font fallbacks are logged once per code for the visit.
    const fontLogged = useRef(new Set<string>());
    async function save() {
        // Save clears only its own lines: a standing choice failure stays until a press or Reset.
        setError((e) => (isChoiceError(e) ? e : null));
        const node = exportRef.current;
        if (!node) {
            log('save_failed', { reason: 'render_failed', error_code: 'no_node' });
            setError('render');
            return;
        }
        // The variant saved, as booleans (never the nickname itself).
        const variant = { blur, nickname_shown: !nicknameFallback && showNick };
        // Never a poster without her photo: none drawn (no file) is refused like an unreadable one,
        // with the line that says so (trying again cannot help; another photo can).
        if (!node.querySelector('img')) {
            log('save_failed', { reason: 'photo_unreadable', ...variant });
            setError('photo');
            return;
        }
        const run = { controller: new AbortController(), variant };
        saveRun.current = run;
        // The page ended (Back, Esc, the app's navigation): already logged, nothing more to do or say.
        const ended = () => run.controller.signal.aborted;
        setSaving(true);
        try {
            let canvas: HTMLCanvasElement;
            try {
                const r = await renderToCanvas(node, { width: POSTER_EXPORT_WIDTH, requireImages: true });
                if (ended()) return;
                for (const f of r.fontFallbacks) {
                    if (fontLogged.current.has(f)) continue;
                    fontLogged.current.add(f);
                    log('font_fallback', {
                        fallback: f,
                        ...(f === 'font_truncated' && r.fontTruncation ? { count: r.fontTruncation.needed, dropped: r.fontTruncation.truncated } : {}),
                    });
                }
                canvas = r.canvas;
            } catch (e) {
                if (ended()) return;
                const unreadable = e instanceof ImageUnreadableError;
                log('save_failed', { reason: unreadable ? 'photo_unreadable' : 'render_failed', ...variant });
                setError(unreadable ? 'photo' : 'render');
                return;
            }
            let blob: Blob;
            try {
                blob = await canvasToPng(canvas);
            } catch {
                if (ended()) return;
                log('save_failed', { reason: 'encode_failed', ...variant });
                setError('render');
                return;
            }
            if (ended()) return;
            try {
                const { outcome } = await savePng(blob, `SakaDesk ${recap.year} ${recap.member.name}.png`, undefined, run.controller.signal);
                log('save', { outcome, ...variant });
            } catch (e) {
                if (ended()) return;
                const code = e instanceof SaveError ? e.code : 'export_network';
                log('save_failed', { reason: 'write_failed', error_code: code, ...variant });
                setError('write');
            }
        } finally {
            if (saveRun.current === run) saveRun.current = null;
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
    const note = shown !== 'full' ? null : fit.coversFace ? 'coversFace' : fit.mode === 'horizontal' ? 'horizontal' : null;
    // From Save's press (or Watch again's wait) until it ends, nothing may change what the poster shows.
    const held = saving ? t('recap.poster.heldSaving') : leaving ? t('recap.poster.heldStoring') : undefined;
    // The Paper pill's own hold: the sentence is too long for that layout. A save's reason comes first.
    const paperHeld = paper.fits ? undefined : t('recap.poster.paperTooLong');
    // Why paper is not drawn, as a line of the status region (once): when the fan selected Paper and it
    // is refused, and when her face is covered and paper cannot be offered (in place of the line that
    // recommends it).
    const paperReasonLine = !paper.fits && (layout !== shown || note === 'coversFace');
    // Her phrase is on the poster and the payload does not hold its count yet (Reset in phrase
    // mode, or a press after it): the count line is part of the poster, so Save waits for the
    // payload. Released when it is adopted, when a failed write reverts, or when the refetch fails
    // (the page then shows her phrase without a count, and that is what Save draws).
    const countPending = choice.settling && shownSentence.message_id === null && base.phraseCount === null;
    const saveHeld = leaving
        ? t('recap.poster.heldStoring')
        : choice.awaiting
            ? t('recap.poster.preparingPhoto')
            : countPending
                ? t('recap.poster.heldStoring')
                : blur && frost.status === 'pending'
                    ? t('recap.poster.preparingBlur')
                    : blur && frost.status === 'failed' ? t('recap.poster.blurUnavailable') : undefined;
    // The live region beside Save repeats its reason, except a photo's wait: the preview's own
    // "Preparing this photo…" line already shows and announces that one.
    const saveHeldLine = saveHeld === t('recap.poster.preparingPhoto') ? '' : saveHeld ?? '';

    const view = {
        layout: shown,
        photo: shownPhoto,
        date: shownSentence.date,
        phraseCount: shownSentence.message_id === null ? base.phraseCount : null,
        year: recap.year,
        serviceId: service,
        memberName: recap.member.name,
        nickname,
        showNickname: showNick,
        nicknameFallback,
        blur,
        frosted: frost.url,
        weekly: poster.weekly,
        fit,
        paper,
        onPhotoError,
    };

    return (
        <section ref={sectionRef} aria-labelledby={headingId} data-testid="poster-page" className="flex min-h-0 flex-1 flex-col overflow-y-auto p-6">
            {/* One group at every width: the heading and the two columns, bounded and centred together. */}
            <div data-testid="poster-page-body" className="mx-auto flex w-full max-w-5xl flex-col gap-6 md:min-h-0 md:flex-1">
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
                            {choice.awaiting && (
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
                                    <Pill selected={shown === 'full'} aria-describedby={fullCaptionId} disabledReason={held} onClick={() => setLayout('full')}>
                                        {t('recap.poster.layoutFull')}
                                    </Pill>
                                    <p id={fullCaptionId} className="text-caption text-secondary">{t('recap.poster.layoutFullCaption')}</p>
                                </div>
                                <div className="flex flex-col items-start gap-1">
                                    <Pill selected={shown === 'paper'} aria-describedby={paperCaptionId} disabledReason={held ?? paperHeld} onClick={() => setLayout('paper')}>
                                        {t('recap.poster.layoutPaper')}
                                    </Pill>
                                    <p id={paperCaptionId} className="text-caption text-secondary">{t('recap.poster.layoutPaperCaption')}</p>
                                </div>
                            </div>
                        </div>

                        <div ref={actionsRef} className="flex flex-wrap gap-2">
                            <Button
                                variant="secondary"
                                size="sm"
                                onClick={anotherSentence}
                                disabledReason={held ?? (other ? undefined : t('recap.poster.noOtherSentence'))}
                            >
                                {t('recap.poster.anotherSentence')}
                            </Button>
                            <Button
                                variant="secondary"
                                size="sm"
                                onClick={anotherPhoto}
                                disabledReason={held ?? (canSwapPhoto ? undefined : t('recap.poster.noOtherPhoto'))}
                            >
                                {t('recap.poster.anotherPhoto')}
                            </Button>
                            <Button variant="secondary" size="sm" data-testid="poster-pick" disabledReason={held} onClick={() => setPicking(true)}>
                                {t('recap.poster.pick')}
                            </Button>
                        </div>

                        <div className="flex flex-col gap-1">
                            {/* The counter and the placement note are announced when they change. */}
                            <div data-testid="poster-status-region" aria-live="polite" className="flex flex-col gap-1">
                                <p data-testid="poster-status" className="text-small text-secondary">{counter}</p>
                                {note === 'horizontal' && <p className="text-small text-secondary">{t('recap.poster.noteHorizontal')}</p>}
                                {note === 'coversFace' && paper.fits && <p className="text-small text-secondary">{t('recap.poster.noteCoversFace')}</p>}
                                {/* The Paper pill's own reason, shown: in place of the covers-face line, or after the note. */}
                                {paperReasonLine && <p className="text-small text-secondary">{t('recap.poster.paperTooLong')}</p>}
                            </div>
                            {note === 'coversFace' && paper.fits && (
                                <div className="flex flex-col items-start">
                                    <Button ref={usePaperRef} variant="ghost" size="sm" data-poster-use-paper="" disabledReason={held} onClick={toPaper}>{t('recap.poster.usePaper')}</Button>
                                </div>
                            )}
                        </div>

                        <div className="flex flex-col gap-3">
                            {/* A label row (as DayView's): clicking the text toggles the switch; its aria-label stays the name. */}
                            <label className="flex items-center justify-between gap-3">
                                <span aria-hidden="true" className="text-body text-primary">{t('recap.poster.blur')}</span>
                                <Switch aria-label={t('recap.poster.blur')} disabledReason={held} checked={blur} onCheckedChange={setBlur} />
                            </label>
                            {!nicknameFallback && (
                                <label className="flex items-center justify-between gap-3">
                                    <span aria-hidden="true" className="text-body text-primary">{t('recap.poster.showNickname')}</span>
                                    <Switch aria-label={t('recap.poster.showNickname')} disabledReason={held} checked={showNick} onCheckedChange={setShowNick} />
                                </label>
                            )}
                        </div>

                        <div className="flex flex-col items-start gap-1">
                            <Button variant="secondary" size="sm" aria-describedby={shareHintId} disabledReason={held} onClick={shareVersion}>
                                {t('recap.poster.shareVersion')}
                            </Button>
                            <p id={shareHintId} className="text-caption text-secondary">
                                {t(nicknameFallback ? 'recap.poster.shareVersionHintBlurOnly' : 'recap.poster.shareVersionHint')}
                            </p>
                        </div>

                        {!blur && <p data-testid="poster-original-notice" className="text-small text-secondary">{t('recap.poster.originalNotice')}</p>}

                        <div className="flex flex-col items-start gap-2">
                            <Button variant="primary" loading={saving} disabledReason={saveHeld} onClick={() => { void save(); }}>
                                {t('recap.poster.save')}
                            </Button>
                            {/* Why Save is held, on screen beside it (DESIGN_SYSTEM: a blocked action names its wait) and
                                announced when it happens: a polite live region, always mounted, empty while Save is free. */}
                            <p data-testid="poster-save-held" role="status" aria-live="polite" className="text-small text-secondary">{saveHeldLine}</p>
                            {choice.hasChoice && (
                                <Button variant="ghost" data-poster-reset="" disabledReason={held} onClick={reset}>{t('recap.poster.reset')}</Button>
                            )}
                        </div>

                        <div className="flex flex-wrap gap-2">
                            <Button
                                variant="secondary"
                                loading={leaving}
                                disabledReason={saving ? held : undefined}
                                onClick={() => { void watchAgain(); }}
                            >
                                {t('recap.poster.watchAgain')}
                            </Button>
                            <Button variant="ghost" onClick={() => leave(onBack)}>{t('recap.poster.backToList')}</Button>
                        </div>

                        {error && (
                            <p data-testid="poster-error" role="alert" aria-live="assertive" className="text-small text-status-danger">{t(ERROR_KEY[error])}</p>
                        )}
                    </div>
                </div>
            </div>

            <PosterPicker
                isOpen={picking}
                service={service}
                year={recap.year}
                memberPath={memberPath}
                memberId={memberId}
                nickname={posterNickname(nick)}
                filterNickname={nicknameFallback ? '' : nickname}
                onClose={() => setPicking(false)}
                onPickPhoto={pickPhoto}
                onPickSentence={pickSentence}
            />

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
