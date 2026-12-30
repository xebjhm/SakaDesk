import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { DERIVED_PREF_KEYS, persisted } from '../../core/persistence/persisted';
import {
    KEY_CARD_PREFS,
    TOUR_INVITED_PREF,
    TOUR_PENDING_PREF,
    TOUR_SEEN_PREF,
    decideTourStart,
    keyCardSeen,
    markKeyCardSeen,
    markTourInvited,
    markTourPending,
    markTourSeen,
    rearmKeyCards,
    type TourStartInput,
} from './tourMarks';

const base: TourStartInput = { prefsLoaded: true, pendingAt: null, seenAt: null, invitedAt: null, idle: true, startedThisLaunch: false };

describe('decideTourStart', () => {
    it('does nothing before the prefs are loaded', () => {
        expect(decideTourStart({ ...base, prefsLoaded: false, pendingAt: 'x' })).toBe('none');
        expect(decideTourStart({ ...base, prefsLoaded: false })).toBe('none');
    });
    it('starts a pending tour once, when nothing is in the way', () => {
        expect(decideTourStart({ ...base, pendingAt: 'x' })).toBe('start');
        expect(decideTourStart({ ...base, pendingAt: 'x', idle: false })).toBe('none');
        expect(decideTourStart({ ...base, pendingAt: 'x', startedThisLaunch: true })).toBe('none');
    });
    it('does nothing by itself once the tour was seen', () => {
        expect(decideTourStart({ ...base, pendingAt: 'x', seenAt: 'y' })).toBe('none');
        expect(decideTourStart({ ...base, seenAt: 'y' })).toBe('none');
    });
    it('invites a user with no mark, once', () => {
        expect(decideTourStart(base)).toBe('invite');
        expect(decideTourStart({ ...base, invitedAt: 'z' })).toBe('none');
        expect(decideTourStart({ ...base, idle: false })).toBe('none');
    });
});

describe('tour marks', () => {
    let stored: Record<string, unknown>;
    beforeEach(() => {
        stored = {};
        vi.spyOn(persisted, 'getPref').mockImplementation(((key: string, fallback: unknown) => (key in stored ? stored[key] : fallback)) as never);
        vi.spyOn(persisted, 'setPref').mockImplementation(((key: string, value: unknown) => { stored[key] = value; }) as never);
    });
    afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

    it('keeps the first pending time', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-31T00:00:00Z'));
        markTourPending();
        vi.setSystemTime(new Date('2027-01-02T00:00:00Z'));
        markTourPending();
        expect(stored[TOUR_PENDING_PREF]).toBe('2026-12-31T00:00:00.000Z');
    });

    it('records when the tour was seen and when it was offered', () => {
        markTourSeen();
        markTourInvited();
        expect(stored[TOUR_SEEN_PREF]).toMatch(/^\d{4}-\d{2}-\d{2}T/);
        expect(stored[TOUR_INVITED_PREF]).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    });

    it('marks one key card at a time and re-arms all three', () => {
        markKeyCardSeen('photo');
        expect(keyCardSeen('photo')).toBe(true);
        expect(keyCardSeen('video')).toBe(false);
        markKeyCardSeen('video');
        markKeyCardSeen('voice');
        rearmKeyCards();
        expect(keyCardSeen('photo')).toBe(false);
        expect(keyCardSeen('video')).toBe(false);
        expect(keyCardSeen('voice')).toBe(false);
    });

    it('lets the saved value win over a mark written before the prefs were read', () => {
        for (const key of [TOUR_PENDING_PREF, TOUR_SEEN_PREF, TOUR_INVITED_PREF, ...Object.values(KEY_CARD_PREFS)]) {
            expect(DERIVED_PREF_KEYS.has(key)).toBe(true);
        }
    });
});
