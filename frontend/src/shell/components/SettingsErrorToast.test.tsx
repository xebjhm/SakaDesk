import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { clientLog } from '../../utils/clientLog';
import { popDialog, pushDialog, resetDialogStack } from '../../design/dialog/dialogStack';
import { SettingsErrorToast } from './SettingsErrorToast';
import i18n from '../../i18n';

vi.mock('../../utils/clientLog', async (orig) => ({ ...(await orig<typeof import('../../utils/clientLog')>()), clientLog: vi.fn() }));

describe('SettingsErrorToast', () => {
    afterEach(() => { resetDialogStack(); vi.mocked(clientLog).mockClear(); });

    it('waits while a dialog is open, logs one deferral, and shows on close', () => {
        let entry!: ReturnType<typeof pushDialog>;
        act(() => { entry = pushDialog({ node: () => null, dismissible: true }); });
        const { rerender } = render(<SettingsErrorToast errorKey="settings.saveFailed" onReport={vi.fn()} onClose={vi.fn()} />);
        rerender(<SettingsErrorToast errorKey="settings.saveFailed" onReport={vi.fn()} onClose={vi.fn()} />);
        expect(screen.queryByTestId('settings-error-toast')).toBeNull();
        expect(vi.mocked(clientLog).mock.calls.filter(([e]) => e === 'dialog')).toHaveLength(1);
        act(() => popDialog(entry));
        expect(screen.getByTestId('settings-error-toast')).toBeInTheDocument();
    });

    it('logs a second deferral when another dialog opens over a toast that was already showing', () => {
        const props = { errorKey: 'settings.saveFailed', onReport: vi.fn(), onClose: vi.fn() };
        render(<SettingsErrorToast {...props} />);
        expect(screen.getByTestId('settings-error-toast')).toBeInTheDocument();
        expect(vi.mocked(clientLog)).not.toHaveBeenCalled();
        let entry!: ReturnType<typeof pushDialog>;
        act(() => { entry = pushDialog({ node: () => null, dismissible: true }); });
        expect(screen.queryByTestId('settings-error-toast')).toBeNull();
        expect(vi.mocked(clientLog).mock.calls.filter(([e]) => e === 'dialog')).toHaveLength(1);
        act(() => popDialog(entry));
        act(() => { entry = pushDialog({ node: () => null, dismissible: true }); });
        expect(vi.mocked(clientLog).mock.calls.filter(([e]) => e === 'dialog')).toHaveLength(2);
        expect(vi.mocked(clientLog)).toHaveBeenLastCalledWith('dialog', { target: 'settings_error_toast', outcome: 'suppressed' });
    });

    it('the settings error toast offers "Report a problem" and opens the report dialog', () => {
        const onReport = vi.fn();
        const onClose = vi.fn();
        render(<SettingsErrorToast errorKey="settings.saveFailed" onReport={onReport} onClose={onClose} />);
        expect(screen.getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent))
            .toEqual([i18n.t('reportFlow.menu'), i18n.t('common.close')]);
        fireEvent.click(screen.getByRole('button', { name: i18n.t('reportFlow.menu') }));
        expect(onReport).toHaveBeenCalledTimes(1);
        expect(onClose).not.toHaveBeenCalled();
    });

    it('renders nothing without an error', () => {
        render(<SettingsErrorToast errorKey={null} onReport={vi.fn()} onClose={vi.fn()} />);
        expect(screen.queryByTestId('settings-error-toast')).toBeNull();
    });
});
