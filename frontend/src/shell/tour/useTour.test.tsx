import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FeatureId } from '../../store/appStore';
import { clientLog } from '../../utils/clientLog';
import { TOUR_STEPS, type TourStepId } from './steps';
import { anchor, stubVisibility } from './tourFixtures';
import { markTourSeen } from './tourMarks';
import { isTourShowing } from './tourShowing';
import { useTour, type TourEnv } from './useTour';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));
vi.mock('./tourMarks', () => ({ markTourSeen: vi.fn() }));

const ALL = TOUR_STEPS.map((s) => s.id);
const WAIT = 700;

let feature: FeatureId;
let env: TourEnv;
let calls: string[];

/** Every anchor on the page but `without`; the filters are there only while search is open. */
function page(without: TourStepId[] = []) {
    for (const id of ALL) {
        if (id !== 'welcome' && id !== 'search_filters' && !without.includes(id)) anchor(id);
    }
}

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
    stubVisibility();
    feature = 'blogs';
    calls = [];
    env = {
        search: {
            // As in the app, the filters appear after the call returns, not during it.
            open: vi.fn(() => { calls.push('open'); setTimeout(() => anchor('search_filters'), 20); }),
            close: vi.fn(() => { calls.push('close'); document.querySelector('[data-tour="search_filters"]')?.remove(); }),
            isOpen: false,
        },
        activeService: 'hinatazaka46',
        getFeature: () => feature,
        setFeature: vi.fn((f: FeatureId) => { calls.push(`feature:${f}`); feature = f; }),
        interrupted: false,
    };
});
afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
    document.body.replaceChildren();
});

const mount = () => renderHook((e: TourEnv) => useTour(e), { initialProps: env });
type Hook = ReturnType<typeof mount>['result'];
const wait = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const press = (hook: Hook, key: 'next' | 'back' | 'skip') => { act(() => hook.current[key]()); wait(WAIT); };
const goTo = (hook: Hook, id: TourStepId) => {
    act(() => hook.current.start('first_run'));
    for (let i = 0; i < ALL.length && hook.current.step?.id !== id; i += 1) press(hook, 'next');
    expect(hook.current.step?.id).toBe(id);
};
const logged = (phase: string) => vi.mocked(clientLog).mock.calls.filter(([event, f]) => event === 'tour' && f?.phase === phase).map(([, f]) => f);

describe('useTour', () => {
    it('is not active until it is started, and starts once', () => {
        page();
        const { result } = mount();
        expect(result.current).toMatchObject({ active: false, step: null });
        act(() => result.current.start('invite'));
        act(() => result.current.start('replay'));
        expect(result.current.active).toBe(true);
        expect(result.current.step).toMatchObject({ id: 'welcome', target: null, index: 0 });
        expect(logged('start')).toEqual([{ phase: 'start', kind: 'invite' }]);
    });

    it('walks the nine steps in order, opening and undoing what each needs, then finishes', () => {
        page();
        const { result } = mount();
        act(() => result.current.start('first_run'));
        const seen: (string | undefined)[] = [];
        for (let i = 0; i < ALL.length; i += 1) {
            const step = result.current.step!;
            seen.push(step.id);
            expect(step.index).toBe(i);
            expect(step.total).toBe(ALL.length);
            if (step.id === 'search_filters') {
                expect(env.search.open).toHaveBeenCalledTimes(1);
                expect(env.search.open).toHaveBeenCalledWith({ filtersExpanded: true });
                expect(env.search.close).not.toHaveBeenCalled();
            }
            press(result, 'next');
        }
        expect(seen).toEqual(ALL);
        expect(calls).toEqual(['open', 'close', 'feature:messages', 'feature:blogs']);
        expect(result.current).toMatchObject({ active: false, step: null });
        expect(markTourSeen).toHaveBeenCalledTimes(1);
        expect(logged('step').map((f) => [f?.target, f?.index])).toEqual(ALL.map((id, i) => [id, i]));
        expect(logged('step_skipped')).toEqual([]);
        expect(logged('end')).toEqual([{ phase: 'end', outcome: 'finished', target: 'settings' }]);
    });

    it('leaves out steps with no target; the count starts at nine, never grows and ends right', () => {
        page(['chat_menu', 'favorite']);
        const { result } = mount();
        act(() => result.current.start('first_run'));
        const counts: [string, number, number][] = [];
        while (result.current.step) {
            const { id, index, total } = result.current.step;
            counts.push([id, index + 1, total]);
            press(result, 'next');
            wait(WAIT);
        }
        expect(counts).toEqual([
            ['welcome', 1, 9], ['groups', 2, 9], ['features', 3, 9], ['search', 4, 9], ['search_filters', 5, 9],
            ['sync', 6, 7], ['settings', 7, 7],
        ]);
        expect(logged('step_skipped')).toEqual([
            { phase: 'step_skipped', target: 'chat_menu', reason: 'no_target' },
            { phase: 'step_skipped', target: 'favorite', reason: 'no_target' },
        ]);
    });

    it('waits up to 600 ms for a target, showing the step before it and ignoring more presses', () => {
        page(['chat_menu']);
        const { result } = mount();
        goTo(result, 'search_filters');
        act(() => result.current.next());
        wait(500);
        act(() => result.current.next());
        expect(result.current.step?.id).toBe('search_filters');
        const late = anchor('chat_menu');
        wait(50);
        expect(result.current.step).toMatchObject({ id: 'chat_menu', target: late });
    });

    it('looks for the Messages steps together: one wait, then no step without a target waits again', () => {
        page(['chat_menu', 'favorite', 'sync']);
        const { result } = mount();
        goTo(result, 'search_filters');
        act(() => result.current.next());
        expect(result.current).toMatchObject({ waiting: true, step: { id: 'search_filters' } });
        wait(550);
        expect(result.current.step?.id).toBe('search_filters');
        wait(100);
        expect(result.current).toMatchObject({ waiting: false, step: { id: 'settings', index: 5, total: 6 } });
        expect(logged('step_skipped').map((f) => f?.target)).toEqual(['chat_menu', 'favorite', 'sync']);
        // Back again: they stay out.
        act(() => result.current.back());
        wait(50);
        expect(result.current.step?.id).toBe('search_filters');
    });

    it('a target that goes away after the shared wait is not waited for', () => {
        page();
        const { result } = mount();
        goTo(result, 'chat_menu');
        document.querySelector('[data-tour="favorite"]')!.remove();
        act(() => result.current.next());
        expect(result.current.step).toMatchObject({ id: 'sync', index: 6, total: 8 });
    });

    /** The mark `MessagesFeature` puts on the timeline while the room loads. */
    const loadingChat = () => {
        const timeline = document.createElement('div');
        timeline.dataset.chatLoading = 'true';
        document.body.append(timeline);
        return timeline;
    };

    it('waits longer while the open chat loads, then for its messages to appear', () => {
        page(['favorite']);
        const chat = loadingChat();
        const { result } = mount();
        goTo(result, 'search_filters');
        act(() => result.current.next());
        wait(1200);
        expect(result.current.step?.id).toBe('search_filters');
        chat.remove();
        wait(100);
        const message = anchor('favorite');
        wait(50);
        expect(result.current.step).toMatchObject({ id: 'chat_menu', total: 9 });
        press(result, 'next');
        expect(result.current.step).toMatchObject({ id: 'favorite', target: message });
    });

    it('waits two seconds at most for a chat that keeps loading', () => {
        page(['favorite']);
        loadingChat();
        const { result } = mount();
        goTo(result, 'search_filters');
        act(() => result.current.next());
        wait(1900);
        expect(result.current.step?.id).toBe('search_filters');
        wait(150);
        expect(result.current.step).toMatchObject({ id: 'chat_menu', total: 8 });
    });

    it('takes another message when the lit one leaves the window', () => {
        page(['favorite']);
        anchor('favorite', { top: 20 });
        const lit = anchor('favorite', { top: 200 });
        const { result } = mount();
        goTo(result, 'favorite');
        expect(result.current.step?.target).toBe(lit);
        lit.getBoundingClientRect = () => new DOMRect(10, window.innerHeight + 50, 40, 40);
        wait(500);
        expect(result.current.step).toMatchObject({ id: 'favorite', index: 6, total: 9 });
        expect(result.current.step?.target?.getBoundingClientRect().top).toBe(20);
    });

    it('says that it is showing from the start until every end, after the feature is back', () => {
        page();
        const { result, rerender, unmount } = mount();
        const ends = {
            skipped: () => act(() => result.current.skip()),
            interrupted: () => rerender({ ...env, interrupted: true }),
            gaveWay: () => act(() => result.current.giveWay()),
        };
        for (const end of Object.values(ends)) {
            expect(isTourShowing()).toBe(false);
            goTo(result, 'chat_menu');
            expect(isTourShowing()).toBe(true);
            vi.mocked(env.setFeature).mockImplementation((f) => { expect(isTourShowing()).toBe(true); feature = f; });
            end();
            expect(isTourShowing()).toBe(false);
            rerender({ ...env, interrupted: false });
        }
        act(() => result.current.start('replay'));
        expect(isTourShowing()).toBe(true);
        unmount();
        expect(isTourShowing()).toBe(false);
    });

    it('gives way to a view the user asked for: closes search, keeps the feature, is not marked', () => {
        page();
        const { result } = mount();
        act(() => result.current.giveWay()); // no tour: nothing happens
        expect(logged('end')).toEqual([]);
        goTo(result, 'chat_menu');
        press(result, 'back');
        act(() => result.current.giveWay());
        expect(calls).toEqual(['open', 'close', 'feature:messages', 'open', 'close']);
        expect(feature).toBe('messages');
        expect(result.current.active).toBe(false);
        expect(markTourSeen).not.toHaveBeenCalled();
        expect(logged('end')).toEqual([{ phase: 'end', outcome: 'interrupted', target: 'search_filters' }]);
    });

    it('can be skipped while it waits', () => {
        page(['chat_menu', 'favorite']);
        const { result } = mount();
        goTo(result, 'search_filters');
        act(() => result.current.next());
        act(() => result.current.skip());
        expect(result.current.active).toBe(false);
        wait(WAIT * 3);
        expect(result.current.active).toBe(false);
        expect(logged('end')).toEqual([{ phase: 'end', outcome: 'skipped', target: 'search_filters' }]);
    });

    it('moves on when the target goes away while its step shows', () => {
        page();
        const { result } = mount();
        goTo(result, 'features');
        document.querySelector('[data-tour="features"]')!.remove();
        wait(500);
        expect(result.current.step?.id).toBe('search');
        expect(logged('step_skipped')).toEqual([{ phase: 'step_skipped', target: 'features', reason: 'no_target' }]);
    });

    it('finishes when the last target goes away', () => {
        page();
        const { result } = mount();
        goTo(result, 'settings');
        document.querySelector('[data-tour="settings"]')!.remove();
        wait(500);
        expect(result.current.active).toBe(false);
        expect(logged('end')).toEqual([{ phase: 'end', outcome: 'finished', target: 'settings' }]);
    });

    it('stays on the step when another element took the place of its target', () => {
        page();
        const { result } = mount();
        goTo(result, 'favorite');
        document.querySelector('[data-tour="favorite"]')!.remove();
        const redrawn = anchor('favorite');
        wait(500);
        expect(result.current.step).toMatchObject({ id: 'favorite', target: redrawn });
        expect(logged('step_skipped')).toEqual([]);
    });

    it('skip closes search and marks the tour as seen', () => {
        page();
        const { result } = mount();
        goTo(result, 'search_filters');
        act(() => result.current.skip());
        expect(calls).toEqual(['open', 'close']);
        expect(feature).toBe('blogs');
        expect(result.current.active).toBe(false);
        expect(markTourSeen).toHaveBeenCalledTimes(1);
        expect(logged('end')).toEqual([{ phase: 'end', outcome: 'skipped', target: 'search_filters' }]);
    });

    it('skip restores the feature that was showing', () => {
        page();
        const { result } = mount();
        goTo(result, 'favorite');
        expect(feature).toBe('messages');
        act(() => result.current.skip());
        expect(feature).toBe('blogs');
    });

    it('does not give another group the feature it remembered', () => {
        page();
        const { result, rerender } = mount();
        goTo(result, 'chat_menu');
        rerender({ ...env, activeService: 'sakurazaka46' });
        act(() => result.current.skip());
        expect(calls).toEqual(['open', 'close', 'feature:messages']);
    });

    it.each([
        ['search_filters', ['open', 'close']],
        ['chat_menu', ['open', 'close', 'feature:messages', 'feature:blogs']],
    ] as const)('an interruption at %s ends it, undoes what it did and does not mark it', (id, undone) => {
        page();
        const { result, rerender } = mount();
        goTo(result, id);
        rerender({ ...env, interrupted: true });
        expect(result.current).toMatchObject({ active: false, step: null });
        expect(calls).toEqual(undone);
        expect(feature).toBe('blogs');
        expect(markTourSeen).not.toHaveBeenCalled();
        expect(logged('end')).toEqual([{ phase: 'end', outcome: 'interrupted', target: id }]);
    });

    it('back from chat_menu returns to the filters and reopens search', () => {
        page();
        const { result } = mount();
        goTo(result, 'chat_menu');
        press(result, 'back');
        expect(result.current.step).toMatchObject({ id: 'search_filters', index: 4 });
        expect(calls).toEqual(['open', 'close', 'feature:messages', 'open']);
        press(result, 'next');
        expect(vi.mocked(env.setFeature)).toHaveBeenCalledTimes(1);
    });

    it('keeps a left-out step out for the rest of the run, also when its target appears later', () => {
        page(['chat_menu']);
        const { result } = mount();
        goTo(result, 'favorite');
        expect(result.current.step).toMatchObject({ index: 5, total: 8 });
        anchor('chat_menu');
        press(result, 'back');
        expect(result.current.step).toMatchObject({ id: 'search_filters', index: 4, total: 8 });
        press(result, 'next');
        expect(result.current.step).toMatchObject({ id: 'favorite', index: 5, total: 8 });
        expect(logged('step_skipped')).toHaveLength(1);
    });

    it('counts a step whose target went away as left out', () => {
        page();
        const { result } = mount();
        goTo(result, 'features');
        document.querySelector('[data-tour="features"]')!.remove();
        wait(500);
        expect(result.current.step).toMatchObject({ id: 'search', index: 2, total: 8 });
        press(result, 'back');
        expect(result.current.step).toMatchObject({ id: 'groups', index: 1, total: 8 });
    });

    it('back goes over a step that has no target, and does nothing at the first', () => {
        page(['groups']);
        const { result } = mount();
        goTo(result, 'features');
        press(result, 'back');
        expect(result.current.step).toMatchObject({ id: 'welcome', index: 0 });
        press(result, 'back');
        expect(result.current.step?.id).toBe('welcome');
        press(result, 'next');
        expect(result.current.step?.id).toBe('features');
    });

    it.each(['skipped', 'interrupted'] as const)('gives the focus to the main content when %s', (how) => {
        const main = document.createElement('main');
        main.id = 'sd-main';
        main.tabIndex = -1;
        document.body.append(main);
        page();
        const { result, rerender } = mount();
        expect(main).not.toHaveFocus();
        act(() => result.current.start('replay'));
        if (how === 'skipped') act(() => result.current.skip());
        else rerender({ ...env, interrupted: true });
        expect(main).toHaveFocus();
    });

    it('leaves the focus with whatever took it when the tour was interrupted', () => {
        const main = document.createElement('main');
        main.id = 'sd-main';
        main.tabIndex = -1;
        const call = document.createElement('button');
        document.body.append(main, call);
        const { result, rerender } = mount();
        act(() => result.current.start('replay'));
        call.focus();
        rerender({ ...env, interrupted: true });
        expect(call).toHaveFocus();
    });
});
