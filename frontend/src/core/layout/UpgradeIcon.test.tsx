import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, renderHook, screen, fireEvent, waitFor, act, cleanup } from '@testing-library/react';
import { UpgradeIcon } from './UpgradeIcon';
import { resetUpgradeStoreForTests, useUpgradeStore } from '../upgrade/upgradeStore';
import { persisted } from '../persistence/persisted';
import { appSettingsStore, useSettings } from '../../shell/hooks/useSettings';
import { useAppStore } from '../../store/appStore';
import type { AppSettings } from '../../features/messages/MessagesFeature';
import i18n from '../../i18n';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));

const SETTINGS: AppSettings = {
    output_dir: '/out', auto_sync_enabled: true, sync_interval_minutes: 10, is_configured: true, auto_download_updates: true,
};

// 0.4.1: the 0.3.4 → 0.4.0 upgrade broke because a click on the ring while
// downloading cancelled, and auto-download then started a second download
// into the same installer file.
type Call = { url: string; method: string };

/** A backend with 0.4.1 available and nothing downloaded until `/upgrade/start` is posted. */
function mockBackend(calls: Call[]) {
    return vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, method: init?.method ?? 'GET' });
        const json = (body: unknown) => ({ ok: true, json: async () => body }) as Response;
        if (url === '/api/version') {
            return json({
                current_version: '0.4.0', latest_version: '0.4.1', update_available: true,
                release_url: null, release_notes: null, error: null, upgrade_supported: true,
            });
        }
        if (url === '/api/version/upgrade/start') return json({ success: true, version: '0.4.1' });
        if (url === '/api/version/upgrade/status') {
            return json(calls.some((c) => c.url === '/api/version/upgrade/start')
                ? { state: 'downloading', progress: 40, error: null, version: '0.4.1' }
                : { state: 'idle', progress: 0, error: null, version: null });
        }
        if (url === '/api/version/upgrade/cancel') return json({ success: true });
        return json({});
    });
}

describe('UpgradeIcon while downloading', () => {
    let calls: Call[];
    beforeEach(() => {
        calls = [];
        resetUpgradeStoreForTests();
        appSettingsStore.setState({ appSettings: SETTINGS });
        vi.stubGlobal('fetch', mockBackend(calls));
    });
    afterEach(() => {
        cleanup();
        vi.unstubAllGlobals();
        resetUpgradeStoreForTests();
        appSettingsStore.setState({ appSettings: null });
    });

    const starts = () => calls.filter((c) => c.url === '/api/version/upgrade/start').length;
    const cancels = () => calls.filter((c) => c.url === '/api/version/upgrade/cancel').length;

    it('ignores a click on the ring (no cancel, no second download)', async () => {
        render(<UpgradeIcon />);
        await waitFor(() => expect(starts()).toBe(1));
        const ring = await screen.findByTitle(/0\.4\.1/);
        fireEvent.click(ring);
        await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
        expect(cancels()).toBe(0);
        expect(starts()).toBe(1);
    });

    it('cancels from the hover × and does not auto-start again', async () => {
        render(<UpgradeIcon />);
        await waitFor(() => expect(starts()).toBe(1));
        fireEvent.click(await screen.findByRole('button', { name: 'Cancel download' }));
        await waitFor(() => expect(cancels()).toBe(1));
        await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
        expect(starts()).toBe(1);
    });

    it('keeps showing the download when the cancel fails', async () => {
        const failing = mockBackend(calls);
        vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
            if (url === '/api/version/upgrade/cancel') {
                calls.push({ url, method: 'POST' });
                return { ok: false, status: 500, json: async () => ({}) } as Response;
            }
            return failing(url, init);
        }));
        render(<UpgradeIcon />);
        await waitFor(() => expect(starts()).toBe(1));
        fireEvent.click(await screen.findByRole('button', { name: 'Cancel download' }));
        await waitFor(() => expect(cancels()).toBe(1));
        // Still downloading: the cancel × is still there and no new download started.
        expect(await screen.findByRole('button', { name: 'Cancel download' })).toBeInTheDocument();
        expect(starts()).toBe(1);
    });
});

describe('UpgradeIcon error tooltip (security Plan E)', () => {
    beforeEach(() => {
        resetUpgradeStoreForTests();
        vi.stubGlobal('fetch', mockBackend([]));
    });
    afterEach(() => { cleanup(); vi.unstubAllGlobals(); resetUpgradeStoreForTests(); });

    it('uses the translated message for an unverified update', async () => {
        await i18n.changeLanguage('en');
        useUpgradeStore.setState({
            status: { state: 'error', progress: 0, error_code: 'not_verified', version: '0.4.1' },
        });
        render(<UpgradeIcon />);
        // Let the icon's own mount-time fetches settle inside act.
        await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
        expect(screen.getByTitle('This update could not be verified, so it was not installed. Try again later.')).toBeInTheDocument();
    });
});

describe('UpgradeIcon follows the auto-download setting saved in Settings', () => {
    let calls: Call[];
    let saved: AppSettings;
    let updateAvailable: boolean;
    beforeEach(() => {
        calls = [];
        updateAvailable = false;
        resetUpgradeStoreForTests();
        useAppStore.setState({ selectedServices: [] });
        const backend = mockBackend(calls);
        vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
            if (url === '/api/settings') {
                if (init?.method === 'POST') saved = { ...saved, ...JSON.parse(String(init.body)) };
                return { ok: true, json: async () => saved } as Response;
            }
            const res = await backend(url, init);
            if (url !== '/api/version') return res;
            return { ok: true, json: async () => ({ ...(await res.json()), update_available: updateAvailable }) } as Response;
        }));
    });
    afterEach(() => { cleanup(); vi.unstubAllGlobals(); resetUpgradeStoreForTests(); });

    const starts = () => calls.filter((c) => c.url === '/api/version/upgrade/start').length;
    const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });

    it('turned off: a version found later is offered, not downloaded', async () => {
        saved = SETTINGS;
        const { result } = renderHook(() => useSettings(true));
        render(<UpgradeIcon />);
        await waitFor(() => expect(result.current.appSettings?.auto_download_updates).toBe(true));
        await settle();
        await act(async () => { await result.current.saveSettings({ auto_download_updates: false }); });
        updateAvailable = true;
        await act(async () => { await useUpgradeStore.getState().checkVersion(); });
        await settle();
        expect(screen.getByTitle(/0\.4\.1/)).toBeInTheDocument();
        expect(starts()).toBe(0);
    });

    it('turned on: the version already offered is downloaded at once', async () => {
        saved = { ...SETTINGS, auto_download_updates: false };
        updateAvailable = true;
        const { result } = renderHook(() => useSettings(true));
        render(<UpgradeIcon />);
        await screen.findByTitle(/0\.4\.1/);
        await settle();
        expect(starts()).toBe(0);
        await act(async () => { await result.current.saveSettings({ auto_download_updates: true }); });
        await waitFor(() => expect(starts()).toBe(1));
    });
});

describe('UpgradeIcon after a page reload', () => {
    let calls: Call[];
    beforeEach(async () => {
        calls = [];
        await i18n.changeLanguage('en');
        resetUpgradeStoreForTests();
    });
    afterEach(() => {
        cleanup();
        vi.unstubAllGlobals();
        resetUpgradeStoreForTests();
        appSettingsStore.setState({ appSettings: null });
    });

    async function reloadWith(status: Record<string, unknown>, autoDownload: boolean) {
        appSettingsStore.setState({ appSettings: { ...SETTINGS, auto_download_updates: autoDownload } });
        const backend = mockBackend(calls);
        vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) =>
            url === '/api/version/upgrade/status'
                ? { ok: true, json: async () => status } as Response
                : backend(url, init)));
        render(<UpgradeIcon />);
        await waitFor(() => expect(calls.some((c) => c.url === '/api/version')).toBe(true));
        await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    }
    const starts = () => calls.filter((c) => c.url === '/api/version/upgrade/start').length;

    it('shows a download that is still running, without a click', async () => {
        await reloadWith({ state: 'downloading', progress: 40, error: null, version: '0.4.1' }, false);
        expect(screen.getByRole('button', { name: 'Cancel download' })).toBeInTheDocument();
        expect(starts()).toBe(0);
    });

    it('offers to install a finished download and does not fetch it again', async () => {
        await reloadWith({ state: 'ready', progress: 100, error: null, version: '0.4.1' }, true);
        expect(screen.getByTitle(i18n.t('update.readyToInstall', { version: '0.4.1' }))).toBeInTheDocument();
        expect(starts()).toBe(0);
    });
});

describe('UpgradeIcon asks before it acts', () => {
    let calls: Call[];
    const posts = () => calls.filter((c) => c.method === 'POST').map((c) => c.url);
    const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    beforeEach(async () => {
        calls = [];
        await i18n.changeLanguage('en');
        resetUpgradeStoreForTests();
        vi.stubGlobal('fetch', mockBackend(calls));
    });
    afterEach(() => {
        cleanup();
        vi.unstubAllGlobals();
        resetUpgradeStoreForTests();
        // The × of the available stage saves the skipped version, which outlives the store: without
        // this the icon stays hidden for 0.4.1 in every later test.
        persisted.setPref('dismissed_update', null);
    });

    it('ready: says that SakaDesk closes, and installs only after a yes', async () => {
        const install = vi.fn(async () => {});
        const original = useUpgradeStore.getState().install;
        useUpgradeStore.setState({ install, status: { state: 'ready', progress: 100, version: '0.4.1' } });
        try {
            render(<UpgradeIcon />);
            await settle();
            const icon = screen.getByTitle(i18n.t('update.readyToInstall', { version: '0.4.1' }));
            fireEvent.click(icon);
            expect(screen.getByRole('dialog')).toHaveTextContent(i18n.t('update.installHint'));
            expect(install).not.toHaveBeenCalled();
            fireEvent.click(screen.getByRole('button', { name: i18n.t('common.cancel') }));
            expect(screen.queryByRole('dialog')).toBeNull();
            expect(install).not.toHaveBeenCalled();
            fireEvent.click(icon);
            fireEvent.click(screen.getByRole('button', { name: i18n.t('update.installNow') }));
            expect(install).toHaveBeenCalledTimes(1);
        } finally {
            useUpgradeStore.setState({ install: original });
        }
    });

    it('error: a click explains the failure and offers to try again', async () => {
        useUpgradeStore.setState({ status: { state: 'error', progress: 0, error_code: 'no_space', version: '0.4.1' } });
        render(<UpgradeIcon />);
        await settle();
        fireEvent.click(screen.getByTitle(i18n.t('update.errorNoSpace')));
        expect(screen.getByRole('dialog')).toHaveTextContent(i18n.t('update.errorNoSpace'));
        expect(posts()).toEqual([]);
        fireEvent.click(screen.getByRole('button', { name: i18n.t('update.retry') }));
        await waitFor(() => expect(posts()).toEqual(['/api/version/upgrade/cancel', '/api/version/upgrade/start']));
    });

    it.each([
        ['available', null, 'update.skipVersion'],
        ['downloading', { state: 'downloading', progress: 40, version: '0.4.1' }, 'update.cancelDownload'],
        ['error', { state: 'error', progress: 0, error_code: 'timeout', version: '0.4.1' }, 'common.cancel'],
    ] as const)('%s: the small × can be reached with the keyboard', async (_stage, status, label) => {
        useUpgradeStore.setState({ status });
        render(<UpgradeIcon />);
        const dismiss = await screen.findByRole('button', { name: i18n.t(label) });
        await settle();
        // `display: none` until hover kept it out of the tab order (jsdom applies no Tailwind CSS).
        expect(dismiss).not.toHaveClass('hidden');
        expect(dismiss).toHaveClass('focus-visible:opacity-100');
        expect(dismiss).not.toHaveAttribute('tabindex', '-1');
        fireEvent.click(dismiss);
        await settle();
    });
});

describe('the notice after an update that did not finish', () => {
    const NOTICE = { code: 'install_unfinished', version: '0.4.1' };
    const SEEN = '/api/version/upgrade/notice/seen';
    let calls: Call[];
    const posts = () => calls.filter((c) => c.method === 'POST').map((c) => c.url);

    beforeEach(async () => {
        calls = [];
        await i18n.changeLanguage('en');
        resetUpgradeStoreForTests();
        const backend = mockBackend(calls);
        vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
            const res = await backend(url, init);
            if (url === '/api/version') {
                const info = { ...(await res.json()), release_url: 'https://github.com/xebjhm/SakaDesk/releases/tag/v0.4.1' };
                return { ok: true, json: async () => info } as Response;
            }
            if (url !== '/api/version/upgrade/status') return res;
            const seen = calls.some((c) => c.url === SEEN);
            return { ok: true, json: async () => ({ ...(await res.json()), notice: seen ? null : NOTICE }) } as Response;
        }));
    });
    afterEach(() => { cleanup(); vi.unstubAllGlobals(); resetUpgradeStoreForTests(); });

    const text = () => i18n.t('update.unfinished', { version: '0.4.1' });

    it('is shown, reported as seen once, and stays until it is closed', async () => {
        render(<UpgradeIcon />);
        const card = await screen.findByTestId('update-notice');
        expect(card).toHaveTextContent(text());
        // The icon appears after the version check; the card must not be mounted anew by that.
        await screen.findByTitle(/v0\.4\.1/);
        expect(posts()).toEqual([SEEN]);
        expect(screen.getByTestId('update-notice')).toBe(card);
        fireEvent.click(screen.getByRole('button', { name: i18n.t('common.close') }));
        expect(screen.queryByTestId('update-notice')).toBeNull();
        await act(async () => { await useUpgradeStore.getState().resumeStatus(); });
        expect(screen.queryByTestId('update-notice')).toBeNull();
    });

    it('in a window started hidden, counts as seen only once the window is opened', async () => {
        const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
        try {
            render(<UpgradeIcon />);
            await screen.findByTestId('update-notice');
            await screen.findByTitle(/v0\.4\.1/);
            expect(posts()).toEqual([]);
            visibility.mockReturnValue('visible');
            fireEvent(document, new Event('visibilitychange'));
            await waitFor(() => expect(posts()).toEqual([SEEN]));
            fireEvent(document, new Event('visibilitychange'));
            expect(posts()).toEqual([SEEN]);
            expect(screen.getByTestId('update-notice')).toBeInTheDocument();
        } finally {
            visibility.mockRestore();
        }
    });

    it('tries again without discarding the finished download', async () => {
        render(<UpgradeIcon />);
        await screen.findByTestId('update-notice');
        fireEvent.click(screen.getByRole('button', { name: i18n.t('update.retry') }));
        await waitFor(() => expect(posts()).toEqual([SEEN, '/api/version/upgrade/start']));
        expect(screen.queryByTestId('update-notice')).toBeNull();
    });

    it('offers the download page', async () => {
        const open = vi.spyOn(window, 'open').mockImplementation(() => null);
        render(<UpgradeIcon />);
        fireEvent.click(await screen.findByRole('button', { name: i18n.t('update.openReleasePage') }));
        expect(open).toHaveBeenCalledWith('https://github.com/xebjhm/SakaDesk/releases/tag/v0.4.1', '_blank');
        open.mockRestore();
    });
});
