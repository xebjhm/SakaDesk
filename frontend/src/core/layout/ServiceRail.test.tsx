import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, renderHook, screen, fireEvent, waitFor } from '@testing-library/react';
import { useAppStore } from '../../store/appStore';
import { ServiceRail } from './ServiceRail';
import { clientLog } from '../../utils/clientLog';
import { http, HttpResponse } from 'msw';
import { server } from '../../__tests__/mocks/server';
import i18n from '../../i18n';
import { StartupNotice } from '../../shell/components/StartupNotice';
import { noteSignInRunOnly, noteSignInStored, resetSignInRunOnly, useSignInRunOnly } from '../../shell/hooks/useStartupNotices';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));

const auth = vi.hoisted(() => ({ connected: true, lost: false, renewing: false, checkAuth: vi.fn(async () => null), forgetService: vi.fn() }));
vi.mock('../../shell/hooks/useAuth', () => ({ useAuth: () => ({
    isServiceConnected: () => auth.connected,
    isServiceDisconnected: () => auth.lost,
    isServiceRenewing: () => auth.renewing,
    checkAuth: auth.checkAuth,
    forgetService: auth.forgetService,
}) }));
vi.mock('../../shell/components/LoginModal', () => ({
    LoginModal: ({ serviceId, onSuccess }: { serviceId: string; onSuccess: () => void }) => (
        <button data-testid="login" onClick={onSuccess}>{serviceId}</button>
    ),
}));
// Left out by default; the tour-anchor test renders the real one.
const settingsMenu = vi.hoisted(() => ({ real: false }));
vi.mock('../common/SettingsMenu', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../common/SettingsMenu')>();
    return {
        SettingsMenu: (props: React.ComponentProps<typeof actual.SettingsMenu>) =>
            settingsMenu.real ? <actual.SettingsMenu {...props} /> : null,
    };
});
vi.mock('./UpgradeIcon', () => ({ UpgradeIcon: () => null }));
vi.mock('./AddServiceModal', () => ({ AddServiceModal: () => null }));

const cb = { add: vi.fn(), settings: vi.fn(), search: vi.fn() };
const renderRail = (services = ['hinatazaka46', 'sakurazaka46']) => render(
    <ServiceRail
        services={services}
        onAddService={cb.add}
        onOpenSettings={vi.fn()}
        onReportIssue={vi.fn()}
        onOpenAbout={vi.fn()}
        onStartTour={vi.fn()}
        onOpenSearch={cb.search}
    />,
);

describe('ServiceRail', () => {
    it('is a neutral rail; the active group gets the logo ring and the group halo', () => {
        useAppStore.setState({ activeService: 'hinatazaka46' });
        const { container } = renderRail();
        const rail = container.firstChild as HTMLElement;
        expect(rail).toHaveClass('bg-elevated');
        expect(rail.className).not.toMatch(/border-r/);
        const logos = container.querySelectorAll('.rounded-pill.bg-card');
        expect(logos[0]).toHaveClass('ring-2', 'ring-group-logo', 'ring-offset-2', 'shadow-accent-halo');
        expect(logos[1]).not.toHaveClass('shadow-accent-halo');
        // Only the brand scope around the bottom actions carries inline (custom property) styles.
        const styled = [...container.querySelectorAll('[style]')];
        expect(styled.length).toBe(1);
        expect(styled[0]).toHaveAttribute('data-scope', 'brand');
    });

    it('puts add and search in the brand scope as soft ink circles', () => {
        const { container } = renderRail();
        const scope = container.querySelector('[data-scope="brand"]') as HTMLElement;
        for (const name of [/^Search/, 'Add Service']) {
            const b = screen.getByRole('button', { name });
            expect(scope).toContainElement(b);
            expect(b).toHaveClass('bg-accent-subtle', 'text-accent', 'rounded-full');
        }
    });

    it('marks one anchor each for the tour: groups, search and settings', () => {
        settingsMenu.real = true;
        const { container } = renderRail();
        settingsMenu.real = false;
        for (const id of ['groups', 'search', 'settings']) {
            expect(container.querySelectorAll(`[data-tour="${id}"]`)).toHaveLength(1);
        }
        const groups = container.querySelector('[data-tour="groups"]')!;
        expect(groups.querySelectorAll('[data-service]')).toHaveLength(2);
        // As tall as its buttons: the box around it takes the rail's free height.
        expect(groups).not.toHaveClass('flex-1');
        expect(groups.parentElement).toHaveClass('flex-1');
        expect(container.querySelector('[data-tour="search"]')).toBe(screen.getByRole('button', { name: /^Search/ }));
        expect(container.querySelector('[data-tour="settings"]')).toBe(screen.getByRole('button', { name: 'Settings' }));
    });

    it('has no group-coloured hovers and no divider line', () => {
        const { container } = renderRail();
        expect(container.innerHTML).not.toMatch(/green-|blue-|bg-gray-300/);
    });

    it('is a labelled nav; service buttons are named and the active one is current', () => {
        useAppStore.setState({ activeService: 'hinatazaka46' });
        renderRail();
        expect(screen.getByRole('navigation', { name: 'Groups' })).toBeInTheDocument();
        const buttons = screen.getAllByRole('button', { name: /46/ });
        expect(buttons[0]).toHaveAttribute('aria-current', 'page');
        expect(buttons[1]).not.toHaveAttribute('aria-current');
    });

    it('fires the search action and opens the add-service modal', async () => {
        renderRail();
        await userEvent.click(screen.getByRole('button', { name: /^Search/ }));
        expect(cb.search).toHaveBeenCalledOnce();
        expect(screen.getByRole('button', { name: 'Add Service' })).toBeInTheDocument();
    });
    it('right-click on a group offers Remove Service', async () => {
        renderRail();
        fireEvent.contextMenu(screen.getAllByRole('button', { name: /46/ })[0]);
        expect(await screen.findByText('Remove Service')).toBeInTheDocument();
    });
});

describe('ServiceRail: a way to sign in', () => {
    const SVC = 'hinatazaka46';
    beforeEach(() => { useAppStore.setState({ activeService: SVC }); });
    afterEach(() => { Object.assign(auth, { connected: true, lost: false, renewing: false }); });
    const openMenu = () => fireEvent.contextMenu(screen.getByRole('button', { name: /^日向坂46/ }));
    const signInItem = () => screen.queryByRole('menuitem', { name: i18n.t('login.connectAccount') });

    it.each([['expired', true], ['never signed in, or added again', false]])('the menu signs in to a group that is %s', async (_name, lost) => {
        Object.assign(auth, { connected: false, lost });
        renderRail();
        openMenu();
        await userEvent.click(signInItem()!);
        expect(screen.getByTestId('login')).toHaveTextContent(SVC);
        expect(screen.queryByRole('menu')).toBeNull();
        await userEvent.click(screen.getByTestId('login')); // the login worked
        await waitFor(() => expect(screen.queryByTestId('login')).toBeNull());
        expect(auth.checkAuth).toHaveBeenCalled();
    });

    it.each([['signed in', { connected: true }], ['renewing', { connected: false, renewing: true }]])('offers no sign-in for a group that is %s', (_name, state) => {
        Object.assign(auth, state);
        renderRail();
        openMenu();
        expect(signInItem()).toBeNull();
    });

    it('selecting the shown group again signs in when its login has expired', async () => {
        Object.assign(auth, { connected: false, lost: true });
        renderRail();
        await userEvent.click(screen.getByRole('button', { name: /^櫻坂46/ }));
        expect(useAppStore.getState().activeService).toBe('sakurazaka46');
        expect(screen.queryByTestId('login')).toBeNull();
        await userEvent.click(screen.getByRole('button', { name: /^櫻坂46/ }));
        expect(screen.getByTestId('login')).toHaveTextContent('sakurazaka46');
    });
});

describe('ServiceRail: Remove Service', () => {
    const SVC = 'hinatazaka46';
    /** `POST /api/auth/remove` answers these in order (the last repeats); returns the services asked for. */
    function stubRemove(...answers: Array<() => Response | Promise<Response>>) {
        const asked: Array<string | null> = [];
        server.use(http.post('/api/auth/remove', ({ request }) => {
            const answer = answers[Math.min(asked.length, answers.length - 1)];
            asked.push(new URL(request.url).searchParams.get('service'));
            return answer();
        }));
        return asked;
    }
    const ok = () => HttpResponse.json({ status: 'ok', service: SVC });
    const refused = () => HttpResponse.json({ detail: 'sign_in_not_removed' }, { status: 500 });
    const name = '日向坂46';
    const openDialog = async () => {
        useAppStore.setState({ selectedServices: [SVC, 'sakurazaka46'], activeService: SVC });
        auth.forgetService.mockClear();
        renderRail();
        fireEvent.contextMenu(screen.getAllByRole('button', { name: /46/ })[0]);
        await userEvent.click(screen.getByRole('menuitem', { name: 'Remove Service' }));
        return screen.findByRole('dialog', { name: i18n.t('serviceRail.removeTitle', { name }) });
    };

    it('asks first, and Cancel changes nothing', async () => {
        const asked = stubRemove(ok);
        const dialog = await openDialog();
        expect(dialog).toHaveAttribute('data-scope', 'brand');
        expect(dialog).toHaveTextContent(i18n.t('serviceRail.removeMessage', { name }));
        await userEvent.click(screen.getByRole('button', { name: i18n.t('common.cancel') }));
        expect(asked).toEqual([]);
        expect(useAppStore.getState().selectedServices).toEqual([SVC, 'sakurazaka46']);
    });

    it('signs the group out in the backend, then takes it off the rail and forgets its login', async () => {
        const asked = stubRemove(ok);
        await openDialog();
        await userEvent.click(screen.getByRole('button', { name: i18n.t('serviceRail.removeConfirm') }));
        await waitFor(() => expect(useAppStore.getState().selectedServices).toEqual(['sakurazaka46']));
        expect(asked).toEqual([SVC]);
        expect(auth.forgetService).toHaveBeenCalledWith(SVC);
    });

    it('stays open with a loading button until the answer comes; nothing can close it or start another', async () => {
        let answer!: (r: Response) => void;
        const asked = stubRemove(() => new Promise<Response>((resolve) => { answer = resolve; }));
        await openDialog();
        const confirm = screen.getByRole('button', { name: i18n.t('serviceRail.removeConfirm') });
        await userEvent.click(confirm);
        await waitFor(() => expect(asked).toEqual([SVC]));
        expect(confirm).toHaveAttribute('aria-busy', 'true');
        await userEvent.click(confirm);
        await userEvent.click(screen.getByRole('button', { name: i18n.t('common.cancel') }));
        await userEvent.keyboard('{Escape}');
        expect(screen.getByRole('dialog')).toBeInTheDocument();
        expect(asked).toEqual([SVC]);
        expect(clientLog).toHaveBeenCalledWith('control_blocked', expect.objectContaining({ target: 'remove_service' }));
        expect(useAppStore.getState().selectedServices).toEqual([SVC, 'sakurazaka46']);
        answer(ok());
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        expect(useAppStore.getState().selectedServices).toEqual(['sakurazaka46']);
    });

    it('keeps the group when its sign-in could not be deleted, says so, and can try again', async () => {
        const asked = stubRemove(refused, ok);
        await openDialog();
        await userEvent.click(screen.getByRole('button', { name: i18n.t('serviceRail.removeConfirm') }));
        await screen.findByText(i18n.t('serviceRail.removeFailedMessage', { name }));
        expect(useAppStore.getState().selectedServices).toEqual([SVC, 'sakurazaka46']);
        expect(auth.forgetService).not.toHaveBeenCalled();
        expect(clientLog).toHaveBeenCalledWith('auth_recheck_failed', { service: SVC, phase: 'remove', reason: 'http_500' });
        await userEvent.click(screen.getByRole('button', { name: i18n.t('common.retry') }));
        await waitFor(() => expect(useAppStore.getState().selectedServices).toEqual(['sakurazaka46']));
        expect(asked).toEqual([SVC, SVC]);
    });

    describe('and the record of sign-ins held for this run only', () => {
        const OTHER = 'sakurazaka46';
        const SHOWN = ['startup_notice', { kind: 'sign_in_run_only', phase: 'shown' }];
        const WITHDRAWN = ['startup_notice', { kind: 'sign_in_run_only', phase: 'withdrawn' }];
        const notice = () => screen.queryByTestId('startup-notice');
        const noticeLogs = () => vi.mocked(clientLog).mock.calls.filter(([event]) => event === 'startup_notice');
        /** The notice and the sign-in dialog's reading of the record, with `services` on it; then the removal of `SVC` is confirmed. */
        const removeWith = async (...services: string[]) => {
            const runOnly = renderHook(() => useSignInRunOnly());
            render(<StartupNotice />);
            act(() => { services.forEach(noteSignInRunOnly); });
            expect(notice()).toHaveTextContent(i18n.t('login.keptForThisRun'));
            await openDialog();
            await userEvent.click(screen.getByRole('button', { name: i18n.t('serviceRail.removeConfirm') }));
            return runOnly.result;
        };

        beforeEach(() => { vi.mocked(clientLog).mockClear(); });
        afterEach(() => { act(() => resetSignInRunOnly()); });

        it('a removed group leaves it: the line goes, with its breadcrumb', async () => {
            stubRemove(ok);
            const runOnly = await removeWith(SVC);
            await waitFor(() => expect(notice()).toBeNull());
            expect(useAppStore.getState().selectedServices).toEqual([OTHER]);
            expect(runOnly.current).toBe(false);
            await waitFor(() => expect(noticeLogs()).toEqual([SHOWN, WITHDRAWN]));
        });

        it('only the removed group leaves it: the line stays for the other one', async () => {
            stubRemove(ok);
            const runOnly = await removeWith(SVC, OTHER);
            await waitFor(() => expect(useAppStore.getState().selectedServices).toEqual([OTHER]));
            expect(notice()).toHaveTextContent(i18n.t('login.keptForThisRun'));
            expect(runOnly.current).toBe(true);
            expect(noticeLogs()).toEqual([SHOWN]);
            // The removed one is off it: the other one's leaving empties it.
            act(() => noteSignInStored(OTHER));
            expect(notice()).toBeNull();
            expect(runOnly.current).toBe(false);
        });

        it('a removal that fails changes nothing', async () => {
            stubRemove(refused);
            const runOnly = await removeWith(SVC);
            await screen.findByText(i18n.t('serviceRail.removeFailedMessage', { name }));
            expect(notice()).toHaveTextContent(i18n.t('login.keptForThisRun'));
            expect(runOnly.current).toBe(true);
            expect(noticeLogs()).toEqual([SHOWN]);
        });
    });
});

describe('ServiceRail reorder from the menu (UI health A-K6)', () => {
    const order = ['hinatazaka46', 'sakurazaka46', 'nogizaka46', 'yodel'];

    it('moves a group down from its context menu and logs it', async () => {
        useAppStore.setState({ selectedServices: ['hinatazaka46', 'sakurazaka46'], serviceOrder: order });
        renderRail();
        fireEvent.contextMenu(screen.getAllByRole('button', { name: /46/ })[0]);
        expect(screen.queryByRole('menuitem', { name: 'Move up' })).toBeNull(); // already first
        await userEvent.click(screen.getByRole('menuitem', { name: 'Move down' }));
        expect(useAppStore.getState().serviceOrder.slice(0, 2)).toEqual(['sakurazaka46', 'hinatazaka46']);
        expect(clientLog).toHaveBeenCalledWith('rail_reorder', { target: 'move_down', outcome: 'moved' });
    });

    it('moves a group up, and offers no Move down at the bottom', async () => {
        useAppStore.setState({ selectedServices: ['hinatazaka46', 'sakurazaka46'], serviceOrder: order });
        renderRail();
        fireEvent.contextMenu(screen.getAllByRole('button', { name: /46/ })[1]);
        expect(screen.queryByRole('menuitem', { name: 'Move down' })).toBeNull();
        await userEvent.click(screen.getByRole('menuitem', { name: 'Move up' }));
        expect(useAppStore.getState().serviceOrder.slice(0, 2)).toEqual(['sakurazaka46', 'hinatazaka46']);
    });

    it('opens the menu at the button when the event has no pointer position', () => {
        // Chromium's keyboard contextmenu (Shift+F10, the Menu key) usually carries the element's
        // coordinates, so this (0, 0) path rarely runs there; it is pinned here so it stays correct.
        renderRail();
        const button = screen.getAllByRole('button', { name: /46/ })[1];
        vi.spyOn(button, 'getBoundingClientRect').mockReturnValue(
            { left: 8, right: 72, top: 140, bottom: 196, width: 64, height: 56, x: 8, y: 140, toJSON: () => ({}) } as DOMRect,
        );
        fireEvent.contextMenu(button, { clientX: 0, clientY: 0 });
        const menu = screen.getByRole('menu');
        expect(menu.style.left).toBe('72px');
        expect(menu.style.top).toBe('140px');
        expect(screen.getByRole('menuitem', { name: 'Move up' })).toBeInTheDocument();
    });

    it('opens on the first move item, never on Remove Service (Task 7)', () => {
        renderRail();
        fireEvent.contextMenu(screen.getAllByRole('button', { name: /46/ })[0]);
        expect(screen.getByRole('menuitem', { name: 'Move down' })).toHaveFocus();
        expect(screen.getByRole('menuitem', { name: 'Remove Service' })).toHaveAttribute('data-destructive');
    });

    it('with one group the menu has only Remove Service and opens on its container', () => {
        renderRail(['hinatazaka46']);
        fireEvent.contextMenu(screen.getAllByRole('button', { name: /46/ })[0]);
        expect(screen.queryByRole('menuitem', { name: /Move/ })).toBeNull();
        expect(screen.getByRole('menu')).toHaveFocus();
    });

    it('returns focus to the moved group button once the reorder has committed (Move down)', async () => {
        useAppStore.setState({ selectedServices: ['hinatazaka46', 'sakurazaka46'], serviceOrder: order });
        // Like Layout: the rail's list comes from the store, so a move reorders the buttons' rows.
        const Harness = () => {
            const serviceOrder = useAppStore((st) => st.serviceOrder);
            const services = ['hinatazaka46', 'sakurazaka46'].sort((x, y) => serviceOrder.indexOf(x) - serviceOrder.indexOf(y));
            return <ServiceRail services={services} onAddService={vi.fn()} onOpenSettings={vi.fn()} onReportIssue={vi.fn()} onOpenAbout={vi.fn()} onStartTour={vi.fn()} onOpenSearch={vi.fn()} />;
        };
        render(<Harness />);
        const moved = screen.getAllByRole('button', { name: /46/ })[0];
        fireEvent.contextMenu(moved);
        await userEvent.keyboard('{Enter}'); // Move down, the first item
        expect(screen.getAllByRole('button', { name: /46/ })[1]).toBe(moved); // the rows did reorder
        await waitFor(() => expect(moved).toHaveFocus());
    });

    it('returns focus to the group button on Escape', async () => {
        renderRail();
        const trigger = screen.getAllByRole('button', { name: /46/ })[1];
        fireEvent.contextMenu(trigger);
        expect(screen.getByRole('menu')).toBeInTheDocument();
        await userEvent.keyboard('{Escape}');
        expect(screen.queryByRole('menu')).toBeNull();
        expect(trigger).toHaveFocus();
    });
});
