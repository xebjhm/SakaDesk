import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../__tests__/mocks/server';
import App from './App';
import { AuthProvider } from './context/AuthContext';
import { useAppStore } from '../store/appStore';
import { persisted } from '../core/persistence/persisted';
import { readUsageStatus, resetUsageNotes, useUsageStore } from '../core/usage/usageStore';
import { stubVisibility } from './tour/tourFixtures';
import { KEY_CARD_PREFS, TOUR_INVITED_PREF, TOUR_PENDING_PREF, TOUR_SEEN_PREF } from './tour/tourMarks';
import { resetUpgradeStoreForTests, useUpgradeStore } from '../core/upgrade/upgradeStore';
import { popDialog, pushDialog } from '../design/dialog/dialogStack';
import { clientLog } from '../utils/clientLog';
import i18n from '../i18n';

vi.mock('../utils/clientLog', async (orig) => ({ ...(await orig<typeof import('../utils/clientLog')>()), clientLog: vi.fn() }));

const SERVICE = 'hinatazaka46';
const SETTINGS = {
    output_dir: '/out', auto_sync_enabled: false, sync_interval_minutes: 30,
    adaptive_sync_enabled: false, blogs_full_backup: false, is_configured: true,
};
const USAGE_DUE = { available: true, on: false, invite: true, forget_waiting: false, unreadable: false };

let prefs: Record<string, unknown>;

beforeAll(async () => { await i18n.changeLanguage('en'); });
beforeEach(() => {
    stubVisibility();
    vi.mocked(clientLog).mockClear();
    prefs = { tos_accepted_at: '2024-01-01T00:00:00Z', language: 'en' };
    vi.spyOn(persisted, 'getPref').mockImplementation(<T,>(key: string, fallback: T): T => (key in prefs ? prefs[key] as T : fallback));
    vi.spyOn(persisted, 'setPref').mockImplementation((key, value) => { prefs[key] = value; });
    vi.spyOn(persisted, 'hydratePrefs').mockResolvedValue(true);
    useAppStore.setState({ selectedServices: [SERVICE], activeService: SERVICE });
    server.use(
        http.get('*/api/app-state/migrate', () => HttpResponse.json({ migrated: true })),
        http.get('*/api/app-state/conversation-all', () => HttpResponse.json({})),
        http.get('*/api/settings', () => HttpResponse.json(SETTINGS)),
        http.get('*/api/sync/queue', () => HttpResponse.json({ running: null, queued: [], sequence: null })),
        http.post('*/api/sync/start-all', () => new HttpResponse(null, { status: 503 })),
        http.get('*/api/search/members', () => HttpResponse.json({ members: [], services: [] })),
        http.get('*/api/usage-notes/status', () => HttpResponse.json(USAGE_DUE)),
        http.post('*/api/usage-notes/invite', () => HttpResponse.json({ ...USAGE_DUE, invite: false })),
    );
});
afterEach(() => {
    act(() => { resetUsageNotes(); resetUpgradeStoreForTests(); });
    act(() => useAppStore.setState({ activeFeatures: {}, selectedConversations: {} }));
    vi.restoreAllMocks();
});

const renderApp = () => render(<AuthProvider><App /></AuthProvider>);
const tourCard = () => screen.findByRole('dialog', { name: i18n.t('tour.welcome.title') });
const invite = () => screen.queryByTestId('tour-invite');

/** Lets the frames and requests under way run. */
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 100)); });

describe('App feature tour', () => {
    /** The status as the page asks for it, answered when the test says so. */
    function usageAnsweredLater() {
        let answer!: (response: Response) => void;
        const reply = new Promise<Response>((resolve) => { answer = resolve; });
        server.use(http.get('*/api/usage-notes/status', () => reply, { once: true }));
        return answer;
    }

    it('waits for the usage invitation, then offers the tour once', async () => {
        const answer = usageAnsweredLater();
        renderApp();
        await screen.findByRole('button', { name: i18n.t('common.settings') });
        await settle();
        // Not known yet whether the other one is due.
        expect(invite()).toBeNull();
        answer(HttpResponse.json(USAGE_DUE));
        expect(await screen.findByRole('button', { name: i18n.t('usage.inviteLater') })).toBeVisible();
        await settle();
        expect(invite()).toBeNull();
        expect(prefs[TOUR_INVITED_PREF]).toBeUndefined();
        await userEvent.click(screen.getByRole('button', { name: i18n.t('usage.inviteLater') }));
        expect(await screen.findByTestId('tour-invite')).toBeVisible();
        expect(screen.queryByTestId('usage-invite')).toBeNull();
        expect(prefs[TOUR_INVITED_PREF]).toEqual(expect.any(String));
    });

    it('a usage invitation that comes due under the tour invitation waits until that and the tour are over', async () => {
        // The first read fails; a later one says that it is due.
        server.use(http.get('*/api/usage-notes/status', () => new HttpResponse(null, { status: 500 }), { once: true }));
        renderApp();
        expect(await screen.findByTestId('tour-invite')).toBeVisible();
        await act(() => readUsageStatus());
        expect(useUsageStore.getState().status?.invite).toBe(true);
        expect(screen.getByTestId('usage-invite')).not.toBeVisible();
        expect(invite()).toBeVisible();
        await userEvent.click(screen.getByRole('button', { name: i18n.t('tour.invite.accept') }));
        const card = await tourCard();
        await settle();
        expect(card).toBeInTheDocument();
        expect(screen.getByTestId('usage-invite')).not.toBeVisible();
        await userEvent.click(within(card).getByRole('button', { name: i18n.t('tour.skip') }));
        expect(prefs[TOUR_SEEN_PREF]).toEqual(expect.any(String));
        expect(screen.getByTestId('usage-invite')).toBeVisible();
    });

    it('declining the tour invitation lets a waiting usage invitation show', async () => {
        server.use(http.get('*/api/usage-notes/status', () => new HttpResponse(null, { status: 500 }), { once: true }));
        renderApp();
        await screen.findByTestId('tour-invite');
        await act(() => readUsageStatus());
        await userEvent.click(screen.getByRole('button', { name: i18n.t('tour.invite.decline') }));
        expect(invite()).toBeNull();
        expect(screen.getByTestId('usage-invite')).toBeVisible();
    });

    it('the tour goes on over the search it opened, and ends when another dialog opens on top', async () => {
        prefs[TOUR_PENDING_PREF] = 'x';
        // jsdom lays nothing out: every element gets a box, so that the steps find their targets.
        vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 10, 40, 40));
        renderApp();
        await tourCard();
        const filters = { name: i18n.t('tour.search_filters.title') };
        for (let i = 0; i < 4; i += 1) {
            await userEvent.click(screen.getByRole('button', { name: i18n.t('tour.next') }));
        }
        await screen.findByRole('dialog', filters);
        await settle();
        const ended = () => vi.mocked(clientLog).mock.calls.filter(([event, fields]) => event === 'tour' && fields?.phase === 'end').map(([, fields]) => fields);
        expect(screen.getByRole('dialog', filters)).toBeInTheDocument();
        expect(ended()).toEqual([]);
        let dialog!: ReturnType<typeof pushDialog>;
        act(() => { dialog = pushDialog({ node: () => null, dismissible: true }); });
        expect(screen.queryByRole('dialog', filters)).toBeNull();
        expect(ended()).toEqual([{ phase: 'end', outcome: 'interrupted', target: 'search_filters' }]);
        expect(prefs[TOUR_SEEN_PREF]).toBeUndefined();
        act(() => popDialog(dialog));
        // The search it opened is closed as well.
        expect(document.querySelector('[data-tour="search_filters"]')).toBeNull();
    });

    const ends = () => vi.mocked(clientLog).mock.calls.filter(([event, fields]) => event === 'tour' && fields?.phase === 'end').map(([, fields]) => fields);
    const feature = () => useAppStore.getState().getActiveFeature(SERVICE);
    /** Walks a tour that started on Blogs to its first Messages step. */
    async function tourInMessages() {
        prefs[TOUR_PENDING_PREF] = 'x';
        vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 10, 40, 40));
        useAppStore.setState({ activeFeatures: { [SERVICE]: 'blogs' } });
        server.use(
            http.get('*/api/blogs/recent', () => HttpResponse.json({ posts: [] })),
            http.post('*/api/blogs/sync', () => HttpResponse.json({})),
            http.get('*/api/chat/letters_local', () => HttpResponse.json({ letters: [] })),
        );
        renderApp();
        await tourCard();
        for (let i = 0; i < 4; i += 1) await userEvent.click(screen.getByRole('button', { name: i18n.t('tour.next') }));
        await screen.findByRole('dialog', { name: i18n.t('tour.search_filters.title') });
        await userEvent.click(screen.getByRole('button', { name: i18n.t('tour.next') }));
        await waitFor(() => expect(screen.queryByRole('dialog', { name: i18n.t('tour.search_filters.title') })).toBeNull(), { timeout: 3000 });
        expect(feature()).toBe('messages');
        expect(ends()).toEqual([]);
    }

    it.each([
        ['a chat', 'messages', () => { window.__sakadeskOpenChat!({ service: SERVICE, path: '日向坂46/messages/34 a/58 a', name: 'a', is_group_chat: false }); }],
        ['Memories', 'memories', () => { window.__sakadeskOpenMemories!({ service: SERVICE, route: { page: 'recap', year: 2026 } }); }],
    ])('a notification that opens %s ends the tour there, not where it began', async (_name, shown, click) => {
        await tourInMessages();
        act(() => click());
        expect(ends()).toEqual([expect.objectContaining({ outcome: 'interrupted' })]);
        await settle();
        expect(feature()).toBe(shown);
        expect(screen.queryByTestId('tour-spotlight')).toBeNull();
        expect(prefs[TOUR_SEEN_PREF]).toBeUndefined();
    });

    it('a notification that opens nothing leaves the tour alone', async () => {
        prefs[TOUR_PENDING_PREF] = 'x';
        renderApp();
        const card = await tourCard();
        act(() => {
            window.__sakadeskOpenChat!({} as never);
            window.__sakadeskOpenMemories!({});
        });
        expect(card).toBeInTheDocument();
        expect(ends()).toEqual([]);
    });

    const NOTICE = { code: 'install_unfinished', version: '0.6.0' };
    it('a pending tour waits for the unfinished-update card to be closed', async () => {
        prefs[TOUR_PENDING_PREF] = 'x';
        useUpgradeStore.setState({ notice: NOTICE });
        renderApp();
        const notice = await screen.findByTestId('update-notice');
        await settle();
        expect(screen.queryByTestId('tour-spotlight')).toBeNull();
        await userEvent.click(within(notice).getByRole('button', { name: i18n.t('common.close') }));
        await tourCard();
    });

    it('the invitation waits for the unfinished-update card, and is hidden by one that comes later', async () => {
        server.use(http.get('*/api/usage-notes/status', () => HttpResponse.json({ ...USAGE_DUE, invite: false })));
        useUpgradeStore.setState({ notice: NOTICE });
        renderApp();
        await screen.findByTestId('update-notice');
        await settle();
        expect(invite()).toBeNull();
        expect(prefs[TOUR_INVITED_PREF]).toBeUndefined();
        act(() => useUpgradeStore.getState().closeNotice());
        expect(await screen.findByTestId('tour-invite')).toBeVisible();
        act(() => useUpgradeStore.setState({ notice: NOTICE }));
        expect(invite()).not.toBeVisible();
    });

    it('the unfinished-update card ends a running tour', async () => {
        prefs[TOUR_PENDING_PREF] = 'x';
        renderApp();
        await tourCard();
        act(() => useUpgradeStore.setState({ notice: NOTICE }));
        expect(screen.queryByTestId('tour-spotlight')).toBeNull();
        expect(ends()).toEqual([{ phase: 'end', outcome: 'interrupted', target: 'welcome' }]);
        expect(prefs[TOUR_SEEN_PREF]).toBeUndefined();
    });

    it('the invitation gives way to the settings error toast', async () => {
        server.use(
            http.get('*/api/usage-notes/status', () => HttpResponse.json({ ...USAGE_DUE, invite: false })),
            http.post('*/api/settings', () => new HttpResponse(null, { status: 500 })),
        );
        const user = userEvent.setup();
        renderApp();
        expect(await screen.findByTestId('tour-invite')).toBeVisible();
        await user.click(screen.getByRole('button', { name: i18n.t('common.settings') }));
        await user.click(await screen.findByRole('menuitem', { name: i18n.t('common.settings') }));
        await user.click(await screen.findByRole('switch', { name: i18n.t('settings.closeToTray') }));
        await screen.findByText(i18n.t('settings.saveFailed'));
        await user.keyboard('{Escape}');
        const toast = await screen.findByTestId('settings-error-toast');
        expect(invite()).not.toBeVisible();
        await user.click(within(toast).getByRole('button', { name: i18n.t('common.close') }));
        expect(invite()).toBeVisible();
    });

    it('starts a pending tour by itself, with a usage invitation that is due held meanwhile', async () => {
        prefs[TOUR_PENDING_PREF] = 'x';
        renderApp();
        const card = await tourCard();
        expect(invite()).toBeNull();
        expect(await screen.findByTestId('usage-invite')).not.toBeVisible();
        await userEvent.click(within(card).getByRole('button', { name: i18n.t('tour.skip') }));
        expect(screen.getByTestId('usage-invite')).toBeVisible();
    });

    it('keeps the one invitation for later when the setup wizard is still to come', async () => {
        let answer!: () => void;
        const asked = new Promise<void>((resolve) => { answer = resolve; });
        server.use(http.get('*/api/usage-notes/status', () => HttpResponse.json({ ...USAGE_DUE, invite: false })), http.get('*/api/settings', async () => {
            await asked;
            return HttpResponse.json({ ...SETTINGS, output_dir: '', is_configured: false });
        }));
        renderApp();
        // The main view waits for the settings, too.
        await screen.findByTestId('boot-screen');
        await settle();
        expect(screen.queryByRole('button', { name: i18n.t('common.settings') })).toBeNull();
        expect(invite()).toBeNull();
        answer();
        await screen.findByRole('dialog');
        expect(invite()).toBeNull();
        expect(prefs[TOUR_INVITED_PREF]).toBeUndefined();
    });

    it.each(['settings', 'menu'])('plays again from the %s, with the key cards armed again', async (from) => {
        prefs[TOUR_SEEN_PREF] = 'x';
        prefs[KEY_CARD_PREFS.photo] = 'x';
        const user = userEvent.setup();
        renderApp();
        await user.click(await screen.findByRole('button', { name: i18n.t('common.settings') }));
        if (from === 'menu') {
            await user.click(await screen.findByRole('menuitem', { name: i18n.t('tour.menu') }));
        } else {
            await user.click(await screen.findByRole('menuitem', { name: i18n.t('common.settings') }));
            await user.click(await screen.findByRole('button', { name: i18n.t('settings.tourAction') }));
        }
        const card = await tourCard();
        await settle();
        expect(card).toBeInTheDocument();
        expect(screen.queryByRole('dialog', { name: i18n.t('settings.title') })).toBeNull();
        expect(prefs[KEY_CARD_PREFS.photo]).toBeNull();
    });

    it('marks the tour as waiting when the setup is completed, and starts it once the first sync is over', async () => {
        const configured = { ...SETTINGS, output_dir: '/out', is_configured: true };
        // The first start is refused; the second one runs to its end at once.
        let refuse = true;
        server.use(
            http.get('*/api/sync/first-status', () => HttpResponse.json({
                configured: true, folder_missing: false,
                services: { [SERVICE]: { status: refuse ? 'pending' : 'complete', left_out_rooms: 0 } },
            })),
            http.post('*/api/sync/start-all', () => (refuse
                ? new HttpResponse(null, { status: 503 })
                : HttpResponse.json({ sequence_id: 'seq1', results: {} }))),
            http.get('*/api/sync/queue', () => HttpResponse.json({
                running: null, queued: [], sequence: refuse ? null : {
                    id: 'seq1', services: [SERVICE], current_index: 0, blocking: true,
                    state: 'complete', completed: [SERVICE], failed: [],
                },
            })),
            http.post('*/api/blogs/backup/stop', () => HttpResponse.json({ ok: true })),
            http.get('*/api/settings', () => HttpResponse.json({ ...SETTINGS, output_dir: '', is_configured: false })),
            http.post('*/api/settings', () => HttpResponse.json(configured)),
            http.post('*/api/settings/select-folder', () => HttpResponse.json({ path: '/out' })),
        );
        const user = userEvent.setup();
        renderApp();
        await user.click(await screen.findByRole('button', { name: i18n.t('common.browse') }));
        await waitFor(() => expect(screen.getByLabelText('Output Folder Path')).toHaveValue('/out'));
        await user.click(screen.getByRole('button', { name: 'Start Using SakaDesk' }));
        const failed = await screen.findByRole('dialog', { name: i18n.t('sync.failedTitle') });
        expect(prefs[TOUR_PENDING_PREF]).toEqual(expect.any(String));
        expect(screen.queryByRole('dialog', { name: i18n.t('tour.welcome.title') })).toBeNull();
        // The start guard is released just after the failure shows.
        await waitFor(() => expect(clientLog).toHaveBeenCalledWith('sync_sequence', { outcome: 'none', count: 0 }));
        refuse = false;
        await user.click(within(failed).getByRole('button', { name: i18n.t('common.retry') }));
        // The dialog's end state, then the toast, then the tour.
        expect(await screen.findByTestId('first-sync-toast')).toBeInTheDocument();
        await screen.findByRole('dialog', { name: i18n.t('tour.welcome.title') }, { timeout: 12_000 });
        expect(invite()).toBeNull();
    }, 25_000);
});
