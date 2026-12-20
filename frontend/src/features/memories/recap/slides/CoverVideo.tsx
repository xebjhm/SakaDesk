/**
 * The cover's ★ clip (spec §6.4, Ref §B.0): the fan's best-scored starred video
 * (`recap_photos.pick_video`: her longest unbroken run on screen, weighted by how often and how
 * large her face shows; none below 0.3), muted, looping [start, end) of the clip, cropped so her
 * mean face centre sits where the photo's face does (`COVER_FOCUS`). The photo under it stays as
 * poster and fallback: the clip fades in on its first frame, and a clip that fails to load or play,
 * or whose picture cannot be decoded (an `error`, or metadata with no picture size: a WebView that
 * drops a video track it cannot decode and plays the sound), goes away for this visit, badge and
 * all. A window that cannot play (`end <= start`, or `start` at or past the clip's duration) gives
 * up the same way, quietly.
 *
 * It autoplays only when the cover shows normally (no reduced motion, not `still`, not paused,
 * window visible); reduced motion turning on mid-visit stops it unless the fan has pressed the
 * button (`reduced_motion` is logged only when it stops the clip). The badge's button pauses it
 * or starts it on purpose (WCAG 2.2.2). The badge shows from the start when calm (it is the only
 * way to start the clip), otherwise from the clip's first frame, and then stays until a failure.
 * A failure while focus is in the badge calls `onGone` (the cover moves focus to its ▶); one
 * after the fan's own press is also announced politely.
 *
 * There is no `loop` attribute: it seeks back to `start` at or past `end` (`>=`: `end` is outside
 * the window), when found more than a quarter second before `start`, and on `ended` (`end` may pass
 * the file's last frame). The source goes through `useMediaSource`, so leaving the cover drops the
 * download; the cover keys this component by the clip's URL, so a new clip starts over. Breadcrumbs:
 * `recap_play` `cover_video` with a reason code (`RECAP_COVER_VIDEO_REASONS`), never the URL; only
 * the first failure of an element is logged.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Pause, Play } from 'lucide-react';
import { useTranslation } from '../../../../i18n';
import { IconButton, announce } from '../../../../design/primitives';
import { cn } from '../../../../utils/classnames';
import { useMediaSource } from '../../../../core/media/mediaElement';
import { logRecapPlay, type RecapCoverVideoReason } from '../../memoriesLog';
import type { RecapCoverVideo } from '../api';
import { objectPositionAt } from './kit/objpos';
import { useDocumentVisible } from './kit/useDocumentVisible';

/** The cover's photo column (Ref §B.0) and where her face lands in it. */
export const COVER_W = 560;
export const COVER_H = 800;
export const COVER_FOCUS = { fx: 0.5, fy: 0.4 } as const;

export interface CoverVideoProps {
    video: RecapCoverVideo;
    reducedMotion: boolean;
    still: boolean;
    paused: boolean;
    /** Called when the clip goes away while focus is inside its badge (the cover moves focus to ▶). */
    onGone?: () => void;
}

/** How far before `start` the clip may be found before it is sent back (a seek that lands early). */
const EARLY_S = 0.25;

export const CoverVideo: React.FC<CoverVideoProps> = ({ video, reducedMotion, still, paused, onGone }) => {
    const { t } = useTranslation();
    const ref = useRef<HTMLVideoElement>(null);
    const visible = useDocumentVisible();
    const calm = reducedMotion || still;
    const badWindow = !(video.end > video.start);
    // `wanted`: the fan's wish (plays on its own unless calm). `armed`: the element exists (and
    // requests the clip) once it has been wanted; it stays through a pause so play resumes in place.
    const [wanted, setWanted] = useState(!calm);
    const [armed, setArmed] = useState(!calm && !badWindow);
    const [failed, setFailed] = useState(badWindow);
    const [shown, setShown] = useState(false);
    // The badge is offered from the start when calm (or once reduced motion turns on), otherwise
    // from the first frame (`shown`).
    const [offered, setOffered] = useState(calm);
    const failedRef = useRef(false);
    const pressed = useRef(false);
    const badgeRef = useRef<HTMLDivElement>(null);
    const [size, setSize] = useState<{ w: number; h: number } | null>(null);
    const logged = useRef(new Set<RecapCoverVideoReason>());
    const log = (reason: RecapCoverVideoReason, once = true) => {
        if (once && logged.current.has(reason)) return;
        logged.current.add(reason);
        logRecapPlay('cover_video', { key: 'cover', reason });
    };
    const fail = (reason: 'media_error' | 'play_rejected' | 'bad_window') => {
        // Only the element's first failure counts (an unsupported source can also reject play()).
        if (failedRef.current) return;
        failedRef.current = true;
        const hadFocus = !!badgeRef.current?.contains(document.activeElement);
        setFailed(true);
        setShown(false);
        log(reason);
        // The fan asked for it, so say it went; a clip that fails unseen stays silent.
        if (pressed.current) announce(t('recap.cover.videoUnavailable'));
        // Hand focus on before the badge unmounts, so a key never lands on <body> (the player's).
        if (hadFocus) onGone?.();
    };
    const play = (el: HTMLVideoElement) => {
        el.play().catch((err: unknown) => {
            // A pause or a new source superseded this play(): not a failure. An unsupported
            // source is reported by the `error` event, which logs it as `media_error`.
            if (err instanceof DOMException && (err.name === 'AbortError' || err.name === 'NotSupportedError')) return;
            fail('play_rejected');
        });
    };
    const mounted = armed && !failed;
    useMediaSource(ref, mounted ? video.media_url : undefined, mounted);
    const run = mounted && wanted && !paused && visible;

    useEffect(() => {
        if (badWindow) {
            failedRef.current = true;
            log('bad_window');
        } else if (still && !reducedMotion) {
            log('still');
        }
    // Once per visit, for the state the cover opened in.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
        // Reduced motion (at open or turned on mid-visit) stops the clip unless the fan chose it.
        if (!reducedMotion || failedRef.current) return;
        setOffered(true);
        if (pressed.current) return;
        setWanted(false);
        log('reduced_motion');
    }, [reducedMotion]);

    useEffect(() => {
        const el = ref.current;
        if (!el || !mounted) return;
        if (!run) {
            el.pause();
            return;
        }
        play(el);
    // `play` only calls the element and, on a refusal, sets state and logs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [run, mounted]);

    const restart = (el: HTMLVideoElement) => {
        el.currentTime = video.start;
    };
    const toggle = () => {
        pressed.current = true;
        const next = !wanted;
        setWanted(next);
        if (next) setArmed(true);
        log(next ? 'user_play' : 'user_pause', false);
    };

    if (failed) return null;
    return (
        <>
            {mounted && (
                <div data-testid="cover-video-box" aria-hidden="true" className="absolute left-0 top-0 h-[800px] w-[560px] mask-recap-fade">
                    <video
                        ref={ref}
                        data-testid="cover-video"
                        muted
                        playsInline
                        preload="metadata"
                        disablePictureInPicture
                        tabIndex={-1}
                        aria-hidden="true"
                        className={cn(
                            'h-full w-full object-cover transition-opacity duration-glide ease-standard motion-reduce:transition-none',
                            shown ? 'opacity-100' : 'opacity-0',
                        )}
                        style={size ? { objectPosition: objectPositionAt(video.focus.x, video.focus.y, size.w, size.h, COVER_W, COVER_H, COVER_FOCUS.fx, COVER_FOCUS.fy) } : undefined}
                        onLoadedMetadata={(e) => {
                            const el = e.currentTarget;
                            if (Number.isFinite(el.duration) && video.start >= el.duration) {
                                fail('bad_window');
                                return;
                            }
                            // No picture size: the picture cannot be decoded (only the sound would play).
                            if (!el.videoWidth || !el.videoHeight) {
                                fail('media_error');
                                return;
                            }
                            setSize({ w: el.videoWidth, h: el.videoHeight });
                            if (el.currentTime < video.start || el.currentTime >= video.end) restart(el);
                        }}
                        onTimeUpdate={(e) => {
                            const at = e.currentTarget.currentTime;
                            if (at >= video.end || at < video.start - EARLY_S) restart(e.currentTarget);
                        }}
                        onEnded={(e) => {
                            // The file ended before `end`: wrap as at `end`, and keep playing if it should.
                            restart(e.currentTarget);
                            if (run) play(e.currentTarget);
                        }}
                        onPlaying={() => {
                            setShown(true);
                            log('playing');
                        }}
                        onError={() => fail('media_error')}
                    />
                </div>
            )}
            {(offered || shown) && (
            <div
                ref={badgeRef}
                data-testid="cover-video-badge"
                className="pointer-events-auto absolute bottom-[18px] left-[18px] flex items-center gap-2 rounded-pill bg-recap-badge py-1 pl-3 pr-1 text-viewer"
            >
                <span className="font-sans text-stage-12">{t('recap.cover.live')}</span>
                <IconButton
                    size="sm"
                    variant="overlay"
                    aria-label={t(wanted ? 'recap.cover.videoPause' : 'recap.cover.videoPlay')}
                    icon={wanted ? <Pause /> : <Play />}
                    onClick={toggle}
                />
            </div>
            )}
        </>
    );
};
