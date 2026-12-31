import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { SettingsModal } from './SettingsModal';
import type { AppSettings } from '../../features/messages/MessagesFeature';

const base: AppSettings = {
    output_dir: '/out', auto_sync_enabled: false, sync_interval_minutes: 30, is_configured: true,
};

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

const zoomSelect = () => screen.getByRole('combobox', { name: 'Interface size' }) as HTMLSelectElement;

describe('SettingsModal interface size', () => {
    beforeEach(() => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, json: async () => ({}) }));
    });
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('sits on the General tab and says Ctrl + mouse wheel changes it too', () => {
        renderModal();
        expect(zoomSelect()).toBeInTheDocument();
        expect(screen.getByText('Makes text, pictures and controls larger or smaller. Ctrl + mouse wheel changes it too.')).toBeInTheDocument();
    });

    it('offers 80 % to 150 % and shows 100 % until set', () => {
        renderModal();
        const options = within(zoomSelect()).getAllByRole('option').map((o) => (o as HTMLOptionElement).value);
        expect(options).toEqual(['80', '90', '100', '110', '125', '150']);
        expect(zoomSelect().value).toBe('100');
        expect(within(zoomSelect()).getByRole('option', { name: '125%' })).toBeInTheDocument();
    });

    it('shows the saved size', () => {
        renderModal({ ...base, ui_zoom: 125 });
        expect(zoomSelect().value).toBe('125');
    });

    it('saves a new size at once', () => {
        const save = renderModal();
        fireEvent.change(zoomSelect(), { target: { value: '110' } });
        expect(save).toHaveBeenCalledWith({ ui_zoom: 110 });
    });

    it('reset to defaults goes back to 100 %', async () => {
        const save = renderModal({ ...base, ui_zoom: 150 });
        fireEvent.click(screen.getByText('Reset to defaults'));
        const confirm = await screen.findByRole('dialog', { name: 'Reset to defaults' });
        fireEvent.click(within(confirm).getByRole('button', { name: 'Confirm' }));
        await vi.waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ ui_zoom: 100 })));
    });
});
