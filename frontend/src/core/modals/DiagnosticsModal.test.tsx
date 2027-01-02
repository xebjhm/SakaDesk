import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, act, fireEvent } from '@testing-library/react';
import { DiagnosticsModal, DISK_USAGE_POLL_MS } from './DiagnosticsModal';
import i18n from '../../i18n';
import en from '../../i18n/locales/en.json';
import ja from '../../i18n/locales/ja.json';
import zhCN from '../../i18n/locales/zh-CN.json';
import zhTW from '../../i18n/locales/zh-TW.json';
import yue from '../../i18n/locales/yue.json';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));
import { clientLog } from '../../utils/clientLog';
import { useAppStore } from '../../store/appStore';
import { CLIPBOARD_TIMEOUT_MS } from '../../utils/clipboardText';

const auth = vi.hoisted(() => ({ renewing: [] as string[], connected: [] as string[] }));
vi.mock('../../shell/hooks/useAuth', () => ({
    useAuth: () => ({
        connectedServices: [], disconnectedServices: [],
        isServiceConnected: (id: string) => auth.connected.includes(id), isServiceDisconnected: () => false,
        isServiceRenewing: (id: string) => auth.renewing.includes(id),
        getServiceExpiresAt: () => null, getScheduledRefreshServices: () => [],
    }),
}));

const DATA = {
    system: { os: 'Windows', os_release: '11', python_version: '3.12', app_version: '0.3.4', pysaka_version: '0.4.6', app_data_dir: 'A', settings_path: 'S', logs_dir: 'L', is_windows: true },
    auth_status: { has_token: false, groups_configured: [] },
    config_state: { is_configured: true, output_dir_exists: true, auto_sync_enabled: false, adaptive_sync_enabled: false, sync_interval: 15 },
    sync_state: { disk_usage_mb: 0, file_count: 0, services: [] },
    disk_usage: { state: 'ready', size_mb: 0, file_count: 0, detailed: null },
    logs: { recent: ['2026 - INFO - ok'], errors: [], warnings: [] },
};

const READY_USAGE = {
    state: 'ready', size_mb: 2048, file_count: 12345, computed_at: '2026-11-09T00:00:00Z', duration_ms: 160000,
    detailed: { total_bytes: 2 * 1024 * 1024 * 1024, services: [{ name: 'hinatazaka46', total_bytes: 1.5 * 1024 * 1024 * 1024, categories: [] }, { name: 'sakurazaka46', total_bytes: 0.5 * 1024 * 1024 * 1024, categories: [] }] },
};
const PENDING_DATA = { ...DATA, disk_usage: { state: 'pending', size_mb: 0, file_count: 0, detailed: null } };

const ok = (body: unknown) => Promise.resolve({ ok: true, json: async () => body });

/** fetch mock: /api/diagnostics → `summary`; /api/diagnostics/disk-usage → successive `polls`. */
function routeFetch(summary: unknown, polls: Array<unknown | Error>) {
    const queue = [...polls];
    return vi.fn((url: string) => {
        if (url.startsWith('/api/diagnostics/disk-usage')) {
            const next = queue.length > 1 ? queue.shift() : queue[0];
            return next instanceof Error ? Promise.reject(next) : ok(next);
        }
        return ok(summary);
    });
}

beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => DATA }));
});
afterEach(() => vi.unstubAllGlobals());

describe('DiagnosticsModal', () => {
    it('keeps the last scrolled row clear of the footer (R-d)', async () => {
        render(<DiagnosticsModal isOpen onClose={vi.fn()} />);
        await screen.findByRole('dialog', { name: 'Developer Diagnostics' });
        expect(screen.getByTestId('modal-footer')).toHaveClass('border-t', 'pt-4');
    });

    it('is a brand-scoped dialog with a dark console header and no expressive bar', async () => {
        render(<DiagnosticsModal isOpen onClose={vi.fn()} />);
        const dialog = await screen.findByRole('dialog', { name: 'Developer Diagnostics' });
        expect(dialog).toHaveAttribute('data-scope', 'brand');
        expect(screen.getByTestId('modal-header')).toHaveClass('bg-console', 'text-console');
        expect(screen.queryByTestId('modal-header-bar')).toBeNull();
    });

    it('shows the hidden-panel badge as monospace uppercase amber on dark', async () => {
        render(<DiagnosticsModal isOpen onClose={vi.fn()} />);
        await screen.findByRole('dialog', { name: 'Developer Diagnostics' });
        expect(screen.getByText('Hidden Panel')).toHaveClass('font-mono', 'uppercase', 'tracking-wide', 'bg-console-badge', 'text-console-badge');
    });

    it('draws Copy JSON as a solid ink button, never the accent gradient', async () => {
        render(<DiagnosticsModal isOpen onClose={vi.fn()} />);
        await screen.findByText(/2026 - INFO - ok/);
        const copy = screen.getByRole('button', { name: /Copy JSON/ });
        expect(copy).toHaveClass('bg-console', 'text-console', 'hover:bg-console');
        expect(copy.className).not.toMatch(/bg-accent/);
        expect(copy.className).not.toContain('hover:bg-sunken');
    });

    it('uses no brand gradient or expressive surface anywhere in the panel', async () => {
        render(<DiagnosticsModal isOpen onClose={vi.fn()} />);
        const dialog = await screen.findByRole('dialog', { name: 'Developer Diagnostics' });
        await screen.findByText(/2026 - INFO - ok/);
        expect(dialog.innerHTML).not.toMatch(/accent-gradient|expressive|shadow-accent/);
    });

    it('draws the log block in the console look', async () => {
        render(<DiagnosticsModal isOpen onClose={vi.fn()} />);
        const line = await screen.findByText(/2026 - INFO - ok/);
        expect(line.parentElement).toHaveClass('bg-console', 'text-console-muted', 'font-mono');
    });

    it('draws the terminal icon in the header', async () => {
        render(<DiagnosticsModal isOpen onClose={vi.fn()} />);
        await screen.findByRole('dialog', { name: 'Developer Diagnostics' });
        expect(screen.getByTestId('modal-header-icon').querySelector('svg')).toHaveClass('text-console-prompt');
    });

    describe('sign-in state per service', () => {
        const withServices = (ids: string[]) => vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ ...DATA, auth_status: { has_token: true, groups_configured: ids } }),
        }));
        afterEach(() => { auth.renewing = []; auth.connected = []; });

        it('shows a sign-in that is still renewing as renewing, never as not logged in', async () => {
            auth.renewing = ['nogizaka46'];
            withServices(['nogizaka46']);
            render(<DiagnosticsModal isOpen onClose={vi.fn()} />);
            expect(await screen.findByText(en.diagnostics.sessionRenewing)).toBeInTheDocument();
            expect(screen.queryByText('Connected')).toBeNull();
            expect(screen.queryByText('Not logged in')).toBeNull();
            expect(screen.queryByText(/Expires:/)).toBeNull();
        });

        it('says that the sign-in of a group on the rail cannot be read, never that it is renewing or not logged in', async () => {
            auth.renewing = ['nogizaka46'];
            const { selectedServices } = useAppStore.getState();
            useAppStore.setState({ selectedServices: ['nogizaka46'] });
            vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
                ok: true,
                json: async () => ({ ...DATA, auth_status: { has_token: false, groups_configured: [], groups_unreadable: ['nogizaka46', 'yodel'] } }),
            }));
            render(<DiagnosticsModal isOpen onClose={vi.fn()} />);
            expect(await screen.findAllByText(i18n.t('diagnostics.sessionUnreadable'))).toHaveLength(1);
            expect(screen.queryByText(i18n.t('diagnostics.sessionRenewing'))).toBeNull();
            expect(screen.queryByText('Not logged in')).toBeNull();
            expect(screen.queryByText(en.diagnostics.noServices)).toBeNull();
            useAppStore.setState({ selectedServices });
        });

        it('shows a signed-in service as connected', async () => {
            auth.connected = ['nogizaka46'];
            withServices(['nogizaka46']);
            render(<DiagnosticsModal isOpen onClose={vi.fn()} />);
            expect(await screen.findByText('Connected')).toBeInTheDocument();
            expect(screen.queryByText(en.diagnostics.sessionRenewing)).toBeNull();
        });

        it('shows a signed-out service as not logged in', async () => {
            withServices(['nogizaka46']);
            render(<DiagnosticsModal isOpen onClose={vi.fn()} />);
            expect(await screen.findByText('Not logged in')).toBeInTheDocument();
            expect(screen.queryByText(en.diagnostics.sessionRenewing)).toBeNull();
        });
    });

    describe('sync status per service', () => {
        const LAST_SYNC = '2026-11-09 21:15:00';
        const withSync = async (service: { last_sync: string | null; last_error: string | null }) => {
            const row = { service_id: 'yodel', display_name: 'Yodel', message_count: 1234, member_count: 2, ...service };
            vi.stubGlobal('fetch', routeFetch({ ...DATA, sync_state: { ...DATA.sync_state, services: [row] } }, [READY_USAGE]));
            render(<DiagnosticsModal isOpen onClose={vi.fn()} />);
            await screen.findByText('Yodel');
        };

        it('shows only the time of the last sync when no failure is known, never "OK"', async () => {
            await withSync({ last_sync: LAST_SYNC, last_error: null });
            expect(screen.getByText(LAST_SYNC)).toBeInTheDocument();
            expect(screen.queryByText('OK')).toBeNull();
            expect(screen.queryByText('Error')).toBeNull();
        });

        it('shows a known failure with its code beside the time of the last sync', async () => {
            await withSync({ last_sync: LAST_SYNC, last_error: 'session_expired' });
            expect(screen.getByText('Error')).toBeInTheDocument();
            expect(screen.getByText('session_expired')).toBeInTheDocument();
            expect(screen.getByText(LAST_SYNC)).toBeInTheDocument();
        });

        it('shows a dash without a known sync time, never that the service did not sync', async () => {
            await withSync({ last_sync: null, last_error: null });
            expect(screen.getByText('Last sync:').parentElement).toHaveTextContent(/^Last sync:\s*—$/);
            expect(screen.queryByText(/never/i)).toBeNull();
        });
    });

    it('loads the diagnostics and shows the system block and logs', async () => {
        render(<DiagnosticsModal isOpen onClose={vi.fn()} />);
        expect(await screen.findByText('Developer Diagnostics')).toBeInTheDocument();
        expect(await screen.findByText(/2026 - INFO - ok/)).toBeInTheDocument();
        expect(vi.mocked(fetch)).toHaveBeenCalledWith('/api/diagnostics');
    });

    it('logs the load as ok', async () => {
        vi.mocked(clientLog).mockClear();
        render(<DiagnosticsModal isOpen onClose={vi.fn()} />);
        await screen.findByText(/2026 - INFO - ok/);
        expect(clientLog).toHaveBeenCalledWith('dialog_load', { surface: 'diagnostics', outcome: 'ok' });
    });

    it('logs a failed load as an error, without the error text', async () => {
        vi.mocked(clientLog).mockClear();
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('C:\\Users\\secret')));
        render(<DiagnosticsModal isOpen onClose={vi.fn()} />);
        await waitFor(() => expect(clientLog).toHaveBeenCalledWith('dialog_load', { surface: 'diagnostics', outcome: 'error' }));
        expect(JSON.stringify(vi.mocked(clientLog).mock.calls)).not.toContain('secret');
    });

    describe('machine, sync, crash and copy', () => {
        const FACTS = {
            machine: {
                app_version: '0.6.3', sdk_version: '0.5.3', os: 'Windows 11', os_build: '10.0.22631', locale: 'ja-JP',
                ram_gb: 32, cpu_count: 12, frozen: true, webview2_version: '131.0.2903.70', scale_percent: 150,
            },
            sync: {
                first_sync: { hinatazaka46: 'complete', nogizaka46: 'pending' },
                queue: { running: 'hinatazaka46', waiting: 2 },
                services: { hinatazaka46: { state: 'running', phase: 'downloading', completed: 3, total: 10, failed: 1, error_code: 'media_incomplete' } },
                free_gb: 123.4,
            },
            crash: '',
            withheld: null,
        };
        const serve = (part: object = {}) => vi.stubGlobal('fetch', routeFetch({ ...DATA, ...FACTS, ...part }, [READY_USAGE]));
        const open = async () => {
            render(<DiagnosticsModal isOpen onClose={vi.fn()} />);
            await screen.findByRole('heading', { name: i18n.t('diagnostics.thisPc') });
        };
        const row = (label: string) => screen.getByText(label).parentElement;
        const copyWith = (writeText: () => Promise<void>) => vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });

        afterEach(async () => {
            vi.useRealTimers();
            await act(async () => { await i18n.changeLanguage('en'); });
        });

        it('shows the machine and sync facts', async () => {
            serve();
            await open();
            expect(row('SakaDesk')).toHaveTextContent('v0.6.3');
            expect(row('pysaka')).toHaveTextContent('v0.5.3');
            expect(row('OS')).toHaveTextContent('Windows 11 (10.0.22631)');
            expect(row('Windows language')).toHaveTextContent('ja-JP');
            expect(screen.queryByText('Language')).toBeNull();
            expect(row('Memory')).toHaveTextContent('32.0 GB');
            expect(row('Processors')).toHaveTextContent('12');
            expect(row('WebView2')).toHaveTextContent('131.0.2903.70');
            expect(row('Display scaling')).toHaveTextContent('150%');
            expect(row('Free space')).toHaveTextContent('123.4 GB');
            expect(row('Syncing now')).toHaveTextContent('日向坂46');
            expect(row('Waiting in line')).toHaveTextContent('2');
            const live = screen.getByTestId('sync-facts-hinatazaka46');
            expect(live).toHaveTextContent('First sync:complete');
            expect(live).toHaveTextContent('Right now:running · downloading · 3/10');
            expect(live).toHaveTextContent('Failed:1');
            expect(live).toHaveTextContent('Error:media_incomplete');
            const quiet = screen.getByTestId('sync-facts-nogizaka46');
            expect(quiet).toHaveTextContent('First sync:pending');
            expect(quiet).toHaveTextContent(/Right now:—$/);
        });

        it('shows a dash for a value that is not known, and says when the sync could not be read', async () => {
            serve({ machine: { ...FACTS.machine, ram_gb: null, webview2_version: null, scale_percent: null }, sync: {} });
            await open();
            for (const label of ['Memory', 'WebView2', 'Display scaling', 'Free space']) expect(row(label)).toHaveTextContent(/—$/);
            expect(screen.getByText(en.loading.error)).toBeInTheDocument();
            expect(screen.queryByText('Syncing now')).toBeNull();
        });

        it('shows the crash tail, or says there is none', async () => {
            const crash = 'Traceback (most recent call last):\n  File "a.py", line 1\nValueError';
            serve({ crash });
            const { unmount } = render(<DiagnosticsModal isOpen onClose={vi.fn()} />);
            const block = await screen.findByRole('region', { name: 'Last crash' });
            expect(block.textContent).toBe(crash);
            expect(block).toHaveClass('overflow-y-auto', 'whitespace-pre-wrap', 'font-mono');
            expect(screen.queryByText(en.diagnostics.noCrash)).toBeNull();
            unmount();

            serve();
            await open();
            expect(screen.getByText(en.diagnostics.noCrash)).toBeInTheDocument();
            expect(screen.queryByRole('region', { name: 'Last crash' })).toBeNull();
        });

        it('keeps the line breaks of an entry of several lines', async () => {
            const entry = '2026 - ERROR - failed\nTraceback\n  File "a.py"';
            serve({ logs: { recent: [], errors: [entry], warnings: [] } });
            await open();
            fireEvent.click(screen.getByRole('button', { name: 'Errors (1)' }));
            const line = screen.getByText(/2026 - ERROR - failed/);
            expect(line.textContent).toBe(entry);
            expect(line).toHaveClass('text-console-error');
            expect(line.parentElement).toHaveClass('whitespace-pre-wrap');
        });

        it('the logs and the crash are Tab stops with a name and the same focus ring', async () => {
            serve({ crash: 'ValueError' });
            await open();
            for (const name of ['Logs', 'Last crash']) {
                const block = screen.getByRole('region', { name });
                expect(block).toHaveAttribute('tabindex', '0');
                expect(block).toHaveClass('overflow-y-auto', 'focus-visible:outline-none', 'focus-visible:ring-2', 'focus-visible:ring-accent');
            }
        });

        it('withheld logs are explained, not shown empty', async () => {
            serve({ withheld: 'scrub_failed', logs: { recent: [], errors: [], warnings: [] } });
            await open();
            // Once for the logs, once for the crash.
            expect(screen.getAllByText(en.diagnostics.logsWithheld)).toHaveLength(2);
            expect(screen.queryByText(en.diagnostics.noLogs)).toBeNull();
            expect(screen.queryByText(en.diagnostics.noCrash)).toBeNull();
            expect(screen.queryByRole('button', { name: /^Recent/ })).toBeNull();
        });

        it('logs that could not be read are said so in both sections, never "no crash"', async () => {
            serve({ logs: { recent: ['logs_unreadable'], errors: [], warnings: [] } });
            await open();
            expect(screen.getAllByText(en.loading.error)).toHaveLength(2);
            expect(screen.queryByText(en.diagnostics.noCrash)).toBeNull();
            expect(screen.queryByText('logs_unreadable')).toBeNull();
        });

        it('no English literal is left on the screen in ja', async () => {
            await act(async () => { await i18n.changeLanguage('ja'); });
            const service = { service_id: 'yodel', display_name: 'Yodel', message_count: 1, member_count: 1, last_sync: null, last_error: 'refresh_failed' };
            serve({
                auth_status: { has_token: false, groups_configured: ['nogizaka46'] },
                sync_state: { ...DATA.sync_state, services: [service] },
            });
            copyWith(() => Promise.resolve());
            await open();
            const dialog = screen.getByRole('dialog', { name: ja.diagnostics.title });
            const english = [
                'Developer Diagnostics', 'Hidden Panel', 'Copy JSON', 'Copied!', 'Refresh', 'SYSTEM', 'SERVICE AUTHENTICATION', 'CONFIGURATION',
                'Configured', 'Output Dir', 'Auto-Sync', 'DISK USAGE', 'SYNC STATUS BY SERVICE', 'Messages', 'PATHS', 'App Data', 'Settings', 'Error', 'Not logged in',
                ...Object.entries(en.diagnostics).filter(([key, text]) => text !== ja.diagnostics[key as keyof typeof ja.diagnostics] && !text.includes('{{')).map(([, text]) => text),
            ];
            const expectNoEnglish = () => { for (const text of english) expect(dialog.textContent, text).not.toContain(text); };
            expectNoEnglish();
            fireEvent.click(screen.getByRole('button', { name: ja.diagnostics.copyJson }));
            expect(await screen.findByRole('button', { name: ja.diagnostics.copied })).toBeInTheDocument();
            expectNoEnglish();
        });

        it('a failed copy says so', async () => {
            serve();
            copyWith(() => Promise.reject(new DOMException('no', 'NotAllowedError')));
            await open();
            const said = screen.getByTestId('diagnostics-copy-status');
            expect(said).toHaveAttribute('role', 'status');
            expect(said).toBeEmptyDOMElement();
            fireEvent.click(screen.getByRole('button', { name: 'Copy JSON' }));
            await waitFor(() => expect(said).toHaveTextContent(en.diagnostics.copyFailed));
            expect(screen.queryByText('Copied!')).toBeNull();
        });

        it('a clipboard that never answers ends as a failed copy', async () => {
            serve();
            copyWith(() => new Promise(() => {}));
            await open();
            vi.useFakeTimers();
            fireEvent.click(screen.getByRole('button', { name: 'Copy JSON' }));
            await act(async () => { await vi.advanceTimersByTimeAsync(CLIPBOARD_TIMEOUT_MS - 1); });
            expect(screen.getByTestId('diagnostics-copy-status')).toBeEmptyDOMElement();
            await act(async () => { await vi.advanceTimersByTimeAsync(1); });
            expect(screen.getByTestId('diagnostics-copy-status')).toHaveTextContent(en.diagnostics.copyFailed);
        });

        it('a second copy within 2 s keeps its own 2 s', async () => {
            serve();
            copyWith(() => Promise.resolve());
            await open();
            vi.useFakeTimers();
            const press = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: /Copy JSON|Copied!/ })); });
            const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
            await press();
            await pass(1500);
            await press();
            await pass(1900);
            expect(screen.getByRole('button', { name: 'Copied!' })).toBeInTheDocument();
            await pass(100);
            expect(screen.getByRole('button', { name: 'Copy JSON' })).toBeInTheDocument();
        });

        it('the result of a copy pressed before a refresh is not shown after it', async () => {
            let refuse!: (reason: unknown) => void;
            serve();
            copyWith(() => new Promise((_, reject) => { refuse = reject; }));
            await open();
            fireEvent.click(screen.getByRole('button', { name: 'Copy JSON' }));
            expect(screen.getByRole('button', { name: 'Copy JSON' })).toHaveAttribute('aria-busy', 'true');
            await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Refresh' })); });
            expect(screen.getByRole('button', { name: 'Copy JSON' })).not.toHaveAttribute('aria-busy');
            await act(async () => { refuse(new DOMException('no', 'NotAllowedError')); });
            expect(screen.getByTestId('diagnostics-copy-status')).toBeEmptyDOMElement();
        });

        it('a failed load says so without the text of the error', async () => {
            vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Failed to fetch')));
            render(<DiagnosticsModal isOpen onClose={vi.fn()} />);
            expect(await screen.findByRole('alert')).toHaveTextContent(en.loading.error);
            expect(screen.queryByText('Failed to fetch')).toBeNull();
        });
    });

    describe('disk usage computed in the background (L6)', () => {
        afterEach(() => vi.useRealTimers());

        it('shows everything else at once and a calculating state in the Disk usage card', async () => {
            vi.stubGlobal('fetch', routeFetch(PENDING_DATA, [{ state: 'pending' }]));
            render(<DiagnosticsModal isOpen onClose={vi.fn()} />);
            expect(await screen.findByText(/2026 - INFO - ok/)).toBeInTheDocument();
            const pending = screen.getByTestId('disk-usage-pending');
            expect(pending).toHaveTextContent('Calculating…');
            expect(pending).toHaveAttribute('role', 'status');
            expect(screen.queryByText('Files')).toBeNull();
            // Copy JSON is usable as soon as the summary arrives.
            expect(screen.getByRole('button', { name: /Copy JSON/ })).toBeEnabled();
            expect(clientLog).toHaveBeenCalledWith('diagnostics_disk_usage', { outcome: 'pending', phase: 'load' });
        });

        it('polls until ready, then fills the card and logs the transition', async () => {
            vi.useFakeTimers({ shouldAdvanceTime: true });
            vi.mocked(clientLog).mockClear();
            const fetchMock = routeFetch(PENDING_DATA, [{ state: 'pending' }, READY_USAGE]);
            vi.stubGlobal('fetch', fetchMock);
            render(<DiagnosticsModal isOpen onClose={vi.fn()} />);
            await screen.findByTestId('disk-usage-pending');

            await act(async () => { await vi.advanceTimersByTimeAsync(DISK_USAGE_POLL_MS); });
            expect(screen.getByTestId('disk-usage-pending')).toBeInTheDocument();
            await act(async () => { await vi.advanceTimersByTimeAsync(DISK_USAGE_POLL_MS); });

            expect(await screen.findByText('2.0 GB')).toBeInTheDocument();
            expect(screen.getByText('12,345')).toBeInTheDocument();
            expect(screen.getByText('1.5 GB')).toBeInTheDocument();
            expect(screen.queryByTestId('disk-usage-pending')).toBeNull();
            expect(fetchMock).toHaveBeenCalledWith('/api/diagnostics/disk-usage');
            expect(clientLog).toHaveBeenCalledWith('diagnostics_disk_usage', { outcome: 'ready', phase: 'poll', count: 2 });

            // No more polling once ready.
            const polls = fetchMock.mock.calls.filter(([u]) => u.startsWith('/api/diagnostics/disk-usage')).length;
            await act(async () => { await vi.advanceTimersByTimeAsync(DISK_USAGE_POLL_MS * 3); });
            expect(fetchMock.mock.calls.filter(([u]) => u.startsWith('/api/diagnostics/disk-usage')).length).toBe(polls);
        });

        it('copies the ready disk usage in the JSON, mirrored into sync_state', async () => {
            vi.useFakeTimers({ shouldAdvanceTime: true });
            const writeText = vi.fn().mockResolvedValue(undefined);
            vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
            vi.stubGlobal('fetch', routeFetch(PENDING_DATA, [READY_USAGE]));
            render(<DiagnosticsModal isOpen onClose={vi.fn()} />);
            await screen.findByTestId('disk-usage-pending');
            await act(async () => { await vi.advanceTimersByTimeAsync(DISK_USAGE_POLL_MS); });
            await screen.findByText('2.0 GB');
            await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Copy JSON/ })); });
            const copied = JSON.parse(writeText.mock.calls[0][0]);
            expect(copied.disk_usage.state).toBe('ready');
            expect(copied.sync_state.file_count).toBe(12345);
            expect(copied.sync_state.disk_usage_detailed.total_bytes).toBe(READY_USAGE.detailed.total_bytes);
        });

        it('shows a could-not-calculate state when the walk failed', async () => {
            vi.useFakeTimers({ shouldAdvanceTime: true });
            vi.mocked(clientLog).mockClear();
            vi.stubGlobal('fetch', routeFetch(PENDING_DATA, [{ state: 'failed', size_mb: 0, file_count: 0 }]));
            render(<DiagnosticsModal isOpen onClose={vi.fn()} />);
            await screen.findByTestId('disk-usage-pending');
            await act(async () => { await vi.advanceTimersByTimeAsync(DISK_USAGE_POLL_MS); });
            expect(await screen.findByTestId('disk-usage-failed')).toHaveTextContent("Couldn't calculate");
            expect(clientLog).toHaveBeenCalledWith('diagnostics_disk_usage', { outcome: 'failed', phase: 'poll', count: 1 });
        });

        it('stops polling and shows the failed state when a poll request errors, without the error text', async () => {
            vi.useFakeTimers({ shouldAdvanceTime: true });
            vi.mocked(clientLog).mockClear();
            vi.stubGlobal('fetch', routeFetch(PENDING_DATA, [new Error('C:\\Users\\secret')]));
            render(<DiagnosticsModal isOpen onClose={vi.fn()} />);
            await screen.findByTestId('disk-usage-pending');
            await act(async () => { await vi.advanceTimersByTimeAsync(DISK_USAGE_POLL_MS); });
            expect(await screen.findByTestId('disk-usage-failed')).toBeInTheDocument();
            expect(clientLog).toHaveBeenCalledWith('diagnostics_disk_usage', { outcome: 'error', phase: 'poll', count: 1 });
            expect(JSON.stringify(vi.mocked(clientLog).mock.calls)).not.toContain('secret');
        });

        it('logs an abandoned poll when the panel closes while still calculating', async () => {
            vi.mocked(clientLog).mockClear();
            vi.stubGlobal('fetch', routeFetch(PENDING_DATA, [{ state: 'pending' }]));
            const { rerender } = render(<DiagnosticsModal isOpen onClose={vi.fn()} />);
            await screen.findByTestId('disk-usage-pending');
            rerender(<DiagnosticsModal isOpen={false} onClose={vi.fn()} />);
            expect(clientLog).toHaveBeenCalledWith('diagnostics_disk_usage', { outcome: 'abandoned', phase: 'poll', count: 0 });
        });

        it('logs an abandoned poll when the panel unmounts while still calculating', async () => {
            vi.mocked(clientLog).mockClear();
            vi.stubGlobal('fetch', routeFetch(PENDING_DATA, [{ state: 'pending' }]));
            const { unmount } = render(<DiagnosticsModal isOpen onClose={vi.fn()} />);
            await screen.findByTestId('disk-usage-pending');
            unmount();
            expect(clientLog).toHaveBeenCalledWith('diagnostics_disk_usage', { outcome: 'abandoned', phase: 'poll', count: 0 });
        });

        it('does not log abandoned when the Refresh response makes disk usage ready', async () => {
            vi.mocked(clientLog).mockClear();
            let summary: unknown = PENDING_DATA;
            const fetchMock = vi.fn((url: string) =>
                url.startsWith('/api/diagnostics/disk-usage') ? ok({ state: 'pending' }) : ok(summary),
            );
            vi.stubGlobal('fetch', fetchMock);
            render(<DiagnosticsModal isOpen onClose={vi.fn()} />);
            await screen.findByTestId('disk-usage-pending');
            summary = { ...DATA, disk_usage: READY_USAGE };
            fireEvent.click(screen.getByRole('button', { name: /Refresh/ }));
            expect(await screen.findByText('2.0 GB')).toBeInTheDocument();
            expect(clientLog).toHaveBeenCalledWith('diagnostics_disk_usage', { outcome: 'ready', phase: 'refresh' });
            expect(clientLog).not.toHaveBeenCalledWith('diagnostics_disk_usage', expect.objectContaining({ outcome: 'abandoned' }));
        });

        it('shows when the disk usage figure was computed', async () => {
            vi.stubGlobal('fetch', routeFetch({ ...DATA, disk_usage: READY_USAGE }, [READY_USAGE]));
            render(<DiagnosticsModal isOpen onClose={vi.fn()} />);
            const stamp = await screen.findByTestId('disk-usage-computed-at');
            expect(stamp).toHaveTextContent(/^Calculated 2026\/11\/\d\d \d\d:\d\d$/);
        });

        it('Refresh asks the backend to recompute disk usage', async () => {
            vi.mocked(clientLog).mockClear();
            const fetchMock = routeFetch(DATA, [READY_USAGE]);
            vi.stubGlobal('fetch', fetchMock);
            render(<DiagnosticsModal isOpen onClose={vi.fn()} />);
            await screen.findByText(/2026 - INFO - ok/);
            expect(fetchMock).toHaveBeenCalledWith('/api/diagnostics');
            fireEvent.click(screen.getByRole('button', { name: /Refresh/ }));
            await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/diagnostics?refresh_disk_usage=true'));
            await waitFor(() => expect(clientLog).toHaveBeenCalledWith('diagnostics_disk_usage', { outcome: 'ready', phase: 'refresh' }));
        });

        it.each(Object.entries({ en, ja, 'zh-CN': zhCN, 'zh-TW': zhTW, yue }))('%s has the disk usage strings', (_code, data) => {
            const section = (data as unknown as Record<string, Record<string, unknown>>).diagnostics;
            expect(section?.diskUsageCalculating).toBeTruthy();
            expect(section?.diskUsageFailed).toBeTruthy();
        });

        // The renewing label comes from the locale files (the dialog follows the UI language).
        it.each(Object.entries({ en, ja, 'zh-CN': zhCN, 'zh-TW': zhTW, yue }))('%s has the renewing label', (_code, data) => {
            const section = (data as unknown as Record<string, Record<string, unknown>>).diagnostics;
            expect(section?.sessionRenewing).toBeTruthy();
        });
    });
});
