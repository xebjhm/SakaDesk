import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { persisted } from '../../core/persistence/persisted';
import { popDialog, pushDialog, resetDialogStack } from '../../design/dialog/dialogStack';
import { useUpgradeStore } from '../../core/upgrade/upgradeStore';
import { setCallShowing } from '../../features/incomingCall/callShowing';
import { clientLog } from '../../utils/clientLog';
import { KEY_CARD_PREFS, TOUR_INVITED_PREF, TOUR_PENDING_PREF, TOUR_SEEN_PREF } from './tourMarks';
import { useTourStart, type InviteWait } from './useTourStart';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));

let prefs: Record<string, unknown>;
const start = vi.fn();
const openDialog = () => pushDialog({ node: () => null, dismissible: true });

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
    prefs = {};
    vi.spyOn(persisted, 'getPref').mockImplementation(<T,>(key: string, fallback: T): T => (key in prefs ? prefs[key] as T : fallback));
    vi.spyOn(persisted, 'setPref').mockImplementation((key, value) => { prefs[key] = value; });
});
afterEach(() => {
    act(() => { resetDialogStack(); setCallShowing(false); });
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.clearAllMocks();
});

interface Props { prefsLoaded: boolean; idle: boolean; inviteWaitsFor?: InviteWait | null }
const mount = (props: Partial<Props> = {}) =>
    renderHook(({ inviteWaitsFor = null, ...p }: Props) => useTourStart({ ...p, inviteWaitsFor, start }), {
        initialProps: { prefsLoaded: true, idle: true, ...props },
    });
const frame = () => act(() => { vi.advanceTimersToNextFrame(); });
const logged = () => vi.mocked(clientLog).mock.calls.map(([event, fields]) => {
    expect(event).toBe('tour');
    return fields;
});

describe('useTourStart: by itself', () => {
    it('starts a pending tour once, and not again when the app is idle again (seen was not recorded)', () => {
        prefs[TOUR_PENDING_PREF] = 'x';
        const { result, rerender } = mount();
        expect(start.mock.calls).toEqual([['first_run']]);
        rerender({ prefsLoaded: true, idle: false });
        rerender({ prefsLoaded: true, idle: true });
        expect(start).toHaveBeenCalledOnce();
        expect(result.current.inviteShown).toBe(false);
    });

    it.each([['the prefs are not loaded', { prefsLoaded: false }], ['the app is not idle', { idle: false }]])('does nothing while %s, then acts', (_name, props) => {
        prefs[TOUR_PENDING_PREF] = 'x';
        const { rerender } = mount(props);
        expect(start).not.toHaveBeenCalled();
        rerender({ prefsLoaded: true, idle: true });
        expect(start).toHaveBeenCalledOnce();
    });

    it.each([{ prefsLoaded: false }, { idle: false }])('does not invite with %o', (props) => {
        const { result } = mount(props);
        expect(result.current.inviteShown).toBe(false);
        expect(persisted.setPref).not.toHaveBeenCalled();
    });

    it('waits for a dialog that opened in the same render as the app became idle', () => {
        const dialog = openDialog();
        const { result, rerender } = mount();
        expect(result.current.inviteShown).toBe(false);
        rerender({ prefsLoaded: true, idle: false });
        act(() => popDialog(dialog));
        rerender({ prefsLoaded: true, idle: true });
        expect(result.current.inviteShown).toBe(true);
    });

    it('does nothing for a user who has seen the tour', () => {
        prefs[TOUR_SEEN_PREF] = 'x';
        prefs[TOUR_PENDING_PREF] = 'x';
        const { result } = mount();
        expect(start).not.toHaveBeenCalled();
        expect(result.current.inviteShown).toBe(false);
    });
});

describe('useTourStart: the invitation', () => {
    it('shows once, is recorded, and stays until it is answered', () => {
        const { result, rerender, unmount } = mount();
        expect(result.current.inviteShown).toBe(true);
        expect(prefs[TOUR_INVITED_PREF]).toEqual(expect.any(String));
        rerender({ prefsLoaded: true, idle: false });
        rerender({ prefsLoaded: true, idle: true });
        expect(result.current.inviteShown).toBe(true);
        expect(start).not.toHaveBeenCalled();
        expect(logged()).toEqual([{ phase: 'invite', outcome: 'shown' }]);
        unmount();
        expect(mount().result.current.inviteShown).toBe(false);
    });

    it.each(['usage_unread', 'usage_invite'] as const)('waits for %s, unrecorded, and shows after it', (inviteWaitsFor) => {
        const { result, rerender } = mount({ inviteWaitsFor });
        expect(result.current.inviteShown).toBe(false);
        expect(persisted.setPref).not.toHaveBeenCalled();
        expect(logged()).toEqual([{ phase: 'invite', outcome: 'waiting', reason: inviteWaitsFor }]);
        rerender({ prefsLoaded: true, idle: true });
        expect(result.current.inviteShown).toBe(true);
        expect(prefs[TOUR_INVITED_PREF]).toEqual(expect.any(String));
    });

    it('says once per reason that it waits, however often the app is idle again', () => {
        const { rerender } = mount({ inviteWaitsFor: 'usage_unread' });
        for (const inviteWaitsFor of ['usage_invite', 'usage_unread', 'usage_invite'] as const) {
            rerender({ prefsLoaded: true, idle: false, inviteWaitsFor });
            rerender({ prefsLoaded: true, idle: true, inviteWaitsFor });
        }
        expect(logged().map((fields) => fields?.reason)).toEqual(['usage_unread', 'usage_invite']);
    });

    it('stays when the usage invitation becomes due after it', () => {
        const { result, rerender } = mount();
        rerender({ prefsLoaded: true, idle: true, inviteWaitsFor: 'usage_invite' });
        expect(result.current.inviteShown).toBe(true);
    });

    it('does not hold back a pending tour while it waits', () => {
        prefs[TOUR_PENDING_PREF] = 'x';
        mount({ inviteWaitsFor: 'usage_invite' });
        expect(start.mock.calls).toEqual([['first_run']]);
    });

    it('accepting starts the tour', () => {
        const { result } = mount();
        act(() => result.current.acceptInvite());
        expect(start.mock.calls).toEqual([['invite']]);
        expect(result.current.inviteShown).toBe(false);
        expect(logged()[1]).toEqual({ phase: 'invite', outcome: 'accepted' });
    });

    it('declining hides it and starts nothing', () => {
        const { result } = mount();
        act(() => result.current.declineInvite());
        expect(start).not.toHaveBeenCalled();
        expect(result.current.inviteShown).toBe(false);
        expect(logged()[1]).toEqual({ phase: 'invite', outcome: 'declined' });
    });
});

describe('useTourStart: replay', () => {
    beforeEach(() => { prefs[TOUR_SEEN_PREF] = 'x'; });

    it('waits until no dialog is open, then starts on the next frame, with the key cards armed again', () => {
        for (const key of Object.values(KEY_CARD_PREFS)) prefs[key] = 'x';
        const { result } = mount();
        let dialog!: ReturnType<typeof openDialog>;
        act(() => { dialog = openDialog(); });
        act(() => result.current.replay('settings'));
        for (const key of Object.values(KEY_CARD_PREFS)) expect(prefs[key]).toBeNull();
        frame();
        expect(start).not.toHaveBeenCalled();
        act(() => popDialog(dialog));
        expect(start).not.toHaveBeenCalled();
        frame();
        frame();
        expect(start.mock.calls).toEqual([['replay']]);
        expect(logged()).toEqual([
            { phase: 'replay', kind: 'settings' },
            { phase: 'replay', kind: 'settings', outcome: 'waiting', reason: 'dialog_open' },
        ]);
    });

    it('says once that it waits for a dialog, however many open', () => {
        const { result } = mount();
        let first!: ReturnType<typeof openDialog>;
        act(() => { first = openDialog(); });
        act(() => result.current.replay('settings'));
        act(() => popDialog(first));
        act(() => { openDialog(); });
        frame();
        expect(start).not.toHaveBeenCalled();
        expect(logged().filter((fields) => fields?.outcome === 'waiting')).toHaveLength(1);
    });

    it('waits for a call to end', () => {
        const { result } = mount();
        act(() => setCallShowing(true));
        act(() => result.current.replay('menu'));
        frame();
        expect(start).not.toHaveBeenCalled();
        expect(logged()[1]).toEqual({ phase: 'replay', kind: 'menu', outcome: 'waiting', reason: 'call_showing' });
        act(() => setCallShowing(false));
        frame();
        expect(start.mock.calls).toEqual([['replay']]);
    });

    it('does nothing, and says why, until the prefs are loaded', () => {
        const { result, rerender } = mount({ prefsLoaded: false });
        act(() => result.current.replay('menu'));
        frame();
        rerender({ prefsLoaded: true, idle: true });
        frame();
        expect(start).not.toHaveBeenCalled();
        expect(persisted.setPref).not.toHaveBeenCalled();
        expect(logged()).toEqual([{ phase: 'replay', kind: 'menu', reason: 'prefs_not_loaded' }]);
    });

    it('takes the place of the invitation', () => {
        delete prefs[TOUR_SEEN_PREF];
        const { result } = mount();
        expect(result.current.inviteShown).toBe(true);
        act(() => result.current.replay('menu'));
        expect(result.current.inviteShown).toBe(false);
        frame();
        expect(start.mock.calls).toEqual([['replay']]);
    });

    it('keeps an automatic start and the invitation away for the rest of the launch', () => {
        delete prefs[TOUR_SEEN_PREF];
        const { result, rerender } = mount({ idle: false });
        act(() => result.current.replay('settings'));
        rerender({ prefsLoaded: true, idle: true });
        expect(result.current.inviteShown).toBe(false);
        prefs[TOUR_PENDING_PREF] = 'x';
        rerender({ prefsLoaded: true, idle: false });
        rerender({ prefsLoaded: true, idle: true });
        frame();
        expect(start.mock.calls).toEqual([['replay']]);
        expect(prefs[TOUR_INVITED_PREF]).toBeUndefined();
    });
});

it('a replay waits for the unfinished-update notice to be closed', () => {
    act(() => useUpgradeStore.setState({ notice: { code: 'install_unfinished', version: '0.6.0' } }));
    const { result } = mount({ idle: false });
    act(() => result.current.replay('menu'));
    frame();
    expect(start).not.toHaveBeenCalled();
    expect(logged()).toContainEqual({ phase: 'replay', kind: 'menu', reason: 'update_notice', outcome: 'waiting' });
    act(() => useUpgradeStore.getState().closeNotice());
    frame();
    expect(start.mock.calls).toEqual([['replay']]);
});
