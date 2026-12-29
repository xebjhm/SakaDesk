import { useState, useEffect, useRef, useCallback } from 'react';
import { persisted } from '../persistence/persisted';
import { clientLog } from '../../utils/clientLog';
import { breadcrumbCode } from '../../utils/breadcrumbCode';

const DEFAULT_VOLUME = 0.5; // 50% slider = gain 1.0 = original recording volume
/** Below this level the sound is hardly heard: it is never kept as the level to restore. */
const MIN_AUDIBLE_VOLUME = 0.05;

/** Two decimals (the slider's own step), so repeated key steps reach exactly 0. */
const roundVolume = (value: number) => Math.round(value * 100) / 100;

/** The volume as one player shows it. */
export interface VolumeLevels {
    volume: number;
    isMuted: boolean;
    /** The level the mute button silenced; null when it did not. */
    mutedVolume: number | null;
    /** The last audible level. */
    savedVolume: number;
}

/** What a playing element needs to go on sounding the same without its player. */
export interface VolumeGraph {
    context: AudioContext | null;
    gain: GainNode | null;
    source: MediaElementAudioSourceNode | null;
    levels: VolumeLevels;
}

/**
 * Hook for audio volume control with amplification beyond native browser limits.
 *
 * Uses Web Audio API GainNode to allow volume above 100% (original):
 * - Slider 0.0 = silence (gain 0.0)
 * - Slider 0.5 = original volume (gain 1.0)
 * - Slider 1.0 = 2x amplified (gain 2.0)
 *
 * The HTML media element's volume is always set to 1.0. All volume
 * control is done through the GainNode.
 *
 * @param storageKey - persisted app-state pref key for the volume preference
 * @param initial - the levels of an element this player takes over ({@link VolumeGraph}); without
 *   it the persisted volume
 */
export function useAmplifiedVolume(storageKey: string, initial?: VolumeLevels) {
    const [volume, setVolumeState] = useState(() => {
        if (initial) return initial.volume;
        const saved = persisted.getPref<string | null>(storageKey, null);
        if (saved !== null) {
            const vol = parseFloat(saved);
            if (!isNaN(vol) && vol >= 0 && vol <= 1) return roundVolume(vol);
        }
        return DEFAULT_VOLUME;
    });
    const [isMuted, setIsMuted] = useState(initial?.isMuted ?? false);
    // The last audible level, restored when the volume was lowered to 0.
    const savedVolumeRef = useRef(initial?.savedVolume ?? (volume >= MIN_AUDIBLE_VOLUME ? volume : DEFAULT_VOLUME));
    // The level the mute button silenced, restored exactly by unmuting.
    const mutedVolumeRef = useRef<number | null>(initial?.mutedVolume ?? null);
    // The last audible level when the current slider drag began; null outside a drag.
    const dragStartRef = useRef<number | null>(null);
    const volumeRef = useRef(volume); // Track current volume for connectElement
    const isMutedRef = useRef(isMuted); // For detachGraph

    // Web Audio API refs
    const audioContextRef = useRef<AudioContext | null>(null);
    const gainNodeRef = useRef<GainNode | null>(null);
    const sourceNodeRef = useRef<MediaElementAudioSourceNode | null>(null);
    const connectedElementRef = useRef<HTMLMediaElement | null>(null);
    // The element passed to connectElement (routed through the graph only once it plays)
    const registeredElementRef = useRef<HTMLMediaElement | null>(null);
    const playListenerRef = useRef<(() => void) | null>(null);

    // Keep the refs in sync with state
    useEffect(() => {
        volumeRef.current = volume;
        isMutedRef.current = isMuted;
    }, [volume, isMuted]);

    const setVolume = useCallback((newVolume: number) => {
        const clamped = roundVolume(Math.max(0, Math.min(1, newVolume)));
        setVolumeState(clamped);
        persisted.setPref(storageKey, clamped.toString());
        if (clamped > 0) {
            if (clamped >= MIN_AUDIBLE_VOLUME) savedVolumeRef.current = clamped;
            setIsMuted(false);
        } else if (dragStartRef.current !== null) {
            // Dragged down to silence: remember the level from before the drag, not a step on the way.
            savedVolumeRef.current = dragStartRef.current;
        }
    }, [storageKey]);

    const toggleMute = useCallback(() => {
        if (isMuted || volume === 0) {
            // Unmuting (a volume of 0 counts as muted, as the button says): restore the level from before
            const restored = (isMuted ? mutedVolumeRef.current : null) ?? savedVolumeRef.current;
            setVolumeState(restored);
            setIsMuted(false);
            persisted.setPref(storageKey, restored.toString());
        } else {
            // Muting: save current volume, set to 0
            mutedVolumeRef.current = volume;
            setVolumeState(0);
            setIsMuted(true);
        }
    }, [isMuted, volume, storageKey]);

    const startVolumeDrag = useCallback(() => { dragStartRef.current = savedVolumeRef.current; }, []);
    const endVolumeDrag = useCallback(() => { dragStartRef.current = null; }, []);

    /**
     * Route the registered element through the gain pipeline, creating the
     * AudioContext on first use, and resume the context if it is suspended.
     * Runs from the element's `play` event; players also call it right before
     * `play()` so the graph exists (and the resume happens inside the click)
     * before any sound comes out. No-op without a registered element.
     */
    // Each failure phase is logged once per hook instance.
    const loggedPhasesRef = useRef(new Set<string>());
    const logOnce = useCallback((phase: 'amp_connect_failed' | 'amp_resume_failed', err: unknown) => {
        if (loggedPhasesRef.current.has(phase)) return;
        loggedPhasesRef.current.add(phase);
        clientLog('media_playback', { phase, error_type: breadcrumbCode(err) });
    }, []);

    const prepareForPlayback = useCallback(() => {
        const element = registeredElementRef.current;
        if (!element) return;

        // If the AudioContext was closed (e.g., React StrictMode cleanup cycle),
        // reset all refs so we can reconnect. Per Web Audio spec, closing a
        // context frees its MediaElementSources, allowing the element to be
        // reconnected to a new context.
        if (audioContextRef.current?.state === 'closed') {
            audioContextRef.current = null;
            gainNodeRef.current = null;
            sourceNodeRef.current = null;
            connectedElementRef.current = null;
        }

        // Create the AudioContext on first playback, not on mount: a chat
        // full of video bubbles must not hold one context per bubble.
        if (!audioContextRef.current) {
            audioContextRef.current = new AudioContext();
        }
        const ctx = audioContextRef.current;

        if (connectedElementRef.current !== element) {
            // Drop the previous element's source when rebinding to a new element
            if (sourceNodeRef.current) {
                try { sourceNodeRef.current.disconnect(); } catch { /* already disconnected */ }
                sourceNodeRef.current = null;
            }

            if (!gainNodeRef.current) {
                gainNodeRef.current = ctx.createGain();
                gainNodeRef.current.connect(ctx.destination);
            }
            // Set the gain from the current volume (effects may have run before the context existed)
            gainNodeRef.current.gain.value = volumeRef.current * 2;

            try {
                const source = ctx.createMediaElementSource(element);
                source.connect(gainNodeRef.current);
                sourceNodeRef.current = source;
                connectedElementRef.current = element;
                // Ensure native volume is maxed — all control via GainNode
                element.volume = 1;
            } catch (err) {
                // Element may already be connected to an AudioContext (e.g., hot reload)
                logOnce('amp_connect_failed', err);
            }
        }

        // Playback starts from a user gesture, so a suspended context can resume now.
        if (ctx.state === 'suspended') {
            ctx.resume().catch((err) => logOnce('amp_resume_failed', err));
        }
    }, [logOnce]);

    /**
     * Register the media element whose sound this hook amplifies. Cheap: it only
     * listens for `play`; the AudioContext and the element's source node are
     * created by {@link prepareForPlayback} when playback first starts.
     * Safe to call multiple times (e.g. from a ref callback) — the same element is
     * registered once. If a context already exists, a new element is routed now.
     */
    const connectElement = useCallback((element: HTMLMediaElement | null) => {
        if (!element || element === registeredElementRef.current) return;

        // Drop the play listener of a previously registered element
        if (registeredElementRef.current && playListenerRef.current) {
            registeredElementRef.current.removeEventListener('play', playListenerRef.current);
        }
        registeredElementRef.current = element;
        element.addEventListener('play', prepareForPlayback);
        playListenerRef.current = prepareForPlayback;

        if (audioContextRef.current && audioContextRef.current.state !== 'closed') {
            prepareForPlayback();
        }
    }, [prepareForPlayback]);

    /**
     * Give the registered element's graph away: this hook forgets it, so its unmount closes
     * nothing. Whoever gets it closes the context, or hands it to {@link adoptGraph}.
     */
    const detachGraph = useCallback((): VolumeGraph => {
        const graph: VolumeGraph = {
            context: audioContextRef.current,
            gain: gainNodeRef.current,
            source: sourceNodeRef.current,
            levels: {
                volume: volumeRef.current,
                isMuted: isMutedRef.current,
                mutedVolume: mutedVolumeRef.current,
                savedVolume: savedVolumeRef.current,
            },
        };
        if (registeredElementRef.current && playListenerRef.current) {
            registeredElementRef.current.removeEventListener('play', playListenerRef.current);
        }
        audioContextRef.current = null;
        gainNodeRef.current = null;
        sourceNodeRef.current = null;
        connectedElementRef.current = null;
        registeredElementRef.current = null;
        playListenerRef.current = null;
        return graph;
    }, []);

    /**
     * Take over an element with the graph another instance of this hook gave away. Its levels are
     * not read here: pass them as `initial`. Call it before `connectElement`, which then finds the
     * element registered.
     */
    const adoptGraph = useCallback((element: HTMLMediaElement, graph: VolumeGraph) => {
        audioContextRef.current = graph.context;
        gainNodeRef.current = graph.gain;
        sourceNodeRef.current = graph.source;
        connectedElementRef.current = graph.source ? element : null;
        registeredElementRef.current = element;
        element.addEventListener('play', prepareForPlayback);
        playListenerRef.current = prepareForPlayback;
    }, [prepareForPlayback]);

    // Update gain value whenever volume changes
    useEffect(() => {
        if (gainNodeRef.current) {
            gainNodeRef.current.gain.value = volume * 2;
        }
    }, [volume]);

    // Close the AudioContext and drop the play listener on unmount. Without this,
    // each player that has played holds an open AudioContext for its lifetime;
    // browsers cap concurrent contexts (~6 in Chrome), after which
    // `new AudioContext()` throws and amplification breaks. The element is
    // unregistered too, so a StrictMode mount→cleanup→mount registers it again;
    // the next play detects the closed context (state === 'closed'), resets its
    // refs and binds the element to a fresh context (createMediaElementSource is
    // wrapped in try/catch).
    useEffect(() => {
        return () => {
            if (registeredElementRef.current && playListenerRef.current) {
                registeredElementRef.current.removeEventListener('play', playListenerRef.current);
            }
            playListenerRef.current = null;
            registeredElementRef.current = null;
            const ctx = audioContextRef.current;
            if (ctx && ctx.state !== 'closed') {
                ctx.close().catch(() => { /* already closing/closed */ });
            }
        };
    }, []);

    return {
        /** Current volume (0-1 slider value). 0.5 = original recording volume. */
        volume,
        /** Set volume (0-1). Values are clamped and rounded to two decimals. */
        setVolume,
        /** Whether audio is muted. */
        isMuted,
        /** Toggle mute on/off. A volume of 0 counts as muted; unmuting restores the muted level, or the last audible one after a volume of 0. */
        toggleMute,
        /** Call when the user presses the volume slider: a drag to 0 then unmutes to this level. */
        startVolumeDrag,
        /** Call when the user releases the volume slider. */
        endVolumeDrag,
        /** Register the media element to amplify (the audio graph is built on first play). */
        connectElement,
        /** Build the audio graph (first time) and resume it; call right before `play()`. */
        prepareForPlayback,
        /** Give the element's graph and levels away before unmounting (the voice keeper). */
        detachGraph,
        /** Take an element over together with its graph. */
        adoptGraph,
        /** The gain multiplier (0-2). Useful for display: gain 1.0 = original. */
        gain: volume * 2,
    };
}
