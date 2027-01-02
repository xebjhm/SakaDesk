// What the sign-in needs (Google Chrome) before the user tries, and each way it can fail.
// Every request is answered by msw: no test ever reaches a real login.
import type { ComponentProps } from 'react';
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../__tests__/mocks/server';
import i18n from '../../i18n';
import { clientLog } from '../../utils/clientLog';
import { LoginModal } from './LoginModal';
import { SetupWizard } from './SetupWizard';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));

beforeAll(async () => { await i18n.changeLanguage('en'); });
beforeEach(() => { vi.mocked(clientLog).mockClear(); });
afterEach(() => vi.restoreAllMocks());

const chrome = (value: boolean | null) => server.use(
    http.get('/api/auth/browser', () => HttpResponse.json({ chrome: value })),
);
const loginAnswers = (body: Record<string, string>, status: number) => server.use(
    http.post('/api/auth/login', () => HttpResponse.json(body, { status })),
);
const dialog = (props: Partial<ComponentProps<typeof LoginModal>> = {}) => render(
    <LoginModal serviceId="hinatazaka46" featureId="messages" onClose={vi.fn()} onSuccess={vi.fn()} isFreshPrompt {...props} />,
);
const connect = () => screen.getByRole('button', { name: 'Connect Account' });
const report = () => screen.queryByRole('button', { name: i18n.t('reportFlow.menu') });
const getChrome = () => screen.queryByRole('button', { name: i18n.t('login.getChrome') });
const checked = (result: string) => waitFor(() => expect(clientLog).toHaveBeenCalledWith('chrome_preflight', { result }));

describe('login dialog: why a sign-in failed', () => {
    it.each([
        ['login_closed', 'closed', 'login.failedClosed'],
        ['login_timeout', 'timeout', 'login.failedTimeout'],
        ['login_offline', 'offline', 'login.failedOffline'],
        ['login_failed', 'failed', 'login.loginFailed'],
        ['something_new', 'failed', 'login.loginFailed'],
    ])('%s says so and is logged as %s', async (code, reason, key) => {
        loginAnswers({ detail: 'Login failed', code }, 401);
        dialog({ onReport: vi.fn() });
        await userEvent.click(connect());
        expect((await screen.findByRole('alert')).textContent).toBe(i18n.t(key));
        expect(clientLog).toHaveBeenCalledWith('login_failure', { reason });
        expect(report()).toBeInTheDocument();
        expect(connect()).toBeEnabled();
    });

    it('offers to report a failure, and only a failure', async () => {
        loginAnswers({ detail: 'Login failed', code: 'login_closed' }, 401);
        const onReport = vi.fn();
        dialog({ onReport });
        expect(report()).toBeNull();
        await userEvent.click(connect());
        await screen.findByRole('alert');
        await userEvent.click(report()!);
        expect(onReport).toHaveBeenCalledOnce();
    });

    it('has no report button without a way to report', async () => {
        loginAnswers({ detail: 'Login failed', code: 'login_closed' }, 401);
        dialog();
        await userEvent.click(connect());
        await screen.findByRole('alert');
        expect(report()).toBeNull();
    });
});

describe('login dialog: Google Chrome', () => {
    it('says before any click that Chrome was not found, with a way to get it', async () => {
        chrome(false);
        const open = vi.spyOn(window, 'open').mockReturnValue(null);
        dialog({ onReport: vi.fn() });
        expect(await screen.findByText(i18n.t('login.chromeNeeded'))).toBeInTheDocument();
        expect(screen.queryByRole('alert')).toBeNull();
        expect(screen.queryByText(i18n.t('login.chromeOpens'))).toBeNull();
        expect(report()).toBeNull();
        expect(connect()).toBeEnabled();
        expect(clientLog).toHaveBeenCalledWith('chrome_preflight', { result: 'missing' });
        await userEvent.click(getChrome()!);
        expect(open).toHaveBeenCalledWith('https://www.google.com/chrome/', '_blank', 'noopener,noreferrer');
        expect(clientLog).toHaveBeenCalledWith('external_link', { surface: 'login', outcome: 'opened' });
    });

    it('turns into an alert, once, when the sign-in fails for it', async () => {
        chrome(false);
        loginAnswers({ detail: 'chrome_not_found' }, 503);
        dialog({ onReport: vi.fn() });
        await checked('missing');
        await userEvent.click(connect());
        expect((await screen.findByRole('alert')).textContent).toBe(i18n.t('login.chromeNotFound'));
        expect(screen.getAllByText(i18n.t('login.chromeNotFound'))).toHaveLength(1);
        expect(screen.queryByText(i18n.t('login.chromeNeeded'))).toBeNull();
        expect(getChrome()).toBeInTheDocument();
        expect(report()).toBeInTheDocument();
        expect(clientLog).toHaveBeenCalledWith('login_failure', { reason: 'chrome_not_found' });
    });

    it.each([[true, 'present'], [null, 'unknown']])('shows nothing extra when the check says %s', async (value, result) => {
        chrome(value);
        dialog();
        await checked(result);
        expect(screen.queryByText(i18n.t('login.chromeNeeded'))).toBeNull();
        expect(getChrome()).toBeNull();
        expect(screen.getByText(i18n.t('login.chromeOpens'))).toBeInTheDocument();
    });

    it('drops the notice once the sign-in window opened and was closed', async () => {
        chrome(false);
        loginAnswers({ detail: 'Login failed', code: 'login_closed' }, 401);
        dialog();
        expect(await screen.findByText(i18n.t('login.chromeNeeded'))).toBeInTheDocument();
        await userEvent.click(connect());
        expect((await screen.findByRole('alert')).textContent).toBe(i18n.t('login.failedClosed'));
        expect(screen.queryByText(i18n.t('login.chromeNeeded'))).toBeNull();
        expect(getChrome()).toBeNull();
    });

    /** The first check is answered "missing" only once `release` is called; later ones say "present". */
    function heldFirstCheck() {
        let release!: () => void;
        const gate = new Promise<void>((resolve) => { release = resolve; });
        const calls = { count: 0 };
        server.use(http.get('/api/auth/browser', async () => {
            calls.count += 1;
            if (calls.count > 1) return HttpResponse.json({ chrome: true });
            await gate;
            return HttpResponse.json({ chrome: false });
        }));
        /** Releases the held answer and gives it time to arrive. */
        const answer = async () => {
            release();
            await new Promise((resolve) => setTimeout(resolve, 50));
        };
        return { calls, answer };
    }

    it('ignores an answer that arrives after the service changed', async () => {
        const check = heldFirstCheck();
        const props = { featureId: 'messages' as const, onClose: vi.fn(), onSuccess: vi.fn() };
        const { rerender } = render(<LoginModal serviceId="hinatazaka46" {...props} />);
        await waitFor(() => expect(check.calls.count).toBe(1));
        rerender(<LoginModal serviceId="sakurazaka46" {...props} />);
        await checked('present');
        await check.answer();
        expect(screen.queryByText(i18n.t('login.chromeNeeded'))).toBeNull();
        expect(clientLog).not.toHaveBeenCalledWith('chrome_preflight', { result: 'missing' });
    });

    it('ignores an answer that arrives after the dialog closed', async () => {
        const check = heldFirstCheck();
        const { unmount } = dialog();
        await waitFor(() => expect(check.calls.count).toBe(1));
        unmount();
        await check.answer();
        expect(clientLog).not.toHaveBeenCalledWith('chrome_preflight', expect.anything());
    });

    it('shows nothing and logs unknown when the check fails', async () => {
        server.use(http.get('/api/auth/browser', () => HttpResponse.error()));
        dialog();
        expect(connect()).toBeEnabled();
        await checked('unknown');
        expect(getChrome()).toBeNull();
    });
});

describe('setup wizard: a folder error', () => {
    const wizard = (over: Partial<ComponentProps<typeof SetupWizard>> = {}) => render(
        <SetupWizard
            outputDirInput={'C:\\データ'} setupBlogFullBackup={false} setSetupBlogFullBackup={vi.fn()}
            onSelectFolder={vi.fn()} onComplete={vi.fn()} isValid {...over}
        />,
    );

    it('offers to report it', async () => {
        const onReport = vi.fn();
        wizard({ folderErrorKey: 'settings.outputDirError.root', onReport });
        await userEvent.click(report()!);
        expect(onReport).toHaveBeenCalledOnce();
    });

    it('has no report button without an error', () => {
        wizard({ onReport: vi.fn() });
        expect(report()).toBeNull();
    });
});
