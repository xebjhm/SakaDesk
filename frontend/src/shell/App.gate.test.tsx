import type { ReactNode } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../__tests__/mocks/server';
import App from './App';
import { AuthProvider, useAuth } from './context/AuthContext';
import type { FirstSyncStatus } from './firstSyncGate';
import { resetSyncProgressStore, setServiceProgress } from './syncProgressStore';
import { TOUR_PENDING_PREF } from './tour/tourMarks';
import { useAppStore } from '../store/appStore';
import { persisted } from '../core/persistence/persisted';
import { clientLog } from '../utils/clientLog';
import i18n from '../i18n';

vi.mock('../utils/clientLog', async (orig) => ({ ...(await orig<typeof import('../utils/clientLog')>()), clientLog: vi.fn() }));
// Every render of App renders the layout too. A render loop never gives the test its turn back, so
// the stub itself ends it: the error fails the test.
const MAX_RENDERS = 300;
/** `messages`: the stub shows the real Messages too. */
const { layout } = vi.hoisted(() => ({ layout: { renders: 0, messages: false } }));
vi.mock('../core/layout', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../core/layout')>()),
    Layout: ({ onOpenSettings, messagesContent }: { onOpenSettings: () => void; messagesContent: ReactNode }) => {
        layout.renders += 1;
        if (layout.renders > MAX_RENDERS) throw new Error('App renders in a loop');
        return <div data-testid="layout"><button onClick={onOpenSettings}>stub-settings</button>{layout.messages && messagesContent}</div>;
    },
}));

const SVC = 'hinatazaka46';
const ADDED = 'sakurazaka46';
const FOLDER = 'C:\\SakaDesk-データ';
const BUNDLE = 'sakadesk-app-state';
/** The dialog of a sync on its way, by any title it can have: starting, waiting in the queue, or a phase of the sync. */
const SYNC_DIALOG = {
    name: (name: string) => [
        ...['sync.starting', 'sync.phaseQueued'].map((key) => i18n.t('sync.phase', { number: 1, name: i18n.t(key) })),
        ...['sync.phaseScanning', 'sync.phaseDiscovering', 'sync.phaseResuming', 'sync.phaseSyncing', 'sync.phaseDownloading'].map((key) => i18n.t(key)),
    ].includes(name),
};

interface Sequence {
    id: string; services: string[]; current_index: number; blocking: boolean;
    state: 'running' | 'complete'; completed: string[]; failed: string[]; error_codes: Record<string, string>;
}

// The backend as the app sees it: who is signed in, the first-sync status and the sync queue.
let signedIn: Set<string>;
/** A status other than signed in or not, per group. */
let authAnswers: Record<string, Record<string, unknown>>;
let authFails: boolean;
let configured: boolean;
let folder: string;
/** What the native folder picker answers. */
let picked: string;
let status: Record<string, FirstSyncStatus>;
let statusFails: boolean;
let folderMissing: boolean;
/** Rooms the latest full sync of a complete group could not save. */
let leftOutRooms: number;
/** The folder goes away just before the next start. */
let folderVanishes: boolean;
/** While set, the status waits for it before it answers. */
let statusHeld: Promise<void> | null;
let statusCalls: number;
let queueReads: number;
let sequence: Sequence | null;
let progress: Record<string, Record<string, unknown>>;
// What the app asked for.
let startAll: unknown[];
let starts: string[];
let saves: Record<string, unknown>[];
let freshCalls: number;
let blogBackups: string[];
let prefs: Record<string, unknown>;
let logouts: string[];
let cancels: string[];
let quits: number;
/** What the sign-out and the quit answer. */
let logoutStatus: number;
let quitStatus: number;

const newSequence = (services: string[], blocking: boolean): Sequence => ({
    id: `seq${startAll.length}`, services, current_index: 0, blocking,
    state: 'running', completed: [], failed: [], error_codes: {},
});
const settings = () => ({
    output_dir: configured ? folder : '', auto_sync_enabled: false, sync_interval_minutes: 30,
    adaptive_sync_enabled: false, blogs_full_backup: false, is_configured: configured,
});

/** The running sync of the one group in the sequence ends. */
function endRun(service: string, outcome: 'complete' | 'network' | 'session_expired' | 'folder_missing', next: FirstSyncStatus) {
    status[service] = next;
    if (!sequence) throw new Error('no sequence');
    sequence.state = 'complete';
    if (outcome === 'complete') {
        progress[service] = { state: 'complete', job_kind: 'sync', completed: 4, total: 4 };
        sequence.completed = [service];
    } else {
        progress[service] = { state: 'error', job_kind: 'sync', error_code: outcome };
        sequence.failed = [service];
        sequence.error_codes = { [service]: outcome };
    }
}

/** The running sync of the sequence ends, every group with an error of its own. */
function failRun(codes: Record<string, string>) {
    if (!sequence) throw new Error('no sequence');
    for (const [service, error_code] of Object.entries(codes)) progress[service] = { state: 'error', job_kind: 'sync', error_code };
    Object.assign(sequence, { state: 'complete', current_index: sequence.services.length - 1, failed: Object.keys(codes), error_codes: codes });
}

beforeEach(async () => {
    await i18n.changeLanguage('en');
    vi.mocked(clientLog).mockClear();
    // One store for the page: the last test's run would show here as an earlier run.
    resetSyncProgressStore();
    layout.renders = 0;
    layout.messages = false;
    signedIn = new Set([SVC]);
    authAnswers = {};
    authFails = false;
    configured = true;
    folder = picked = FOLDER;
    status = { [SVC]: 'pending', [ADDED]: 'pending' };
    statusFails = false;
    folderMissing = false;
    leftOutRooms = 0;
    folderVanishes = false;
    statusHeld = null;
    statusCalls = 0;
    queueReads = 0;
    sequence = null;
    progress = {};
    startAll = [];
    starts = [];
    saves = [];
    freshCalls = 0;
    blogBackups = [];
    logouts = [];
    cancels = [];
    quits = 0;
    logoutStatus = 200;
    quitStatus = 202;
    prefs = {
        tos_accepted_at: '2024-01-01T00:00:00Z',
        language: 'en',
        [BUNDLE]: JSON.stringify({
            state: { selectedServices: [SVC], activeService: SVC, activeFeatures: { [SVC]: 'blogs' } },
            version: 4,
        }),
    };
    vi.spyOn(persisted, 'getPref').mockImplementation(<T,>(key: string, fallback: T): T => (key in prefs ? prefs[key] as T : fallback));
    vi.spyOn(persisted, 'setPref').mockImplementation((key, value) => { prefs[key] = value; });
    vi.spyOn(persisted, 'hydratePrefs').mockResolvedValue(true);
    useAppStore.setState({
        selectedServices: [SVC], activeService: SVC, activeFeatures: { [SVC]: 'blogs' },
        freshlyAddedService: null, initialSyncServices: {},
    });
    server.use(
        http.get('*/api/auth/status', () => (authFails ? new HttpResponse(null, { status: 500 }) : HttpResponse.json({
            services: Object.fromEntries([SVC, ADDED].map((s) => [s, authAnswers[s] ?? (signedIn.has(s)
                ? { authenticated: true, expires_at: Math.floor(Date.now() / 1000) + 3600 }
                : { authenticated: false })])),
        }))),
        http.post('*/api/auth/login', ({ request }) => {
            const service = new URL(request.url).searchParams.get('service') ?? '';
            signedIn.add(service);
            delete authAnswers[service];
            return HttpResponse.json({ status: 'ok' });
        }),
        http.post('*/api/auth/logout', ({ request }) => {
            const service = new URL(request.url).searchParams.get('service') ?? '';
            logouts.push(service);
            if (logoutStatus !== 200) return new HttpResponse(null, { status: logoutStatus });
            signedIn.delete(service);
            delete authAnswers[service];
            return HttpResponse.json({ status: 'ok', service });
        }),
        http.post('*/api/app/quit', () => {
            quits += 1;
            return quitStatus === 202
                ? HttpResponse.json({ status: 'quitting' }, { status: 202 })
                : HttpResponse.json({ detail: 'Quit is not available.', code: 'quit_unavailable' }, { status: quitStatus });
        }),
        http.post('*/api/sync/cancel', ({ request }) => {
            cancels.push(new URL(request.url).search);
            return HttpResponse.json({ status: 'cancelled' });
        }),
        http.get('*/api/settings', () => HttpResponse.json(settings())),
        http.post('*/api/settings', async ({ request }) => {
            const body = await request.json() as Record<string, unknown>;
            saves.push(body);
            if (body.output_dir) {
                configured = true;
                folder = String(body.output_dir);
            }
            return HttpResponse.json({ ...settings(), ...body });
        }),
        http.post('*/api/settings/select-folder', () => HttpResponse.json({ path: picked })),
        http.get('*/api/settings/fresh', () => {
            freshCalls += 1;
            return new HttpResponse(null, { status: 404 });
        }),
        http.post('*/api/blogs/backup/:action', ({ params }) => {
            blogBackups.push(String(params.action));
            return HttpResponse.json({ ok: true });
        }),
        http.get('*/api/sync/first-status', async () => {
            statusCalls += 1;
            if (statusHeld) await statusHeld;
            if (statusFails) return new HttpResponse(null, { status: 503 });
            return HttpResponse.json({
                configured,
                folder_missing: folderMissing,
                services: Object.fromEntries(Object.entries(status).map(([id, value]) =>
                    [id, { status: folderMissing ? 'folder_missing' : value, left_out_rooms: leftOutRooms }])),
            });
        }),
        http.post('*/api/sync/start-all', async ({ request }) => {
            const body = await request.json() as { services: string[]; blocking: boolean };
            startAll.push(body);
            if (folderVanishes) {
                folderMissing = true;
                return HttpResponse.json({ detail: 'output folder missing', code: 'folder_missing' }, { status: 409 });
            }
            sequence = newSequence(body.services, body.blocking);
            for (const s of body.services) progress[s] = { state: 'running', phase: 'syncing', job_kind: 'sync', completed: 1, total: 4 };
            return HttpResponse.json({ sequence_id: sequence.id, results: {} });
        }),
        http.post('*/api/sync/start', ({ request }) => {
            const service = new URL(request.url).searchParams.get('service') ?? '';
            starts.push(service);
            progress[service] = { state: 'running', phase: 'syncing', job_kind: 'sync', completed: 1, total: 4 };
            return HttpResponse.json({ status: 'started' });
        }),
        http.get('*/api/sync/queue', () => {
            queueReads += 1;
            return HttpResponse.json({ running: null, queued: [], sequence });
        }),
        http.get('*/api/sync/progress', ({ request }) =>
            HttpResponse.json(progress[new URL(request.url).searchParams.get('service') ?? ''] ?? { state: 'idle' })),
    );
});
afterEach(() => { vi.restoreAllMocks(); });

/** Removes a group's sign-in, as the group rail does after the backend removed the group; reads the sign-in status; names the groups that need a login. */
function RemoveGroup() {
    const { forgetService, checkAuth, disconnectedServices } = useAuth();
    return (
        <>
            <button onClick={() => forgetService(SVC)}>stub-remove</button>
            <button onClick={() => void checkAuth()}>stub-status</button>
            <span data-testid="stub-lost">{disconnectedServices.join()}</span>
        </>
    );
}
const start = () => render(<AuthProvider><App /><RemoveGroup /></AuthProvider>);
/** The window becomes visible: a sign-in status that is not settled is read again. */
function showWindow() {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
}
const locks = () => waitFor(() => expect(clientLog).toHaveBeenCalledWith('first_sync_gate', { state: 'locked', services: 1 }), SLOW);
async function signIn() {
    const prompt = await screen.findByRole('dialog', { name: i18n.t('login.sessionExpired') }, SLOW);
    await userEvent.click(within(prompt).getByRole('button', { name: i18n.t('common.login') }));
}
const wait = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const SLOW = { timeout: 6000 };
const syncDialog = () => screen.findByRole('dialog', SYNC_DIALOG, SLOW);
/** The start-up sync had a group to start and was held back: the folder is missing. */
const startUpHeld = () => waitFor(() => expect(clientLog).toHaveBeenCalledWith('sync_start_skipped', { reason: 'folder_missing', count: 1 }));
/** The followed sequence is read twice more, a second apart: a start sent before that has arrived. */
async function sequenceReadOn() {
    const before = queueReads;
    await waitFor(() => expect(queueReads).toBeGreaterThanOrEqual(before + 2), SLOW);
}
/** After a sign-in both the start-up sync and the sign-in ask for a sync: one is sent, the other skipped. */
async function oneStartOneSkip() {
    const skips = () => vi.mocked(clientLog).mock.calls
        .filter(([event, fields]) => event === 'sync_start_skipped' && fields?.reason !== 'folder_missing');
    await waitFor(() => {
        expect(startAll.length + starts.length).toBe(1);
        expect(skips()).toHaveLength(1);
    }, SLOW);
}
/** The names of a dialog's buttons, in order. */
const buttons = (dialog: HTMLElement) => within(dialog).getAllByRole('button').map((b) => b.textContent);
const press = (dialog: HTMLElement, name: string) => userEvent.click(within(dialog).getByRole('button', { name }));
const [REPORT, SIGN_IN, SIGN_OUT, QUIT, RETRY] = ['Report a problem or idea', 'Sign in again', 'Sign out of this group', 'Quit SakaDesk', 'Retry'];
/** The sync screen with the progress of the running sync. */
async function running() {
    await waitFor(() => expect(startAll).toHaveLength(1), SLOW);
    await screen.findByText('1 / 4', undefined, SLOW);
    return screen.getByRole('dialog', SYNC_DIALOG);
}
const CHANGE = 'Choose another folder';
/** The saves of the output folder (the app also saves other settings by itself). */
const folderSaves = () => saves.filter((body) => 'output_dir' in body);
/** The screen for a save folder that cannot be found. */
const folderDialog = () => screen.findByRole('dialog', { name: i18n.t('folderMissing.title') }, SLOW);
const feature = (service: string) => useAppStore.getState().activeFeatures[service];

/** Messages with one room of the group on show. */
function showOneRoom() {
    layout.messages = true;
    useAppStore.setState({ selectedConversations: {} });
    server.use(
        http.get('*/api/content/groups', () => HttpResponse.json({
            groups: [{
                id: '1', name: '花子🌸', service: SVC, dir_name: '1 花子', group_path: 'g/1 花子',
                member_count: 1, is_group_chat: false, is_active: true,
                members: [{ id: '1', name: '花子🌸', path: 'g/1 花子/1 花子' }],
            }],
            last_sync: {},
        })),
        http.post('*/api/content/unread_counts', () => HttpResponse.json({})),
        http.post('*/api/ui-state', () => new HttpResponse(null, { status: 204 })),
    );
}
const searchDialog = () => screen.queryByRole('dialog', { name: i18n.t('search.title') });
const pressSearchKeys = () => fireEvent.keyDown(document, { key: 'k', code: 'KeyK', ctrlKey: true });

describe('the first-sync gate at start-up', () => {
    it('shows the sync screen and no layout when a connected group is pending at start-up', async () => {
        start();
        expect(await syncDialog()).toBeInTheDocument();
        await waitFor(() => expect(startAll).toEqual([{ services: [SVC], blocking: true }]));
        expect(screen.queryByTestId('layout')).not.toBeInTheDocument();
        expect(screen.getByTestId('entry-backdrop')).toBeInTheDocument();
    });

    it('asks /api/settings/fresh for nothing', async () => {
        status[SVC] = 'complete';
        start();
        await screen.findByTestId('layout');
        // Sent after every read of the start-up.
        await waitFor(() => expect(startAll).toHaveLength(1));
        expect(freshCalls).toBe(0);
    });

    it('a group that is complete syncs in the background and the layout shows', async () => {
        status[SVC] = 'complete';
        start();
        expect(await screen.findByTestId('layout')).toBeInTheDocument();
        await waitFor(() => expect(startAll).toEqual([{ services: [SVC], blocking: false }]));
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(feature(SVC)).toBe('blogs');
    });

    it('a complete group with rooms still owed says so above its rooms', async () => {
        status[SVC] = 'complete';
        leftOutRooms = 2;
        showOneRoom();
        start();
        expect(await screen.findByTestId('rooms-owed', undefined, SLOW)).toHaveTextContent(i18n.t('memberList.roomsOwed', { count: 2 }));
    });

    it('a background sync that fails reads the status again: rooms it still owes show without a completed run', async () => {
        status[SVC] = 'complete';
        showOneRoom();
        start();
        await screen.findByTestId('layout');
        await waitFor(() => expect(startAll).toEqual([{ services: [SVC], blocking: false }]));
        expect(screen.queryByTestId('rooms-owed')).toBeNull();
        leftOutRooms = 2;
        endRun(SVC, 'network', 'complete');
        expect(await screen.findByTestId('rooms-owed', undefined, SLOW)).toHaveTextContent(i18n.t('memberList.roomsOwed', { count: 2 }));
        expect(startAll).toHaveLength(1);
    });

    it('shows the boot screen, and starts nothing, until the status has answered', async () => {
        let answer = () => {};
        statusHeld = new Promise<void>((resolve) => { answer = resolve; });
        start();
        await waitFor(() => expect(statusCalls).toBe(1));
        // The last thing but the status that an automatic start waits for.
        await waitFor(() => expect(queueReads).toBe(1));
        expect(screen.getByTestId('boot-screen')).toBeInTheDocument();
        expect(screen.queryByTestId('layout')).toBeNull();
        expect(startAll).toEqual([]);
        answer();
        expect(await syncDialog()).toBeInTheDocument();
        // The only start: one sent while the status was out would be first in this list.
        await waitFor(() => expect(startAll).toEqual([{ services: [SVC], blocking: true }]));
    });

    it('a failed status request shows the layout and logs it', async () => {
        statusFails = true;
        start();
        expect(await screen.findByTestId('layout')).toBeInTheDocument();
        // Logged in an effect, which may run just after the layout is on the page.
        await waitFor(() => expect(clientLog).toHaveBeenCalledWith('first_sync_gate', { state: 'unknown', services: 0, reason: 'status_failed' }));
        // The group syncs in the background. Waited for: sent after the end of this test, it would count in the next one.
        await waitFor(() => expect(startAll).toEqual([{ services: [SVC], blocking: false }]));
    });

    it('a missing folder shows its own screen over the entry backdrop and starts nothing', async () => {
        folderMissing = true;
        start();
        expect(buttons(await folderDialog())).toEqual([REPORT, CHANGE, RETRY, QUIT]);
        expect(screen.getByTestId('entry-backdrop')).toBeInTheDocument();
        await waitFor(() => expect(clientLog).toHaveBeenCalledWith('first_sync_gate', { state: 'folder_missing', services: 0 }));
        await startUpHeld();
        expect(screen.queryByTestId('layout')).toBeNull();
        expect(screen.getAllByRole('dialog')).toHaveLength(1);
        expect(startAll).toEqual([]);
        expect(starts).toEqual([]);
    });

    it.each([
        ['pending', true],
        ['complete', false],
    ] as const)('once the missing folder is back, a group that is %s starts (blocking: %s)', async (value, blocking) => {
        folderMissing = true;
        status[SVC] = value;
        start();
        await waitFor(() => expect(clientLog).toHaveBeenCalledWith('first_sync_gate', { state: 'folder_missing', services: 0 }));
        await startUpHeld();
        expect(startAll).toEqual([]);

        folderMissing = false;
        // A sign-in reads the status again.
        act(() => { window.__sakadeskOpenLogin!(SVC); });
        const prompt = await screen.findByRole('dialog', { name: i18n.t('login.sessionExpired') });
        await userEvent.click(within(prompt).getByRole('button', { name: i18n.t('common.login') }));

        if (blocking) {
            await waitFor(() => expect(startAll).toEqual([{ services: [SVC], blocking: true }]), SLOW);
            expect(await syncDialog()).toBeInTheDocument();
            expect(screen.queryByTestId('layout')).toBeNull();
        } else {
            expect(await screen.findByTestId('layout', undefined, SLOW)).toBeInTheDocument();
            await oneStartOneSkip();
            expect(startAll).not.toContainEqual(expect.objectContaining({ blocking: true }));
        }
    }, 15_000);

    it('a reload in the middle of the first sync shows it again and starts nothing', async () => {
        sequence = { ...newSequence([SVC], true), id: 'before-reload' };
        progress[SVC] = { state: 'running', phase: 'syncing', job_kind: 'sync', completed: 1, total: 4 };
        start();
        expect(await syncDialog()).toBeInTheDocument();
        await waitFor(() => expect(clientLog).toHaveBeenCalledWith('sync_sequence_resumed', { count: 1 }));
        await waitFor(() => expect(clientLog).toHaveBeenCalledWith('first_sync_gate', { state: 'locked', services: 1 }));
        await sequenceReadOn();
        expect(startAll).toEqual([]);
        expect(starts).toEqual([]);
        expect(screen.queryByTestId('layout')).toBeNull();
    });
});

describe('a first sync that ends with the group still pending', () => {
    it('keeps the sync screen and starts no second run', async () => {
        start();
        await waitFor(() => expect(startAll).toHaveLength(1));
        const asked = statusCalls;
        endRun(SVC, 'complete', 'pending');
        // The end of the run asks for the status again.
        await waitFor(() => expect(statusCalls).toBeGreaterThan(asked), SLOW);
        // Longer than a finished dialog stays by itself.
        await wait(3500);
        expect(startAll).toHaveLength(1);
        expect(starts).toEqual([]);
        // No success: some is left, and it can be tried again.
        const ended = screen.getByRole('dialog', { name: i18n.t('sync.gate.endedTitle') });
        expect(buttons(ended)).toEqual([REPORT, RETRY, SIGN_OUT, QUIT]);
        expect(screen.queryByTestId('layout')).toBeNull();

        await press(ended, RETRY);
        await waitFor(() => expect(startAll).toHaveLength(2));
        expect(startAll[1]).toEqual({ services: [SVC], blocking: true });
    });

    it('"try again" starts the locked group again', async () => {
        start();
        await waitFor(() => expect(startAll).toHaveLength(1));
        const asked = statusCalls;
        endRun(SVC, 'network', 'pending');
        const failed = await screen.findByRole('dialog', { name: i18n.t('sync.failedTitle') }, SLOW);
        await waitFor(() => expect(clientLog).toHaveBeenCalledWith('sync_sequence', { outcome: 'none', count: 0 }));
        // The end of the run asks for the status again.
        await waitFor(() => expect(statusCalls).toBeGreaterThan(asked), SLOW);
        expect(startAll).toHaveLength(1);
        await userEvent.click(within(failed).getByRole('button', { name: i18n.t('common.retry') }));
        await waitFor(() => expect(startAll).toHaveLength(2));
        expect(startAll[1]).toEqual({ services: [SVC], blocking: true });
        await sequenceReadOn();
        expect(startAll).toHaveLength(2);
    });
});

describe('two groups, and the locked one is not the one on show', () => {
    it('a locked group that already syncs in the background is taken into the blocking sync, and a failure offers "try again"', async () => {
        signedIn = new Set([SVC, ADDED]);
        status = { [SVC]: 'complete', [ADDED]: 'pending' };
        statusFails = true;
        start();
        expect(await screen.findByTestId('layout')).toBeInTheDocument();
        await waitFor(() => expect(startAll).toEqual([{ services: [SVC, ADDED], blocking: false }]));

        // The group on show ends; the status answers now and locks the other one.
        statusFails = false;
        progress[SVC] = { state: 'complete', job_kind: 'sync', completed: 4, total: 4 };
        await waitFor(() => expect(startAll).toHaveLength(2), SLOW);
        expect(startAll[1]).toEqual({ services: [ADDED], blocking: true });
        expect(screen.queryByTestId('layout')).toBeNull();

        endRun(ADDED, 'network', 'pending');
        const failed = await screen.findByRole('dialog', { name: i18n.t('sync.failedTitle') }, SLOW);
        await userEvent.click(within(failed).getByRole('button', { name: i18n.t('common.retry') }));
        await waitFor(() => expect(startAll).toHaveLength(3), SLOW);
        expect(startAll[2]).toEqual({ services: [ADDED], blocking: true });
    }, 20_000);
});

describe('a locked group whose sign-in does not work just now', () => {
    it('opened again while the token is being renewed: no layout, and the sync starts once it connects', async () => {
        authAnswers[SVC] = { authenticated: false, token_expired: true };
        // An earlier run of the group in this session: the sync screen must not show its end.
        setServiceProgress({ [SVC]: { state: 'complete', phase: 'complete' } });
        start();
        await locks();
        const waiting = await screen.findByRole('dialog', { name: i18n.t('sync.preparing') });
        // It starts by itself: no Retry.
        expect(buttons(waiting)).toEqual([REPORT, SIGN_OUT, QUIT]);
        expect(screen.queryByTestId('layout')).toBeNull();
        expect(startAll).toEqual([]);

        delete authAnswers[SVC];
        showWindow();
        // The first start of all: one sent while the group could not sync would be first in this list.
        await waitFor(() => expect(startAll).toEqual([{ services: [SVC], blocking: true }]), SLOW);
        await waitFor(() => expect(screen.queryByRole('dialog', { name: i18n.t('sync.preparing') })).toBeNull());
        expect(screen.getByRole('dialog', SYNC_DIALOG)).toBeInTheDocument();
        expect(screen.queryByTestId('layout')).toBeNull();
    });

    it('a renewal that takes more than a moment says what it waits for, with the ways out', async () => {
        authAnswers[SVC] = { authenticated: false, token_expired: true };
        start();
        const waiting = await screen.findByRole('dialog', { name: i18n.t('sync.preparing') }, SLOW);
        expect(await within(waiting).findByText(i18n.t('sync.gate.signInPending'), undefined, SLOW)).toBeInTheDocument();
        expect(buttons(waiting)).toEqual([REPORT, SIGN_OUT, QUIT]);
        expect(startAll).toEqual([]);
    });

    it('opened again after the session expired: says that a new login is needed, and Sign in again leads to the first sync', async () => {
        authAnswers[SVC] = { authenticated: false, token_expired: true, session_expired: true };
        setServiceProgress({ [SVC]: { state: 'complete', phase: 'complete' } });
        start();
        await locks();
        const ended = await screen.findByRole('dialog', { name: i18n.t('sync.failedTitle') });
        expect(within(ended).getByText(i18n.t('sync.sessionExpired'))).toBeInTheDocument();
        expect(buttons(ended)).toEqual([REPORT, SIGN_IN, SIGN_OUT, QUIT]);
        expect(screen.queryByTestId('layout')).toBeNull();
        expect(startAll).toEqual([]);

        await press(ended, SIGN_IN);
        expect(clientLog).toHaveBeenCalledWith('gate_action', { action: 'sign_in' });
        await signIn();
        await waitFor(() => expect(startAll).toEqual([{ services: [SVC], blocking: true }]), SLOW);
        expect(screen.queryByTestId('layout')).toBeNull();
    }, 15_000);

    it('closing the login dialog of an expired first sync returns to the sync screen, which offers it again', async () => {
        start();
        await running();
        authAnswers[SVC] = { authenticated: false, token_expired: true, session_expired: true };
        endRun(SVC, 'session_expired', 'pending');
        const prompt = await screen.findByRole('dialog', { name: i18n.t('login.sessionExpired') }, SLOW);
        expect(screen.queryByTestId('layout')).toBeNull();
        await press(prompt, i18n.t('common.cancel'));

        const ended = await screen.findByRole('dialog', { name: i18n.t('sync.failedTitle') }, SLOW);
        expect(buttons(ended)).toEqual([REPORT, SIGN_IN, SIGN_OUT, QUIT]);
        expect(screen.queryByTestId('layout')).toBeNull();
        await press(ended, SIGN_IN);
        expect(await screen.findByRole('dialog', { name: i18n.t('login.sessionExpired') })).toBeInTheDocument();
        expect(startAll).toHaveLength(1);
    }, 15_000);

    it('one group completes while another waits for a login: the screen is that of the other, never the end of the first', async () => {
        authAnswers[ADDED] = { authenticated: false, token_expired: true, session_expired: true };
        start();
        await running();
        expect(startAll).toEqual([{ services: [SVC], blocking: true }]);
        endRun(SVC, 'complete', 'complete');

        const ended = await screen.findByRole('dialog', { name: i18n.t('sync.failedTitle') }, SLOW);
        expect(within(ended).getByText(i18n.t('sync.sessionExpired'))).toBeInTheDocument();
        expect(buttons(ended)).toEqual([REPORT, SIGN_IN, SIGN_OUT, QUIT]);
        expect(screen.queryByTestId('layout')).toBeNull();

        await press(ended, SIGN_IN);
        await signIn();
        await waitFor(() => expect(startAll).toHaveLength(2), SLOW);
        expect(startAll[1]).toEqual({ services: [ADDED], blocking: true });
    }, 20_000);

    it('a failure stays on screen only while it can be tried again: once the token is being renewed it waits, and starts by itself', async () => {
        start();
        await running();
        endRun(SVC, 'network', 'pending');
        const failed = await screen.findByRole('dialog', { name: i18n.t('sync.failedTitle') }, SLOW);
        expect(buttons(failed)).toEqual([REPORT, RETRY, SIGN_OUT, QUIT]);

        authAnswers[SVC] = { authenticated: false, token_expired: true };
        fireEvent.click(screen.getByText('stub-status'));
        const waiting = await screen.findByRole('dialog', { name: i18n.t('sync.preparing') }, SLOW);
        expect(buttons(waiting)).toEqual([REPORT, SIGN_OUT, QUIT]);
        expect(startAll).toHaveLength(1);

        delete authAnswers[SVC];
        fireEvent.click(screen.getByText('stub-status'));
        await waitFor(() => expect(startAll).toHaveLength(2), SLOW);
        expect(startAll[1]).toEqual({ services: [SVC], blocking: true });
    }, 15_000);

    it('two groups fail differently: Retry and Sign out mean the one on show, and once it completes the other asks for its login', async () => {
        signedIn = new Set([SVC, ADDED]);
        start();
        await running();
        authAnswers[ADDED] = { authenticated: false, token_expired: true, session_expired: true };
        failRun({ [SVC]: 'network', [ADDED]: 'refresh_failed' });
        const failed = await screen.findByText(i18n.t('sync.failedNetwork'), undefined, SLOW);
        const dialog = failed.closest<HTMLElement>('[role="dialog"]')!;
        await waitFor(() => expect(buttons(dialog)).toEqual([REPORT, RETRY, SIGN_OUT, QUIT]));
        await press(dialog, SIGN_OUT);
        await press(await screen.findByRole('dialog', { name: 'Sign out of 日向坂46?' }), 'Cancel');

        // The other group is not on show, and a retry can not start it.
        await waitFor(() => expect(screen.getByTestId('stub-lost')).toHaveTextContent(ADDED), SLOW);
        await press(dialog, RETRY);
        await waitFor(() => expect(startAll).toHaveLength(2), SLOW);
        expect(startAll[1]).toEqual({ services: [SVC], blocking: true });
        endRun(SVC, 'complete', 'complete');

        expect(await screen.findByText(i18n.t('sync.refreshFailed'), undefined, SLOW)).toBeInTheDocument();
        expect(buttons(screen.getByRole('dialog', { name: i18n.t('sync.failedTitle') }))).toEqual([REPORT, SIGN_IN, SIGN_OUT, QUIT]);
        expect(screen.queryByText(i18n.t('sync.gate.endedTitle'))).toBeNull();
        expect(logouts).toEqual([]);
    }, 20_000);

    it('after the group whose session expired is signed out, the other one shows its own failure with Retry', async () => {
        signedIn = new Set([SVC, ADDED]);
        start();
        await running();
        authAnswers[SVC] = { authenticated: false, token_expired: true, session_expired: true };
        failRun({ [SVC]: 'session_expired', [ADDED]: 'network' });
        await press(await screen.findByRole('dialog', { name: i18n.t('login.sessionExpired') }, SLOW), i18n.t('common.cancel'));
        const ended = await screen.findByRole('dialog', { name: i18n.t('sync.failedTitle') }, SLOW);
        expect(buttons(ended)).toEqual([REPORT, SIGN_IN, SIGN_OUT, QUIT]);

        await press(ended, SIGN_OUT);
        await press(await screen.findByRole('dialog', { name: 'Sign out of 日向坂46?' }), SIGN_OUT);
        expect(await screen.findByText(i18n.t('sync.failedNetwork'), undefined, SLOW)).toBeInTheDocument();
        const other = await screen.findByRole('dialog', { name: i18n.t('sync.failedTitle') });
        expect(buttons(other)).toEqual([REPORT, RETRY, SIGN_OUT, QUIT]);
        expect(logouts).toEqual([SVC]);

        await press(other, RETRY);
        await waitFor(() => expect(startAll).toHaveLength(2), SLOW);
        expect(startAll[1]).toEqual({ services: [ADDED], blocking: true });
    }, 20_000);

    it('a session that expires during the first sync keeps the sync screen, and a new login starts it again', async () => {
        start();
        await waitFor(() => expect(startAll).toHaveLength(1));
        authAnswers[SVC] = { authenticated: false, token_expired: true, session_expired: true };
        endRun(SVC, 'session_expired', 'pending');

        await screen.findByRole('dialog', { name: i18n.t('login.sessionExpired') }, SLOW);
        await waitFor(() => expect(clientLog).toHaveBeenCalledWith('sync_sequence', { outcome: 'none', count: 0 }), SLOW);
        expect(screen.queryByTestId('layout')).toBeNull();
        // Behind the sign-in dialog the sync screen says why it ended.
        expect(await screen.findByRole('dialog', { name: i18n.t('sync.failedTitle'), hidden: true })).toBeInTheDocument();
        expect(startAll).toHaveLength(1);

        await signIn();
        await waitFor(() => expect(startAll).toHaveLength(2), SLOW);
        expect(startAll[1]).toEqual({ services: [SVC], blocking: true });
        await sequenceReadOn();
        expect(startAll).toHaveLength(2);
        expect(starts).toEqual([]);
        expect(screen.queryByTestId('layout')).toBeNull();
    }, 20_000);

    it('a group that is removed opens the gate', async () => {
        start();
        await waitFor(() => expect(startAll).toHaveLength(1));
        signedIn.clear();
        fireEvent.click(screen.getByText('stub-remove'));
        await waitFor(() => expect(clientLog).toHaveBeenCalledWith('first_sync_gate', { state: 'opened', services: 0 }));
        // It completed nothing: no switch to Messages.
        expect(feature(SVC)).toBe('blogs');
    });
});

describe('the ways forward on the first-sync screen', () => {
    it('offers neither Cancel nor Done while running', async () => {
        start();
        expect(buttons(await running())).toEqual([REPORT, SIGN_OUT, QUIT]);
    });

    it('Report opens the report dialog over the sync screen, and closing it returns there', async () => {
        start();
        const sync = await running();
        await press(sync, REPORT);
        const report = await screen.findByRole('dialog', { name: i18n.t('reportFlow.title') });
        expect(clientLog).toHaveBeenCalledWith('gate_action', { action: 'report' });
        const text = within(report).getAllByRole('textbox')[0];
        await userEvent.type(text, '同期が進みません');
        expect(text).toHaveValue('同期が進みません');
        await press(report, i18n.t('common.close'));
        await waitFor(() => expect(screen.queryByRole('dialog', { name: i18n.t('reportFlow.title') })).toBeNull());
        await waitFor(() => expect(sync).toContainElement(document.activeElement as HTMLElement));
        expect(screen.queryByTestId('layout')).toBeNull();
    });

    it('Sign out asks first, then stops the sync, logs out and the gate opens', async () => {
        start();
        const sync = await running();
        await press(sync, SIGN_OUT);
        const question = { name: 'Sign out of 日向坂46?' };
        const first = await screen.findByRole('dialog', question);
        expect(within(first).getByText(i18n.t('sync.gate.signOutConfirm'))).toBeInTheDocument();
        await press(first, 'Cancel');
        expect(logouts).toEqual([]);
        expect(cancels).toEqual([]);

        await press(sync, SIGN_OUT);
        await press(await screen.findByRole('dialog', question), SIGN_OUT);
        expect(await screen.findByTestId('layout', undefined, SLOW)).toBeInTheDocument();
        expect(cancels).toEqual(['?sequence=seq1']);
        expect(logouts).toEqual([SVC]);
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(clientLog).toHaveBeenCalledWith('gate_action', { action: 'sign_out' });
        // It completed nothing.
        expect(feature(SVC)).toBe('blogs');
        expect(startAll).toHaveLength(1);
    }, 15_000);

    it('a sign-out that did not work says so and can be tried again', async () => {
        logoutStatus = 500;
        start();
        await press(await running(), SIGN_OUT);
        const question = await screen.findByRole('dialog', { name: 'Sign out of 日向坂46?' });
        await press(question, SIGN_OUT);
        expect(await within(question).findByRole('alert', undefined, SLOW)).toHaveTextContent(i18n.t('sync.gate.signOutFailed'));
        expect(screen.queryByTestId('layout')).toBeNull();
        logoutStatus = 200;
        await press(question, RETRY);
        expect(await screen.findByTestId('layout', undefined, SLOW)).toBeInTheDocument();
        expect(logouts).toEqual([SVC, SVC]);
    }, 15_000);

    it('with two locked groups, Sign out takes the one being synced, and the other starts again', async () => {
        signedIn = new Set([SVC, ADDED]);
        start();
        const sync = await running();
        expect(startAll).toEqual([{ services: [SVC, ADDED], blocking: true }]);
        await press(sync, SIGN_OUT);
        await press(await screen.findByRole('dialog', { name: 'Sign out of 日向坂46?' }), SIGN_OUT);
        await waitFor(() => expect(startAll).toHaveLength(2), SLOW);
        expect(startAll[1]).toEqual({ services: [ADDED], blocking: true });
        await waitFor(() => expect(logouts).toEqual([SVC]));
        expect(screen.queryByTestId('layout')).toBeNull();
    }, 15_000);

    it('Quit posts /api/app/quit and is busy until the app closes', async () => {
        start();
        const sync = await running();
        const requests = vi.spyOn(globalThis, 'fetch');
        await press(sync, QUIT);
        await waitFor(() => expect(quits).toBe(1));
        // The app waits for this same answer, and asked first: it has handled it after this.
        const asked = requests.mock.calls.findIndex(([url]) => String(url).includes('/api/app/quit'));
        await act(async () => { await requests.mock.results[asked].value; });
        expect(clientLog).toHaveBeenCalledWith('gate_action', { action: 'quit' });
        expect(within(sync).getByRole('button', { name: QUIT })).toHaveAttribute('aria-busy', 'true');
        expect(within(sync).queryByText(i18n.t('sync.gate.quitUnavailable'))).toBeNull();
    });

    it('a Quit that is not possible says how to close the app', async () => {
        quitStatus = 503;
        start();
        const sync = await running();
        await press(sync, QUIT);
        expect(await within(sync).findByText(i18n.t('sync.gate.quitUnavailable'))).toBeInTheDocument();
        expect(within(sync).getByRole('button', { name: QUIT })).not.toHaveAttribute('aria-busy');
        expect(clientLog).toHaveBeenCalledWith('gate_action', { action: 'quit', outcome: 'unavailable', reason: 'http_503' });
    });
});

describe('the output folder', () => {
    it('a first sync that ends because the folder is gone shows the missing-folder screen in place of the sync dialog', async () => {
        start();
        await running();
        folderMissing = true;
        endRun(SVC, 'folder_missing', 'pending');
        await waitFor(() => expect(clientLog).toHaveBeenCalledWith('first_sync_gate', { state: 'folder_missing', services: 1 }), SLOW);
        await folderDialog();
        await waitFor(() => expect(screen.getAllByRole('dialog')).toHaveLength(1));
        expect(screen.getByTestId('entry-backdrop')).toBeInTheDocument();
        expect(screen.queryByTestId('layout')).toBeNull();
    });

    it('Retry asks again: still missing says so, and a pending group starts its blocking sync once the folder is back', async () => {
        folderMissing = true;
        start();
        const dialog = await folderDialog();
        const asked = statusCalls;
        await press(dialog, RETRY);
        expect(await within(dialog).findByText(i18n.t('folderMissing.stillMissing'), undefined, SLOW)).toBeInTheDocument();
        expect(statusCalls).toBeGreaterThan(asked);
        expect(clientLog).toHaveBeenCalledWith('gate_action', { action: 'retry', outcome: 'still_missing' });
        expect(screen.queryByTestId('layout')).toBeNull();
        expect(startAll).toEqual([]);

        folderMissing = false;
        await press(dialog, RETRY);
        expect(await syncDialog()).toBeInTheDocument();
        await waitFor(() => expect(startAll).toEqual([{ services: [SVC], blocking: true }]), SLOW);
        expect(screen.queryByRole('dialog', { name: i18n.t('folderMissing.title') })).toBeNull();
        await sequenceReadOn();
        expect(startAll).toHaveLength(1);
        expect(starts).toEqual([]);
    }, 15_000);

    it('a complete group refused for the missing folder gets one background sync once the folder is back', async () => {
        status[SVC] = 'complete';
        folderVanishes = true;
        start();
        const dialog = await folderDialog();
        expect(startAll).toHaveLength(1);

        folderVanishes = folderMissing = false;
        await press(dialog, RETRY);
        expect(await screen.findByTestId('layout', undefined, SLOW)).toBeInTheDocument();
        await waitFor(() => expect(startAll).toHaveLength(2), SLOW);
        expect(startAll[1]).toEqual({ services: [SVC], blocking: false });
        // Its end reads the status again, which decides the gate anew: still no further start.
        const asked = statusCalls;
        endRun(SVC, 'complete', 'complete');
        await waitFor(() => expect(statusCalls).toBeGreaterThan(asked), SLOW);
        expect(startAll).toHaveLength(2);
        expect(starts).toEqual([]);
    }, 15_000);

    it('choosing another folder saves it, and the empty one is a first sync', async () => {
        folderMissing = true;
        status[SVC] = 'complete';
        start();
        const dialog = await folderDialog();
        picked = 'D:\\空のフォルダ🌸';
        folderMissing = false;
        status[SVC] = 'pending';
        await press(dialog, CHANGE);
        expect(await syncDialog()).toBeInTheDocument();
        expect(folderSaves()).toEqual([{ output_dir: picked }]);
        await waitFor(() => expect(startAll).toEqual([{ services: [SVC], blocking: true }]), SLOW);
        expect(clientLog).toHaveBeenCalledWith('gate_action', { action: 'change_folder', outcome: 'saved' });
    }, 15_000);

    it('a folder just chosen is being checked until the status answers, and then named if it is missing too', async () => {
        folderMissing = true;
        start();
        const dialog = await folderDialog();
        picked = 'D:\\別のフォルダ🌸';
        let answer = () => {};
        statusHeld = new Promise<void>((resolve) => { answer = resolve; });
        await press(dialog, CHANGE);
        expect(await screen.findByText(i18n.t('folderMissing.checking'), undefined, SLOW)).toBeInTheDocument();
        const named = i18n.t('folderMissing.body', { folder: picked });
        expect(screen.queryByText(named)).toBeNull();
        statusHeld = null;
        answer();
        expect(await screen.findByText(named, undefined, SLOW)).toBeInTheDocument();
        expect(clientLog).toHaveBeenCalledWith('gate_action', { action: 'change_folder', outcome: 'still_missing' });
    }, 15_000);

    it('Retry takes away the reason of the last choice', async () => {
        server.use(http.post('*/api/settings/select-folder', () => HttpResponse.json({ path: null, error: 'busy' })));
        folderMissing = true;
        start();
        const dialog = await folderDialog();
        await press(dialog, CHANGE);
        expect(await within(dialog).findByRole('alert')).toHaveTextContent(CHANGE);
        statusFails = true;
        await press(dialog, RETRY);
        expect(await within(dialog).findByText(i18n.t('folderMissing.checkFailed'), undefined, SLOW)).toBeInTheDocument();
        expect(within(dialog).queryByRole('alert')).toBeNull();
        expect(clientLog).toHaveBeenCalledWith('gate_action', { action: 'retry', outcome: 'status_failed' });
    }, 15_000);

    it('a folder that cannot be used says why, saves nothing and keeps the screen', async () => {
        server.use(http.post('*/api/settings/select-folder', () => HttpResponse.json({ path: null, error: 'network' })));
        folderMissing = true;
        start();
        const dialog = await folderDialog();
        await press(dialog, CHANGE);
        expect(await within(dialog).findByRole('alert')).toHaveTextContent(i18n.t('settings.outputDirError.network'));
        expect(folderSaves()).toEqual([]);
        expect(screen.queryByTestId('layout')).toBeNull();
    });

    it('the missing-folder screen can report a problem, and says how to close the app when Quit does not work', async () => {
        folderMissing = true;
        quitStatus = 503;
        start();
        const dialog = await folderDialog();
        await press(dialog, QUIT);
        expect(await within(dialog).findByText(i18n.t('sync.gate.quitUnavailable'))).toBeInTheDocument();
        await press(dialog, REPORT);
        expect(await screen.findByRole('dialog', { name: i18n.t('reportFlow.title') })).toBeInTheDocument();
        expect(clientLog).toHaveBeenCalledWith('gate_action', { action: 'report' });
    });

    it('a change to an empty folder in Settings is a first sync', async () => {
        status[SVC] = 'complete';
        start();
        await screen.findByTestId('layout');
        await waitFor(() => expect(startAll).toEqual([{ services: [SVC], blocking: false }]));

        picked = 'D:\\空のフォルダ🌸';
        await userEvent.click(screen.getByText('stub-settings'));
        const dialog = await screen.findByRole('dialog', { name: i18n.t('settings.title') });
        await userEvent.click(await within(dialog).findByRole('button', { name: 'Browse' }));
        await within(dialog).findByDisplayValue(picked);
        status[SVC] = 'pending';
        await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

        await waitFor(() => expect(startAll).toHaveLength(2), SLOW);
        expect(startAll[1]).toEqual({ services: [SVC], blocking: true });
        await waitFor(() => expect(screen.queryByTestId('layout')).toBeNull());
    });

    it('a background start that is refused for a missing folder shows that state', async () => {
        status[SVC] = 'complete';
        folderVanishes = true;
        start();
        await waitFor(() => expect(clientLog).toHaveBeenCalledWith('first_sync_gate', { state: 'folder_missing', services: 0 }), SLOW);
        expect(clientLog).toHaveBeenCalledWith('sync_start_all_failed', { reason: 'folder_missing' });
        await waitFor(() => expect(screen.queryByTestId('layout')).toBeNull());
        expect(startAll).toHaveLength(1);
    });
});

describe('what would open the main view while it is held', () => {
    const CHAT = { service: SVC, path: 'g/1 花子/1 花子', name: '花子🌸', is_group_chat: false };
    const RECAP = { service: SVC, route: { page: 'recap', year: 2026 } };
    /** Each screen that takes the place of the main view. */
    const SCREENS: [string, () => void, () => Promise<unknown>][] = [
        ['the first sync', () => {}, () => running()],
        ['the missing folder', () => { folderMissing = true; }, () => folderDialog()],
        ['the setup', () => { configured = false; }, () => screen.findByText(i18n.t('setup.welcome'), undefined, SLOW)],
    ];

    it.each(SCREENS)('%s: Ctrl+K opens no search', async (_name, given, shown) => {
        given();
        start();
        await shown();
        pressSearchKeys();
        await wait(50);
        expect(searchDialog()).toBeNull();
    });

    it('with the main view on show Ctrl+K opens the search', async () => {
        status[SVC] = 'complete';
        start();
        await screen.findByTestId('layout');
        pressSearchKeys();
        await waitFor(() => expect(searchDialog()).toBeInTheDocument());
    });

    it.each(SCREENS)('%s: a click on a chat or Memories notification is not reported as opened', async (_name, given, shown) => {
        useAppStore.setState({ selectedConversations: {}, memoriesDeepLink: null });
        given();
        start();
        await shown();
        let opened: unknown[] = [];
        act(() => { opened = [window.__sakadeskOpenChat!(CHAT), window.__sakadeskOpenMemories!(RECAP)]; });
        expect(opened).toEqual([false, false]);
        expect(useAppStore.getState().selectedConversations).toEqual({});
        expect(useAppStore.getState().memoriesDeepLink).toBeNull();
        expect(feature(SVC)).toBe('blogs');
        for (const event of ['notify_open_chat', 'notify_open_memories'] as const) {
            expect(clientLog).toHaveBeenCalledWith(event, { delivered: false, reason: 'onboarding', service: SVC });
        }
    });

    it('with the main view on show a chat notification opens its chat', async () => {
        status[SVC] = 'complete';
        useAppStore.setState({ selectedConversations: {} });
        start();
        await screen.findByTestId('layout');
        let opened: unknown;
        act(() => { opened = window.__sakadeskOpenChat!(CHAT); });
        expect(opened).toBe(true);
        expect(feature(SVC)).toBe('messages');
    });
});

describe('a later sign-in', () => {
    it('a sign-in whose status cannot be read starts nothing until it can', async () => {
        signedIn.clear();
        start();
        expect(await screen.findByTestId('layout')).toBeInTheDocument();
        act(() => { window.__sakadeskOpenLogin!(SVC); });
        authFails = true;
        await signIn();
        await waitFor(() => expect(clientLog).toHaveBeenCalledWith('sync_start_skipped', { reason: 'sign_in_unread' }), SLOW);

        authFails = false;
        showWindow();
        // The first start of all, and a blocking one.
        await waitFor(() => expect(startAll).toEqual([{ services: [SVC], blocking: true }]), SLOW);
        expect(starts).toEqual([]);
        expect(screen.queryByTestId('layout')).toBeNull();
    });

    it('a later sign-in from the login prompt leads to the blocking sync, not a background start', async () => {
        signedIn.clear();
        start();
        expect(await screen.findByTestId('layout')).toBeInTheDocument();
        act(() => { window.__sakadeskOpenLogin!(SVC); });
        const prompt = await screen.findByRole('dialog', { name: i18n.t('login.sessionExpired') });
        await userEvent.click(within(prompt).getByRole('button', { name: i18n.t('common.login') }));

        await waitFor(() => expect(startAll).toEqual([{ services: [SVC], blocking: true }]), SLOW);
        await sequenceReadOn();
        expect(starts).toEqual([]);
        expect(startAll).toHaveLength(1);
        expect(screen.queryByTestId('layout')).not.toBeInTheDocument();
        expect(await syncDialog()).toBeInTheDocument();
    });

    it('a sign-in to a group whose first sync is complete syncs it in the background', async () => {
        signedIn.clear();
        status[SVC] = 'complete';
        start();
        expect(await screen.findByTestId('layout')).toBeInTheDocument();
        act(() => { window.__sakadeskOpenLogin!(SVC); });
        const prompt = await screen.findByRole('dialog', { name: i18n.t('login.sessionExpired') });
        await userEvent.click(within(prompt).getByRole('button', { name: i18n.t('common.login') }));

        await oneStartOneSkip();
        expect(startAll).not.toContainEqual(expect.objectContaining({ blocking: true }));
        expect(screen.getByTestId('layout')).toBeInTheDocument();
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });

    it('a sign-in is acted on once and does not render App in a loop', async () => {
        signedIn.clear();
        status[SVC] = 'complete';
        start();
        expect(await screen.findByTestId('layout')).toBeInTheDocument();
        act(() => { window.__sakadeskOpenLogin!(SVC); });
        const prompt = await screen.findByRole('dialog', { name: i18n.t('login.sessionExpired') });
        await userEvent.click(within(prompt).getByRole('button', { name: i18n.t('common.login') }));
        await oneStartOneSkip();
        expect(layout.renders).toBeLessThan(MAX_RENDERS);
    });

    it('an added group locks for its first sync and starts no tour', async () => {
        status[SVC] = 'complete';
        start();
        await screen.findByTestId('layout');
        await waitFor(() => expect(startAll).toEqual([{ services: [SVC], blocking: false }]));
        await wait(100);
        // What the group picker does.
        act(() => {
            useAppStore.setState({ selectedServices: [SVC, ADDED], activeService: ADDED, freshlyAddedService: ADDED });
        });
        const prompt = await screen.findByRole('dialog', { name: i18n.t('login.connectPromptTitle') }, SLOW);
        await userEvent.click(within(prompt).getByRole('button', { name: i18n.t('login.connectAccount') }));

        await waitFor(() => expect(startAll).toHaveLength(2), SLOW);
        expect(startAll[1]).toEqual({ services: [ADDED], blocking: true });
        expect(screen.queryByTestId('layout')).toBeNull();
        expect(useAppStore.getState().initialSyncServices[ADDED]).toBeFalsy();

        endRun(ADDED, 'complete', 'complete');
        expect(await screen.findByTestId('layout', undefined, SLOW)).toBeInTheDocument();
        expect(feature(ADDED)).toBe('messages');
        expect(feature(SVC)).toBe('blogs');
        expect(starts).toEqual([]);
        expect(screen.queryByTestId('first-sync-toast')).toBeNull();
        expect(prefs[TOUR_PENDING_PREF]).toBeUndefined();
        expect(screen.queryByRole('dialog', { name: i18n.t('tour.welcome.title') })).toBeNull();
    }, 25_000);
});

describe('the first setup', () => {
    beforeEach(() => { configured = false; });

    async function completeSetup() {
        start();
        await userEvent.click(await screen.findByRole('button', { name: 'Browse' }));
        await waitFor(() => expect(screen.getByLabelText('Output Folder Path')).toHaveValue(FOLDER));
        await userEvent.click(screen.getByRole('checkbox'));
        await userEvent.click(screen.getByRole('button', { name: 'Start Using SakaDesk' }));
        await waitFor(() => expect(startAll).toEqual([{ services: [SVC], blocking: true }]));
    }

    it('setup stores the folder and the blog choice in one save before the sync ends', async () => {
        await completeSetup();
        expect(await syncDialog()).toBeInTheDocument();
        expect(sequence?.state).toBe('running');
        expect(saves.filter((body) => 'output_dir' in body || 'blogs_full_backup' in body))
            .toEqual([{ output_dir: FOLDER, blogs_full_backup: true }]);
    });

    it('opens on Messages and shows the toast after a first setup', async () => {
        await completeSetup();
        expect(feature(SVC)).toBe('blogs');
        expect(screen.queryByTestId('layout')).toBeNull();
        // The backend starts the chosen blog backup after the first sync.
        expect(blogBackups).toEqual([]);
        endRun(SVC, 'complete', 'complete');
        expect(await screen.findByTestId('first-sync-toast', undefined, SLOW)).toBeInTheDocument();
        expect(feature(SVC)).toBe('messages');
        expect(await screen.findByTestId('layout', undefined, SLOW)).toBeInTheDocument();
        expect(startAll).toHaveLength(1);
        expect(prefs[TOUR_PENDING_PREF]).toEqual(expect.any(String));
    });
});
