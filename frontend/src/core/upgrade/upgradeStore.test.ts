import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useUpgradeStore, upgradeStage, resetUpgradeStoreForTests, type VersionInfo } from './upgradeStore';

const KNOWN: VersionInfo = {
    current_version: '0.4.1', latest_version: '0.4.2', update_available: true,
    release_url: null, release_notes: null, error: null, upgrade_supported: true,
};
const RUNNING = { state: 'downloading', progress: 30, error: null, error_code: null, version: '0.4.2' };

let answers: Record<string, unknown>;
let calls: string[];

beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    resetUpgradeStoreForTests();
    answers = {};
    calls = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
        calls.push(url);
        return { ok: url in answers, json: async () => answers[url] } as Response;
    }));
});

afterEach(() => {
    resetUpgradeStoreForTests();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('checkVersion when the backend could not check (200 with error)', () => {
    it('reports the failure and still offers an update that is already known', async () => {
        answers['/api/version?force=true'] = { ...KNOWN, error: 'Request timed out' };
        expect(await useUpgradeStore.getState().checkVersion(true)).toBeNull();
        expect(upgradeStage(useUpgradeStore.getState())).toBe('available');
    });

    it('checks again after 5 minutes, and stops once a check succeeds', async () => {
        answers['/api/version'] = { ...KNOWN, latest_version: null, update_available: false, error: 'Failed to check' };
        await useUpgradeStore.getState().checkVersion();
        answers['/api/version'] = KNOWN;
        await vi.advanceTimersByTimeAsync(5 * 60 * 1000 - 1);
        expect(calls).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(1);
        expect(calls).toHaveLength(2);
        expect(upgradeStage(useUpgradeStore.getState())).toBe('available');
        await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
        expect(calls).toHaveLength(2);
    });
});

describe('startDownload while a download is already running', () => {
    it('attaches to the running download and keeps following it', async () => {
        answers['/api/version/upgrade/start'] = { success: false, error: 'Upgrade already in progress', error_code: 'already_downloading' };
        answers['/api/version/upgrade/status'] = RUNNING;
        await useUpgradeStore.getState().startDownload();
        expect(useUpgradeStore.getState().status).toEqual(RUNNING);

        answers['/api/version/upgrade/status'] = { ...RUNNING, state: 'ready', progress: 100 };
        await vi.advanceTimersByTimeAsync(500);
        expect(useUpgradeStore.getState().status?.state).toBe('ready');
    });

    it('still shows any other refusal as a failure', async () => {
        answers['/api/version/upgrade/start'] = { success: false, error: 'No version available' };
        await useUpgradeStore.getState().startDownload();
        expect(useUpgradeStore.getState().status).toMatchObject({ state: 'error', error: 'No version available' });
    });
});
