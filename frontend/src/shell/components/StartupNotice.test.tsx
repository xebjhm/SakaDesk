import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../__tests__/mocks/server';
import { persisted } from '../../core/persistence/persisted';
import { pushDialog } from '../../design/dialog/dialogStack';
import { LiveRegionHost } from '../../design/primitives';
import { getAnnouncement } from '../../design/primitives/announcer';
import type { AppSettings } from '../../features/messages/MessagesFeature';
import i18n from '../../i18n';
import { clientLog } from '../../utils/clientLog';
import { appSettingsStore } from '../hooks/useSettings';
import {
    noteSignedOut, noteSignInRunOnly, noteSignInStored, resetSignInRunOnly, useLastSignInNotStored, useSignInRunOnly,
} from '../hooks/useStartupNotices';
import { StartupNotice } from './StartupNotice';

vi.mock('../../utils/clientLog', async (orig) => ({ ...(await orig<typeof import('../../utils/clientLog')>()), clientLog: vi.fn() }));

const settingsRead = () => act(() => appSettingsStore.setState({ appSettings: { output_dir: 'x' } as AppSettings }));

/** Answers the set-aside read with `kinds`; returns how often it was asked. */
function answer(kinds: string[]) {
    let asked = 0;
    server.use(http.get('*/api/app-state/set-aside', () => { asked += 1; return HttpResponse.json({ kinds }); }));
    return () => asked;
}

/** A stand-in for the held state of the preferences. */
function stubHeld(initial: boolean) {
    let held = initial;
    const listeners = new Set<() => void>();
    vi.spyOn(persisted, 'prefsUnavailable').mockImplementation(() => held);
    vi.spyOn(persisted, 'onPrefsUnavailableChange').mockImplementation((fn) => {
        listeners.add(fn);
        return () => { listeners.delete(fn); };
    });
    return (next: boolean) => act(() => { held = next; listeners.forEach((fn) => fn()); });
}

const inset = () => document.documentElement.style.getPropertyValue('--sd-notice-inset');

/** The fixed frame around the notice card: the child of <body> that holds it. */
const isFrame = (el: Element) => el.parentElement === document.body && el.querySelector('[data-testid="startup-notice"]') !== null;

/** jsdom lays nothing out: gives the frame around the notice card a bottom edge; returns how to move it. */
function stubFrameBottom(initial: number) {
    let bottom = initial;
    const original = Element.prototype.getBoundingClientRect;
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        const rect = original.call(this);
        return isFrame(this) ? { ...rect, bottom } as DOMRect : rect;
    });
    return (next: number) => { bottom = next; };
}

describe('StartupNotice', () => {
    beforeEach(() => { vi.mocked(clientLog).mockClear(); });
    afterEach(() => {
        act(() => appSettingsStore.setState({ appSettings: null }));
        act(() => resetSignInRunOnly());
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('asks once, after the settings were read, and names only the files the user is told about', async () => {
        const asked = answer(['settings', 'transcript', 'app_state', 'blog_index']);
        render(<StartupNotice />);
        expect(asked()).toBe(0);
        settingsRead();
        const notice = await screen.findByTestId('startup-notice');
        expect([...notice.querySelectorAll('p')].map((p) => p.textContent)).toEqual([
            i18n.t('startupNotice.settingsSetAside'), i18n.t('startupNotice.appStateSetAside'),
        ]);
        settingsRead();
        expect(asked()).toBe(1);
    });

    it('is dismissed for good: the backend is told what was read', async () => {
        const sent: unknown[] = [];
        server.use(http.post('*/api/app-state/set-aside/dismiss', async ({ request }) => {
            sent.push(await request.json());
            return HttpResponse.json({ ok: true });
        }));
        answer(['settings', 'transcript', 'app_state_partial']);
        render(<StartupNotice />);
        settingsRead();
        await screen.findByTestId('startup-notice');
        await userEvent.click(screen.getByRole('button', { name: i18n.t('common.dismiss') }));
        expect(screen.queryByTestId('startup-notice')).toBeNull();
        await waitFor(() => expect(sent).toEqual([{ kinds: ['settings', 'app_state_partial'] }]));
    });

    it('the missing copy is told until it is dismissed, and the dismissal reaches the backend', async () => {
        const sent: unknown[] = [];
        server.use(http.post('*/api/app-state/set-aside/dismiss', async ({ request }) => {
            sent.push(await request.json());
            return HttpResponse.json({ ok: true });
        }));
        answer(['app_state_copy_missing']);
        const { rerender } = render(<StartupNotice />);
        settingsRead();
        expect(await screen.findByTestId('startup-notice')).toHaveTextContent(i18n.t('startupNotice.appStateCopyMissing'));
        settingsRead();
        rerender(<StartupNotice />);
        expect(screen.getByTestId('startup-notice')).toBeInTheDocument();
        expect(sent).toEqual([]);
        await userEvent.click(screen.getByRole('button', { name: i18n.t('common.dismiss') }));
        expect(screen.queryByTestId('startup-notice')).toBeNull();
        await waitFor(() => expect(sent).toEqual([{ kinds: ['app_state_copy_missing'] }]));
    });

    it('a dismissal the backend cannot keep still closes the card, with a breadcrumb', async () => {
        server.use(http.post('*/api/app-state/set-aside/dismiss', () => new HttpResponse(null, { status: 503 })));
        answer(['settings']);
        render(<StartupNotice />);
        settingsRead();
        await screen.findByTestId('startup-notice');
        await userEvent.click(screen.getByRole('button', { name: i18n.t('common.dismiss') }));
        expect(screen.queryByTestId('startup-notice')).toBeNull();
        await waitFor(() => expect(clientLog).toHaveBeenCalledWith('poll_failed', { key: 'set_aside_dismiss', error_type: 'appstatehttperror' }));
    });

    it.each([
        ['settings_run_only', 'startupNotice.settingsNotKept'],
        ['app_state_partial', 'startupNotice.appStatePartial'],
        ['app_state_copy_missing', 'startupNotice.appStateCopyMissing'],
        ['app_state_run_only', 'startupNotice.appStateNotKept'],
    ])('has its own line for %s', async (kind, key) => {
        answer([kind]);
        render(<StartupNotice />);
        settingsRead();
        expect((await screen.findByTestId('startup-notice')).querySelector('p')).toHaveTextContent(i18n.t(key));
    });

    it('stays outside the app root, so an open dialog neither hides nor blocks it', async () => {
        const root = document.createElement('div');
        root.id = 'root';
        document.body.appendChild(root);
        answer(['app_state']);
        render(<StartupNotice />, { container: root });
        act(() => { pushDialog({ node: () => null, dismissible: false }); });
        settingsRead();
        const notice = await screen.findByTestId('startup-notice');
        expect(root).toHaveAttribute('inert');
        expect(notice.closest('[inert]')).toBeNull();
        root.remove();
    });

    it('shows a line while the saved preferences cannot be read, and only then', () => {
        const setHeld = stubHeld(false);
        render(<StartupNotice />);
        expect(screen.queryByTestId('startup-notice')).toBeNull();
        setHeld(true);
        expect(screen.getByTestId('startup-notice')).toHaveTextContent(i18n.t('startupNotice.preferencesHeld'));
        setHeld(false);
        expect(screen.queryByTestId('startup-notice')).toBeNull();
    });

    it('publishes the bottom edge of the frame around the card while it shows, and removes it on Dismiss', async () => {
        stubFrameBottom(91.2);
        stubHeld(true);
        render(<StartupNotice />);
        expect(screen.getByTestId('startup-notice')).toBeInTheDocument();
        expect(inset()).toBe('92px');
        await userEvent.click(screen.getByRole('button', { name: i18n.t('common.dismiss') }));
        expect(screen.queryByTestId('startup-notice')).toBeNull();
        expect(inset()).toBe('');
    });

    it('removes the published edge on unmount', () => {
        const moveFrame = stubFrameBottom(80);
        stubHeld(true);
        const { unmount } = render(<StartupNotice />);
        expect(inset()).toBe('80px');
        unmount();
        expect(inset()).toBe('');
        moveFrame(120);
        window.dispatchEvent(new Event('resize'));
        expect(inset()).toBe('');
    });

    it('measures again on a window resize and when the frame changes size', () => {
        let frameResized = () => {};
        const observed: Element[] = [];
        const disconnect = vi.fn();
        vi.stubGlobal('ResizeObserver', class {
            constructor(cb: () => void) { frameResized = cb; }
            observe(target: Element) { observed.push(target); }
            unobserve() {}
            disconnect() { disconnect(); }
        });
        const moveFrame = stubFrameBottom(80);
        stubHeld(true);
        const { unmount } = render(<StartupNotice />);
        expect(observed).toHaveLength(1);
        expect(isFrame(observed[0])).toBe(true);
        moveFrame(100);
        window.dispatchEvent(new Event('resize'));
        expect(inset()).toBe('100px');
        moveFrame(120);
        frameResized();
        expect(inset()).toBe('120px');
        unmount();
        expect(disconnect).toHaveBeenCalledTimes(1);
    });

    it('publishes no edge without a notice', async () => {
        stubFrameBottom(80);
        server.use(http.get('*/api/app-state/set-aside', () => new HttpResponse(null, { status: 500 })));
        render(<StartupNotice />);
        expect(inset()).toBe('');
        settingsRead();
        await waitFor(() => expect(clientLog).toHaveBeenCalledWith('poll_failed', { key: 'set_aside', error_type: 'appstatehttperror' }));
        expect(inset()).toBe('');
    });

    it('shows nothing when nothing was set aside or the question fails', async () => {
        server.use(http.get('*/api/app-state/set-aside', () => new HttpResponse(null, { status: 500 })));
        render(<StartupNotice />);
        settingsRead();
        await waitFor(() => expect(clientLog).toHaveBeenCalledWith('poll_failed', { key: 'set_aside', error_type: 'appstatehttperror' }));
        expect(screen.queryByTestId('startup-notice')).toBeNull();
    });

    describe('a sign-in held for this run only', () => {
        const A = 'hinatazaka46';
        const B = 'sakurazaka46';
        const SHOWN = ['startup_notice', { kind: 'sign_in_run_only', phase: 'shown' }];
        const WITHDRAWN = ['startup_notice', { kind: 'sign_in_run_only', phase: 'withdrawn' }];
        const lines = () => [...screen.getByTestId('startup-notice').querySelectorAll('p')].map((p) => p.textContent);
        const signInLogs = () => vi.mocked(clientLog).mock.calls.filter(([event]) => event === 'startup_notice');
        const dismiss = () => userEvent.click(screen.getByRole('button', { name: i18n.t('common.dismiss') }));

        it('has its line from the moment it is reported, announced politely, with one breadcrumb', async () => {
            render(<><LiveRegionHost /><StartupNotice /></>);
            expect(screen.queryByTestId('startup-notice')).toBeNull();
            expect(signInLogs()).toEqual([]);
            const announced = getAnnouncement().seq;
            act(() => noteSignInRunOnly(A));
            expect(lines()).toEqual([i18n.t('login.keptForThisRun')]);
            expect(getAnnouncement()).toMatchObject({ message: i18n.t('login.keptForThisRun'), seq: announced + 1 });
            const region = screen.getByRole('status');
            expect(region).toHaveAttribute('aria-live', 'polite');
            await waitFor(() => expect(region).toHaveTextContent(i18n.t('login.keptForThisRun')));
            act(() => noteSignInRunOnly(A));
            expect(signInLogs()).toEqual([['startup_notice', { kind: 'sign_in_run_only', phase: 'shown' }]]);
        });

        it('stays until Dismiss, which asks the backend nothing, and stays away when reported again', async () => {
            render(<StartupNotice />);
            act(() => noteSignInRunOnly(A));
            const requests = vi.spyOn(globalThis, 'fetch');
            await userEvent.click(screen.getByRole('button', { name: i18n.t('common.dismiss') }));
            expect(screen.queryByTestId('startup-notice')).toBeNull();
            act(() => noteSignInRunOnly(A));
            expect(screen.queryByTestId('startup-notice')).toBeNull();
            expect(requests).not.toHaveBeenCalled();
        });

        it('goes once the same service signs in stored, with one breadcrumb, and nothing is on record any more', () => {
            const runOnly = renderHook(() => useSignInRunOnly());
            render(<StartupNotice />);
            act(() => noteSignInRunOnly(A));
            expect(lines()).toEqual([i18n.t('login.keptForThisRun')]);
            expect(runOnly.result.current).toBe(true);
            act(() => noteSignInStored(A));
            expect(screen.queryByTestId('startup-notice')).toBeNull();
            expect(runOnly.result.current).toBe(false);
            act(() => noteSignInStored(A));
            expect(signInLogs()).toEqual([SHOWN, WITHDRAWN]);
        });

        it('stays while another service is still on record, and goes with the last one', () => {
            const runOnly = renderHook(() => useSignInRunOnly());
            render(<StartupNotice />);
            act(() => noteSignInRunOnly(A));
            act(() => noteSignInRunOnly(B));
            act(() => noteSignInStored(A));
            expect(lines()).toEqual([i18n.t('login.keptForThisRun')]);
            expect(runOnly.result.current).toBe(true);
            expect(signInLogs()).toEqual([SHOWN]);
            act(() => noteSignInStored(B));
            expect(screen.queryByTestId('startup-notice')).toBeNull();
            expect(runOnly.result.current).toBe(false);
            expect(signInLogs()).toEqual([SHOWN, WITHDRAWN]);
        });

        it('a stored sign-in of a service that is not on record changes nothing', () => {
            render(<StartupNotice />);
            act(() => noteSignInRunOnly(A));
            act(() => noteSignInStored(B));
            expect(lines()).toEqual([i18n.t('login.keptForThisRun')]);
            expect(signInLogs()).toEqual([SHOWN]);
        });

        it('a service that is no longer signed in leaves the record as a stored one does', () => {
            const runOnly = renderHook(() => useSignInRunOnly());
            render(<StartupNotice />);
            act(() => { noteSignInRunOnly(A); noteSignInRunOnly(B); });
            act(() => noteSignedOut(A));
            expect(lines()).toEqual([i18n.t('login.keptForThisRun')]);
            expect(runOnly.result.current).toBe(true);
            act(() => noteSignedOut(A));
            expect(signInLogs()).toEqual([SHOWN]);
            act(() => noteSignedOut(B));
            expect(screen.queryByTestId('startup-notice')).toBeNull();
            expect(runOnly.result.current).toBe(false);
            expect(signInLogs()).toEqual([SHOWN, WITHDRAWN]);
            // Gone without a dismissal: a later sign-in that is not stored lists it again.
            act(() => noteSignInRunOnly(A));
            expect(lines()).toEqual([i18n.t('login.keptForThisRun')]);
        });

        // The run-wide flag beside the record (for the sign-in dialog). The line never follows it.
        it('the run-wide flag outlives the record: a service that is no longer signed in leaves it set, a stored sign-in of any service sets it back', () => {
            const flag = renderHook(() => useLastSignInNotStored());
            const runOnly = renderHook(() => useSignInRunOnly());
            render(<StartupNotice />);
            expect(flag.result.current).toBe(false);
            act(() => noteSignInRunOnly(A));
            expect(flag.result.current).toBe(true);
            act(() => noteSignedOut(A));
            expect(screen.queryByTestId('startup-notice')).toBeNull();
            expect(runOnly.result.current).toBe(false);
            expect(flag.result.current).toBe(true);
            // A service that is not on record: its stored sign-in still shows that the store takes them.
            act(() => noteSignInStored(B));
            expect(flag.result.current).toBe(false);
            expect(screen.queryByTestId('startup-notice')).toBeNull();
            expect(signInLogs()).toEqual([SHOWN, WITHDRAWN]);
        });

        it('a dismissed line leaves the flag set, and the flag brings no line back', async () => {
            const flag = renderHook(() => useLastSignInNotStored());
            const first = render(<StartupNotice />);
            act(() => noteSignInRunOnly(A));
            await dismiss();
            expect(flag.result.current).toBe(true);
            act(() => noteSignedOut(A));
            first.unmount();
            render(<StartupNotice />);
            expect(flag.result.current).toBe(true);
            expect(screen.queryByTestId('startup-notice')).toBeNull();
            expect(signInLogs()).toEqual([SHOWN]);
        });

        it('a stored sign-in of another service sets the flag back and leaves the record and the line; the next one that is not stored sets it again', () => {
            const flag = renderHook(() => useLastSignInNotStored());
            const runOnly = renderHook(() => useSignInRunOnly());
            render(<StartupNotice />);
            act(() => noteSignInRunOnly(A));
            act(() => noteSignInStored(B));
            expect(flag.result.current).toBe(false);
            expect(runOnly.result.current).toBe(true);
            expect(lines()).toEqual([i18n.t('login.keptForThisRun')]);
            // Already on record: the flag is set all the same, and the line gets no second breadcrumb.
            act(() => noteSignInRunOnly(A));
            expect(flag.result.current).toBe(true);
            expect(lines()).toEqual([i18n.t('login.keptForThisRun')]);
            expect(signInLogs()).toEqual([SHOWN]);
        });

        it('once dismissed it stays away for the run: for another service, after the record emptied, and in a notice mounted anew', async () => {
            const runOnly = renderHook(() => useSignInRunOnly());
            const first = render(<StartupNotice />);
            act(() => noteSignInRunOnly(A));
            await dismiss();
            act(() => noteSignInRunOnly(B));
            expect(screen.queryByTestId('startup-notice')).toBeNull();
            // The record is not the dismissal: the sign-in dialog still goes by it.
            expect(runOnly.result.current).toBe(true);
            act(() => { noteSignInStored(A); noteSignInStored(B); });
            expect(runOnly.result.current).toBe(false);
            act(() => noteSignInRunOnly(B));
            expect(screen.queryByTestId('startup-notice')).toBeNull();
            first.unmount();
            render(<StartupNotice />);
            expect(screen.queryByTestId('startup-notice')).toBeNull();
            expect(signInLogs()).toEqual([SHOWN]);
        });

        it('gone without a dismissal, it is back for a later sign-in that is not stored, with its breadcrumb', () => {
            render(<StartupNotice />);
            act(() => noteSignInRunOnly(A));
            act(() => noteSignInStored(A));
            expect(screen.queryByTestId('startup-notice')).toBeNull();
            act(() => noteSignInRunOnly(B));
            expect(lines()).toEqual([i18n.t('login.keptForThisRun')]);
            expect(signInLogs()).toEqual([SHOWN, WITHDRAWN, SHOWN]);
        });

        it('a dismissal of the other lines alone does not dismiss it', async () => {
            stubHeld(true);
            render(<StartupNotice />);
            await dismiss();
            expect(screen.queryByTestId('startup-notice')).toBeNull();
            act(() => noteSignInRunOnly(A));
            expect(lines()).toEqual([i18n.t('login.keptForThisRun')]);
        });

        it('comes after the lines about what could not be read, and only those reach the backend on Dismiss', async () => {
            const sent: unknown[] = [];
            server.use(http.post('*/api/app-state/set-aside/dismiss', async ({ request }) => {
                sent.push(await request.json());
                return HttpResponse.json({ ok: true });
            }));
            stubHeld(true);
            answer(['settings']);
            render(<StartupNotice />);
            settingsRead();
            await screen.findByText(i18n.t('startupNotice.settingsSetAside'));
            act(() => noteSignInRunOnly(A));
            expect(lines()).toEqual([
                i18n.t('startupNotice.preferencesHeld'), i18n.t('startupNotice.settingsSetAside'), i18n.t('login.keptForThisRun'),
            ]);
            await userEvent.click(screen.getByRole('button', { name: i18n.t('common.dismiss') }));
            expect(screen.queryByTestId('startup-notice')).toBeNull();
            await waitFor(() => expect(sent).toEqual([{ kinds: ['settings'] }]));
        });
    });
});
