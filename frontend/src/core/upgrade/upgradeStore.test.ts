import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useUpgradeStore, upgradeStage, resetUpgradeStoreForTests, type VersionInfo } from './upgradeStore';
import { clientLog } from '../../utils/clientLog';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));

const KNOWN: VersionInfo = {
    current_version: '0.4.1', latest_version: '0.4.2', update_available: true,
    release_url: null, release_notes: null, error: null, upgrade_supported: true,
};
const RUNNING = { state: 'downloading', progress: 30, error: null, error_code: null, version: '0.4.2' };

let answers: Record<string, unknown>;
/** Bodies of refused (500) requests: any URL without an answer. */
let refusals: Record<string, unknown>;
let calls: string[];

beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(clientLog).mockClear();
    resetUpgradeStoreForTests();
    answers = {};
    refusals = {};
    calls = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
        calls.push(url);
        const ok = url in answers;
        return { ok, status: ok ? 200 : 500, json: async () => (ok ? answers[url] : refusals[url]) } as Response;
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

    it('two failed checks in a row leave one re-check, not two', async () => {
        answers['/api/version'] = { ...KNOWN, error: 'Failed to check' };
        await useUpgradeStore.getState().checkVersion();
        await useUpgradeStore.getState().checkVersion();
        expect(vi.getTimerCount()).toBe(1);
        answers['/api/version'] = KNOWN;
        await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
        expect(calls).toHaveLength(3);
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

describe('resumeStatus (page start)', () => {
    const STATUS = '/api/version/upgrade/status';

    it('follows a running download until it is ready', async () => {
        answers[STATUS] = RUNNING;
        await useUpgradeStore.getState().resumeStatus();
        expect(useUpgradeStore.getState().status).toEqual(RUNNING);
        answers[STATUS] = { ...RUNNING, state: 'ready', progress: 100 };
        await vi.advanceTimersByTimeAsync(500);
        expect(upgradeStage(useUpgradeStore.getState())).toBe('ready');
        expect(vi.getTimerCount()).toBe(0);
    });

    it('takes over an error and keeps auto-download from starting again when it is closed', async () => {
        answers[STATUS] = { ...RUNNING, state: 'error', error_code: 'not_verified' };
        await useUpgradeStore.getState().resumeStatus();
        expect(useUpgradeStore.getState()).toMatchObject({ status: { state: 'error' }, autoDownloadTriggered: true });
    });

    it('changes nothing when the backend is idle or cannot answer', async () => {
        answers[STATUS] = { ...RUNNING, state: 'idle' };
        await useUpgradeStore.getState().resumeStatus();
        delete answers[STATUS];
        await useUpgradeStore.getState().resumeStatus();
        expect(useUpgradeStore.getState()).toMatchObject({ status: null, autoDownloadTriggered: false });
    });
});

describe('failed requests leave a breadcrumb with codes only', () => {
    const logged = () => vi.mocked(clientLog).mock.calls;

    it.each([
        ['checkVersion', { key: 'version_check', error_code: 500 }],
        ['resumeStatus', { key: 'upgrade_status', error_code: 500 }],
        ['startDownload', { key: 'upgrade_start', error_code: 500, reason: 'refused' }],
        ['install', { key: 'upgrade_install', error_code: 500, reason: 'refused' }],
    ] as const)('%s refused by the backend', async (action, fields) => {
        for (const url of ['start', 'install']) refusals[`/api/version/upgrade/${url}`] = { detail: '内部エラー' };
        await useUpgradeStore.getState()[action]();
        expect(logged()).toEqual([['poll_failed', fields]]);
    });

    it('a cancel that cannot reach the backend', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('ネットワーク'); }));
        useUpgradeStore.getState().dismissError();
        await vi.advanceTimersByTimeAsync(0);
        expect(logged()).toEqual([['poll_failed', { key: 'upgrade_cancel', error_type: 'typeerror' }]]);
    });

    it('never logs the backend text', async () => {
        answers['/api/version'] = { ...KNOWN, error: '更新の確認に失敗 🌸' };
        await useUpgradeStore.getState().checkVersion();
        expect(logged()).toEqual([['poll_failed', { key: 'version_check', error_code: 200, reason: 'release_check_failed' }]]);
    });

    it('logs a run of failed status polls once', async () => {
        answers['/api/version/upgrade/status'] = RUNNING;
        await useUpgradeStore.getState().resumeStatus();
        delete answers['/api/version/upgrade/status'];
        await vi.advanceTimersByTimeAsync(5000);
        expect(logged()).toEqual([['poll_failed', { key: 'upgrade_status', error_code: 500 }]]);
    });
});
