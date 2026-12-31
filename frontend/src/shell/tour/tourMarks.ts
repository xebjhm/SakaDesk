import { persisted } from '../../core/persistence/persisted';

/** Set when the setup wizard completes: the tour is waiting to start by itself. */
export const TOUR_PENDING_PREF = 'tour_pending_at';
/** Set when the tour was finished or skipped: nothing starts by itself after that. */
export const TOUR_SEEN_PREF = 'tour_seen_at';
/** Set when the one-time invitation was shown. */
export const TOUR_INVITED_PREF = 'tour_invited_at';

export type KeyCardKind = 'photo' | 'video' | 'voice';

/** One mark per viewer: its key card has been shown. */
export const KEY_CARD_PREFS: Record<KeyCardKind, string> = {
    photo: 'key_card_photo_at',
    video: 'key_card_video_at',
    voice: 'key_card_voice_at',
};

export type TourStartDecision = 'start' | 'invite' | 'none';

export interface TourStartInput {
    prefsLoaded: boolean;
    pendingAt: string | null;
    seenAt: string | null;
    invitedAt: string | null;
    /** The main layout is showing with nothing in the way. */
    idle: boolean;
    /** An automatic start already happened in this launch. */
    startedThisLaunch: boolean;
}

/** Start the pending tour, offer it to a user who has no mark, or do nothing. */
export function decideTourStart(i: TourStartInput): TourStartDecision {
    if (!i.prefsLoaded || !i.idle || i.seenAt) return 'none';
    if (i.pendingAt) return i.startedThisLaunch ? 'none' : 'start';
    return i.invitedAt ? 'none' : 'invite';
}

const now = (): string => new Date().toISOString();

/** Records that the tour is waiting to start; a time already recorded is kept. */
export function markTourPending(): void {
    if (!persisted.getPref<string | null>(TOUR_PENDING_PREF, null)) persisted.setPref(TOUR_PENDING_PREF, now());
}

export function markTourSeen(): void {
    persisted.setPref(TOUR_SEEN_PREF, now());
}

export function markTourInvited(): void {
    persisted.setPref(TOUR_INVITED_PREF, now());
}

/** Clears the three key-card marks, so each card shows again. */
export function rearmKeyCards(): void {
    for (const key of Object.values(KEY_CARD_PREFS)) persisted.setPref(key, null);
}

export function keyCardSeen(kind: KeyCardKind): boolean {
    return Boolean(persisted.getPref<string | null>(KEY_CARD_PREFS[kind], null));
}

export function markKeyCardSeen(kind: KeyCardKind): void {
    persisted.setPref(KEY_CARD_PREFS[kind], now());
}
