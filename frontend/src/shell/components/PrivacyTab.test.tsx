import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '../../i18n';
import { clientLog } from '../../utils/clientLog';
import { useAppStore } from '../../store/appStore';
import { readUsageStatus, resetUsageNotes, useUsageStore } from '../../core/usage/usageStore';
import type { AppSettings } from '../../features/messages/MessagesFeature';
import { SettingsModal } from './SettingsModal';

vi.mock('../../utils/clientLog', async (orig) => ({ ...(await orig<typeof import('../../utils/clientLog')>()), clientLog: vi.fn() }));

const SCHEMA = JSON.parse(readFileSync(path.resolve(__dirname, '../../../../data/usage/schema.json'), 'utf-8')) as {
    features: string[]; problems: string[];
};
const OFF = { available: true, on: false, invite: false, forget_waiting: false, unreadable: false };
const ON = { ...OFF, on: true };
const NOTE = {
    schema: 1, week: '2026-W53', id: null as string | null, version: '0.7.0', windows: '11', language: 'ja', features: ['tray'], problems: [] as string[],
};
const ID = '0123456789abcdef0123456789abcdef';

type Answer = Response | Promise<Response>;
let answers: Record<string, () => Answer>;
let calls: { route: string; body: unknown }[];
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const to = (route: string) => calls.filter((call) => call.route === route).map((call) => call.body);

function gate() {
    let open!: (answer: Response) => void;
    const answer = new Promise<Response>((resolve) => { open = resolve; });
    return { answer, open };
}

const t = (key: string) => i18n.t(key);
const toggle = () => screen.getByRole('switch', { name: t('usage.label') });
const settings: AppSettings = { output_dir: '/out', auto_sync_enabled: true, adaptive_sync_enabled: false, sync_interval_minutes: 10, is_configured: true };

async function open(status: object = OFF, tab: 'privacy' | undefined = 'privacy') {
    answers.status = () => json(status);
    await act(() => readUsageStatus());
    return render(
        <SettingsModal appSettings={settings} outputDirInput="/out" onSelectFolder={vi.fn()} onSaveSettings={vi.fn()} onClose={vi.fn()}
            activeService="hinatazaka46" onVerifyAndFix={vi.fn()} onDeepResync={vi.fn()} onReplayTour={vi.fn()} initialTab={tab} />,
    );
}
/** Opens the tab and waits for the note. */
async function openShown(status: object = OFF) {
    const view = await open(status);
    await screen.findByText('0.7.0');
    return view;
}

beforeAll(async () => { await i18n.changeLanguage('en'); });
beforeEach(() => {
    vi.mocked(clientLog).mockClear();
    useAppStore.setState({ selectedServices: [] });
    calls = [];
    answers = { preview: () => json({ note: NOTE }), sent: () => json({ notes: [] }) };
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        const route = url.replace('/api/usage-notes/', '');
        calls.push({ route, body: init?.body ? JSON.parse(String(init.body)) : undefined });
        return (await answers[route]?.()) ?? json({}, 500);
    }));
});
afterEach(() => {
    act(() => resetUsageNotes());
    vi.unstubAllGlobals();
});

describe('the Privacy tab', () => {
    it('is not there while notes are not available, also when Settings is asked to open on it', async () => {
        await open({ ...OFF, available: false });
        expect(screen.queryByRole('button', { name: t('settings.tabPrivacy') })).toBeNull();
        expect(screen.getByRole('button', { name: t('settings.tabGeneral') })).toHaveAttribute('aria-current', 'true');
        expect(to('preview')).toEqual([]);
    });

    it('opens from the list of sections and shows the note in readable lines, the data behind a disclosure', async () => {
        await open(OFF, undefined);
        await userEvent.click(screen.getByRole('button', { name: t('settings.tabPrivacy') }));
        expect(await screen.findByText('Dec 28, 2026 – Jan 3, 2027')).toBeInTheDocument();
        expect(screen.getByText('日本語')).toBeInTheDocument();
        expect(screen.getByText(t('settings.closeToTray'))).toBeInTheDocument();
        expect(screen.getByText(t('usage.numberLater'))).toBeInTheDocument();
        expect(screen.getByText(t('usage.thisWeekOff'))).toBeInTheDocument();
        expect(screen.getByText(t('usage.sentNone'))).toBeInTheDocument();
        const raw = screen.getByRole('button', { name: t('usage.raw') });
        expect(raw).toHaveAttribute('aria-expanded', 'false');
        expect(screen.queryByTestId('usage-raw')).toBeNull();
        await userEvent.click(raw);
        expect(raw).toHaveAttribute('aria-expanded', 'true');
        expect(JSON.parse(screen.getByTestId('usage-raw').textContent ?? '')).toEqual(NOTE);
    });

    it('has a name for every value of the shared schema, and shows an unknown one as it is', async () => {
        answers.preview = () => json({ note: { ...NOTE, features: [...SCHEMA.features, 'later_feature'], problems: SCHEMA.problems, extra: 1 } });
        await openShown();
        for (const value of [...SCHEMA.features, ...SCHEMA.problems]) expect(screen.queryByText(value), value).toBeNull();
        expect(screen.getByText('later_feature')).toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: t('usage.raw') }));
        expect(screen.getByTestId('usage-raw')).toHaveTextContent('"extra": 1');
    });

    it('cannot be turned on before the note is shown', async () => {
        answers.preview = () => json({}, 500);
        await open();
        expect(await screen.findByText(t('usage.noteFailed'))).toBeInTheDocument();
        expect(toggle()).toHaveAttribute('aria-disabled', 'true');
        expect(toggle()).toHaveAccessibleDescription(expect.stringContaining(t('usage.noteFirst')));
        await userEvent.click(toggle());
        expect(to('switch')).toEqual([]);
        answers.preview = () => json({ note: NOTE });
        await userEvent.click(screen.getByRole('button', { name: t('loading.retry') }));
        await screen.findByText('0.7.0');
        expect(toggle()).not.toHaveAttribute('aria-disabled');
    });

    it('turns on with the schema that was shown, once for two presses, and reads the note again', async () => {
        const answer = gate();
        answers.switch = () => answer.answer;
        await openShown();
        await userEvent.dblClick(toggle());
        expect(toggle()).not.toBeChecked();
        await act(async () => { answer.open(json(ON)); });
        await waitFor(() => expect(toggle()).toBeChecked());
        expect(to('switch')).toEqual([{ on: true, schema: 1 }]);
        await waitFor(() => expect(to('preview')).toHaveLength(2));
        expect(screen.getByText(t('usage.thisWeekOn'))).toBeInTheDocument();
    });

    it('turns off also when the note cannot be shown', async () => {
        answers.preview = () => json({}, 500);
        answers.switch = () => json(OFF);
        await open(ON);
        await screen.findByText(t('usage.noteFailed'));
        await userEvent.click(toggle());
        await waitFor(() => expect(toggle()).not.toBeChecked());
        expect(to('switch')).toEqual([{ on: false }]);
    });

    it.each([[OFF, false], [ON, true]])('stays as it was when the request fails, and says so (%#)', async (status, on) => {
        answers.switch = () => json({}, 500);
        await openShown(status);
        await userEvent.click(toggle());
        expect(await screen.findByText(t('usage.switchFailed'))).toBeInTheDocument();
        expect(toggle().getAttribute('aria-checked')).toBe(String(on));
        expect(toggle()).toHaveAccessibleDescription(expect.stringContaining(t('usage.switchFailed')));
    });

    it('goes away when notes turn unavailable', async () => {
        answers.switch = () => json({ detail: 'unavailable' }, 409);
        await openShown();
        await userEvent.click(toggle());
        await waitFor(() => expect(screen.queryByRole('button', { name: t('settings.tabPrivacy') })).toBeNull());
        expect(screen.getByRole('button', { name: t('settings.tabGeneral') })).toHaveAttribute('aria-current', 'true');
    });

    it('lists the notes sent, each one whole', async () => {
        answers.sent = () => json({ notes: [{ ...NOTE, week: '2026-W52', id: ID, features: ['blogs'] }] });
        await openShown(ON);
        const entry = await screen.findByRole('button', { name: 'Dec 21, 2026 – Dec 27, 2026' });
        await userEvent.click(entry);
        const note = within(entry.closest('li')!);
        expect(note.getByText(ID)).toBeInTheDocument();
        expect(note.getByText(t('features.blogs'))).toBeInTheDocument();
    });

    it('never shows a part of the sent notes as all of them', async () => {
        answers.sent = () => json({ notes: [{ ...NOTE, id: ID }, { week: '2026-W51' }] });
        await openShown(ON);
        expect(await screen.findByText(t('usage.sentFailed'))).toBeInTheDocument();
    });

    it('deletes only after the confirmation', async () => {
        answers.delete = () => json(OFF);
        await openShown(ON);
        const remove = () => screen.getByRole('button', { name: t('usage.delete') });
        await userEvent.click(remove());
        let confirm = await screen.findByRole('dialog', { name: t('usage.confirmTitle') });
        await userEvent.click(within(confirm).getByRole('button', { name: t('common.cancel') }));
        expect(to('delete')).toEqual([]);
        await userEvent.click(remove());
        confirm = await screen.findByRole('dialog', { name: t('usage.confirmTitle') });
        await userEvent.click(within(confirm).getByRole('button', { name: t('usage.delete') }));
        expect(await screen.findByText(t('usage.deleted'))).toBeInTheDocument();
        expect(to('delete')).toHaveLength(1);
        expect(toggle()).not.toBeChecked();
        await waitFor(() => expect(to('sent')).toHaveLength(2));
    });

    it.each([
        ['waits', () => json({ ...OFF, forget_waiting: true }), 'usage.waiting'],
        ['failed', () => json({}, 500), 'usage.deleteFailed'],
    ])('says when the deletion %s, never that it is done', async (_name, answer, key) => {
        answers.delete = answer;
        await openShown(ON);
        await userEvent.click(screen.getByRole('button', { name: t('usage.delete') }));
        const confirm = await screen.findByRole('dialog', { name: t('usage.confirmTitle') });
        await userEvent.click(within(confirm).getByRole('button', { name: t('usage.delete') }));
        expect(await screen.findByText(t(key))).toBeInTheDocument();
        expect(screen.queryByText(t('usage.deleted'))).toBeNull();
    });

    it('says when the stored choice could not be read', async () => {
        await openShown({ ...OFF, unreadable: true });
        expect(screen.getByText(t('usage.unreadable'))).toBeInTheDocument();
    });

    it('closing Settings while a change runs neither fails nor loses its answer', async () => {
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
        const answer = gate();
        answers.switch = () => answer.answer;
        const { unmount } = await openShown();
        await userEvent.click(toggle());
        unmount();
        await act(async () => { answer.open(json(ON)); });
        await waitFor(() => expect(useUsageStore.getState().status?.on).toBe(true));
        expect(consoleError).not.toHaveBeenCalled();
        consoleError.mockRestore();
    });

    it('a delete confirmed after leaving the tab and coming back waits for the switch still running', async () => {
        const answer = gate();
        answers.switch = () => answer.answer;
        answers.delete = () => json(OFF);
        await openShown();
        await userEvent.click(toggle());
        await userEvent.click(screen.getByRole('button', { name: t('settings.tabGeneral') }));
        await userEvent.click(screen.getByRole('button', { name: t('settings.tabPrivacy') }));
        await screen.findByText('0.7.0');
        await userEvent.click(screen.getByRole('button', { name: t('usage.delete') }));
        const confirm = await screen.findByRole('dialog', { name: t('usage.confirmTitle') });
        await userEvent.click(within(confirm).getByRole('button', { name: t('usage.delete') }));
        expect(to('switch')).toHaveLength(1);
        expect(to('delete')).toEqual([]);

        await act(async () => { answer.open(json(ON)); });
        expect(await screen.findByText(t('usage.deleted'))).toBeInTheDocument();
        expect(to('delete')).toHaveLength(1);
        expect(toggle()).not.toBeChecked();
        expect(vi.mocked(clientLog).mock.calls.map(([, fields]) => fields)).toContainEqual(
            expect.objectContaining({ surface: 'settings_usage_switch', outcome: 'cancelled' }),
        );
    });

    it('logs codes only: no value of a note and no number', async () => {
        answers.preview = () => json({ note: { ...NOTE, id: ID } });
        answers.switch = () => json(ON);
        await openShown();
        await userEvent.click(toggle());
        await waitFor(() => expect(toggle()).toBeChecked());
        const logged = JSON.stringify(vi.mocked(clientLog).mock.calls);
        expect(logged).toContain('settings_usage_switch');
        for (const value of [ID, NOTE.week, NOTE.version]) expect(logged).not.toContain(value);
    });
});
