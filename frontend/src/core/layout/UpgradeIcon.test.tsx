import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, renderHook, screen, fireEvent, waitFor, act, cleanup } from '@testing-library/react';
import { UpgradeIcon } from './UpgradeIcon';
import { resetUpgradeStoreForTests, useUpgradeStore } from '../upgrade/upgradeStore';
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
            status: { state: 'error', progress: 0, error: 'The update could not be verified', error_code: 'not_verified', version: '0.4.1' },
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
