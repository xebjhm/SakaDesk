import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../__tests__/mocks/server';
import i18n from '../../i18n';
import { clientLog } from '../../utils/clientLog';
import { groupRoles } from '../../design/tokens';
import { BrandScope } from '../../design/brandScope';
import { TosDialog } from './TosDialog';
import { SetupWizard } from './SetupWizard';
import { LoginModal } from './LoginModal';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));
beforeAll(async () => { await i18n.changeLanguage('en'); });
beforeEach(() => {
    vi.mocked(clientLog).mockClear();
    server.use(http.post('/api/settings/service/:id/init', () => HttpResponse.json({})));
});

describe('ToS (D2d)', () => {
    it('is a standard dialog whose body scrolls while Accept stays in the footer', () => {
        render(<TosDialog onAccept={vi.fn()} />);
        const heading = screen.getByRole('heading', { level: 2, name: 'Terms of Service' });
        expect(screen.getByRole('dialog', { name: 'Terms of Service' })).toContainElement(heading);
        expect(document.getElementById('tos-title')).toBeNull();
        const accept = screen.getByRole('button', { name: 'Accept and Continue' });
        expect(accept).toHaveClass('bg-accent-gradient');
        expect(accept.closest('.overflow-y-auto')).toBeNull();
        expect(screen.getByRole('checkbox')).toHaveClass('accent-accent');
    });
});

describe('ToS (R-d)', () => {
    it('is a brand dialog with the document icon on the dark aurora header (pending decision D1)', () => {
        render(<TosDialog onAccept={vi.fn()} />);
        expect(screen.getByRole('dialog', { name: 'Terms of Service' })).toHaveAttribute('data-scope', 'brand');
        expect(screen.getByTestId('modal-header')).toHaveClass('bg-expressive-header', 'text-expressive-header');
        expect(screen.getByTestId('modal-header-icon').querySelector('svg.lucide-file-text')).not.toBeNull();
    });

    it('restores the amber disclaimer in the semantic warning colours (pending decision D2)', () => {
        render(<TosDialog onAccept={vi.fn()} />);
        const box = screen.getByTestId('tos-disclaimer');
        expect(box).toHaveClass('bg-semantic-warning-subtle', 'border', 'border-semantic-warning');
        expect(within(box).getByRole('heading', { name: 'Important Disclaimer' })).toHaveClass('text-semantic-warning');
        expect(within(box).getByText(i18n.t('tos.disclaimerText'))).toHaveClass('text-semantic-warning');
        expect(box.querySelector('svg')).toHaveClass('text-semantic-warning');
    });

    it('draws each official link in its own group colour on the near-white box (pending decision D3)', () => {
        render(<TosDialog onAccept={vi.fn()} />);
        const links = [
            ['Nogizaka46 ToS', 'nogizaka'], ['Sakurazaka46 ToS', 'sakurazaka'],
            ['Hinatazaka46 ToS', 'hinatazaka'], ['Yodel ToS', 'yodel'],
        ] as const;
        for (const [name, group] of links) {
            const link = screen.getByRole('link', { name });
            expect(link).toHaveClass('text-accent-strong', 'hover:underline');
            expect(link).not.toHaveClass('underline');
            const item = link.closest('li') as HTMLElement;
            expect(item.style.getPropertyValue('--ds-accent-strong')).toBe(groupRoles(group).strong);
            expect(item.closest('section')).toHaveClass('bg-elevated');
        }
    });

    it('marks the quoted Japanese terms as ja, not the translated titles', () => {
        render(<TosDialog onAccept={vi.fn()} />);
        const quote = screen.getByText(/^当社が別に定める場合を除き/);
        expect(quote.closest('[lang="ja"]')).not.toBeNull();
        expect(screen.getByText(i18n.t('tos.articleIpTitle')).closest('[lang="ja"]')).toBeNull();
    });

    it('blocks Accept with a reason until the box is ticked', async () => {
        render(<TosDialog onAccept={vi.fn()} />);
        const accept = screen.getByRole('button', { name: 'Accept and Continue' });
        expect(accept).toHaveAttribute('aria-disabled', 'true');
        expect(accept).toHaveAttribute('title', i18n.t('tos.acceptRequired'));
        await userEvent.click(screen.getByRole('checkbox'));
        expect(accept).not.toHaveAttribute('aria-disabled');
    });
});

describe('setup (D2d)', () => {
    it('ties the folder field to its label and names the dialog by its h2', () => {
        render(
            <SetupWizard outputDirInput="" setupBlogFullBackup={false}
                setSetupBlogFullBackup={vi.fn()} onSelectFolder={vi.fn()} onComplete={vi.fn()} isValid={false} />,
        );
        expect(screen.getByLabelText('Output Folder Path')).toHaveAttribute('placeholder', i18n.t('setup.outputFolderPlaceholder'));
        expect(screen.getByRole('heading', { level: 2, name: 'Welcome to SakaDesk' })).toBeInTheDocument();
        expect(document.getElementById('setup-title')).toBeNull();
        expect(screen.getByRole('button', { name: 'Start Using SakaDesk' })).toHaveClass('bg-accent-gradient');
    });
});

describe('login (D2d)', () => {
    it.each([
        ['hinatazaka46', 'hinatazaka', 'bg-group-title'],
        ['sakurazaka46', 'sakurazaka', 'bg-sheet'],
    ] as const)('%s: official banner, scoped colours, named close, primary sign-in', async (serviceId, group, bannerClass) => {
        const onClose = vi.fn();
        render(<LoginModal serviceId={serviceId} featureId="messages" onClose={onClose} onSuccess={vi.fn()} isFreshPrompt />);
        const banner = screen.getByTestId('login-banner');
        expect(banner).toHaveClass(bannerClass);
        const scope = banner.parentElement as HTMLElement;
        expect(scope.style.getPropertyValue('--ds-group-accent')).toBe(groupRoles(group).action);
        expect(document.getElementById('login-title')).toBeNull();
        expect(screen.getByRole('button', { name: 'Connect Account' })).toHaveClass('bg-accent-gradient');
        const close = within(banner).getByRole('button', { name: 'Close' });
        expect(close).toHaveAttribute('data-shape', 'rounded'); // dialog close stays an inline 12px radius, never a circle
        await userEvent.click(close);
        expect(onClose).toHaveBeenCalledOnce();
    });

    it('shows a failed login as an alert and logs it as an error', async () => {
        server.use(
            http.post('/api/auth/login', () => new HttpResponse(null, { status: 500 })),
        );
        render(<LoginModal serviceId="hinatazaka46" featureId="messages" onClose={vi.fn()} onSuccess={vi.fn()} isFreshPrompt />);
        await userEvent.click(screen.getByRole('button', { name: 'Connect Account' }));
        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent('Login failed or cancelled');
        expect(alert).toHaveClass('text-status-danger');
        expect(clientLog).toHaveBeenCalledWith('dialog_load', { surface: 'login', outcome: 'error', reason: 'failed' });
    });

    it('says calmly that Google Chrome was not found, not that the login failed', async () => {
        server.use(http.post('/api/auth/login', () => HttpResponse.json({ detail: 'chrome_not_found' }, { status: 503 })));
        render(<LoginModal serviceId="hinatazaka46" featureId="messages" onClose={vi.fn()} onSuccess={vi.fn()} isFreshPrompt />);
        await userEvent.click(screen.getByRole('button', { name: 'Connect Account' }));
        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent(i18n.t('login.chromeNotFound'));
        expect(alert).not.toHaveTextContent(i18n.t('login.loginFailed'));
        expect(alert).not.toHaveClass('text-status-danger');
        expect(screen.getByRole('button', { name: 'Connect Account' })).toBeEnabled(); // it can be tried again
    });

    it('never shows the text of a request that failed', async () => {
        server.use(http.post('/api/auth/login', () => HttpResponse.error()));
        render(<LoginModal serviceId="hinatazaka46" featureId="messages" onClose={vi.fn()} onSuccess={vi.fn()} isFreshPrompt />);
        await userEvent.click(screen.getByRole('button', { name: 'Connect Account' }));
        expect((await screen.findByRole('alert')).textContent).toBe(i18n.t('login.loginFailed'));
    });

    it('logs the Yodel geo decision and a cancelled warning', async () => {
        server.use(http.get('/api/auth/geo-availability', () => HttpResponse.json({ blocked: true })));
        render(<LoginModal serviceId="yodel" featureId="messages" onClose={vi.fn()} onSuccess={vi.fn()} isFreshPrompt />);
        await userEvent.click(screen.getByRole('button', { name: 'Connect Account' }));
        const warning = await screen.findByRole('dialog', { name: 'Yodel is available in Japan only' });
        expect(clientLog).toHaveBeenCalledWith('dialog_load', { surface: 'login_geo', outcome: 'skipped', reason: 'blocked' });
        await userEvent.click(within(warning).getByRole('button', { name: 'Close' }));
        await waitFor(() => expect(clientLog).toHaveBeenCalledWith('dialog_load', { surface: 'login', outcome: 'cancelled' }));
    });
});

describe('login banner text (D2d)', () => {
    it('on the light banner only the title is in the official colour; the service line is secondary', () => {
        const { unmount } = render(<LoginModal serviceId="sakurazaka46" featureId="messages" onClose={vi.fn()} onSuccess={vi.fn()} isFreshPrompt />);
        expect(within(screen.getByTestId('login-banner')).getByText('櫻坂46')).toHaveClass('text-secondary');
        unmount();
        render(<LoginModal serviceId="hinatazaka46" featureId="messages" onClose={vi.fn()} onSuccess={vi.fn()} isFreshPrompt />);
        expect(within(screen.getByTestId('login-banner')).getByText('日向坂46')).not.toHaveClass('text-secondary');
    });

    it('draws the banner title bold and the light-header icon disc in the accent tint (R-c)', () => {
        render(<LoginModal serviceId="sakurazaka46" featureId="messages" onClose={vi.fn()} onSuccess={vi.fn()} isFreshPrompt />);
        const banner = screen.getByTestId('login-banner');
        expect(within(banner).getByRole('heading', { level: 2 })).toHaveClass('font-bold');
        expect(banner.querySelector('span[aria-hidden="true"]')).toHaveClass('bg-accent-subtle');
    });
});

describe('login stale state (D2d)', () => {
    it('does not carry a failed login error onto the next service dialog', async () => {
        server.use(http.post('/api/auth/login', () => new HttpResponse(null, { status: 500 })));
        const props = { featureId: 'messages' as const, onClose: vi.fn(), onSuccess: vi.fn(), isFreshPrompt: true };
        const { rerender } = render(<LoginModal serviceId="hinatazaka46" {...props} />);
        await userEvent.click(screen.getByRole('button', { name: 'Connect Account' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('Login failed or cancelled');
        rerender(<LoginModal serviceId="sakurazaka46" {...props} />);
        expect(screen.queryByRole('alert')).toBeNull();
        expect(screen.getByRole('button', { name: 'Connect Account' })).toBeEnabled();
    });
});

describe('login in flight and breadcrumbs (D2d)', () => {
    const props = { featureId: 'messages' as const, onClose: vi.fn(), onSuccess: vi.fn(), isFreshPrompt: true };

    /** A login request that stays pending until `settle` is called. */
    function pendingLogin(status: number) {
        let settle!: () => void;
        const gate = new Promise<void>((resolve) => { settle = resolve; });
        server.use(http.post('/api/auth/login', async () => { await gate; return new HttpResponse(null, { status }); }));
        return settle;
    }

    // L6 (F17): the close paths stay usable while connecting; they cancel the login, then close.
    it('keeps the close paths usable while a login is in flight: Escape cancels and closes', async () => {
        pendingLogin(500);
        const cancels: string[] = [];
        server.use(http.post('/api/auth/login/cancel', ({ request }) => {
            cancels.push(new URL(request.url).searchParams.get('service') ?? '');
            return HttpResponse.json({ cancelled: true });
        }));
        const onClose = vi.fn();
        render(<LoginModal serviceId="hinatazaka46" {...props} onClose={onClose} />);
        await userEvent.click(screen.getByRole('button', { name: 'Connect Account' }));
        expect(await screen.findByRole('button', { name: 'Connecting...' })).toHaveAttribute('aria-busy', 'true');
        expect(within(screen.getByTestId('login-banner')).getByRole('button', { name: 'Close' })).toBeEnabled();
        await userEvent.keyboard('{Escape}');
        expect(onClose).toHaveBeenCalledOnce();
        await waitFor(() => expect(cancels).toEqual(['hinatazaka46']));
        expect(screen.queryByRole('alert')).toBeNull();
    });

    it('keeps Connect busy on the next service until the first login settles, with no stale error', async () => {
        const settle = pendingLogin(500);
        const { rerender } = render(<LoginModal serviceId="hinatazaka46" {...props} />);
        await userEvent.click(screen.getByRole('button', { name: 'Connect Account' }));
        await screen.findByRole('button', { name: 'Connecting...' });
        rerender(<LoginModal serviceId="sakurazaka46" {...props} />);
        expect(screen.getByRole('button', { name: 'Connecting...' })).toHaveAttribute('aria-busy', 'true');
        expect(screen.queryByRole('alert')).toBeNull();
        settle();
        await waitFor(() => expect(screen.getByRole('button', { name: 'Connect Account' })).toBeEnabled());
        expect(screen.queryByRole('alert')).toBeNull();
    });

    it('does not advance the next service when the earlier login succeeds late', async () => {
        const settle = pendingLogin(200);
        const onSuccess = vi.fn();
        const { rerender } = render(<LoginModal serviceId="hinatazaka46" {...props} onSuccess={onSuccess} />);
        await userEvent.click(screen.getByRole('button', { name: 'Connect Account' }));
        await screen.findByRole('button', { name: 'Connecting...' });
        rerender(<LoginModal serviceId="sakurazaka46" {...props} onSuccess={onSuccess} />);
        settle();
        await waitFor(() => expect(clientLog).toHaveBeenCalledWith('dialog_load', { surface: 'login', outcome: 'skipped' }), { timeout: 4000 });
        expect(onSuccess).not.toHaveBeenCalled();
        // A stale success is only a skip, never also an ok.
        expect(clientLog).not.toHaveBeenCalledWith('dialog_load', { surface: 'login', outcome: 'ok' });
    });

    it('logs a successful login', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        try {
            server.use(http.post('/api/auth/login', () => HttpResponse.json({})));
            const onSuccess = vi.fn();
            const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
            render(<LoginModal serviceId="hinatazaka46" {...props} onSuccess={onSuccess} />);
            await user.click(screen.getByRole('button', { name: 'Connect Account' }));
            await screen.findByRole('button', { name: 'Connecting...' });
            await vi.advanceTimersByTimeAsync(1500);
            await waitFor(() => expect(onSuccess).toHaveBeenCalledOnce());
            expect(clientLog).toHaveBeenCalledWith('dialog_load', { surface: 'login', outcome: 'ok' });
        } finally {
            vi.useRealTimers();
        }
    });

    it('logs the Yodel geo check as ok, failed and unreachable', async () => {
        const cases: Array<[string, () => void, object]> = [
            ['ok', () => server.use(http.get('/api/auth/geo-availability', () => HttpResponse.json({ blocked: false }))), { surface: 'login_geo', outcome: 'ok' }],
            ['failed', () => server.use(http.get('/api/auth/geo-availability', () => new HttpResponse(null, { status: 500 }))), { surface: 'login_geo', outcome: 'error', reason: 'failed' }],
            ['unreachable', () => server.use(http.get('/api/auth/geo-availability', () => HttpResponse.error())), { surface: 'login_geo', outcome: 'error', reason: 'unreachable' }],
        ];
        for (const [, arrange, expected] of cases) {
            arrange();
            server.use(http.post('/api/auth/login', () => new HttpResponse(null, { status: 500 })));
            vi.mocked(clientLog).mockClear();
            const { unmount } = render(<LoginModal serviceId="yodel" {...props} />);
            await userEvent.click(screen.getByRole('button', { name: 'Connect Account' }));
            await screen.findByRole('alert');
            expect(clientLog).toHaveBeenCalledWith('dialog_load', expected);
            unmount();
        }
    });

    it('logs in after the Yodel warning is confirmed', async () => {
        server.use(http.get('/api/auth/geo-availability', () => HttpResponse.json({ blocked: true })));
        let logins = 0;
        server.use(http.post('/api/auth/login', () => { logins += 1; return new HttpResponse(null, { status: 500 }); }));
        render(<LoginModal serviceId="yodel" {...props} />);
        await userEvent.click(screen.getByRole('button', { name: 'Connect Account' }));
        const warning = await screen.findByRole('dialog', { name: 'Yodel is available in Japan only' });
        await userEvent.click(within(warning).getByRole('button', { name: 'Log in anyway' }));
        await waitFor(() => expect(logins).toBe(1));
        expect(clientLog).toHaveBeenCalledWith('dialog_load', { surface: 'login', outcome: 'error', reason: 'failed' });
    });
});

describe('login lock across the Yodel geo check (D2d)', () => {
    const props = { featureId: 'messages' as const, onClose: vi.fn(), onSuccess: vi.fn(), isFreshPrompt: true };

    /** A geo check that stays pending until `settle` is called; counts geo and login calls. */
    function pendingGeo(blocked = false) {
        let settle!: () => void;
        const gate = new Promise<void>((resolve) => { settle = resolve; });
        const calls = { geo: 0, login: [] as string[] };
        server.use(
            http.get('/api/auth/geo-availability', async () => { calls.geo += 1; await gate; return HttpResponse.json({ blocked }); }),
            http.post('/api/auth/login', ({ request }) => {
                calls.login.push(new URL(request.url).searchParams.get('service') ?? '');
                return new HttpResponse(null, { status: 500 });
            }),
        );
        return { settle, calls };
    }

    it('a double click during a pending geo check logs in once', async () => {
        const { settle, calls } = pendingGeo();
        render(<LoginModal serviceId="yodel" {...props} />);
        const connect = screen.getByRole('button', { name: 'Connect Account' });
        // Same tick: the button is not disabled yet, so only the lock can stop the second click.
        act(() => {
            fireEvent.click(connect);
            fireEvent.click(connect);
        });
        expect(screen.getByRole('button', { name: 'Connecting...' })).toHaveAttribute('aria-busy', 'true');
        settle();
        await screen.findByRole('alert');
        expect(calls.geo).toBe(1);
        expect(calls.login).toEqual(['yodel']);
    });

    it('does not log in when the service changed during the geo check', async () => {
        const { settle, calls } = pendingGeo();
        const { rerender } = render(<LoginModal serviceId="yodel" {...props} />);
        await userEvent.click(screen.getByRole('button', { name: 'Connect Account' }));
        rerender(<LoginModal serviceId="hinatazaka46" {...props} />);
        settle();
        await waitFor(() => expect(clientLog).toHaveBeenCalledWith('dialog_load', { surface: 'login', outcome: 'skipped' }));
        await waitFor(() => expect(screen.getByRole('button', { name: 'Connect Account' })).toBeEnabled());
        expect(calls.login).toEqual([]);
    });

    it('releases the lock when the geo warning shows', async () => {
        const { settle } = pendingGeo(true);
        render(<LoginModal serviceId="yodel" {...props} />);
        await userEvent.click(screen.getByRole('button', { name: 'Connect Account' }));
        settle();
        const warning = await screen.findByRole('dialog', { name: 'Yodel is available in Japan only' });
        await userEvent.click(within(warning).getByRole('button', { name: 'Close' }));
        expect(screen.getByRole('button', { name: 'Connect Account' })).toBeEnabled();
    });
});

describe('login holds its lock until onSuccess settles (D2d)', () => {
    beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); });
    afterEach(() => { vi.useRealTimers(); });

    it('keeps Connect locked while onSuccess is pending', async () => {
        server.use(http.post('/api/auth/login', () => HttpResponse.json({})));
        let finish!: () => void;
        const onSuccess = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
        const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
        render(<LoginModal serviceId="hinatazaka46" featureId="messages" onClose={vi.fn()} onSuccess={onSuccess} isFreshPrompt />);
        await user.click(screen.getByRole('button', { name: 'Connect Account' }));
        await screen.findByRole('button', { name: 'Connecting...' });
        await vi.advanceTimersByTimeAsync(1500);
        await waitFor(() => expect(onSuccess).toHaveBeenCalledOnce());
        expect(screen.getByRole('button', { name: 'Connecting...' })).toHaveAttribute('aria-busy', 'true');
        finish();
        await waitFor(() => expect(screen.getByRole('button', { name: 'Connect Account' })).toBeEnabled());
    });
});

describe('one login per app (D2d review)', () => {
    const props = { featureId: 'messages' as const, onClose: vi.fn(), onSuccess: vi.fn(), isFreshPrompt: true };
    const primary = () => screen.getByRole('button', { name: /^(Connect Account|Connecting\.\.\.)$/ });

    it('a dialog unmounted during its geo check never logs in', async () => {
        let settle!: () => void;
        const gate = new Promise<void>((resolve) => { settle = resolve; });
        const logins: string[] = [];
        server.use(
            http.get('/api/auth/geo-availability', async () => { await gate; return HttpResponse.json({ blocked: false }); }),
            http.post('/api/auth/login', ({ request }) => {
                logins.push(new URL(request.url).searchParams.get('service') ?? '');
                return new HttpResponse(null, { status: 500 });
            }),
        );
        const { unmount } = render(<LoginModal serviceId="yodel" {...props} />);
        await userEvent.click(screen.getByRole('button', { name: 'Connect Account' }));
        unmount();
        settle();
        await waitFor(() => expect(clientLog).toHaveBeenCalledWith('dialog_load', { surface: 'login', outcome: 'skipped' }));
        expect(logins).toEqual([]);
    });

    it('a second dialog mounted while the first login is in flight cannot log in', async () => {
        let settle!: () => void;
        const gate = new Promise<void>((resolve) => { settle = resolve; });
        const logins: string[] = [];
        server.use(http.post('/api/auth/login', async ({ request }) => {
            logins.push(new URL(request.url).searchParams.get('service') ?? '');
            await gate;
            return new HttpResponse(null, { status: 500 });
        }));
        const first = render(<LoginModal serviceId="hinatazaka46" {...props} />);
        await userEvent.click(screen.getByRole('button', { name: 'Connect Account' }));
        await waitFor(() => expect(logins).toEqual(['hinatazaka46']));
        first.unmount();

        render(<LoginModal serviceId="sakurazaka46" {...props} isFreshPrompt={false} isDisconnected />);
        expect(primary()).toHaveAttribute('aria-busy', 'true');
        act(() => { fireEvent.click(primary()); });
        expect(logins).toEqual(['hinatazaka46']);

        settle();
        await waitFor(() => expect(screen.getByRole('button', { name: 'Login' })).toBeEnabled());
        expect(logins).toEqual(['hinatazaka46']);
    });

    it('a failing onSuccess is not reported as a failed login', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        try {
            server.use(http.post('/api/auth/login', () => HttpResponse.json({})));
            const onSuccess = vi.fn(() => Promise.reject(new Error('auth refresh failed')));
            const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
            render(<LoginModal serviceId="hinatazaka46" {...props} onSuccess={onSuccess} />);
            await user.click(screen.getByRole('button', { name: 'Connect Account' }));
            await screen.findByRole('button', { name: 'Connecting...' });
            await vi.advanceTimersByTimeAsync(1500);
            await waitFor(() => expect(clientLog).toHaveBeenCalledWith('dialog_load', { surface: 'login', outcome: 'error', reason: 'after_login' }));
            expect(clientLog).toHaveBeenCalledWith('dialog_load', { surface: 'login', outcome: 'ok' });
            expect(clientLog).not.toHaveBeenCalledWith('dialog_load', { surface: 'login', outcome: 'error', reason: 'failed' });
            expect(screen.queryByRole('alert')).toBeNull();
            await waitFor(() => expect(screen.getByRole('button', { name: 'Connect Account' })).toBeEnabled());
        } finally {
            vi.useRealTimers();
        }
    });
});

describe('setup (R-d)', () => {
    const props = { outputDirInput: '', setupBlogFullBackup: false, setSetupBlogFullBackup: vi.fn(), onSelectFolder: vi.fn(), onComplete: vi.fn() };

    it('is a brand dialog with the folder icon, the ink checkbox and the e4e4118 near-white option box (pending decision D1)', () => {
        render(<SetupWizard {...props} isValid={false} />);
        expect(screen.getByRole('dialog', { name: 'Welcome to SakaDesk' })).toHaveAttribute('data-scope', 'brand');
        expect(screen.getByTestId('modal-header-icon').querySelector('svg.lucide-folder-open')).not.toBeNull();
        const checkbox = screen.getByRole('checkbox', { name: /Download blogs for search/ });
        expect(checkbox).toHaveClass('accent-accent');
        expect(checkbox.closest('label')).toHaveClass('bg-elevated');
    });

    it('validates on click: says what is missing, focuses Browse and logs it', async () => {
        const onComplete = vi.fn();
        const { rerender } = render(<SetupWizard {...props} onComplete={onComplete} isValid={false} />);
        const start = screen.getByRole('button', { name: 'Start Using SakaDesk' });
        expect(start).not.toBeDisabled();
        expect(start).not.toHaveAttribute('aria-disabled');
        await userEvent.click(start);
        expect(onComplete).not.toHaveBeenCalled();
        expect(screen.getByRole('alert')).toHaveTextContent(i18n.t('setup.folderRequired'));
        const field = screen.getByLabelText('Output Folder Path');
        expect(screen.getByRole('button', { name: 'Browse' })).toHaveFocus();
        expect(field).toHaveAttribute('aria-invalid', 'true');
        expect(clientLog).toHaveBeenCalledWith('entry_validation', { surface: 'setup', reason: 'missing_folder' });
        rerender(<SetupWizard {...props} outputDirInput="C:\\データ" onComplete={onComplete} isValid />);
        expect(screen.queryByRole('alert')).toBeNull();
        await userEvent.click(screen.getByRole('button', { name: 'Start Using SakaDesk' }));
        expect(onComplete).toHaveBeenCalledOnce();
    });
});

describe('login geo warning scope (R-d)', () => {
    it('takes the Yodel login’s colours, even over a brand screen', async () => {
        server.use(http.get('/api/auth/geo-availability', () => HttpResponse.json({ blocked: true })));
        render(
            <BrandScope>
                <LoginModal serviceId="yodel" featureId="messages" onClose={vi.fn()} onSuccess={vi.fn()} isFreshPrompt />
            </BrandScope>,
        );
        await userEvent.click(screen.getByRole('button', { name: 'Connect Account' }));
        const warning = await screen.findByRole('dialog', { name: 'Yodel is available in Japan only' });
        expect(warning).toHaveAttribute('data-scope', 'group');
        expect(warning.style.getPropertyValue('--ds-accent')).toBe(groupRoles('yodel').action);
        expect(within(warning).getByTestId('modal-header')).toHaveClass('bg-expressive-header');
    });
});
