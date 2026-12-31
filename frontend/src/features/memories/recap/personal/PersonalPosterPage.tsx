/**
 * The personal year poster page (spec §4.4): a heading, the preview, the Show my
 * nickname switch (only when the fan has one), Save and Back to the list (the generic Back when
 * opened from the home's "My year", which it returns to). As the member poster
 * page: the heading takes focus on open, Save holds the page and says why in a live line, a
 * failure is said in an alert, Esc goes back unless something else owns it, and the export copy
 * is drawn off screen at 448 × 560 and saved at 1080 × 1350. No notice line, no soft focus.
 */
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from '../../../../i18n';
import { Button, Switch } from '../../../../design/primitives';
import { groupScopeStyle } from '../../../../design/groupScope';
import { recap as recapTokens } from '../../../../design/tokens/recap';
import { serviceGroupId } from '../../../../config/serviceGroup';
import { getServiceDisplayName } from '../../../../data/services';
import { logRecapPersonal, type RecapPersonalSurface } from '../../memoriesLog';
import { InlineToast } from '../../../../core/common/InlineToast';
import { useInlineToast } from '../../../../core/common/useInlineToast';
import { POSTER_EXPORT_WIDTH, SaveError, canvasToPng, renderToCanvas, savePng } from '../posterImage';
import { keyIsOurs } from '../recapKeys';
import { usePosterScale } from '../poster/usePosterScale';
import type { RecapPersonal } from './api';
import { fitInput, fitPersonal } from './fitPersonal';
import { personalCopy } from './personalCopy';
import { PersonalPoster } from './PersonalPoster';

export type PersonalSurface = RecapPersonalSurface;

export interface PersonalPosterPageProps {
    data: RecapPersonal;
    service: string;
    /** The fan's nickname; null when they set none (the switch is then not drawn). */
    nickname: string | null;
    surface: PersonalSurface;
    onBack: () => void;
}

type PageError = 'render' | 'write';
const ERROR_KEY: Record<PageError, string> = { render: 'recap.poster.saveFailedRender', write: 'recap.poster.saveFailedWrite' };

export const PersonalPosterPage: React.FC<PersonalPosterPageProps> = ({ data, service, nickname, surface, onBack }) => {
    const { t, i18n } = useTranslation();
    const headingId = useId();
    const sectionRef = useRef<HTMLElement>(null);
    const headingRef = useRef<HTMLHeadingElement>(null);
    const previewBox = useRef<HTMLDivElement>(null);
    const exportRef = useRef<HTMLDivElement>(null);
    const scale = usePosterScale(previewBox);

    const [showNick, setShowNick] = useState(true);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<PageError | null>(null);

    // eslint-disable-next-line react-hooks/exhaustive-deps
    const copy = useMemo(() => personalCopy(data, t, service), [data, t, service, i18n.language]);
    const fit = useMemo(() => fitPersonal(fitInput(copy)), [copy]);
    const drawnNickname = nickname && showNick ? nickname : null;
    const nicknameShown = drawnNickname !== null;

    const live = useRef({ onBack });
    live.current = { onBack };
    const closed = useRef(false);
    const unmounting = useRef(false);
    const saveRun = useRef<{ controller: AbortController; nickname_shown: boolean } | null>(null);
    const logClose = () => {
        if (closed.current) return;
        closed.current = true;
        const run = saveRun.current;
        if (run) {
            run.controller.abort();
            logRecapPersonal('save', { outcome: 'cancelled', nickname_shown: run.nickname_shown });
        }
        logRecapPersonal('close');
    };
    // Back and Esc: `close` (once), then the entry's `onBack` (its list, or the home when opened from it).
    const goBack = () => {
        logClose();
        live.current.onBack();
    };

    // Mount: the heading takes focus; `open` once (StrictMode runs effects twice).
    const opened = useRef(false);
    useEffect(() => {
        unmounting.current = false;
        headingRef.current?.focus();
        if (!opened.current) {
            opened.current = true;
            logRecapPersonal('open', { surface, count: copy.entries.length });
        }
        return () => {
            unmounting.current = true;
            queueMicrotask(() => { if (unmounting.current) logClose(); });
        };
    // On mount only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // `layout` whenever the fit's step changes (the first one included).
    const loggedLayout = useRef('');
    useEffect(() => {
        const key = `${fit.step}:${copy.entries.length}:${fit.fits}`;
        if (loggedLayout.current === key) return;
        loggedLayout.current = key;
        logRecapPersonal('layout', {
            index: fit.step,
            count: copy.entries.length,
            ...(copy.dropped ? { dropped: copy.dropped } : {}),
            ...(fit.fits ? {} : { reason: 'text_unfit' as const }),
        });
    }, [fit.step, fit.fits, copy.entries.length, copy.dropped]);

    // Esc goes back, unless something else owns it (a dialog, a menu, a field, a held key).
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== 'Escape' || !keyIsOurs(e, sectionRef.current)) return;
            e.preventDefault();
            goBack();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    // Once: `goBack` reads refs only (`closed`, `saveRun`, `live`).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const fontLogged = useRef(new Set<string>());
    // Said once the image is handed to the save window (whether the fan keeps it there is not known).
    const { message: savedNote, show: showSavedNote, hide: hideSavedNote } = useInlineToast();
    async function save() {
        setError(null);
        hideSavedNote();
        const node = exportRef.current;
        if (!node) {
            logRecapPersonal('save_failed', { reason: 'render_failed', error_code: 'no_node', nickname_shown: nicknameShown });
            setError('render');
            return;
        }
        const run = { controller: new AbortController(), nickname_shown: nicknameShown };
        saveRun.current = run;
        const ended = () => run.controller.signal.aborted;
        setSaving(true);
        try {
            let canvas: HTMLCanvasElement;
            try {
                const r = await renderToCanvas(node, { width: POSTER_EXPORT_WIDTH });
                if (ended()) return;
                for (const f of r.fontFallbacks) {
                    if (fontLogged.current.has(f)) continue;
                    fontLogged.current.add(f);
                    logRecapPersonal('font_fallback', { fallback: f });
                }
                canvas = r.canvas;
            } catch {
                if (ended()) return;
                logRecapPersonal('save_failed', { reason: 'render_failed', nickname_shown: run.nickname_shown });
                setError('render');
                return;
            }
            let blob: Blob;
            try {
                blob = await canvasToPng(canvas);
            } catch {
                if (ended()) return;
                logRecapPersonal('save_failed', { reason: 'encode_failed', nickname_shown: run.nickname_shown });
                setError('render');
                return;
            }
            if (ended()) return;
            try {
                const { outcome } = await savePng(blob, `SakaDesk ${data.year} ${getServiceDisplayName(service)}.png`, undefined, run.controller.signal);
                logRecapPersonal('save', { outcome, nickname_shown: run.nickname_shown });
                showSavedNote(t('recap.poster.saveOpened'));
            } catch (e) {
                if (ended()) return;
                const code = e instanceof SaveError ? e.code : 'export_network';
                logRecapPersonal('save_failed', { reason: 'write_failed', error_code: code, nickname_shown: run.nickname_shown });
                setError('write');
            }
        } finally {
            if (saveRun.current === run) saveRun.current = null;
            setSaving(false);
        }
    }

    const held = saving ? t('recap.poster.heldSaving') : undefined;
    const view = { data, copy, fit, serviceId: service, nickname: drawnNickname };

    return (
        <section ref={sectionRef} aria-labelledby={headingId} data-testid="personal-page" className="flex min-h-0 flex-1 flex-col overflow-y-auto p-6">
            <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 md:min-h-0 md:flex-1">
                <h1 id={headingId} tabIndex={-1} ref={headingRef} className="font-display text-heading text-primary outline-none">
                    {t('recap.personal.heading')}
                </h1>
                <div className="flex flex-col gap-6 md:min-h-0 md:flex-1 md:flex-row">
                    <div ref={previewBox} className="relative flex shrink-0 items-start justify-center md:min-h-0 md:flex-1">
                        <figure aria-label={t('recap.personal.previewLabel')} className="relative">
                            <div
                                data-testid="personal-preview"
                                className="overflow-hidden rounded-recap-poster shadow-recap-card forced-colors:outline forced-colors:outline-1"
                                style={{ width: recapTokens.poster.width * scale, height: recapTokens.poster.height * scale }}
                            >
                                <div style={{ transform: `scale(${scale})`, transformOrigin: 'top left' }}>
                                    <PersonalPoster {...view} />
                                </div>
                            </div>
                        </figure>
                    </div>

                    <div className="flex w-full max-w-sm flex-col gap-4">
                        {nickname && (
                            <label className="flex items-center justify-between gap-3">
                                <span aria-hidden="true" className="text-body text-primary">{t('recap.poster.showNickname')}</span>
                                <Switch aria-label={t('recap.poster.showNickname')} disabledReason={held} checked={showNick} onCheckedChange={setShowNick} />
                            </label>
                        )}
                        <div className="flex flex-wrap gap-2">
                            <Button variant="primary" loading={saving} disabledReason={held} onClick={() => { void save(); }}>
                                {t('recap.poster.save')}
                            </Button>
                            <Button variant="ghost" onClick={goBack}>{t(surface === 'home' ? 'memories.common.back' : 'recap.poster.backToList')}</Button>
                        </div>
                        <p data-testid="personal-save-held" role="status" aria-live="polite" className="text-small text-secondary">{held ?? ''}</p>
                        <InlineToast message={savedNote} />
                        {error && (
                            <p data-testid="personal-error" role="alert" aria-live="assertive" className="text-small text-status-danger">{t(ERROR_KEY[error])}</p>
                        )}
                    </div>
                </div>
            </div>

            {createPortal(
                <div
                    aria-hidden="true"
                    data-testid="personal-export"
                    className="pointer-events-none fixed left-[-10000px] top-0"
                    style={groupScopeStyle(serviceGroupId(service))}
                >
                    <PersonalPoster ref={exportRef} {...view} />
                </div>,
                document.body,
            )}
        </section>
    );
};
