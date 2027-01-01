import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../__tests__/mocks/server';
import App from './App';
import { AuthProvider } from './context/AuthContext';
import { useAppStore } from '../store/appStore';
import { persisted } from '../core/persistence/persisted';
import { clientLog } from '../utils/clientLog';
import i18n from '../i18n';

vi.mock('../utils/clientLog', async (orig) => ({ ...(await orig<typeof import('../utils/clientLog')>()), clientLog: vi.fn() }));
vi.mock('../core/layout', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../core/layout')>()),
    Layout: () => <div data-testid="layout-stub" />,
}));

const FOLDER = 'C:\\SakaDesk-データ';
const SERVICE = 'hinatazaka46';

// First-launch setup saves the folder; the first-sync gate then locks the group and starts its one
// blocking sync. useSync's startup effect must leave that group alone, before and after that sync.
describe('App setup: the first sync', () => {
    /** The setup requests in the order the backend received them. */
    let requests: string[];
    let windowEvent: PropertyDescriptor | undefined;

    beforeEach(() => {
        // React asks `window.event` how urgent a state update is. In a browser it is undefined once
        // a handler has returned. Under vitest it stays the first clicked event: React's dev build
        // assigns `window.event`, and vitest's jsdom globals keep an assigned value for good. Every
        // later update would then render at once, before the awaiting code goes on, whatever
        // the app does. So pin the browser's value.
        windowEvent = Object.getOwnPropertyDescriptor(window, 'event');
        Object.defineProperty(window, 'event', { value: undefined, writable: true, configurable: true });

        requests = [];
        vi.mocked(clientLog).mockClear();
        vi.spyOn(persisted, 'getPref').mockImplementation(<T,>(key: string, fallback: T): T => {
            if (key === 'tos_accepted_at') return '2024-01-01T00:00:00Z' as unknown as T;
            if (key === 'language') return 'en' as unknown as T;
            return fallback;
        });
        useAppStore.setState({ selectedServices: [SERVICE], activeService: SERVICE });
    });
    afterEach(() => {
        if (windowEvent) Object.defineProperty(window, 'event', windowEvent);
        vi.restoreAllMocks();
    });

    /** Finish the wizard against a backend that answers `POST /api/sync/start-all` with `reply`. */
    async function completeSetup(reply: () => Response) {
        const settings = {
            output_dir: '', auto_sync_enabled: false, sync_interval_minutes: 30,
            adaptive_sync_enabled: false, blogs_full_backup: false, is_configured: false,
        };
        let synced = false;
        server.use(
            http.get('*/api/app-state/prefs', () => HttpResponse.json({})),
            http.patch('*/api/app-state/prefs', () => HttpResponse.json({ ok: true })),
            http.get('*/api/app-state/migrate', () => HttpResponse.json({ migrated: true })),
            http.get('*/api/app-state/conversation-all', () => HttpResponse.json({})),
            http.get('*/api/auth/status', () => HttpResponse.json({
                services: { [SERVICE]: { authenticated: true, app_id: 'a', storage_type: 'test' } },
            })),
            http.get('*/api/settings', () => HttpResponse.json(settings)),
            http.post('*/api/settings', () => {
                requests.push('save settings');
                return HttpResponse.json({ ...settings, output_dir: FOLDER, is_configured: true });
            }),
            http.post('*/api/settings/select-folder', () => HttpResponse.json({ path: FOLDER })),
            http.post('*/api/blogs/backup/stop', () => HttpResponse.json({ ok: true })),
            http.get('*/api/sync/first-status', () => HttpResponse.json({
                configured: true, folder_missing: false,
                services: { [SERVICE]: { status: synced ? 'complete' : 'pending', left_out_rooms: 0 } },
            })),
            http.post('*/api/sync/start-all', async ({ request }) => {
                const { services, blocking } = await request.json() as { services: string[]; blocking: boolean };
                requests.push(`start-all ${services.join()} ${blocking ? 'blocking' : 'background'}`);
                const response = reply();
                synced = response.ok;
                return response;
            }),
            // The sequence has already ended when the app first asks for it.
            http.get('*/api/sync/queue', () => HttpResponse.json({
                running: null, queued: [], sequence: {
                    id: 'seq1', services: [SERVICE], current_index: 0, blocking: true,
                    state: 'complete', completed: [SERVICE], failed: [],
                },
            })),
        );
        const user = userEvent.setup();
        render(<AuthProvider><App /></AuthProvider>);
        await user.click(await screen.findByRole('button', { name: 'Browse' }));
        await waitFor(() => expect(screen.getByLabelText('Output Folder Path')).toHaveValue(FOLDER));
        await user.click(screen.getByRole('button', { name: 'Start Using SakaDesk' }));
    }

    /** The one start and its outcome, and nothing after it. */
    async function expectOnlyTheSetupSync(outcome: Record<string, unknown>) {
        await waitFor(() => expect(clientLog).toHaveBeenCalledWith('sync_sequence', outcome));
        await act(async () => { await new Promise((r) => setTimeout(r, 200)); });
        expect(requests).toEqual(['save settings', `start-all ${SERVICE} blocking`]);
        expect(clientLog).not.toHaveBeenCalledWith('sync_start_skipped', expect.anything());
    }

    it('accepted: saves, starts one blocking sync, and the startup effect stays out', async () => {
        await completeSetup(() => HttpResponse.json({ sequence_id: 'seq1', results: {} }));
        await expectOnlyTheSetupSync({ outcome: 'all_complete', count: 1 });
    });

    it('refused: saves, tries one blocking sync, and nothing starts another', async () => {
        await completeSetup(() => new HttpResponse(null, { status: 503 }));
        await expectOnlyTheSetupSync({ outcome: 'none', count: 0 });
        expect(clientLog).toHaveBeenCalledWith('sync_start_all_failed', { reason: 'http_503' });
    });

    it('refused: the dialog stays with the reason, and "try again" starts the same groups', async () => {
        let refuse = true;
        await completeSetup(() => (refuse
            ? new HttpResponse(null, { status: 503 })
            : HttpResponse.json({ sequence_id: 'seq1', results: {} })));
        const dialog = await screen.findByRole('dialog', { name: i18n.t('sync.failedTitle') });
        expect(within(dialog).getByText(i18n.t('sync.failedToStart'))).toBeInTheDocument();
        // The start guard is released just after the failure shows.
        await waitFor(() => expect(clientLog).toHaveBeenCalledWith('sync_sequence', { outcome: 'none', count: 0 }));

        refuse = false;
        await userEvent.click(within(dialog).getByRole('button', { name: i18n.t('common.retry') }));
        await waitFor(() => expect(clientLog).toHaveBeenCalledWith('sync_sequence', { outcome: 'all_complete', count: 1 }));
        expect(requests).toEqual(['save settings', `start-all ${SERVICE} blocking`, `start-all ${SERVICE} blocking`]);
    });
});
