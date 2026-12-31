import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pause, Play, X } from 'lucide-react';
import { Trans, useTranslation } from '../../../i18n';
import { Atmosphere, IconButton } from '../../../design/primitives';
import { cn } from '../../../utils/classnames';
import { logRecapPlay, type RecapHoldReason, type RecapStepReason } from '../memoriesLog';
import { jumpToChat } from '../shared/jumpToChat';
import { useReducedMotion } from '../shared/useReducedMotion';
import type { RecapPayload } from './api';
import { keyIsOurs } from './recapKeys';
import { RecapStage } from './RecapStage';
import { RecapJump } from './RecapJump';
import { SLIDE_REGISTRY, entryOf, showDurationMs, slideDarkSpan, slideDurationMs, slideIsDark, slideJumps, type PlayerSlide, type SlideJumpTarget, type SlideRegistry } from './slideRegistry';
import { BAR_INSET, STAGE_W } from './slides/kit/stage';

/** Why the player stepped (`RECAP_STEP_REASONS`): `start` a gate's own ▶, `error` a slide threw and was skipped. */
type StepReason = RecapStepReason;

interface SegmentProps {
    state: 'done' | 'todo' | 'current';
    /** Fraction already shown of the current slide (0..1). */
    from: number;
    /** Remaining time of the current slide, or null when it is not counting down. */
    remainingMs: number | null;
    reducedMotion: boolean;
    /** Bumped when the current slide restarts, so the fill starts over even if `from` and `remainingMs` match. */
    run: number;
    dark: boolean;
}

/**
 * Track and fill per state (Ref §A.5): on paper the stage ink at .14 / .5 and the current one in
 * the group colour (data state); on a dark ground white at .28 / .75 / full, each segment edged by
 * a 1 px navy ring (`shadow-recap-segment-edge`) so a white segment reads on a white photo. The
 * tone is chosen per segment: on a dark slide all take the dark one, on a slide with a `darkSpan`
 * only those whose centre lies in the span.
 */
const SEGMENT_TONE = {
    light: { track: 'bg-recap-ink-faint', done: 'bg-recap-ink-mid', current: 'bg-recap-heat-3', edge: '' },
    dark: { track: 'bg-recap-on-dark-soft', done: 'bg-recap-on-dark-strong', current: 'bg-recap-on-dark', edge: 'shadow-recap-segment-edge' },
} as const;

/** The bar's gap: 6 design px, never under 3 px (an inline length, since `gap-[…]` is not allowed). */
const BAR_GAP: React.CSSProperties = { columnGap: 'max(3px, calc(6px * var(--recap-scale)))' };

/** One progress segment (3 design px, never under 2 px); the current one fills linearly over the remaining time. */
const Segment: React.FC<SegmentProps> = ({ state, from, remainingMs, reducedMotion, run, dark }) => {
    const [armed, setArmed] = useState(false);
    const counting = state === 'current' && remainingMs !== null && !reducedMotion;
    useEffect(() => {
        setArmed(false);
        if (!counting) return;
        const id = requestAnimationFrame(() => setArmed(true));
        return () => cancelAnimationFrame(id);
    }, [counting, from, remainingMs, run]);
    let width = 0;
    if (state === 'done') width = 1;
    else if (state === 'current') width = reducedMotion ? 1 : counting && armed ? 1 : from;
    const tone = SEGMENT_TONE[dark ? 'dark' : 'light'];
    return (
        <div data-testid="recap-progress-segment" data-state={state} className={cn('h-[max(2px,calc(3px*var(--recap-scale)))] flex-1 overflow-hidden rounded-xs', tone.track, tone.edge)}>
            <div
                className={cn('h-full', state === 'done' ? tone.done : tone.current)}
                style={{
                    width: `${width * 100}%`,
                    transitionProperty: counting && armed ? 'width' : 'none',
                    transitionDuration: counting && armed ? `${remainingMs}ms` : undefined,
                    transitionTimingFunction: 'linear',
                }}
            />
        </div>
    );
};

/** Her name inside the heading's `<name>` tag (the tag's own children are ignored, as the cover's). */
const StoryName: React.FC<{ name: string; children?: React.ReactNode }> = ({ name }) => <span lang="ja">{name}</span>;

export interface RecapPlayerProps {
    recap: RecapPayload;
    /** The fan's nickname, already resolved (never empty). */
    nickname: string;
    /** The service the recap belongs to (handed to every slide; the opening passes its service too). */
    serviceId: string;
    onClose: () => void;
    /** The last slide finished (called once); the entry opens the poster page, or returns to the member list. */
    onEnd?: () => void;
    /** The cover's Poster: handed to the gate only (`SlideProps.onPoster`); the entry passes it when the recap has a poster. */
    onPoster?: () => void;
    /** The slide renderers (default {@link SLIDE_REGISTRY}; the opening and tests pass their own). */
    registry?: SlideRegistry;
    /** Play these slides instead of `recap.slides` (the multi-member opening). */
    slides?: readonly PlayerSlide[];
    /** The stage's accessible name; defaults to the year recap's. */
    label?: string;
    /**
     * The view's one `h1`, visually hidden: the story's name. Defaults to the cover's title for her
     * ("The year you walked with {name}", her name `lang="ja"`); the opening passes its own.
     */
    heading?: React.ReactNode;
}

/**
 * A slide shown at its final frame: every entrance inside it starts far in the past, so a reveal
 * or a fall has already finished (`!important` beats the slides' inline stagger delays). A looping
 * ambience (an element marked `data-ambience`, such as the voice slide's rings) is spared, so it
 * keeps its own staggered delay and two rings never fall into step. Play state follows `paused`.
 */
export const STILL_CLASS = '[&_*:not([data-ambience])]:![animation-delay:-1000s]';

/**
 * Catches a slide that throws while rendering, so one bad slide never blanks the story: it draws
 * nothing and tells the player once, which logs `slide_error` and skips it. It lives inside the
 * keyed slide wrapper, so every visit starts with a fresh boundary.
 */
class SlideBoundary extends React.Component<{ onError: () => void; children: React.ReactNode }, { failed: boolean }> {
    state = { failed: false };

    static getDerivedStateFromError(): { failed: boolean } {
        return { failed: true };
    }

    componentDidCatch(): void {
        this.props.onError();
    }

    render(): React.ReactNode {
        return this.state.failed ? null : this.props.children;
    }
}

/**
 * The year recap story player: the landscape `RecapStage` centred in the pane on the context's
 * orbs, progress segments over the stage (app chrome that follows the scale), → / click right
 * for the next slide, ← / click left for the previous one, Space to pause, Esc to close. A slide that shows messages (the registry's `jump`) has the shared "View in chat" beside Pause (`RecapJump`): it opens her chat at the message, or at the one picked from a list when the slide shows several, and the list holds the slide while it is open (`memories_jump` from `recap`). Each slide shows for its registry
 * duration (`slideDurationMs`). A gate slide (the cover) waits for its ▶, Space or → and has no
 * timer, progress bar or step zones; it is handed the show's time (`showMs`) for its length
 * hint and, when given, `onPoster` (the cover's Poster). A slide that calls `onHoldForMedia` stops its timer and moves on at `onMediaEnd`. The pause reaches the slide (`paused`), so media holds too, and
 * playback that ends while paused advances only on resume. The player takes focus when it
 * opens, and takes it back after a step or a restart when the control that held it left with its
 * slide (focus the fan put elsewhere stays). With prefers-reduced-motion nothing animates. The multi-member opening plays through
 * it too, with its own `slides` and `registry`. A slide that throws is skipped (`slide_error`)
 * the way the step that reached it went: back after ←, else forward (a broken first slide reached
 * going back is skipped forward; past the last slide the story ends). The slides sit in one persistent polite live region.
 */
export const RecapPlayer: React.FC<RecapPlayerProps> = ({ recap, nickname, serviceId, onClose, onEnd, onPoster, registry = SLIDE_REGISTRY, slides: slidesProp, label, heading }) => {
    const { t } = useTranslation();
    const reducedMotion = useReducedMotion();
    const memberId = /^[a-z0-9_]{1,40}$/.test(recap.member.id) ? recap.member.id : undefined;

    const source: readonly PlayerSlide[] = slidesProp ?? recap.slides;
    const slides = useMemo(() => source.filter((s) => registry[s.key]), [source, registry]);
    // The slides that have a progress segment: every one but a gate. Index into `slides`.
    const segmented = useMemo(() => slides.flatMap((s, i) => (registry[s.key]?.gate ? [] : [i])), [slides, registry]);
    // The show's time on screen, as this player plays it: what the gate's length hint reads.
    const showMs = useMemo(() => showDurationMs(slides, registry), [slides, registry]);
    const [index, setIndex] = useState(0);
    const [paused, setPaused] = useState(false);
    const [ended, setEnded] = useState(false);
    // Time already shown of the slide at `index` (kept across pauses). `gen` changes on every
    // manual step or restart, so a countdown that was running before it never banks its time
    // over the reset.
    const elapsed = useRef<{ index: number; ms: number; gen: number }>({ index: 0, ms: 0, gen: 0 });
    const pausedRef = useRef(false);
    const [pausedAt, setPausedAt] = useState(0);
    const [restart, setRestart] = useState(0);
    const endedRef = useRef(false);
    // A media slide that finished while the player was paused: its index, stepped past on resume.
    const mediaHeld = useRef<number | null>(null);
    // The slide (index) that asked to hold for its media on this visit: its timer is off until
    // the media ends. A ref too, so a hold and an end in one tick see each other.
    const [holding, setHolding] = useState<number | null>(null);
    const holdingRef = useRef<number | null>(null);
    // The slide reached by a manual step while paused: shown at its final frame (fully revealed),
    // never frozen at frame 0. The pause hold is for a slide that was mid-animation when paused.
    const [still, setStill] = useState<number | null>(null);
    // One visit = one showing of one slide: every step and every restart starts a new one. A
    // slide's callbacks are bound to the visit they were handed for, so a call that arrives after
    // the slide was left (a late media event) does nothing.
    const [visit, setVisit] = useState(0);
    const visitRef = useRef(0);
    const rootRef = useRef<HTMLDivElement>(null);

    // Take focus on open: keys aimed at a widget outside the player are not ours, so a sidebar
    // button the fan just clicked would otherwise keep ← / → / Space / Esc.
    useEffect(() => {
        rootRef.current?.focus({ preventScroll: true });
    }, []);

    useEffect(() => {
        for (const s of source) {
            if (!registry[s.key]) logRecapPlay('skip', { key: s.key, reason: 'not_built', member_id: memberId });
        }
        logRecapPlay('open', { count: slides.length, member_id: memberId });
        // Once per opened recap.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [recap]);

    const slide: PlayerSlide | undefined = slides[index];
    const entry = slide ? entryOf(slide, registry) : undefined;
    const gate = !!entry?.gate;
    const durationMs = slide ? slideDurationMs(slide, registry) : null;
    const dark = slide ? slideIsDark(slide, registry) : false;
    // Where the top band is dark (the whole width on a dark slide, her_day's night side, or none).
    const span = slide ? slideDarkSpan(slide, registry) : null;
    const inDark = (x: number) => span !== null && x >= span[0] && x <= span[1];
    // Pause / Close: their centre lies at about .91–.94 of the stage's width (app-size buttons on a
    // scaled grid); any value well past the span's start works.
    const controlsDark = inDark(0.93);
    const held = holding === index;

    const finish = useCallback(() => {
        if (endedRef.current) return;
        endedRef.current = true;
        setEnded(true);
        logRecapPlay('end', { count: slides.length, member_id: memberId });
        onEnd?.();
    }, [slides.length, memberId, onEnd]);

    // The way the last step went: a slide that throws is skipped the same way (onSlideError).
    const lastDelta = useRef<1 | -1>(1);
    const go = useCallback((delta: 1 | -1, reason: StepReason) => {
        lastDelta.current = delta;
        const next = index + delta;
        if (next >= slides.length) {
            finish();
            return;
        }
        mediaHeld.current = null;
        holdingRef.current = null;
        setHolding(null);
        visitRef.current += 1;
        setVisit(visitRef.current);
        const target = Math.max(0, next);
        // The gate has no Pause control, so it is never shown paused.
        if (pausedRef.current && registry[slides[target].key]?.gate) {
            pausedRef.current = false;
            setPaused(false);
            logRecapPlay('resume', { index: target, reason: 'gate', member_id: memberId });
        }
        elapsed.current = { index: target, ms: 0, gen: elapsed.current.gen + 1 };
        setPausedAt(0);
        setStill(pausedRef.current ? target : null);
        if (target === index) {
            setRestart((n) => n + 1);
            return;
        }
        endedRef.current = false;
        setEnded(false);
        setIndex(target);
        logRecapPlay('step', { index: target, key: slides[target].key, reason, member_id: memberId });
    }, [index, slides, registry, finish, memberId]);

    const togglePause = useCallback(() => {
        const next = !pausedRef.current;
        pausedRef.current = next;
        logRecapPlay(next ? 'pause' : 'resume', { index, member_id: memberId });
        setPaused(next);
        if (!next && mediaHeld.current === index) go(1, 'media');
    }, [index, memberId, go]);

    // The messages the slide shows (the registry's `jump`); a slide without any offers no jump.
    const jumpTargets = useMemo(() => (slide ? slideJumps(slide, registry) : []), [slide, registry]);
    const jumpTo = useCallback((target: SlideJumpTarget) => {
        jumpToChat({ service: serviceId, member_path: target.member_path, id: target.message_id }, recap.member.name, 'recap');
    }, [serviceId, recap.member.name]);
    // The list of a slide with several messages holds the slide while it is open: it pauses a
    // playing slide and resumes it on close (a slide the fan paused stays paused).
    const pausedByList = useRef(false);
    const onJumpList = useCallback((open: boolean) => {
        if (open && !pausedRef.current && !gate) {
            pausedByList.current = true;
            togglePause();
        } else if (!open && pausedByList.current) {
            pausedByList.current = false;
            if (pausedRef.current) togglePause();
        }
    }, [gate, togglePause]);

    const close = useCallback(() => {
        logRecapPlay('close', { index, member_id: memberId });
        onClose();
    }, [index, memberId, onClose]);

    const goRef = useRef(go);
    goRef.current = go;

    // A slide threw: say which (never the error's text, which may quote her words) and skip it the
    // way the step that reached it went, so ← onto a broken slide goes on back. A broken first
    // slide reached going back has nothing before it: it is skipped forward, as on the way in;
    // forward past the last slide the story ends.
    const onSlideError = useCallback(() => {
        logRecapPlay('slide_error', { index, key: slides[index]?.key, member_id: memberId });
        goRef.current(lastDelta.current === -1 && index > 0 ? -1 : 1, 'error');
    }, [index, slides, memberId]);

    // The control that held focus left with its slide (the cover's ▶, a slide's own button): the
    // player takes focus back, so the arrow keys and Esc keep working. Focus the fan put elsewhere stays.
    useEffect(() => {
        const active = document.activeElement;
        if (active === null || active === document.body) rootRef.current?.focus({ preventScroll: true });
    }, [index, restart]);

    // Auto-advance: count down what is left of this slide; a pause banks the time shown. A gate
    // (no duration) and a slide holding for its media have no countdown.
    useEffect(() => {
        if (paused || ended || held || durationMs === null || !slide) return;
        const at = index;
        const { gen } = elapsed.current;
        const shown = elapsed.current.index === at ? elapsed.current.ms : 0;
        const started = Date.now();
        const timer = setTimeout(() => goRef.current(1, 'auto'), Math.max(0, durationMs - shown));
        return () => {
            clearTimeout(timer);
            // Bank only while this countdown is still the live one (a pause or a hold); a step
            // or a restart already reset the clock and must not be overwritten.
            if (elapsed.current.index === at && elapsed.current.gen === gen) {
                elapsed.current = { index: at, ms: shown + (Date.now() - started), gen };
                setPausedAt(Math.min(1, elapsed.current.ms / durationMs));
            }
        };
    }, [index, paused, ended, held, durationMs, slide, restart]);

    // Window, capture phase, so the player sees its keys before any element handler. A handled
    // key is claimed (preventDefault) and stopped here: stopPropagation keeps it from reaching
    // document listeners, element handlers and window bubble-phase listeners, so Esc closes only
    // the player. Other window capture-phase listeners still fire. Keys aimed at a widget outside
    // the player, a dialog or a menu are left alone (`keyIsOurs`). On a gate, Space starts
    // (there is nothing to pause yet) and ← is claimed but does nothing.
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (!keyIsOurs(e, rootRef.current)) return;
            let handled = true;
            if (e.key === 'ArrowRight') go(1, 'key');
            else if (e.key === 'ArrowLeft') {
                if (!gate) go(-1, 'key');
            } else if (e.key === ' ' || e.key === 'Spacebar') {
                if (gate) go(1, 'key');
                else togglePause();
            } else if (e.key === 'Escape') close();
            else handled = false;
            if (!handled) return;
            e.preventDefault();
            e.stopPropagation();
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, [go, togglePause, close, gate]);

    const onStart = useCallback(() => {
        if (visitRef.current !== visit) return;
        go(1, 'start');
    }, [go, visit]);

    const onHoldForMedia = useCallback((reason?: RecapHoldReason) => {
        if (visitRef.current !== visit || holdingRef.current === index) return;
        holdingRef.current = index;
        setHolding(index);
        // A slide may hand the callback straight to an event handler (its argument is then the
        // event), so only a known code is logged.
        const why: RecapHoldReason = reason === 'scroll' ? 'scroll' : 'media';
        logRecapPlay('media_hold', { index, key: slides[index]?.key, reason: why, member_id: memberId });
    }, [index, slides, memberId, visit]);

    // A paused story never moves: playback that ends while paused (a clip error, or a slide with
    // nothing to play reached by a manual step) is held and taken on resume.
    const onMediaEnd = useCallback(() => {
        if (visitRef.current !== visit) return;
        if (pausedRef.current) {
            mediaHeld.current = index;
            logRecapPlay('media_held', { index, key: slides[index]?.key, member_id: memberId });
            return;
        }
        go(1, 'media');
    }, [slides, index, go, memberId, visit]);

    if (!slide || !entry) return null;
    const Slide = entry.component;
    const counting = !paused && !ended && !held && durationMs !== null;
    const remaining = counting ? Math.max(0, durationMs - (elapsed.current.index === index ? elapsed.current.ms : 0)) : null;
    const isStill = still === index;
    const enter = reducedMotion || isStill ? '' : 'animate-reveal motion-reduce:animate-none';
    const position = segmented.indexOf(index);

    // A mouse-down never moves focus to a step zone; a zone Tab focused earlier lets it go, so
    // Space after the click pauses instead of pressing that zone.
    const zoneMouseDown = (e: React.MouseEvent<HTMLButtonElement>) => {
        e.preventDefault();
        const active = document.activeElement;
        if (active instanceof HTMLElement && active.hasAttribute('data-recap-zone')) active.blur();
    };

    const chrome = (
        <>
            {!gate && (
                <>
                    {/* The step zones sit under the slide layer (z-20), which paints an opaque slide, so
                        each zone's focus ring is drawn by a sibling above the layer (z-30) that lights
                        only for its own zone (a named peer). A mouse-down never moves focus to a zone
                        (Tab still can) and drops a zone's earlier focus, so Space after a click pauses
                        instead of pressing a zone. */}
                    <button
                        type="button"
                        aria-label={t('recap.player.prev')}
                        data-recap-zone="prev"
                        onMouseDown={zoneMouseDown}
                        onClick={() => go(-1, 'click')}
                        className="peer/prev absolute bottom-0 left-0 top-12 z-10 w-1/3 focus-visible:outline-none"
                    />
                    <span
                        aria-hidden="true"
                        data-testid="recap-zone-ring-prev"
                        className="pointer-events-none absolute bottom-0 left-0 top-12 z-30 w-1/3 ring-inset ring-accent peer-focus-visible/prev:ring-2"
                    />
                    <button
                        type="button"
                        aria-label={t('recap.player.next')}
                        data-recap-zone="next"
                        onMouseDown={zoneMouseDown}
                        onClick={() => go(1, 'click')}
                        className="peer/next absolute bottom-0 right-0 top-12 z-10 w-2/3 focus-visible:outline-none"
                    />
                    <span
                        aria-hidden="true"
                        data-testid="recap-zone-ring-next"
                        className="pointer-events-none absolute bottom-0 right-0 top-12 z-30 w-2/3 ring-inset ring-accent peer-focus-visible/next:ring-2"
                    />
                </>
            )}
            {/* Off the layer, so it never thins below 2 px; it reads the scale to keep the grid's
                place (22 down, 40 in) and sits above anything a slide draws. */}
            {!gate && position >= 0 && (
                <div
                    role="progressbar"
                    aria-label={t('recap.player.progress', { current: position + 1, total: segmented.length })}
                    aria-valuemin={1}
                    aria-valuemax={segmented.length}
                    aria-valuenow={position + 1}
                    data-tone={dark ? 'dark' : span ? 'mixed' : 'light'}
                    data-recap-progress=""
                    style={BAR_GAP}
                    className="pointer-events-none absolute left-[calc(40px*var(--recap-scale))] right-[calc(40px*var(--recap-scale))] top-[calc(22px*var(--recap-scale))] z-30 flex"
                >
                    {segmented.map((i, k) => (
                        <Segment
                            key={`${slides[i].key}:${i}`}
                            state={i < index || (ended && i === index) ? 'done' : i > index ? 'todo' : 'current'}
                            from={i === index ? pausedAt : 0}
                            remainingMs={i === index ? remaining : null}
                            reducedMotion={reducedMotion}
                            run={i === index ? restart : 0}
                            // The segment's centre as a share of the stage (the bar: BAR_INSET in from each side).
                            dark={inDark((BAR_INSET + ((k + 0.5) * (STAGE_W - 2 * BAR_INSET)) / segmented.length) / STAGE_W)}
                        />
                    ))}
                </div>
            )}
            {/* App size, lined up under the bar's right end on the grid (40 design px in, 36 down). Where
                the ground under them is dark (a dark slide, or a darkSpan that covers their centre, as
                her_day's night side does) they take the overlay look on one bg-recap-badge pill, as on
                the cover's clip badge: on a dark slide the photo under them may still be white (the
                closing sentence's text and scrim can sit on the left). The pill's padding is taken
                back by a negative margin so the buttons stay on the grid. */}
            <div
                data-testid="recap-controls"
                className={cn(
                    'absolute right-[calc(40px*var(--recap-scale))] top-[calc(36px*var(--recap-scale))] z-30 flex gap-1',
                    controlsDark && '-m-0.5 rounded-pill bg-recap-badge p-0.5',
                )}
            >
                {!gate && (
                    <IconButton
                        size="sm"
                        variant={controlsDark ? 'overlay' : 'ghost'}
                        aria-label={paused ? t('recap.player.play') : t('recap.player.pause')}
                        icon={paused ? <Play /> : <Pause />}
                        onClick={togglePause}
                    />
                )}
                {jumpTargets.length > 0 && (
                    <RecapJump key={index} targets={jumpTargets} nickname={nickname} dark={controlsDark} onJump={jumpTo} onListOpen={onJumpList} />
                )}
                <IconButton size="sm" variant={controlsDark ? 'overlay' : 'ghost'} aria-label={t('common.close')} icon={<X />} onClick={close} />
            </div>
        </>
    );

    return (
        <Atmosphere className="flex h-full min-h-0 flex-1">
            {/* The view's one h1 names the story; the slides' titles stay h2. */}
            <h1 className="sr-only">
                {heading ?? <Trans i18nKey="recap.cover.title" components={{ name: <StoryName name={recap.member.name} /> }} />}
            </h1>
            <div ref={rootRef} data-testid="recap-root" tabIndex={-1} className="flex h-full w-full min-w-0 flex-1 items-center justify-center p-6 outline-none">
                <RecapStage
                    slideKey={slide.key}
                    paused={paused}
                    reducedMotion={reducedMotion}
                    dark={dark}
                    label={label ?? t('recap.player.label')}
                    chrome={chrome}
                >
                    {/* One live region for the whole story: it outlives the slides, so the slide
                        that arrives is announced, and so is what changes inside it. */}
                    <div data-testid="recap-live" aria-live="polite" className="pointer-events-none absolute inset-0">
                        {/* The slide lets clicks through to the step zones under the layer, so a
                            slide's own control (`pointer-events-auto`) is clickable and a click
                            anywhere else still steps. */}
                        <div
                            key={`${index}:${restart}`}
                            data-testid={`slide-${slide.key}`}
                            data-still={isStill ? 'true' : undefined}
                            className={cn('pointer-events-none absolute inset-0', enter, isStill && STILL_CLASS)}
                        >
                            <SlideBoundary onError={onSlideError}>
                                <Slide
                                    data={slide.data}
                                    recap={recap}
                                    nickname={nickname}
                                    serviceId={serviceId}
                                    reducedMotion={reducedMotion}
                                    paused={paused}
                                    still={isStill}
                                    onStart={gate ? onStart : undefined}
                                    onPoster={gate ? onPoster : undefined}
                                    showMs={gate ? showMs : undefined}
                                    onHoldForMedia={gate ? undefined : onHoldForMedia}
                                    onMediaEnd={gate ? undefined : onMediaEnd}
                                />
                            </SlideBoundary>
                        </div>
                    </div>
                </RecapStage>
            </div>
        </Atmosphere>
    );
};
