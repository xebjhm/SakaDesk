import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { popDialog, pushDialog, resetDialogStack } from '../../design/dialog/dialogStack';
import { getAnnouncement } from '../../design/primitives/announcer';
import { setCallShowing } from '../../features/incomingCall/callShowing';
import i18n from '../../i18n';
import { TourInvite } from './TourInvite';

beforeAll(async () => { await i18n.changeLanguage('en'); });
afterEach(() => { act(() => { resetDialogStack(); setCallShowing(false); }); });

const card = () => screen.queryByRole('region', { name: 'There is a short tour now' });

describe('TourInvite', () => {
    it.each([['Take a look', 'onAccept'], ['Later', 'onDecline']] as const)('"%s" calls %s and hands the focus to the page', async (name, handler) => {
        const handlers = { onAccept: vi.fn(), onDecline: vi.fn() };
        render(<><main id="sd-main" tabIndex={-1} /><TourInvite {...handlers} /></>);
        await userEvent.click(screen.getByRole('button', { name }));
        expect(handlers[handler]).toHaveBeenCalledOnce();
        expect(handlers[handler === 'onAccept' ? 'onDecline' : 'onAccept']).not.toHaveBeenCalled();
        expect(screen.getByRole('main')).toHaveFocus();
    });

    it('is hidden, still mounted, while another message holds it', () => {
        const handlers = { onAccept: vi.fn(), onDecline: vi.fn() };
        const { rerender } = render(<TourInvite {...handlers} held />);
        const node = screen.getByTestId('tour-invite');
        expect(node).not.toBeVisible();
        rerender(<TourInvite {...handlers} />);
        expect(node).toBeVisible();
    });

    it('hides while a dialog or a call shows, and is announced once', () => {
        const before = getAnnouncement().seq;
        render(<TourInvite onAccept={vi.fn()} onDecline={vi.fn()} />);
        expect(card()).toBeVisible();
        let dialog!: ReturnType<typeof pushDialog>;
        act(() => { dialog = pushDialog({ node: () => null, dismissible: true }); });
        expect(card()).toBeNull();
        act(() => popDialog(dialog));
        expect(card()).toBeVisible();
        act(() => setCallShowing(true));
        expect(card()).toBeNull();
        act(() => setCallShowing(false));
        expect(card()).toBeVisible();
        expect(getAnnouncement().seq).toBe(before + 1);
        expect(getAnnouncement().message).toContain('There is a short tour now');
    });
});
