import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));
import { clientLog } from '../../utils/clientLog';
import { SettingsModal } from './SettingsModal';
import en from '../../i18n/locales/en.json';
import type { AppSettings } from '../../features/messages/MessagesFeature';

const base: AppSettings = {
    output_dir: '/out', auto_sync_enabled: false, sync_interval_minutes: 30, is_configured: true,
};

const SWITCHES = {
    onThisDay: { name: 'On This Day, daily', key: 'memories_notify_on_this_day', def: true },
    birthday: { name: 'Birthdays', key: 'memories_notify_birthday', def: true },
    anniversary: { name: 'Membership anniversaries', key: 'memories_notify_anniversary', def: true },
    recap: { name: 'Year recap', key: 'memories_notify_recap', def: true },
    cards: { name: 'Foil cards', key: 'memories_notify_cards', def: false },
} as const;

function renderModal(appSettings: AppSettings = base, onSaveSettings = vi.fn().mockResolvedValue(true)) {
    render(
        <SettingsModal
            appSettings={appSettings}
            outputDirInput="/out"
            onSelectFolder={() => {}}
            onSaveSettings={onSaveSettings}
            onClose={() => {}}
            activeService="hinatazaka46"
            onVerifyAndFix={() => {}}
            onDeepResync={() => {}}
            onReplayTour={() => {}}
        />,
    );
    return onSaveSettings;
}

/** As renderModal, with a rerender that takes the next settings. */
function renderModalWith(appSettings: AppSettings) {
    const props = {
        outputDirInput: '/out', onSelectFolder: () => {}, onSaveSettings: vi.fn().mockResolvedValue(true), onClose: () => {},
        activeService: 'hinatazaka46', onVerifyAndFix: () => {}, onDeepResync: () => {}, onReplayTour: () => {},
    };
    const view = render(<SettingsModal appSettings={appSettings} {...props} />);
    return { rerender: (next: AppSettings) => view.rerender(<SettingsModal appSettings={next} {...props} />) };
}

const timeSelect = () => screen.getByRole('combobox', { name: 'Time' }) as HTMLSelectElement;

function stubZone(timeZone: string) {
    const real = Intl.DateTimeFormat.prototype.resolvedOptions;
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockImplementation(function (this: Intl.DateTimeFormat) {
        return { ...real.call(this), timeZone };
    });
}

describe('SettingsModal Memories notifications', () => {
    beforeEach(() => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, json: async () => ({}) }));
    });
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('shows the heading and its description', () => {
        renderModal();
        expect(screen.getByText('Memories notifications')).toBeInTheDocument();
        expect(screen.getByText('Not shown while you are in Memories')).toBeInTheDocument();
    });

    it('renders the defaults: four switches on, cards off, 12:00', () => {
        renderModal();
        for (const { name, def } of Object.values(SWITCHES)) {
            expect(screen.getByRole('switch', { name }), name).toHaveAttribute('aria-checked', String(def));
        }
        expect(timeSelect().value).toBe('12:00');
    });

    it('offers 00:00 to 23:00 hourly', () => {
        renderModal();
        const values = Array.from(timeSelect().options).map((o) => o.value);
        expect(values).toHaveLength(24);
        expect(values[0]).toBe('00:00');
        expect(values[7]).toBe('07:00');
        expect(values[23]).toBe('23:00');
        expect(Array.from(timeSelect().options).map((o) => o.textContent)).toEqual(values);
    });

    it.each(Object.entries(SWITCHES))('toggling %s saves exactly its key', async (_id, { name, key, def }) => {
        const save = renderModal();
        fireEvent.click(screen.getByRole('switch', { name }));
        await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
        expect(save).toHaveBeenCalledWith({ [key]: !def });
    });

    it('picking 07:00 saves the time alone', async () => {
        const save = renderModal();
        fireEvent.change(timeSelect(), { target: { value: '07:00' } });
        await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
        expect(save).toHaveBeenCalledWith({ memories_notify_time: '07:00' });
    });

    it('holds every control while notifications are off: the switches stay focusable and give the reason', () => {
        vi.mocked(clientLog).mockClear();
        const save = renderModal({ ...base, notifications_enabled: false });
        for (const { name } of Object.values(SWITCHES)) {
            const toggle = screen.getByRole('switch', { name });
            expect(toggle, name).not.toBeDisabled();
            expect(toggle, name).toHaveAttribute('aria-disabled', 'true');
            expect(toggle, name).toHaveAccessibleDescription(expect.stringContaining(en.settings.notificationsOffHeld));
            fireEvent.click(toggle);
        }
        expect(timeSelect()).toBeDisabled();
        expect(save).not.toHaveBeenCalled();
        const blocked = vi.mocked(clientLog).mock.calls.filter(([e]) => e === 'control_blocked');
        expect(blocked).toHaveLength(Object.keys(SWITCHES).length);
        expect(blocked.every(([, f]) => (f as { target: string }).target === 'notify_memories')).toBe(true);
    });

    it('says once, under the heading and before the held controls, why they are held; each reads it once', () => {
        renderModal({ ...base, notifications_enabled: false });
        const heading = screen.getByText('Memories notifications');
        const section = heading.closest('section')!;
        const line = within(section).getByText(en.settings.notificationsOffHeld);
        expect(line).toHaveClass('text-small', 'text-muted');
        const follows = (a: Element, b: Element) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
        expect(follows(line, timeSelect())).toBe(true);
        // The Memories controls share this one line (the hide-content row has its own).
        const memoriesLines = screen.getAllByText(en.settings.notificationsOffHeld).filter((el) => follows(heading, el));
        expect(memoriesLines).toEqual([line]);
        for (const { name } of Object.values(SWITCHES)) {
            const toggle = screen.getByRole('switch', { name });
            expect(toggle.getAttribute('aria-describedby')?.split(' '), name).toContain(line.id);
            const description = toggle.getAttribute('aria-describedby')!.split(' ').map((id) => document.getElementById(id)?.textContent).join(' ');
            expect(description.split(en.settings.notificationsOffHeld), name).toHaveLength(2);
        }
        expect(timeSelect().getAttribute('aria-describedby')?.split(' ')).toContain(line.id);
        expect(timeSelect()).toHaveAccessibleDescription(expect.stringContaining(en.settings.notificationsOffHeld));
    });

    it('says in the time row why the time is held when every timed kind is off, and the select reads it', () => {
        const reason = en.settings.memoriesNotify.timeIdleHeld;
        const { rerender } = renderModalWith({
            ...base,
            memories_notify_on_this_day: false,
            memories_notify_birthday: false,
            memories_notify_anniversary: false,
            memories_notify_recap: false,
        });
        const line = screen.getByText(reason);
        expect(line).toHaveClass('text-small', 'text-muted');
        expect(line.closest('section')).toContainElement(timeSelect());
        expect(timeSelect()).toBeDisabled();
        expect(timeSelect().getAttribute('aria-describedby')?.split(' ')).toContain(line.id);
        expect(timeSelect()).toHaveAccessibleDescription(expect.stringContaining(reason));
        expect(timeSelect()).toHaveAccessibleDescription(expect.stringContaining(en.settings.memoriesNotify.timeDesc));
        expect(screen.queryByText(en.settings.notificationsOffHeld)).not.toBeInTheDocument();
        rerender({ ...base, memories_notify_on_this_day: false });
        expect(screen.queryByText(reason)).not.toBeInTheDocument();
        expect(timeSelect()).not.toHaveAccessibleDescription(expect.stringContaining(reason));
    });

    it('shows no held line while the controls are free', () => {
        renderModal({ ...base, notifications_enabled: true });
        expect(screen.queryByText(en.settings.notificationsOffHeld)).not.toBeInTheDocument();
        expect(screen.queryByText(en.settings.memoriesNotify.timeIdleHeld)).not.toBeInTheDocument();
        expect(timeSelect()).toHaveAccessibleDescription(expect.stringContaining(en.settings.memoriesNotify.timeDesc));
    });

    it('enables the controls while notifications are on', () => {
        renderModal({ ...base, notifications_enabled: true });
        for (const { name } of Object.values(SWITCHES)) {
            expect(screen.getByRole('switch', { name }), name).not.toBeDisabled();
            expect(screen.getByRole('switch', { name }), name).not.toHaveAttribute('aria-disabled');
        }
        expect(timeSelect()).not.toBeDisabled();
    });

    it('keeps the time enabled while any timed kind is on', () => {
        renderModal({ ...base, memories_notify_on_this_day: false, memories_notify_birthday: false, memories_notify_anniversary: false });
        expect(timeSelect()).not.toBeDisabled();
    });

    it('disables the time only when every timed kind is off (cards do not count)', () => {
        renderModal({
            ...base,
            memories_notify_on_this_day: false,
            memories_notify_birthday: false,
            memories_notify_anniversary: false,
            memories_notify_recap: false,
            memories_notify_cards: true,
        });
        expect(timeSelect()).toBeDisabled();
        expect(screen.getByRole('switch', { name: 'Foil cards' })).not.toBeDisabled();
    });

    it('places the time under the heading, before the five switches', () => {
        renderModal();
        const heading = screen.getByText('Memories notifications');
        const firstSwitch = screen.getByRole('switch', { name: 'On This Day, daily' });
        const follows = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
        expect(follows(heading, timeSelect())).toBe(true);
        expect(follows(timeSelect(), firstSwitch)).toBe(true);
        expect(screen.getByText(/^The time for On This Day, birthday reminders, anniversaries and the December recap notices/)).toBeInTheDocument();
    });

    it('does not offer a malformed saved time and shows the default', () => {
        renderModal({ ...base, memories_notify_time: '7:00' });
        const values = Array.from(timeSelect().options).map((o) => o.value);
        expect(values).toHaveLength(24);
        expect(values).not.toContain('7:00');
        expect(timeSelect().value).toBe('12:00');
    });

    it('keeps a saved time that is not on the hour as an option', () => {
        renderModal({ ...base, memories_notify_time: '07:30' });
        expect(timeSelect().value).toBe('07:30');
        const values = Array.from(timeSelect().options).map((o) => o.value);
        expect(values).toContain('07:30');
        expect(values).toHaveLength(25);
        expect(values.indexOf('07:30')).toBe(values.indexOf('07:00') + 1);
    });

    it('shows the local equivalent outside Japan', () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-07-01T00:00:00Z'));
        try {
            stubZone('America/New_York');
            renderModal();
            expect(screen.getByText('Japan time (23:00 where you are)')).toBeInTheDocument();
        } finally {
            vi.useRealTimers();
        }
    });

    it('leaves the hint out in Asia/Tokyo', () => {
        stubZone('Asia/Tokyo');
        renderModal();
        expect(screen.queryByText(/^Japan time/)).not.toBeInTheDocument();
    });

    it('reset to defaults includes the six keys', async () => {
        const save = renderModal({
            ...base,
            memories_notify_on_this_day: false,
            memories_notify_birthday: false,
            memories_notify_anniversary: false,
            memories_notify_recap: false,
            memories_notify_cards: true,
            memories_notify_time: '07:30',
        });
        fireEvent.click(screen.getByText('Reset to defaults'));
        const confirm = await screen.findByRole('dialog', { name: 'Reset to defaults' });
        fireEvent.click(within(confirm).getByRole('button', { name: 'Confirm' }));
        await waitFor(() => expect(save).toHaveBeenCalled());
        expect(save).toHaveBeenCalledWith(expect.objectContaining({
            memories_notify_on_this_day: true,
            memories_notify_birthday: true,
            memories_notify_anniversary: true,
            memories_notify_recap: true,
            memories_notify_cards: false,
            memories_notify_time: '12:00',
        }));
    });

    it('shows the save error on the failing switch row only', async () => {
        renderModal(base, vi.fn().mockResolvedValue(false));
        fireEvent.click(screen.getByRole('switch', { name: 'Foil cards' }));
        const error = await screen.findByText("Couldn't save this setting. Try again.");
        expect(error.closest('section')).toContainElement(screen.getByRole('switch', { name: 'Foil cards' }));
        expect(screen.getAllByText("Couldn't save this setting. Try again.")).toHaveLength(1);
    });

    it('shows the save error on the time row when the time fails', async () => {
        renderModal(base, vi.fn().mockResolvedValue(false));
        fireEvent.change(timeSelect(), { target: { value: '07:00' } });
        const error = await screen.findByText("Couldn't save this setting. Try again.");
        expect(error.closest('section')).toContainElement(timeSelect());
    });
});
