/**
 * The cover's ★ clip (spec §6.4, Ref §B.0): the fan's starred video in which her face held
 * longest, muted, looping [start, end) of the clip, cropped so her mean face centre sits where the
 * photo's face does (`COVER_FOCUS`). The photo under it stays as poster and fallback: the clip
 * fades in on its first frame, and a clip that fails to load, decode or play goes away for this
 * visit, badge and all. It autoplays only when the cover shows normally (no reduced motion, not
 * `still`, not paused, window visible); the badge's button pauses it or starts it on purpose
 * (WCAG 2.2.2). There is no `loop` attribute: it seeks back to `start` at `end` and on `ended`
 * (`end` may pass the file's last frame). The source goes through `useMediaSource`, so leaving the
 * cover drops the download. Breadcrumbs: `recap_play` `cover_video` with a reason code
 * (`RECAP_COVER_VIDEO_REASONS`), never the URL.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Pause, Play } from 'lucide-react';
import { useTranslation } from '../../../../i18n';
import { IconButton } from '../../../../design/primitives';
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
}

export const CoverVideo: React.FC<CoverVideoProps> = ({ video, reducedMotion, still, paused }) => {
    const { t } = useTranslation();
    const ref = useRef<HTMLVideoElement>(null);
    const visible = useDocumentVisible();
    const calm = reducedMotion || still;
    // `wanted`: the fan's wish (plays on its own unless calm). `armed`: the element exists (and
    // requests the clip) once it has been wanted; it stays through a pause so play resumes in place.
    const [wanted, setWanted] = useState(!calm);
    const [armed, setArmed] = useState(!calm);
    const [failed, setFailed] = useState(false);
    const [shown, setShown] = useState(false);
    const [size, setSize] = useState<{ w: number; h: number } | null>(null);
    const logged = useRef(new Set<RecapCoverVideoReason>());
    const log = (reason: RecapCoverVideoReason, once = true) => {
        if (once && logged.current.has(reason)) return;
        logged.current.add(reason);
        logRecapPlay('cover_video', { key: 'cover', reason });
    };
    const fail = (reason: 'media_error' | 'play_rejected') => {
        setFailed(true);
        setShown(false);
        log(reason);
    };
    const play = (el: HTMLVideoElement) => {
        el.play().catch((err: unknown) => {
            // A pause or a new source superseded this play(): not a failure.
            if (err instanceof DOMException && err.name === 'AbortError') return;
            fail('play_rejected');
        });
    };
    const mounted = armed && !failed;
    useMediaSource(ref, mounted ? video.media_url : undefined, mounted);
    const run = mounted && wanted && !paused && visible;

    useEffect(() => {
        if (calm) log(reducedMotion ? 'reduced_motion' : 'still');
    // Once per visit, for the state the cover opened in.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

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
                            if (el.videoWidth && el.videoHeight) setSize({ w: el.videoWidth, h: el.videoHeight });
                            if (el.currentTime < video.start || el.currentTime >= video.end) restart(el);
                        }}
                        onTimeUpdate={(e) => { if (e.currentTarget.currentTime >= video.end) restart(e.currentTarget); }}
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
            <div
                data-testid="cover-video-badge"
                className="pointer-events-auto absolute bottom-[18px] left-[18px] flex items-center gap-2 rounded-pill bg-viewer-control py-1 pl-3 pr-1 text-viewer"
            >
                <span className="font-sans text-stage-12 text-shadow-recap">{t('recap.cover.live')}</span>
                <IconButton
                    size="sm"
                    variant="overlay"
                    aria-label={t(wanted ? 'recap.cover.videoPause' : 'recap.cover.videoPlay')}
                    icon={wanted ? <Pause /> : <Play />}
                    onClick={toggle}
                />
            </div>
        </>
    );
};
