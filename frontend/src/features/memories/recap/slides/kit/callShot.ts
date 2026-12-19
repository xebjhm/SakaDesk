/**
 * A fixed call state for the voice slide in the dev-only gallery (`&call=<state>`), so the states
 * that only a press reaches (playing, paused by the reader, ended, failed) can be looked at and
 * photographed without a click and without sound: the slide draws the state and never makes an
 * audio element. Null (the default, and always in the app) leaves the call to the reader. Read
 * only in a dev build (below), so a production build drops it with the gallery.
 */
import { createContext, useContext } from 'react';
import type { VoiceCallState } from '../../recapCopy';

/** The states the gallery can hold the call at (ringing is the slide's own first state). */
export const CALL_SHOT_STATES = ['playing', 'paused', 'ended', 'failed'] as const satisfies readonly VoiceCallState[];
export type CallShotState = (typeof CALL_SHOT_STATES)[number];

export const isCallShotState = (v: string): v is CallShotState => (CALL_SHOT_STATES as readonly string[]).includes(v);

export const SlideCallAt = /* @__PURE__ */ createContext<CallShotState | null>(null);

/** The gallery's fixed call state in a dev build; in a production build nothing (compiled out). */
export const useCallShot: () => CallShotState | null = import.meta.env.DEV
    ? function useCallShotDev() { return useContext(SlideCallAt); }
    : function useNoCallShot() { return null; };
