/**
 * The year poster page (spec §8, R4 decisions §2 and §5): the end of the story (or the cover's
 * Poster) opens it. Its heading, then the scaled poster preview and its controls side by side from
 * the `md` breakpoint, below the app's 960 px minimum window (one scrolling column below it), all
 * three bounded (`max-w-5xl`) and centred as one group; the preview grows up to 1.25× where its
 * box allows (`usePosterScale`): the
 * layout switch (Full-bleed / Paper, each with its caption), Another sentence / Another photo /
 * Pick…, a counter of where the shown sentence and photo sit in the payload's lists ("your pick"
 * outside them) with the placement note, the Blur and Show my nickname switches, the Share
 * version preset (blur on, nickname off), the line about her original photo while blur is off,
 * Save (the page's one primary), Reset to the app's pick (only with a choice), Watch again and
 * Back to the list. Esc goes back unless a dialog is open.
 *
 * The payload stays the only source of truth. What the page shows of the fan's choice, and how a
 * press is stored (debounced writes, latest press wins, a timed-out write decided by the refetched
 * payload, a picked photo waiting for its face, the unmount rule), is the choice machine's:
 * `usePosterChoice.ts`, whose doc states its rules. The page holds the photo the fan has not
 * chosen (decided once, on open), the layout, the toggles, the frost, saving and the markup.
 * "Pick…" (in the row of the two swaps) opens `PosterPicker`, whose choices go straight to the
 * machine's `pickPhoto` / `pickSentence`; the dialog shows her sentences with the nickname the
 * poster draws (`posterNickname`), so the share version masks them there too.
 *
 * The fits come from one `posterFits` call per photo with one measurer (`useMeasure`), and one
 * frosted copy (`useFrosted`) goes to both posters: the scaled preview and the unscaled export
 * copy, mounted in a portal on `document.body` (`aria-hidden`, outside any transformed ancestor,
 * with the group's colours). Save renders that copy to a 1080 × 1350 PNG named
 * `SakaDesk {year} {name}.png`; it is held while a frost is pending and refused when the photo
 * cannot be frosted (the original is never saved in its place). Every decision, failure and skip
 * leaves a `recap_poster` breadcrumb with ids, codes and counts only.
 */
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from '../../../../i18n';
import { Button, Pill, StatusBlock, Switch } from '../../../../design/primitives';
import { groupScopeStyle } from '../../../../design/groupScope';
import { serviceGroupId } from '../../../../config/serviceGroup';
import { logRecapPoster } from '../../memoriesLog';
import type { RecapPayload, RecapPhoto } from '../api';
import { POSTER_EXPORT_WIDTH, SaveError, canvasToPng, renderToCanvas, savePng } from '../posterImage';
import { safeMemberId } from '../safeMemberId';
import { POSTER, fitReason } from './fitPoster';
import { posterFits, posterNickname, type PosterLayout } from './posterFits';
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
    /** The fan's nickname as entered ('' when none). */
    nickname: string;
    surface: PosterSurface;
    /** Commit a refetched payload to `RecapEntry`'s member load. */
    onRecap: (next: RecapPayload) => void;
    onWatchAgain: () => void;
    /** `RecapEntry`'s way back: the member list, with focus on her row. */
    onBack: () => void;
}

type PageError = 'render' | 'write' | 'choice';

const ERROR_KEY: Record<PageError, string> = {
    render: 'recap.poster.saveFailedRender',
    write: 'recap.poster.saveFailedWrite',
    choice: 'recap.poster.choiceFailed',
};

/** `r` as if no photo were chosen: the app's own opening photo is read from it. */
const appPick = (r: RecapPayload): RecapPayload => ({ ...r, poster: { ...r.poster!, chosen: { ...r.poster!.chosen, photo: false } } });

const photoKey = (p: RecapPhoto) => `${p.member_path}\u0000${p.message_id}`;

export const PosterPage: React.FC<PosterPageProps> = ({
    recap, service, memberPath, nickname, surface, onRecap, onWatchAgain, onBack,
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

    const [blur, setBlur] = useState(false);
    const [showNick, setShowNick] = useState(true);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<PageError | null>(null);
    const [picking, setPicking] = useState(false);

    // What the window listener reads (the props of the latest render).
    const live = useRef({ onBack, memberId });
    useEffect(() => { live.current = { onBack, memberId }; });
    // What is shown comes from the choice machine; the photo the fan has not chosen is decided once
    // here, with the sentence the page opened on, so it never jumps on its own.
    const measure = useMeasure(posterNickname({ nickname, showNickname: showNick }));
    const [opening] = useState(() => {
        const base = slideSentence(recap);
        const fitsOf = (p: RecapPhoto) => posterFits({ photo: p, text: base.sentence.text, nickname, showNickname: showNick }, measure);
        const app = openingPhoto(appPick(recap), (p) => fitsOf(p).fit);
        const first = poster.chosen.photo ? base.photo : app;
        return { app, layout: (fitsOf(first).fit.coversFace ? 'paper' : 'full') as PosterLayout };
    });
    const choice = usePosterChoice({
        recap, service, memberPath, onRecap, appPhoto: opening.app,
        onChoiceError: (failed) => setError((e) => (failed ? 'choice' : e === 'choice' ? null : e)),
    });
    const { shownSentence, shownPhoto } = choice;
    const base = slideSentence(recap);
    const text = shownSentence.text;
    const [layout, setLayout] = useState<PosterLayout>(opening.layout);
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

    const other = nextSentence(poster.sentences, choice.shownSentence);
    const otherPhoto = nextPhoto(poster.photos, shownPhoto);
    const canSwapPhoto = !samePhoto(otherPhoto, shownPhoto);
    const anotherSentence = () => { if (other) choice.swapSentence(other); };
    const anotherPhoto = () => { if (canSwapPhoto) choice.swapPhoto(otherPhoto); };
    const { reset, pickPhoto, pickSentence } = choice;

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
        <section aria-labelledby={headingId} data-testid="poster-page" className="flex min-h-0 flex-1 flex-col overflow-y-auto p-6">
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
                            <Button variant="secondary" size="sm" data-testid="poster-pick" onClick={() => setPicking(true)}>{t('recap.poster.pick')}</Button>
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
            </div>

            <PosterPicker
                isOpen={picking}
                service={service}
                year={recap.year}
                memberPath={memberPath}
                memberId={memberId}
                nickname={posterNickname({ nickname, showNickname: showNick })}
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
