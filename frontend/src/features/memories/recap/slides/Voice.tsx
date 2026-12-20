/**
 * Her voice this year (Ref §B.8): how long her calls ran together (her voice messages are her
 * calls in this app), how many there were, how many came late at night, the longest one; and one
 * of them on the right as an incoming call the reader can answer and hear again. The one slide of
 * the recap with sound, and the one besides the cover (▶, Poster, the clip's pause / play) with
 * buttons.
 *
 * Nothing sounds until the reader presses answer: the slide first asks the player to hold
 * (`onHoldForMedia`), then plays the pick's audio as the one Memories voice (`useVoicePlayback`,
 * key {@link VOICE_PLAYBACK_KEY}). Whatever ends the call — its end, decline, a load or play error
 * (after a moment, so the reader can read why), another Memories voice taking over — calls
 * `onMediaEnd` once. Leaving the slide stops the audio and releases the voice without calling
 * the player. The player's Pause pauses the audio and the buttons; the reader's own pause keeps
 * the call held and paused through the player's Pause and resume. Unanswered, the slide plays its
 * eight seconds like any other.
 *
 * A button that does nothing right now says why (the design system's disabled rule): it stays
 * focusable, is `aria-disabled`, and is described by the hint on screen (the call is over or cannot
 * play) or by a sentence of its own (the recap is paused). `still` is a motion flag only (the
 * player sets it on a step taken while paused and keeps it after the resume): it never blocks a
 * press. The rings and the answer pulse are a looping ambience: they follow the player's pause and
 * reduced motion, not `still`; they carry `data-ambience`, so the player's still class (entrances
 * at their end) leaves their staggered delays alone. Only the gallery's dev-only call shot is
 * inert (a frozen picture).
 */
import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Pause, Phone, PhoneOff, Play } from 'lucide-react';
import { Trans, useTranslation } from '../../../../i18n';
import { Avatar } from '../../../../design/primitives';
import { cn } from '../../../../utils/classnames';
import { logRecapPlay } from '../../memoriesLog';
import { createAudioElement } from '../../shared/clipSequencer';
import { useVoicePlayback } from '../../shared/voicePlayback';
import type { VoiceData } from '../api';
import {
    formatCount, voiceFallbacks, voiceHintCopy, voiceLongestCopy, voiceMediaUrl, voiceMinutesSize, voiceNightCopy, voiceStatusCopy,
    voiceTitleCopy, type VoiceCallState, type VoiceMinutesSize,
} from '../recapCopy';
import type { SlideProps } from './common';
import { playState } from './style';
import { useCallShot } from './kit/callShot';
import { Eyebrow, SlideSub, SlideTitle } from './kit/chrome';
import { SlideFrame } from './kit/SlideFrame';
import { useDataFallbacks } from './kit/useDataFallbacks';

const KEY = 'voice';
/** The slide's key in the Memories voice coordinator. */
export const VOICE_PLAYBACK_KEY = 'recap|voice';
/** A call that failed shows why for this long before the player moves on. */
export const FAILED_LINGER_MS = 3000;
/** Where the gallery's fixed playing / paused states draw the quiet bar. */
const SHOT_PROGRESS = 1 / 3;

const MINUTES_TEXT: Record<VoiceMinutesSize, string> = { 170: 'text-stage-170', 132: 'text-stage-132', 84: 'text-stage-84' };

/** The design system's focus ring, which also reads on the night ground (its offset is light). */
const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface';
/**
 * The call buttons: 72 design px circles (about 54 CSS px at the smallest window), above the step
 * zones. The design system's button states: hover brightens and lifts, a press shrinks and darkens
 * (no lift or shrink under reduced motion); blocked keeps its colour at 40 % with no feedback.
 */
const CALL_BUTTON = cn(
    'inline-flex h-[72px] w-[72px] items-center justify-center rounded-full text-inverse transition duration-fast ease-standard',
    'hover:-translate-y-px hover:brightness-106 active:scale-97 active:brightness-94',
    'motion-reduce:hover:translate-y-0 motion-reduce:active:scale-100',
    'aria-disabled:cursor-not-allowed aria-disabled:opacity-40',
    'aria-disabled:hover:translate-y-0 aria-disabled:hover:brightness-100 aria-disabled:active:scale-100 aria-disabled:active:brightness-100',
    FOCUS,
);

/** Why a call button does nothing now: the id of the text that says so, and that text as its title. */
interface Blocked {
    describedBy: string;
    title: string;
}

interface CallButtonProps {
    testId: string;
    label: string;
    onPress: () => void;
    /** Null when it acts. */
    blocked: Blocked | null;
    /** The gallery's dev-only call shot: no press, out of the Tab order, not a pointer target. */
    inert: boolean;
    /** It runs a looping ambience (the answer pulse): spared from the still class's end frame. */
    ambience?: boolean;
    className?: string;
    style?: React.CSSProperties;
    children: React.ReactNode;
}

/** A round call button on the design system's disabled contract (as `IconButton`'s `disabledReason`). */
const CallButton: React.FC<CallButtonProps> = ({ testId, label, onPress, blocked, inert, ambience, className, style, children }) => (
    <button
        type="button"
        data-testid={testId}
        data-call-button=""
        data-ambience={ambience ? '' : undefined}
        aria-label={label}
        aria-disabled={blocked ? true : undefined}
        aria-describedby={blocked?.describedBy}
        title={blocked?.title}
        tabIndex={inert ? -1 : undefined}
        onClick={blocked || inert ? undefined : onPress}
        className={cn(CALL_BUTTON, !inert && 'pointer-events-auto', className)}
        style={style}
    >
        {children}
    </button>
);

/** A title's clause (`<c>`): kept whole on its line, so a line breaks between clauses. */
const Clause: React.FC<{ children?: React.ReactNode }> = ({ children }) => (
    <span data-testid="voice-clause" className="inline-block max-w-full">{children}</span>
);

/** The call that is sounding: its element, how to detach its listeners, and its play in flight. */
interface Session {
    audio: HTMLAudioElement;
    detach: () => void;
    /** A `play()` has not settled yet: do not start another. */
    pending: boolean;
    /** `voice_clip` was logged (the first play that went through). */
    started: boolean;
}

/** Silences an element and lets go of its source. */
function release(s: Session): void {
    s.detach();
    s.audio.pause();
    s.audio.removeAttribute('src');
    s.audio.load();
}

const isAbort = (err: unknown) => err instanceof Error && err.name === 'AbortError';

export const Voice: React.FC<SlideProps<VoiceData>> = ({ data, recap, reducedMotion, paused, onHoldForMedia, onMediaEnd }) => {
    const { t, i18n } = useTranslation();
    const url = voiceMediaUrl(data.pick);
    const [own, setOwn] = useState<VoiceCallState>(url ? 'ringing' : 'unavailable');
    const [progress, setProgress] = useState(0);
    // Answered at least once: the left button hangs up from then on, before that it declines.
    const [answered, setAnswered] = useState(false);
    const hintId = useId();
    const pausedId = useId();
    // The gallery may hold the call at a state (dev only): drawn, never played.
    const shot = useCallShot();
    const call: VoiceCallState = shot ?? own;

    // What the slide draws differently from the payload: once per visit, by code only.
    useDataFallbacks(KEY, useMemo(() => voiceFallbacks(data), [data]));

    // The callbacks of the current render (the player binds them to this visit).
    const holdRef = useRef(onHoldForMedia);
    holdRef.current = onHoldForMedia;
    const endRef = useRef(onMediaEnd);
    endRef.current = onMediaEnd;
    const ended = useRef(false);
    const session = useRef<Session | null>(null);
    const linger = useRef<ReturnType<typeof setTimeout> | null>(null);
    // The call should be sounding now (answered, not paused by the reader or the player).
    const sounding = useRef(false);
    const claimVoice = useVoicePlayback((st) => st.play);
    const releaseVoice = useVoicePlayback((st) => st.stop);

    /** Tells the player the call is over: once per visit, whatever ended it. */
    const endOnce = useCallback(() => {
        if (linger.current) clearTimeout(linger.current);
        linger.current = null;
        if (ended.current) return;
        ended.current = true;
        endRef.current?.();
    }, []);

    /** Stops the sounding call, if any, and gives the voice back; false when there was none. */
    const stopSession = useCallback((): boolean => {
        const s = session.current;
        if (!s) return false;
        // Cleared first, so the coordinator's stop below finds nothing of ours to pre-empt.
        session.current = null;
        sounding.current = false;
        release(s);
        releaseVoice(VOICE_PLAYBACK_KEY);
        return true;
    }, [releaseVoice]);

    const finish = useCallback((reason: 'ended' | 'declined' | 'preempted') => {
        if (!stopSession()) return;
        logRecapPlay('voice_end', reason === 'ended' ? { key: KEY } : { key: KEY, reason });
        setOwn(reason === 'declined' ? 'declined' : 'ended');
        endOnce();
    }, [stopSession, endOnce]);

    const fail = useCallback((reason: 'media_error' | 'play_rejected') => {
        if (!stopSession()) return;
        logRecapPlay('voice_error', { key: KEY, reason });
        setOwn('failed');
        linger.current = setTimeout(endOnce, FAILED_LINGER_MS);
    }, [stopSession, endOnce]);

    const playNow = useCallback((s: Session) => {
        s.pending = true;
        let played: Promise<void>;
        try {
            played = Promise.resolve(s.audio.play());
        } catch (err) {
            played = Promise.reject(err);
        }
        played.then(() => {
            s.pending = false;
            if (session.current !== s || s.started) return;
            s.started = true;
            logRecapPlay('voice_clip', { key: KEY, index: 0 });
        }, (err: unknown) => {
            s.pending = false;
            // A play paused before it began (by the reader or the player) is not a failure;
            // if the call was continued meanwhile, start it again.
            if (session.current !== s || !sounding.current) return;
            if (isAbort(err) && s.audio.paused) playNow(s);
            else fail('play_rejected');
        });
    }, [fail]);

    const answer = () => {
        if (shot || paused) return;
        if (own === 'playing') setOwn('paused');
        else if (own === 'paused') setOwn('playing');
        else if (own === 'ringing' && url && !session.current) {
            // The player stops its timer before anything sounds.
            holdRef.current?.();
            const why = data.pick.why === 'star' || data.pick.why === 'longest' ? data.pick.why : undefined;
            logRecapPlay('voice_start', { key: KEY, reason: why });
            const audio = createAudioElement();
            const onEnded = () => { if (session.current === s) finish('ended'); };
            const onError = () => { if (session.current === s) fail('media_error'); };
            const onTime = () => {
                if (session.current !== s) return;
                const total = data.pick.seconds > 0 ? data.pick.seconds : audio.duration;
                if (Number.isFinite(total) && total > 0) setProgress(Math.min(1, audio.currentTime / total));
            };
            audio.addEventListener('ended', onEnded);
            audio.addEventListener('error', onError);
            audio.addEventListener('timeupdate', onTime);
            const s: Session = {
                audio,
                pending: false,
                started: false,
                detach: () => {
                    audio.removeEventListener('ended', onEnded);
                    audio.removeEventListener('error', onError);
                    audio.removeEventListener('timeupdate', onTime);
                },
            };
            session.current = s;
            // Another Memories voice starting (or the radio's sleep timer) ends this call.
            claimVoice(VOICE_PLAYBACK_KEY, {
                stop: () => { if (session.current === s) finish('preempted'); },
                fadeOut: async () => { if (session.current === s) finish('preempted'); },
            });
            audio.src = url;
            sounding.current = true;
            setAnswered(true);
            setOwn('playing');
            // Played in the press itself, so the browser sees the reader's gesture.
            playNow(s);
        }
    };

    const decline = () => {
        if (shot || paused) return;
        if (session.current) {
            finish('declined');
            return;
        }
        if (own === 'ended' || own === 'declined') return;
        logRecapPlay('skip', { key: KEY, reason: 'declined' });
        setOwn('declined');
        endOnce();
    };

    // Follow the reader's pause and the player's: the audio sounds only while both let it.
    useEffect(() => {
        const s = session.current;
        if (!s) return;
        const want = own === 'playing' && !paused;
        sounding.current = want;
        if (want && s.audio.paused && !s.pending) playNow(s);
        else if (!want && !s.audio.paused) s.audio.pause();
    }, [own, paused, playNow]);

    // Leaving the slide: silence the call and give the voice back, without calling the player.
    useEffect(() => () => {
        if (linger.current) clearTimeout(linger.current);
        linger.current = null;
        const s = session.current;
        if (s) {
            session.current = null;
            sounding.current = false;
            release(s);
            logRecapPlay('voice_end', { key: KEY, reason: 'left' });
        }
        releaseVoice(VOICE_PLAYBACK_KEY);
    }, [releaseVoice]);

    const unit = t('recap.voice.minutesUnit', { count: data.minutes });
    const minutes = formatCount(data.minutes, i18n.language);
    const night = voiceNightCopy(data);
    const longest = voiceLongestCopy(data, t);
    const status = voiceStatusCopy(data.pick, t);
    const hint = voiceHintCopy(data.pick.why, call);
    const title = voiceTitleCopy(data);

    const live = call === 'ringing' || call === 'playing' || call === 'paused';
    const canAnswer = live && !paused;
    const canDecline = (live || call === 'failed' || call === 'unavailable') && !paused;
    const showRings = call === 'ringing' || call === 'unavailable';
    // The rings and the pulse: a looping ambience while it rings, held by the player's pause, at rest
    // under reduced motion; `still` (an entrance at its final frame) does not stop them.
    const moving = call === 'ringing' && !reducedMotion;
    const onCall = call === 'playing' || call === 'paused';
    const shown = shot ? SHOT_PROGRESS : progress;
    const answerLabel = call === 'playing' ? t('recap.voice.pause') : call === 'paused' ? t('recap.voice.resume') : t('recap.voice.answer');
    const AnswerIcon = call === 'playing' ? Pause : call === 'paused' ? Play : Phone;
    const declineLabel = shot || answered ? t('recap.voice.decline') : t('recap.voice.reject');
    const hintText = t(hint.key);
    // Why a button does nothing: the call is over or cannot play (the hint says so), else the recap is paused.
    const overReason: Blocked = { describedBy: hintId, title: hintText };
    const pausedReason: Blocked = { describedBy: pausedId, title: t('recap.voice.reasonPaused') };
    const answerBlocked = canAnswer ? null : live ? pausedReason : overReason;
    const declineBlocked = canDecline ? null : call === 'ended' || call === 'declined' ? overReason : pausedReason;
    // Only the dev-only call shot is inert: a frozen picture of a state the audio never produced.
    const inert = shot !== null;

    return (
        <SlideFrame variant="night" slideKey={KEY}>
            <div className="absolute left-[72px] top-[118px] w-[520px]">
                <Eyebrow>{t('recap.voice.eyebrow')}</Eyebrow>
                {/* The unit's own space keeps the number and the word apart for a screen reader. */}
                <p data-testid="voice-minutes" className="-ml-1.5 mb-3.5 mt-4 whitespace-nowrap font-display text-stage-30 font-light text-recap-on-dark">
                    <span data-testid="voice-minutes-number" className={cn('tracking-stage-tight', MINUTES_TEXT[voiceMinutesSize(minutes, unit)])}>
                        {minutes}
                    </span>
                    {' '}
                    <span className="ml-1 text-recap-on-dark-strong">{unit}</span>
                </p>
                <SlideTitle size={34}>
                    <Trans i18nKey={title.key} count={data.count} components={{ c: <Clause /> }} />
                </SlideTitle>
                {night && <SlideSub className="mt-4"><span data-testid="voice-night">{t(night.key, night.params)}</span></SlideSub>}
                <SlideSub className={night ? 'mt-1' : 'mt-4'}>
                    <span data-testid="voice-longest">{t(longest.key, longest.params)}</span>
                </SlideSub>
            </div>

            <div data-testid="voice-call" data-call={call} className="absolute bottom-[70px] left-[690px] right-[90px] top-[92px] flex flex-col items-center justify-center text-center">
                <div className="relative flex h-[270px] w-[270px] items-center justify-center">
                    {showRings && [0, 1].map((i) => (
                        <span
                            key={i}
                            data-testid="voice-ring"
                            data-ambience=""
                            aria-hidden="true"
                            className={cn(
                                'absolute inset-0 rounded-full border-2 border-recap-on-dark-mid',
                                // At rest the two rings stand where the ringing passes them.
                                moving ? 'animate-recap-ring motion-reduce:animate-none' : i === 0 ? 'scale-90 opacity-60' : 'scale-105 opacity-30',
                            )}
                            style={moving ? { animationDelay: `${i * 1300}ms`, ...playState(paused) } : undefined}
                        />
                    ))}
                    <div data-testid="voice-avatar" lang="ja" className="relative">
                        <Avatar
                            src={recap.member.avatar_url ?? undefined}
                            name={recap.member.name}
                            decorative
                            className="h-[190px] w-[190px] font-display text-stage-72 shadow-recap-ring"
                        />
                    </div>
                </div>
                <p data-testid="voice-name" lang="ja" className="mt-4 max-w-full break-words font-display text-stage-30 font-semibold text-recap-on-dark">
                    {recap.member.name}
                </p>
                <p data-testid="voice-status" className="max-w-full text-balance font-sans text-stage-15 tracking-stage-meta text-recap-on-dark">
                    {t(status.key, status.params)}
                </p>
                {/* A quiet bar while on the call; its room is kept, so the buttons never move. */}
                <div
                    data-testid="voice-progress"
                    data-voice-progress=""
                    aria-hidden="true"
                    className={cn('mt-3 h-1 w-[216px] overflow-hidden rounded-pill bg-recap-on-dark-soft', !onCall && 'invisible')}
                >
                    <div className="h-full bg-recap-on-dark" style={{ width: `${Math.round(shown * 100)}%` }} />
                </div>
                <div className="mt-6 flex w-[216px] justify-between">
                    <CallButton testId="voice-decline" label={declineLabel} onPress={decline} blocked={declineBlocked} inert={inert} className="bg-status-danger">
                        <PhoneOff aria-hidden="true" strokeWidth={1.75} className="h-8 w-8" />
                    </CallButton>
                    <CallButton
                        testId="voice-answer"
                        label={answerLabel}
                        onPress={answer}
                        blocked={answerBlocked}
                        inert={inert}
                        ambience={moving}
                        className={cn('bg-status-success', moving && 'animate-recap-pulse motion-reduce:animate-none')}
                        style={moving ? playState(paused) : undefined}
                    >
                        <AnswerIcon aria-hidden="true" strokeWidth={1.75} className="h-8 w-8" />
                    </CallButton>
                </div>
                {paused && <span id={pausedId} data-testid="voice-paused-reason" aria-hidden="true" className="sr-only">{t('recap.voice.reasonPaused')}</span>}
                <p id={hintId} data-testid="voice-hint" className="mt-4 max-w-full text-balance font-sans text-stage-14 text-recap-on-dark">
                    {hintText}
                </p>
            </div>
        </SlideFrame>
    );
};
