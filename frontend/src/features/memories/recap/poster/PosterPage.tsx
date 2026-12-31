/**
 * The year poster page (spec §8): the end of the story (or the cover's
 * Poster) opens it. Its heading, then the scaled poster preview and its controls side by side from
 * the `md` breakpoint, below the app's 960 px minimum window (one scrolling column below it), all
 * three bounded (`max-w-5xl`) and centred as one group; the preview grows up to 1.25× where its
 * box allows (`usePosterScale`): the style picker, the layout switch (Full-bleed / Paper, each
 * with its caption), Another sentence / Another photo / Pick…, a counter of where the shown
 * sentence and photo sit in the payload's lists ("your pick" outside them) with the placement note
 * (both in one polite live region), the Soft focus and Show my nickname switches, the line about
 * her original photo, Save (the page's one primary), Reset to the app's pick (only with a choice),
 * Watch again and Back to the list. Esc goes back unless something else owns it (the player's key
 * guard, `keyIsOurs`: a dialog, a menu, a field, a held key). When Reset or Use paper removes
 * itself while focused, or Use paper leaves while focused without its own press (a reverted
 * write), focus moves to the first enabled action of the swaps' row.
 *
 * The style picker (`StylePicker`) offers the served styles (`poster.styles`: Sentence, Title page,
 * Year map, Twelve months) and is not drawn for one; the page opens on the style last chosen for
 * this member and year in the session (`posterStyles.ts`). Each style shows its own controls
 * (`styleControls`); the Title page takes its photo from the Sentence style's choice. Save exports
 * the style shown; the original-photo line shows for every style that draws a photo.
 *
 * A fan with no nickname (`nicknameFallback`) is drawn with the story's fallback word (「あなた」, `HER_YOU`),
 * without the foot's "with" line; the Show my nickname switch is not shown.
 *
 * The payload stays the only source of truth. What the page shows of the fan's choice, and how a
 * press is stored (debounced writes, latest press wins, a timed-out write decided by the refetched
 * payload, a picked photo waiting for its face, flush, the unmount rule), is the choice machine's:
 * `usePosterChoice.ts`, whose doc states its rules. The page holds the photo the fan has not
 * chosen (decided once, on open), the style, the layout, the toggles, the soft focus, saving and
 * the markup. "Pick…" (in the row of the two swaps) opens `PosterPicker` (the Photos tab alone for
 * the Title page), whose choices go straight to the machine's `pickPhoto` / `pickSentence`; the
 * dialog shows her sentences with the nickname the poster draws (`posterNickname`).
 *
 * Watch again with a press not yet in the payload (the latest one, or an earlier stored one the
 * payload never showed) waits for the latest write (`flush`; the button shows
 * its spinner): stored, the page asks `RecapEntry` to reload the member payload before the story
 * plays (`onWatchAgain(true)`); failed, the page stays with its error line.
 *
 * The fits come from one `posterFits` call per photo with one measurer (`useMeasure`), and the
 * soft bitmaps (`useSoftFocus`, asked for the photos the shown style draws, each for its box; the
 * request is memoised on what it names, so a re-render never asks again) go to both posters: the
 * scaled preview and the unscaled export copy, mounted in a portal on `document.body`
 * (`aria-hidden`, outside any transformed ancestor, with the group's colours). Save renders that
 * copy (the style shown) to a 1080 × 1350 PNG named `SakaDesk {year} {name}.png`, at its exact
 * font sizes, so every line breaks where the preview's does (`renderToCanvas`); it is held while
 * Watch again waits for the latest write, a soft bitmap is being made, a picked photo is still
 * being prepared, or her phrase is shown
 * before the payload holds its count (Reset in phrase mode; let go without the count when the
 * refetch fails, logged `save_released`), or a picked photo was stored but its refetch failed, so
 * the earlier photo is still drawn (`photoBehind`: held, with one soft alert line shown only there,
 * until the next press, in a style that draws the chosen photo, the ones that offer Pick in `styleControls`; Save
 * never exports the earlier photo as the chosen one). Watch again logs the `flush`
 * answer. A photo that cannot be softened is drawn and saved as it is, with a line that says so (a
 * polite live region, always mounted, empty otherwise; one `soft_failed` per photo newly failed).
 * Save is refused when a style that draws a photo has none drawn, or it cannot be decoded or read
 * (never such a poster without her photo; its own line asks for another photo, or for another style
 * where the style offers no photo swap, and goes when another photo or style is shown); the Year
 * map draws none and is saved without one. A Twelve months photo that cannot be loaded on screen is
 * drawn as the quiet tile in both copies for the rest of the visit, so the poster stays savable
 * while at least one tile still holds a photo; when none does, Save is refused like any style
 * without her photo (an all-quiet
 * poster is not worth saving; its line asks for another style). A save still running when the
 * page ends (Back, Esc, the app's navigation) is cancelled: nothing is handed to the WebView
 * afterwards, and its `save` line says `cancelled`. A save exports what the page shows when it
 * ends: when the choice (sentence, photo, layout drawn) changed while the image was captured (a
 * write reverted or adopted meanwhile), Save's refusals run again (a photo not drawn ends it with
 * the photo line) and it is captured once more (`save_recapture`); changed again, the save ends
 * with the line that says the poster changed while the image was made (`save_failed`
 * `choice_changed`).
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
 * offered for the length, on open too), `text_unfit` (not even the full-bleed rows hold it). The
 * `layout` lines are written only while the Sentence style is shown.
 */
import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from '../../../../i18n';
import { Button, Pill, StatusBlock, Switch } from '../../../../design/primitives';
import { groupScopeStyle } from '../../../../design/groupScope';
import { serviceGroupId } from '../../../../config/serviceGroup';
import { logRecapPoster } from '../../memoriesLog';
import type { RecapPayload, RecapPhoto, RecapPosterStyle } from '../api';
import { ImageUnreadableError, POSTER_EXPORT_WIDTH, SaveError, canvasToPng, renderToCanvas, savePng } from '../posterImage';
import { keyIsOurs } from '../recapKeys';
import { safeMemberId } from '../safeMemberId';
import { POSTER, fitReason } from './fitPoster';
import { posterFits, posterNickname, shownLayout, type PosterLayout } from './posterFits';
import { InlineToast } from '../../../../core/common/InlineToast';
import { useInlineToast } from '../../../../core/common/useInlineToast';
import { counterIndex, nextPhoto, nextSentence, openingPhoto, samePhoto, sameSentence, slideSentence } from './posterSelect';
import { PosterPicker } from './PosterPicker';
import { PosterView } from './PosterView';
import { StylePicker } from './StylePicker';
import { availableStyles, drawsPhoto, initialStyle, rememberStyle, styleControls, styleData, styleMemoryKey, type MonthTile } from './posterStyles';
import { TitlePage } from './styles/TitlePage';
import { TwelveMonths, TWELVE_TILE_BOX } from './styles/TwelveMonths';
import { YearMapPoster } from './styles/YearMapPoster';
import { TITLE } from './styles/styleGeometry';
import { useSoftFocus, type SoftRequest } from './useSoftFocus';
import { useMeasure } from './useMeasure';
import { usePosterChoice, type ChoiceError } from './usePosterChoice';
import { usePosterScale } from './usePosterScale';

// The choice machine's timings, re-exported so the page's importers can read them here.
export { AWAIT_RETRIES, AWAIT_RETRY_MS, CHOICE_DEBOUNCE_MS } from './usePosterChoice';

export type PosterSurface = 'end' | 'cover';

export interface PosterPageProps {
    /** The member's recap; its `poster` is not null. */
    recap: RecapPayload;
    service: string;
    memberPath: string;
    /** The word drawn for the fan in her words: their nickname, or the story's fallback word 「あなた」 (`nicknameFallback`). */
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

type PageError = 'render' | 'changed' | 'write' | 'photo' | 'choice' | 'choiceUnconfirmed' | 'photoUnshown';

const ERROR_KEY: Record<PageError, string> = {
    render: 'recap.poster.saveFailedRender',
    changed: 'recap.poster.saveFailedChanged',
    write: 'recap.poster.saveFailedWrite',
    photo: 'recap.poster.saveFailedPhoto',
    choice: 'recap.poster.choiceFailed',
    choiceUnconfirmed: 'recap.poster.choiceUnconfirmed',
    photoUnshown: 'recap.poster.photoUnshown',
};

/** The photo line of a style that offers no photo swap: try another style, never another photo. */
const PHOTO_FIXED_KEY = 'recap.poster.saveFailedPhotoFixed';

/** The lines a choice write leaves standing until the next press or Reset. */
const isChoiceError = (e: PageError | null): boolean => e === 'choice' || e === 'choiceUnconfirmed' || e === 'photoUnshown';

/** The page's line for a choice error of the machine. */
const CHOICE_ERROR: Record<ChoiceError, PageError> = { failed: 'choice', unconfirmed: 'choiceUnconfirmed', unshown: 'photoUnshown' };

/** `r` as if no photo were chosen: the app's own opening photo is read from it. */
const appPick = (r: RecapPayload): RecapPayload => ({ ...r, poster: { ...r.poster!, chosen: { ...r.poster!.chosen, photo: false } } });

/** The Year map draws no photo: nothing to soften. */
const NO_SOFT: readonly SoftRequest[] = [];

const photoKey = (p: RecapPhoto) => `${p.member_path}\u0000${p.message_id}`;

export const PosterPage: React.FC<PosterPageProps> = ({
    recap, service, memberPath, nickname, nicknameFallback = false, surface, onRecap, onWatchAgain, onBack,
}) => {
    const { t } = useTranslation();
    const headingId = useId();
    const layoutLabelId = useId();
    const fullCaptionId = useId();
    const paperCaptionId = useId();
    const sectionRef = useRef<HTMLElement>(null);
    const headingRef = useRef<HTMLHeadingElement>(null);
    const actionsRef = useRef<HTMLDivElement>(null);
    const previewBox = useRef<HTMLDivElement>(null);
    const exportRef = useRef<HTMLDivElement>(null);
    const scale = usePosterScale(previewBox);
    const poster = recap.poster!;
    const memberId = safeMemberId(recap.member.id);

    const [soft, setSoft] = useState(false);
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
    const styles = availableStyles(poster);
    const memoryKey = styleMemoryKey(service, memberPath, recap.year);
    const [chosenStyle, setStyleState] = useState<RecapPosterStyle>(() => initialStyle(memoryKey, styles));
    // A refreshed payload that no longer offers the chosen style shows the first one offered.
    const style = styles.includes(chosenStyle) ? chosenStyle : styles[0];
    // The Sentence style's choice exists (and the Title page can take its photo from it).
    const canChoose = styles.includes('sentence');
    const controls = styleControls(style, canChoose);
    const chooseStyle = (next: RecapPosterStyle) => {
        if (next === style) return;
        setStyleState(next);
        rememberStyle(memoryKey, next);
        logRecapPoster('style', { style: next, member_id: live.current.memberId });
    };
    const choice = usePosterChoice({
        recap, service, memberPath, onRecap, appPhoto: opening.app,
        onChoiceError: (error) => setError((e) => (error ? CHOICE_ERROR[error] : isChoiceError(e) ? null : e)),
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
    // What the other styles draw: the Title page's photo, facts and line, the year map, the twelve tiles.
    const drawn = posterNickname(nick);
    const data = useMemo(
        () => styleData(recap, { photo: canChoose ? shownPhoto : null, text: canChoose ? shownSentence.text : null }, drawn),
        [recap, canChoose, shownPhoto, shownSentence.text, drawn],
    );
    // The Twelve months photos that cannot be loaded on screen, kept for the visit: each is drawn as
    // the quiet tile (as is one with no file), in both copies, so the preview shows what Save writes
    // and the poster stays savable while one tile still holds a photo (none: Save is refused).
    const [unreadable, setUnreadable] = useState<ReadonlySet<string>>(() => new Set());
    const tiles = useMemo(
        () => data.tiles.map((tile): MonthTile => (tile.kind === 'photo' && (tile.photo.media_url === '' || unreadable.has(photoKey(tile.photo)))
            ? { month: tile.month, kind: 'paper' }
            : tile)),
        [data.tiles, unreadable],
    );
    // The soft bitmaps follow the style, each photo for its box as drawn (the Sentence style: the whole
    // poster full-bleed, the paper layout's photo box). One memo per style, keyed on what it names
    // (never on `data`'s identity), so a re-render that changes no photo or box of the shown style (a
    // toggle, a fit that moved) hands the hook the same request.
    const titleSrc = data.title.photo?.media_url ?? null;
    const tileSrcs = tiles.flatMap((tile) => (tile.kind === 'photo' ? [tile.photo.media_url] : [])).join('\n');
    const sentenceSoft = useMemo<SoftRequest[]>(
        () => [{ src: shownPhoto.media_url, box: shown === 'full' ? { w: POSTER.W, h: POSTER.H } : { w: paper.photo.w, h: paper.photo.h } }],
        [shownPhoto.media_url, shown, paper.photo.w, paper.photo.h],
    );
    const titleSoft = useMemo<SoftRequest[]>(() => (titleSrc !== null ? [{ src: titleSrc, box: { w: POSTER.W, h: TITLE.PHOTO_H } }] : []), [titleSrc]);
    const twelveSoft = useMemo<SoftRequest[]>(() => (tileSrcs === '' ? [] : tileSrcs.split('\n').map((src) => ({ src, box: TWELVE_TILE_BOX }))), [tileSrcs]);
    const softRequests = style === 'sentence' ? sentenceSoft : style === 'title_page' ? titleSoft : style === 'twelve_months' ? twelveSoft : NO_SOFT;
    const softened = useSoftFocus(softRequests, soft && controls.soft);
    // The photo line is about the photo on screen: it goes when another one is shown.
    const shownPhotoKey = photoKey(shownPhoto);
    useEffect(() => { setError((e) => (e === 'photo' ? null : e)); }, [shownPhotoKey, style]);

    const log = (phase: Parameters<typeof logRecapPoster>[0], extra: Parameters<typeof logRecapPoster>[1] = {}) =>
        logRecapPoster(phase, { ...extra, member_id: memberId });

    // `close` exactly once per visit, however the page ends. Unmount (app navigation, a year
    // change) logs it in a microtask, after StrictMode's simulated remount has had its chance to
    // cancel it, so that simulated unmount logs nothing.
    const closed = useRef(false);
    const unmounting = useRef(false);
    // The save in flight (its abort handle and the variant being saved), or null. A save ends with
    // the page: `logClose` aborts it and logs it `cancelled`, and nothing reaches the WebView after.
    const saveRun = useRef<{ controller: AbortController; variant: { style: RecapPosterStyle; soft: boolean; nickname_shown: boolean } } | null>(null);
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
            logRecapPoster('open', { surface, style, member_id: live.current.memberId });
        }
        return () => {
            unmounting.current = true;
            queueMicrotask(() => { if (unmounting.current) logClose(); });
        };
    // On mount only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // `layout` whenever the placement shown changes (the first one included), while the Sentence style is shown.
    const layoutReason = shown === 'paper' ? 'paper' : fitReason(fit);
    const layoutSize = shown === 'paper' ? paper.size : fit.size;
    const loggedLayout = useRef('');
    useEffect(() => {
        if (style !== 'sentence') return;
        const key = `${layoutReason}:${layoutSize}`;
        if (loggedLayout.current === key) return;
        loggedLayout.current = key;
        logRecapPoster('layout', { reason: layoutReason, size: layoutSize, member_id: live.current.memberId });
    }, [style, layoutReason, layoutSize]);

    // What the fits refused, once each time it starts: the paper layout for a sentence it cannot hold
    // (`paper_unfit`): full-bleed drawn in place of the paper layout the fan chose, or her face
    // covered in full-bleed where paper would have been the way out (on open too, when the page
    // would have opened in paper); and a sentence not even the full-bleed rows hold (`text_unfit`).
    const paperRefused = layout !== shown || (shown === 'full' && fit.coversFace && !paper.fits);
    const textUnfit = shown === 'full' && !fit.fits;
    const loggedUnfit = useRef({ paper: false, text: false });
    useEffect(() => {
        if (style !== 'sentence') return;
        const was = loggedUnfit.current;
        loggedUnfit.current = { paper: paperRefused, text: textUnfit };
        if (paperRefused && !was.paper) logRecapPoster('layout', { reason: 'paper_unfit', member_id: live.current.memberId });
        if (textUnfit && !was.text) logRecapPoster('layout', { reason: 'text_unfit', size: fit.size, member_id: live.current.memberId });
    // `fit.size` is read when the refusal starts, not followed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [style, paperRefused, textUnfit]);

    // A photo that cannot be softened is drawn as it is: one line per photo newly failed, that is not
    // in the previous failed list (the effect runs when the list changes, never on a plain
    // re-render; a photo that fails again after it left the list is a new failure).
    const failedKey = softened.failed.join('\n');
    const loggedFailed = useRef<readonly string[]>([]);
    useEffect(() => {
        const now = failedKey === '' ? [] : failedKey.split('\n');
        const before = loggedFailed.current;
        loggedFailed.current = now;
        for (const src of now) {
            if (!before.includes(src)) logRecapPoster('soft_failed', { member_id: live.current.memberId });
        }
    }, [failedKey]);

    // A photo that cannot be loaded on screen: once per photo (both copies report it). A Twelve months
    // tile names its photo, which is then drawn as the quiet tile for the rest of the visit.
    const photoFailed = useRef(new Set<string>());
    const onPhotoError = (photo: RecapPhoto) => {
        const key = photoKey(photo);
        if (style === 'twelve_months') setUnreadable((set) => (set.has(key) ? set : new Set(set).add(key)));
        if (photoFailed.current.has(key)) return;
        photoFailed.current.add(key);
        log('photo_error', { error_code: 'load_failed' });
    };

    const other = nextSentence(poster.sentences, choice.shownSentence);
    const otherPhoto = canChoose ? nextPhoto(poster.photos, shownPhoto) : shownPhoto;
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
        log('flush', { outcome: result });
        // The page ended meanwhile (Back, Esc, the app's navigation): nothing more to do.
        if (closed.current) return;
        if (result === 'failed') {
            setLeaving(false);
            return;
        }
        leave(() => onWatchAgain(result === 'stored'));
    };

    // The choice the page shows (sentence, photo, layout drawn), as of the latest commit: a save
    // compares it before and after the capture, so the PNG is what the page shows when it ends.
    const shownChoice = `${shownSentence.message_id ?? ''}\u0000${shownSentence.text}\u0000${photoKey(shownPhoto)}\u0000${shown}`;
    const shownChoiceRef = useRef(shownChoice);
    useEffect(() => { shownChoiceRef.current = shownChoice; });

    // Font fallbacks are logged once per code for the visit.
    const fontLogged = useRef(new Set<string>());
    // Said once the image is handed to the save window (whether the fan keeps it there is not known).
    const { message: savedNote, show: showSavedNote, hide: hideSavedNote } = useInlineToast();
    async function save() {
        // Save clears only its own lines: a standing choice failure stays until a press or Reset,
        // and a failed save does not replace it (the screen is still reverted; that line says why).
        setError((e) => (isChoiceError(e) ? e : null));
        hideSavedNote();
        const failed = (why: PageError) => setError((e) => (isChoiceError(e) ? e : why));
        // The variant saved: the style's code and booleans (never the nickname itself). `soft` is true
        // only when the PNG really holds a softened photo (Twelve months: at least one tile).
        const softDrawn = soft && controls.soft && softRequests.some((r) => softened.urlOf(r.src) !== null);
        const variant = { style, soft: softDrawn, nickname_shown: !nicknameFallback && showNick };
        // The export copy to capture, or null when Save is refused (logged, its line shown). Run before
        // each capture. Never a poster without her photo when the style draws one: none drawn (no file)
        // is refused like an unreadable one, with the line that says so (trying again cannot help;
        // another photo can).
        const capturable = (): HTMLElement | null => {
            const at = exportRef.current;
            if (!at) {
                log('save_failed', { reason: 'render_failed', error_code: 'no_node', ...variant });
                failed('render');
                return null;
            }
            if (drawsPhoto(style) && !at.querySelector('img')) {
                log('save_failed', { reason: 'photo_unreadable', ...variant });
                failed('photo');
                return null;
            }
            return at;
        };
        const node = capturable();
        if (!node) return;
        const run = { controller: new AbortController(), variant };
        saveRun.current = run;
        // The page ended (Back, Esc, the app's navigation): already logged, nothing more to do or say.
        const ended = () => run.controller.signal.aborted;
        setSaving(true);
        try {
            let canvas: HTMLCanvasElement;
            try {
                // The choice may change while the image is captured (a write reverted or adopted):
                // then the same refusals run again and it is captured once more; changed again, the
                // save ends with the line that names it (the poster changed), never the render line.
                const before = shownChoiceRef.current;
                let r = await renderToCanvas(node, { width: POSTER_EXPORT_WIDTH, requireImages: drawsPhoto(style) });
                if (ended()) return;
                if (shownChoiceRef.current !== before) {
                    const nodeAgain = capturable();
                    if (!nodeAgain) return;
                    log('save_recapture');
                    const again = shownChoiceRef.current;
                    r = await renderToCanvas(nodeAgain, { width: POSTER_EXPORT_WIDTH, requireImages: drawsPhoto(style) });
                    if (ended()) return;
                    if (shownChoiceRef.current !== again) {
                        log('save_failed', { reason: 'choice_changed', ...variant });
                        failed('changed');
                        return;
                    }
                }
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
                failed(unreadable ? 'photo' : 'render');
                return;
            }
            let blob: Blob;
            try {
                blob = await canvasToPng(canvas);
            } catch {
                if (ended()) return;
                log('save_failed', { reason: 'encode_failed', ...variant });
                failed('render');
                return;
            }
            if (ended()) return;
            try {
                const { outcome } = await savePng(blob, `SakaDesk ${recap.year} ${recap.member.name}.png`, undefined, run.controller.signal);
                log('save', { outcome, ...variant });
                showSavedNote(t('recap.poster.saveOpened'));
            } catch (e) {
                if (ended()) return;
                const code = e instanceof SaveError ? e.code : 'export_network';
                log('save_failed', { reason: 'write_failed', error_code: code, ...variant });
                failed('write');
            }
        } finally {
            if (saveRun.current === run) saveRun.current = null;
            setSaving(false);
        }
    }

    const photoAt = counterIndex(poster.photos, shownPhoto, samePhoto);
    const sentenceAt = counterIndex(poster.sentences, shownSentence, sameSentence);
    const photoCounter = photoAt === null ? t('recap.poster.counterPhotoPick') : t('recap.poster.counterPhoto', { index: photoAt, total: poster.photos.length });
    const sentenceCounter = t('recap.poster.counter', {
        photo: photoCounter,
        sentence: sentenceAt === null
            ? t('recap.poster.counterSentencePick')
            : t('recap.poster.counterSentence', { index: sentenceAt, total: poster.sentences.length }),
    });
    // The Sentence style counts both; the Title page its photo (from the same choice); the others nothing.
    const counter = style === 'sentence' ? sentenceCounter : style === 'title_page' && canChoose ? photoCounter : null;
    const note = style !== 'sentence' || shown !== 'full' ? null : fit.coversFace ? 'coversFace' : fit.mode === 'horizontal' ? 'horizontal' : null;
    // From Save's press (or Watch again's wait) until it ends, nothing may change what the poster shows.
    const held = saving ? t('recap.poster.heldSaving') : leaving ? t('recap.poster.heldStoring') : undefined;
    // The Paper pill's own hold: the sentence is too long for that layout. A save's reason comes first.
    const paperHeld = paper.fits ? undefined : t('recap.poster.paperTooLong');
    // Why paper is not drawn, as a line of the status region (once): when the fan selected Paper and it
    // is refused, and when her face is covered and paper cannot be offered (in place of the line that
    // recommends it).
    const paperReasonLine = style === 'sentence' && !paper.fits && (layout !== shown || note === 'coversFace');
    // Her phrase is on the poster and the payload does not hold its count yet (Reset in phrase
    // mode, or a press after it): the count line is part of the poster, so Save waits for the
    // payload. Released when it is adopted, when a failed write reverts, or when the refetch fails
    // (the page then shows her phrase without a count, and that is what Save draws).
    const countPending = choice.settling && shownSentence.message_id === null && base.phraseCount === null;
    // Let go without the count (the refetch failed; a revert says why itself): `save_released`, once per hold.
    const countWasPending = useRef(false);
    useEffect(() => {
        const released = countWasPending.current && !countPending;
        countWasPending.current = countPending;
        if (released && shownSentence.message_id === null && base.phraseCount === null && !isChoiceError(error)) log('save_released');
    });
    // The earlier photo is drawn only where the shown style draws the chosen one (it offers Pick).
    const photoBehind = choice.photoBehind && controls.pick !== null;
    const saveHeld = leaving
        ? t('recap.poster.heldStoring')
        : photoBehind
            ? t('recap.poster.photoUnshown')
        : choice.awaiting
            ? t('recap.poster.preparingPhoto')
            : countPending
                ? t('recap.poster.heldStoring')
                : soft && controls.soft && softened.status === 'pending' ? t('recap.poster.preparingSoft') : undefined;
    // The live region beside Save repeats its reason, except a photo's wait (the preview's own
    // "Preparing this photo…" line already shows and announces it) and a picked photo that could
    // not be shown (the page's alert line says it).
    const saveHeldLine = saveHeld === t('recap.poster.preparingPhoto') || photoBehind ? '' : saveHeld ?? '';
    // The "chosen photo cannot be shown yet" line goes with the hold: only in a style that draws the
    // chosen photo (it comes back when such a style is shown again while the photo is still not shown).
    const shownError = error === 'photoUnshown' && !photoBehind ? null : error;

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
        soft,
        photoSrc: softened.urlOf(shownPhoto.media_url),
        weekly: poster.weekly,
        fit,
        paper,
        onPhotoError: () => onPhotoError(shownPhoto),
    };
    // The foot the other styles share, and the node the preview and the export copy both draw.
    const foot = { year: recap.year, serviceId: service, memberName: recap.member.name, nickname: view.nickname, showNickname: view.showNickname, nicknameFallback };
    const drawStyle = (ref?: React.Ref<HTMLDivElement>) => {
        switch (style) {
            case 'sentence': return <PosterView ref={ref} {...view} />;
            case 'title_page': return data.title.photo
                ? <TitlePage ref={ref} {...foot} photo={data.title.photo} photoSrc={softened.urlOf(data.title.photo.media_url)} soft={soft} facts={data.title.facts} line={data.title.line} onPhotoError={() => onPhotoError(data.title.photo!)} />
                : null;
            case 'year_map': return data.map ? <YearMapPoster ref={ref} {...foot} data={data.map} period={recap.period} counts={poster.counts} /> : null;
            case 'twelve_months': return <TwelveMonths ref={ref} {...foot} tiles={tiles} srcOf={(p) => softened.urlOf(p.media_url)} soft={soft} weekly={poster.weekly} onPhotoError={onPhotoError} />;
        }
    };
    const softUnavailable = soft && controls.soft && softened.status === 'failed';

    return (
        <section ref={sectionRef} aria-labelledby={headingId} data-testid="poster-page" className="flex min-h-0 flex-1 flex-col overflow-y-auto p-6">
            {/* One group at every width: the heading and the two columns, bounded and centred together. */}
            <div data-testid="poster-page-body" className="mx-auto flex w-full max-w-5xl flex-col gap-6 md:min-h-0 md:flex-1">
                <h1 id={headingId} tabIndex={-1} ref={headingRef} className="font-display text-heading text-primary outline-none">{t('recap.poster.heading')}</h1>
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
                                    {drawStyle()}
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
                        <StylePicker styles={styles} value={style} onChange={chooseStyle} disabledReason={held} />

                        {controls.layout && (
                            <div role="group" aria-labelledby={layoutLabelId} className="flex flex-col gap-2">
                                <span id={layoutLabelId} className="text-small font-semibold text-primary">{t('recap.poster.layoutLabel')}</span>
                                <div className="grid grid-cols-2 gap-3">
                                    <div className="flex flex-col items-start gap-1">
                                        <Pill selected={shown === 'full'} aria-describedby={fullCaptionId} disabledReason={held} logTarget="poster_layout_full" onClick={() => setLayout('full')}>
                                            {t('recap.poster.layoutFull')}
                                        </Pill>
                                        <p id={fullCaptionId} className="text-caption text-secondary">{t('recap.poster.layoutFullCaption')}</p>
                                    </div>
                                    <div className="flex flex-col items-start gap-1">
                                        <Pill selected={shown === 'paper'} aria-describedby={paperCaptionId} disabledReason={held ?? paperHeld} logTarget="poster_layout_paper" onClick={() => setLayout('paper')}>
                                            {t('recap.poster.layoutPaper')}
                                        </Pill>
                                        <p id={paperCaptionId} className="text-caption text-secondary">{t('recap.poster.layoutPaperCaption')}</p>
                                    </div>
                                </div>
                            </div>
                        )}

                        {(controls.sentenceSwaps || controls.photoSwaps || controls.pick !== null) && (
                            <div ref={actionsRef} className="flex flex-wrap gap-2">
                                {controls.sentenceSwaps && (
                                    <Button
                                        variant="secondary"
                                        size="sm"
                                        onClick={anotherSentence}
                                        disabledReason={held ?? (other ? undefined : t('recap.poster.noOtherSentence'))}
                                        logTarget="poster_other_sentence"
                                    >
                                        {t('recap.poster.anotherSentence')}
                                    </Button>
                                )}
                                {controls.photoSwaps && (
                                    <Button
                                        variant="secondary"
                                        size="sm"
                                        onClick={anotherPhoto}
                                        disabledReason={held ?? (canSwapPhoto ? undefined : t('recap.poster.noOtherPhoto'))}
                                        logTarget="poster_other_photo"
                                    >
                                        {t('recap.poster.anotherPhoto')}
                                    </Button>
                                )}
                                {controls.pick !== null && (
                                    <Button variant="secondary" size="sm" data-testid="poster-pick" disabledReason={held} logTarget="poster_pick" onClick={() => setPicking(true)}>
                                        {t('recap.poster.pick')}
                                    </Button>
                                )}
                            </div>
                        )}

                        {/* Only a style with a counter or notes has the block (no empty gap in the column). */}
                        {(style === 'sentence' || counter !== null) && (
                            <div className="flex flex-col gap-1">
                                {/* The counter and the placement note are announced when they change. */}
                                <div data-testid="poster-status-region" aria-live="polite" className="flex flex-col gap-1">
                                    {counter !== null && <p data-testid="poster-status" className="text-small text-secondary">{counter}</p>}
                                    {note === 'horizontal' && <p className="text-small text-secondary">{t('recap.poster.noteHorizontal')}</p>}
                                    {note === 'coversFace' && paper.fits && <p className="text-small text-secondary">{t('recap.poster.noteCoversFace')}</p>}
                                    {/* The Paper pill's own reason, shown: in place of the covers-face line, or after the note. */}
                                    {paperReasonLine && <p className="text-small text-secondary">{t('recap.poster.paperTooLong')}</p>}
                                </div>
                                {note === 'coversFace' && paper.fits && (
                                    <div className="flex flex-col items-start">
                                        <Button ref={usePaperRef} variant="ghost" size="sm" data-poster-use-paper="" disabledReason={held} logTarget="poster_use_paper" onClick={toPaper}>{t('recap.poster.usePaper')}</Button>
                                    </div>
                                )}
                            </div>
                        )}

                        <div className="flex flex-col gap-3">
                            {/* A label row (as DayView's): clicking the text toggles the switch; its aria-label stays the name. */}
                            {controls.soft && (
                                <label className="flex items-center justify-between gap-3">
                                    <span aria-hidden="true" className="text-body text-primary">{t('recap.poster.soft')}</span>
                                    <Switch aria-label={t('recap.poster.soft')} disabledReason={held} logTarget="poster_soft" checked={soft} onCheckedChange={setSoft} />
                                </label>
                            )}
                            {/* Always mounted (empty while there is nothing to say), so the line is announced when it appears. */}
                            <p data-testid="poster-soft-unavailable" role="status" className={softUnavailable ? 'text-small text-secondary' : 'sr-only'}>
                                {softUnavailable ? t('recap.poster.softUnavailable') : ''}
                            </p>
                            {controls.nickname && !nicknameFallback && (
                                <label className="flex items-center justify-between gap-3">
                                    <span aria-hidden="true" className="text-body text-primary">{t('recap.poster.showNickname')}</span>
                                    <Switch aria-label={t('recap.poster.showNickname')} disabledReason={held} logTarget="poster_nickname" checked={showNick} onCheckedChange={setShowNick} />
                                </label>
                            )}
                        </div>

                        {drawsPhoto(style) && (
                            <p data-testid="poster-original-notice" className="text-small text-secondary">{t('recap.poster.originalNotice')}</p>
                        )}

                        <div className="flex flex-col items-start gap-2">
                            <Button variant="primary" loading={saving} disabledReason={saveHeld} logTarget="poster_save" onClick={() => { void save(); }}>
                                {t('recap.poster.save')}
                            </Button>
                            {/* Why Save is held, on screen beside it (DESIGN_SYSTEM: a blocked action names its wait) and
                                announced when it happens: a polite live region, always mounted, empty while Save is free. */}
                            <p data-testid="poster-save-held" role="status" aria-live="polite" className="text-small text-secondary">{saveHeldLine}</p>
                            <InlineToast message={savedNote} />
                            {choice.hasChoice && canChoose && (style === 'sentence' || style === 'title_page') && (
                                <Button variant="ghost" data-poster-reset="" disabledReason={held} logTarget="poster_reset" onClick={reset}>{t('recap.poster.reset')}</Button>
                            )}
                        </div>

                        <div className="flex flex-wrap gap-2">
                            <Button
                                variant="secondary"
                                loading={leaving}
                                disabledReason={saving ? held : undefined}
                                logTarget="poster_watch_again"
                                onClick={() => { void watchAgain(); }}
                            >
                                {t('recap.poster.watchAgain')}
                            </Button>
                            <Button variant="ghost" onClick={() => leave(onBack)}>{t('recap.poster.backToList')}</Button>
                        </div>

                        {shownError && (
                            <p data-testid="poster-error" role="alert" aria-live="assertive" className="text-small text-status-danger">{t(shownError === 'photo' && !controls.photoSwaps ? PHOTO_FIXED_KEY : ERROR_KEY[shownError])}</p>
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
                photosOnly={controls.pick === 'photos'}
            />

            {createPortal(
                <div
                    aria-hidden="true"
                    data-testid="poster-export"
                    className="pointer-events-none fixed left-[-10000px] top-0"
                    style={groupScopeStyle(serviceGroupId(service))}
                >
                    {drawStyle(exportRef)}
                </div>,
                document.body,
            )}
        </section>
    );
};
