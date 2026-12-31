import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TOUR_STEPS, findTarget } from './steps';
import { anchor, stubVisibility } from './tourFixtures';

beforeEach(stubVisibility);
afterEach(() => document.body.replaceChildren());

describe('TOUR_STEPS', () => {
    it('lists the nine steps in order with what each needs', () => {
        expect(TOUR_STEPS.map((s) => `${s.id}:${s.needs}`)).toEqual([
            'welcome:none', 'groups:none', 'features:none', 'search:none', 'search_filters:search',
            'chat_menu:messages', 'favorite:messages', 'sync:messages', 'settings:none',
        ]);
    });
});

describe('findTarget', () => {
    it('has nothing to light for the welcome', () => {
        anchor('welcome');
        expect(findTarget('welcome')).toBeNull();
    });

    it('takes the first visible anchor, leaving out hidden and empty ones', () => {
        anchor('search', { hidden: true });
        anchor('search', { width: 0 });
        const shown = anchor('search');
        anchor('search');
        expect(findTarget('search')).toBe(shown);
        expect(findTarget('sync')).toBeNull();
    });

    it('takes the last visible message inside the window for favorite', () => {
        anchor('favorite', { top: -200 });
        anchor('favorite', { top: 10 });
        const last = anchor('favorite', { top: 300 });
        anchor('favorite', { top: window.innerHeight + 5 });
        anchor('favorite', { hidden: true });
        expect(findTarget('favorite')).toBe(last);
    });

    it('prefers the message that shows most of itself over one peeking in at the bottom edge', () => {
        const whole = anchor('favorite', { top: 100 });
        whole.getBoundingClientRect = () => new DOMRect(10, 100, 40, 300);
        const peeking = anchor('favorite');
        peeking.getBoundingClientRect = () => new DOMRect(10, window.innerHeight - 20, 40, 300);
        expect(findTarget('favorite')).toBe(whole);
    });
});
