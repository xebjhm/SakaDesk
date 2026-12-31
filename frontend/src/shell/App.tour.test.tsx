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
        http.get('*/api/settings/fresh', () => HttpResponse.json({ is_fresh: false })),
        http.get('*/api/sync/queue', () => HttpResponse.json({ running: null, queued: [], sequence: null })),
        http.post('*/api/sync/start-all', () => new HttpResponse(null, { status: 503 })),
        http.get('*/api/search/members', () => HttpResponse.json({ members: [], services: [] })),
        http.get('*/api/usage-notes/status', () => HttpResponse.json(USAGE_DUE)),
        http.post('*/api/usage-notes/invite', () => HttpResponse.json({ ...USAGE_DUE, invite: false })),
    );
});
afterEach(() => {
    act(() => resetUsageNotes());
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
        await screen.findByRole('button', { name: i18n.t('common.settings') });
        await settle();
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
        server.use(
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
        await user.click(within(failed).getByRole('button', { name: 'Done' }));
        await tourCard();
        expect(invite()).toBeNull();
    });
});
