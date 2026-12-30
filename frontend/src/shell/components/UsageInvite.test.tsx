import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../__tests__/mocks/server';
import { popDialog, pushDialog } from '../../design/dialog/dialogStack';
import { getAnnouncement } from '../../design/primitives/announcer';
import { setCallShowing } from '../../features/incomingCall/callShowing';
import { readUsageStatus, resetUsageNotes } from '../../core/usage/usageStore';
import i18n from '../../i18n';
import { UsageInvite } from './UsageInvite';

const DUE = { available: true, on: false, invite: true, forget_waiting: false, unreadable: false };
let answered: unknown[];

/** The status as the backend answers it from now on, read by the page. */
async function read(status: object) {
    server.use(http.get('*/api/usage-notes/status', () => HttpResponse.json(status)));
    await act(() => readUsageStatus());
}

const card = () => screen.queryByRole('region', { name: i18n.t('usage.inviteTitle') });

beforeAll(async () => { await i18n.changeLanguage('en'); });
beforeEach(() => {
    answered = [];
    server.use(http.post('*/api/usage-notes/invite', async ({ request }) => {
        answered.push(await request.json());
        return HttpResponse.json({ ...DUE, invite: false });
    }));
});
afterEach(() => { act(() => { resetUsageNotes(); setCallShowing(false); }); });

describe('UsageInvite', () => {
    it.each([
        ['notes are not available', { ...DUE, available: false }],
        ['it is not due', { ...DUE, invite: false }],
        ['notes are on already', { ...DUE, on: true }],
    ])('does not show when %s', async (_name, status) => {
        render(<UsageInvite onSee={vi.fn()} />);
        expect(card()).toBeNull();
        await read(status);
        expect(card()).toBeNull();
    });

    it('offers two buttons of equal weight, in reach of the keyboard, and is announced once', async () => {
        const before = getAnnouncement().seq;
        render(<UsageInvite onSee={vi.fn()} />);
        await read(DUE);
        const buttons = within(card()!).getAllByRole('button');
        expect(buttons.map((b) => b.textContent)).toEqual([i18n.t('usage.inviteLater'), i18n.t('usage.inviteSee')]);
        expect(buttons[0].className).toBe(buttons[1].className);
        await userEvent.tab();
        expect(buttons[0]).toHaveFocus();
        await userEvent.tab();
        expect(buttons[1]).toHaveFocus();
        act(() => setCallShowing(true));
        act(() => setCallShowing(false));
        expect(getAnnouncement().seq).toBe(before + 1);
        expect(getAnnouncement().message).toContain(i18n.t('usage.inviteBody'));
    });

    it('"Not now" is final: it goes at once and stays away, whatever the status says later', async () => {
        const onSee = vi.fn();
        const { unmount } = render(<UsageInvite onSee={onSee} />);
        await read(DUE);
        await userEvent.click(screen.getByRole('button', { name: i18n.t('usage.inviteLater') }));
        expect(card()).toBeNull();
        expect(onSee).not.toHaveBeenCalled();
        await waitFor(() => expect(answered).toEqual([{ answer: 'later' }]));
        await read(DUE);
        expect(card()).toBeNull();
        unmount();
        render(<UsageInvite onSee={onSee} />);
        expect(card()).toBeNull();
    });

    it('"See what would be sent" opens the page and leaves no reminder', async () => {
        const onSee = vi.fn();
        render(<UsageInvite onSee={onSee} />);
        await read(DUE);
        await userEvent.dblClick(screen.getByRole('button', { name: i18n.t('usage.inviteSee') }));
        expect(onSee).toHaveBeenCalledOnce();
        expect(card()).toBeNull();
        await waitFor(() => expect(answered).toEqual([{ answer: 'later' }]));
    });

    it('waits while a dialog or a call is on screen', async () => {
        render(<UsageInvite onSee={vi.fn()} />);
        let dialog!: ReturnType<typeof pushDialog>;
        act(() => { dialog = pushDialog({ node: () => null, dismissible: false }); });
        await read(DUE);
        expect(card()).toBeNull();
        act(() => popDialog(dialog));
        expect(card()).not.toBeNull();
        act(() => setCallShowing(true));
        expect(card()).toBeNull();
        act(() => setCallShowing(false));
        expect(card()).not.toBeNull();
        expect(answered).toEqual([]);
    });

    it('is hidden, not removed, meanwhile, so that focus can return to it', async () => {
        const { rerender } = render(<UsageInvite onSee={vi.fn()} />);
        await read(DUE);
        const node = screen.getByTestId('usage-invite');
        let dialog!: ReturnType<typeof pushDialog>;
        act(() => { dialog = pushDialog({ node: () => null, dismissible: false }); });
        expect(screen.getByTestId('usage-invite')).toBe(node);
        expect(node).not.toBeVisible();
        act(() => popDialog(dialog));
        expect(node).toBeVisible();
        // Another message of the window, such as the settings error.
        rerender(<UsageInvite onSee={vi.fn()} held />);
        expect(node).not.toBeVisible();
        rerender(<UsageInvite onSee={vi.fn()} />);
        expect(node).toBeVisible();
    });

    it.each(['usage.inviteLater', 'usage.inviteSee'])('hands the keyboard focus to the page after %s', async (key) => {
        render(<><main id="sd-main" tabIndex={-1} /><UsageInvite onSee={vi.fn()} /></>);
        await read(DUE);
        screen.getByRole('button', { name: i18n.t(key) }).focus();
        await userEvent.keyboard('{Enter}');
        expect(card()).toBeNull();
        expect(screen.getByRole('main')).toHaveFocus();
    });
});
