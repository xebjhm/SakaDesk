import { useEffect, type RefObject } from 'react';
import { clientLog } from '../../utils/clientLog';
import type { PlaybackSurface } from './useMediaPlayback';

/** The player element that sounds now (`play` seen, no `pause` / `ended` since). */
let playing: HTMLMediaElement | null = null;

/**
 * One player at a time: when the element in `ref` starts, any other player that uses this hook
 * is paused (logged `media_playback`, `outcome: paused_other`). It keeps its position, so the
 * user can go on with it later. An element that pauses, ends or unmounts gives its place up.
 *
 * In Memories the voice coordinator (`features/memories/shared/voicePlayback.ts`) decides first: it
 * pauses a chat bubble's voice before this hook sees the new one start. A player that is already
 * paused is therefore left alone, and nothing is logged for it.
 *
 * Used by the voice and video players and the Favourites viewer. Silent previews (the Favourites
 * video cards) never play and do not take part.
 */
export function useOnePlayer(
    ref: RefObject<HTMLMediaElement | null>,
    surface: PlaybackSurface,
    /** Change this when the element behind `ref` is replaced (e.g. a variant that renders a different `<audio>`). */
    elementKey?: unknown,
): void {
    useEffect(() => {
        const el = ref.current;
        if (!el) return;
        const onPlay = () => {
            const other = playing;
            playing = el;
            // `paused` changes at once on pause(); its event, which clears `playing`, comes later.
            if (other && other !== el && !other.paused) {
                other.pause();
                clientLog('media_playback', { surface, phase: 'play', outcome: 'paused_other' });
            }
        };
        const leave = () => {
            if (playing === el) playing = null;
        };
        el.addEventListener('play', onPlay);
        el.addEventListener('pause', leave);
        el.addEventListener('ended', leave);
        return () => {
            el.removeEventListener('play', onPlay);
            el.removeEventListener('pause', leave);
            el.removeEventListener('ended', leave);
            leave();
        };
    }, [ref, surface, elementKey]);
}
