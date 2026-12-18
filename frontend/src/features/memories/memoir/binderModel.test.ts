import { describe, it, expect } from 'vitest';
import type { BinderCard } from '../types';
import { daysToGo } from './binderModel';

describe('daysToGo', () => {
    const card = (over: Partial<BinderCard>): BinderCard => ({
        key: 'anniv.d365', earned: false, foil: false, rare: false, date: null, face: null, refs: {},
        progress: { current: 241, target: 365 }, years: [], detail: {}, letter: null, ...over,
    } as BinderCard);

    it('is the days left of a locked anniversary card', () => {
        expect(daysToGo(card({}))).toBe(124);
    });
    it('counts a year anniversary in days too', () => {
        expect(daysToGo(card({ key: 'anniv.y2', progress: { current: 376, target: 731 } }))).toBe(355);
    });
    it('is null for an earned card, a card without progress or a card that is not an anniversary', () => {
        expect(daysToGo(card({ earned: true }))).toBeNull();
        expect(daysToGo(card({ progress: null }))).toBeNull();
        expect(daysToGo(card({ key: 'count.messages.1000' }))).toBeNull();
    });
    it('is null once the target is reached (never 0 days to go)', () => {
        expect(daysToGo(card({ progress: { current: 365, target: 365 } }))).toBeNull();
    });
});
