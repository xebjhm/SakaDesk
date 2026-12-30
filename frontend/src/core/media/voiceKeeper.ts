import { createContext } from 'react';
import { clientLog } from '../../utils/clientLog';
import { releaseMediaElement } from './mediaElement';
import { forgetPlayer } from './onePlayer';
import type { VolumeGraph, VolumeLevels } from './useAmplifiedVolume';

/** What the keeper asks the list it belongs to. Every answer is the list's state at that moment. */
export interface VoiceKeeperHost {
    /** The hidden box a held voice is moved into; null while the list shows no rows. */
    holder: () => HTMLElement | null;
    /** The room of the list's latest render. */
    shownRoom: () => string;
    /** Whether the row is in the room's latest timeline. */
    hasRow: (rowKey: string) => boolean;
    /** Whether the list has the row mounted. */
    isRowMounted: (rowKey: string) => boolean;
    /** How far (px) the row is outside the view, 0 or less when it is not; null when the list cannot tell. */
    distance: (rowKey: string) => number | null;
    /** A held voice is stopped once its row is further than this (px) outside the view. */
    reachPx: number;
}

/** What a returning row shows on its first render, read from the held voice. */
export interface HeldVoiceView {
    currentTime: number;
    playbackRate: number;
    levels: VolumeLevels;
}

type StopReason =
    | 'scrolled_away' | 'place_unknown'
    | 'room_changed' | 'list_closed' | 'message_gone'
    | 'row_without_player' | 'row_rebuilt'
    | 'paused' | 'error';

interface HeldVoice {
    el: HTMLMediaElement;
    rowKey: string;
    graph: VolumeGraph;
    unlisten: () => void;
}

export interface VoiceKeeper {
    /** The list shows `room` from now on: voices of its rows may be offered. */
    open: (room: string) => void;
    /** The list shows another room, or is closed: stops the held voice and refuses offers until the next `open`. */
    close: () => void;
    /** A voice is held. */
    holds: () => boolean;
    /**
     * A player is being unmounted, its element still in the document. A voice that plays is moved
     * into the holder and true is returned: the caller must then leave the element alone.
     * `detachGraph` is called only in that case. False for a voice that does not play, and for one
     * that may not go on (the reason is logged): the caller releases it as usual.
     */
    offer: (el: HTMLMediaElement, detachGraph: () => VolumeGraph) => boolean;
    /** The held voice if it plays `src`. Changes nothing, so it can be called during render. */
    peek: (src: string) => HeldVoiceView | null;
    /**
     * A player for `src` was mounted with `own` as its element. Puts the held voice right after
     * `own` and gives it up, if it plays `src` and `peek` had found it (`found`). A voice that was
     * handed over after that render (its row was rebuilt in the same commit), or whose row now has
     * another source, is stopped instead.
     */
    take: (own: HTMLMediaElement, src: string, found: boolean) => { el: HTMLMediaElement; graph: VolumeGraph } | null;
    /** Stops the held voice if its message left the room. */
    checkMessage: () => void;
    /** Stops the held voice if its row is out of reach, gone, or mounted without having taken it. */
    check: () => void;
}

const rowKeyOfElement = (el: Element): string | null => el.closest('[id^="msg-"]')?.id ?? null;

/** Playing as the element itself says, and able to go on. */
const isSounding = (el: HTMLMediaElement) => !el.paused && !el.ended && !el.error;

/**
 * Keeps one playing voice going after the list unmounted its row: the `<audio>` itself, with its
 * volume graph, waits in the list's hidden holder until a player for the same source is mounted
 * again or something stops it. Used by the chat list only (MessageList provides it through
 * {@link VoiceKeeperContext}); a player without a keeper releases its element on unmount.
 *
 * Stopping releases the element and closes its AudioContext. Every hand-over and every stop
 * leaves a `media_playback` breadcrumb.
 */
export function createVoiceKeeper(host: VoiceKeeperHost): VoiceKeeper {
    let room: string | null = null;
    let held: HeldVoice | null = null;

    const log = (fields: Record<string, string | number>) => clientLog('media_playback', { surface: 'voice', ...fields });

    const finish = (fields: Record<string, string | number>) => {
        const voice = held;
        if (!voice) return;
        held = null;
        voice.unlisten();
        forgetPlayer(voice.el);
        releaseMediaElement(voice.el);
        voice.el.remove();
        const { context } = voice.graph;
        if (context && context.state !== 'closed') context.close().catch(() => { /* already closing/closed */ });
        log(fields);
    };
    const stop = (reason: StopReason, extra: Record<string, number> = {}) => finish({ outcome: 'stopped', reason, ...extra });

    const checkMessage = () => {
        if (held && !host.hasRow(held.rowKey)) stop('message_gone');
    };
    const check = () => {
        checkMessage();
        if (!held) return;
        if (host.isRowMounted(held.rowKey)) {
            stop('row_without_player');
            return;
        }
        const distance = host.distance(held.rowKey);
        if (distance === null) stop('place_unknown');
        else if (distance > host.reachPx) stop('scrolled_away');
    };

    const listen = (el: HTMLMediaElement) => {
        // At its natural end an element sends `pause` before `ended`.
        const onPause = () => (el.ended ? finish({ outcome: 'ended' }) : stop('paused'));
        const onEnded = () => finish({ outcome: 'ended' });
        const onError = () => stop('error', { error_code: el.error?.code ?? 0 });
        el.addEventListener('pause', onPause);
        el.addEventListener('ended', onEnded);
        el.addEventListener('error', onError);
        // Besides the list's scrolls: the distance also changes without one (a row's height, the window's size).
        el.addEventListener('timeupdate', check);
        return () => {
            el.removeEventListener('pause', onPause);
            el.removeEventListener('ended', onEnded);
            el.removeEventListener('error', onError);
            el.removeEventListener('timeupdate', check);
        };
    };

    return {
        open: (next) => { room = next; },
        close: () => {
            stop(room !== null && host.shownRoom() !== room ? 'room_changed' : 'list_closed');
            room = null;
        },
        holds: () => held !== null,
        offer: (el, detachGraph) => {
            if (!isSounding(el)) return false;
            const rowKey = rowKeyOfElement(el);
            const holder = host.holder();
            let refused: StopReason | null = null;
            if (room === null) refused = 'list_closed';
            else if (host.shownRoom() !== room) refused = 'room_changed';
            else if (!rowKey || !host.hasRow(rowKey)) refused = 'message_gone';
            if (refused || !holder || !rowKey) {
                log({ outcome: 'stopped', reason: refused ?? 'list_closed' });
                return false;
            }
            // A voice still held here was paused by the one offered now (onePlayer); its event is on the way.
            stop('paused');
            // One step, never out of the document: an element that is left outside it is paused.
            holder.appendChild(el);
            held = { el, rowKey, graph: detachGraph(), unlisten: listen(el) };
            log({ phase: 'row_left', outcome: 'kept' });
            return true;
        },
        peek: (src) => {
            if (!held || held.el.getAttribute('src') !== src || !isSounding(held.el)) return null;
            return { currentTime: held.el.currentTime, playbackRate: held.el.playbackRate, levels: held.graph.levels };
        },
        take: (own, src, found) => {
            const voice = held;
            if (!voice) return null;
            if (voice.el.getAttribute('src') !== src) {
                if (rowKeyOfElement(own) === voice.rowKey) stop('row_without_player');
                return null;
            }
            if (!isSounding(voice.el)) {
                // Its `pause` / `ended` event is still on the way.
                if (voice.el.ended) finish({ outcome: 'ended' });
                else stop('paused');
                return null;
            }
            if (!found) {
                stop('row_rebuilt');
                return null;
            }
            held = null;
            voice.unlisten();
            own.after(voice.el);
            log({ phase: 'row_back', outcome: 'resumed' });
            return { el: voice.el, graph: voice.graph };
        },
        checkMessage,
        check,
    };
}

/** The keeper of the list a voice player sits in; null (no keeper) everywhere outside the chat list. */
export const VoiceKeeperContext = createContext<VoiceKeeper | null>(null);
