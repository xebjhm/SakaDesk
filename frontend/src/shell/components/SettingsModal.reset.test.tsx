import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { SettingsModal } from './SettingsModal';
import { setStoredAiConfig } from './aiConfigCache';
import i18n from '../../i18n';
import { useAppStore } from '../../store/appStore';
import type { AppSettings } from '../../features/messages/MessagesFeature';

const settings: AppSettings = {
    output_dir: '/out', auto_sync_enabled: false, sync_interval_minutes: 30, is_configured: true,
    incoming_call_enabled: false,
    close_to_tray: false,
    autostart: true,
};

function renderModal(onSaveSettings = vi.fn().mockResolvedValue(true), appSettings = settings) {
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

describe('SettingsModal reset to defaults', () => {
    beforeEach(() => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, json: async () => ({}) }));
    });

    it('turns the incoming call setting back on', async () => {
        const save = renderModal();
        fireEvent.click(screen.getByText('Reset to defaults'));
        const confirm = await screen.findByRole('dialog', { name: 'Reset to defaults' });
        fireEvent.click(within(confirm).getByRole('button', { name: 'Confirm' }));
        await waitFor(() => expect(save).toHaveBeenCalled());
        expect(save).toHaveBeenCalledWith(expect.objectContaining({ incoming_call_enabled: true, auto_sync_enabled: true }));
    });

    it('turns the background call popup back on', async () => {
        const save = renderModal(undefined, { ...settings, call_popup_enabled: false });
        fireEvent.click(screen.getByText('Reset to defaults'));
        const confirm = await screen.findByRole('dialog', { name: 'Reset to defaults' });
        fireEvent.click(within(confirm).getByRole('button', { name: 'Confirm' }));
        await waitFor(() => expect(save).toHaveBeenCalled());
        expect(save).toHaveBeenCalledWith(expect.objectContaining({ call_popup_enabled: true }));
    });

    it('a loaded setting without the field reads as on and toggles off', () => {
        const { incoming_call_enabled: _omit, ...withoutField } = settings;
        void _omit;
        const save = renderModal(undefined, withoutField);
        const toggle = screen.getByRole('switch', { name: 'Incoming calls' });
        expect(toggle).toHaveAttribute('aria-checked', 'true');
        fireEvent.click(toggle);
        expect(save).toHaveBeenCalledWith({ incoming_call_enabled: false });
    });

    it('restores the tray settings: close to tray on, autostart off', async () => {
        const save = renderModal();
        fireEvent.click(screen.getByText('Reset to defaults'));
        const confirm = await screen.findByRole('dialog', { name: 'Reset to defaults' });
        fireEvent.click(within(confirm).getByRole('button', { name: 'Confirm' }));
        await waitFor(() => expect(save).toHaveBeenCalled());
        expect(save).toHaveBeenCalledWith(expect.objectContaining({ close_to_tray: true, autostart: false }));
    });

    it('shows the tray switches from the saved values and toggles them', () => {
        const save = renderModal();
        const closeToTray = screen.getByRole('switch', { name: 'Keep running in the tray when closed' });
        const autostart = screen.getByRole('switch', { name: 'Start with Windows' });
        expect(closeToTray).toHaveAttribute('aria-checked', 'false');
        expect(autostart).toHaveAttribute('aria-checked', 'true');
        fireEvent.click(closeToTray);
        expect(save).toHaveBeenCalledWith({ close_to_tray: true });
        fireEvent.click(autostart);
        expect(save).toHaveBeenCalledWith({ autostart: false });
    });

    it('a loaded setting without the tray fields reads as close-to-tray on, autostart off', () => {
        const { close_to_tray: _c, autostart: _a, ...withoutFields } = settings;
        void _c;
        void _a;
        renderModal(undefined, withoutFields);
        expect(screen.getByRole('switch', { name: 'Keep running in the tray when closed' })).toHaveAttribute('aria-checked', 'true');
        expect(screen.getByRole('switch', { name: 'Start with Windows' })).toHaveAttribute('aria-checked', 'false');
    });
});

describe('SettingsModal reset is all or nothing', () => {
    /** The target language the fake backend has stored. */
    let storedTarget: string | null;

    beforeEach(() => {
        storedTarget = 'zh-TW';
        setStoredAiConfig(null);
        useAppStore.setState({
            selectedServices: [], transcriptionEnabled: false, translationEnabled: true, translationTargetLanguage: 'zh-TW',
        });
        vi.stubGlobal('fetch', vi.fn(async (url: string) => {
            if (url === '/api/translation/config') {
                return { ok: true, json: async () => ({ provider: 'gemini', model: 'm1', has_api_key: true, api_key_masked: 'AIza...xQ', target_language: storedTarget }) };
            }
            if (url === '/api/translation/models') return { ok: true, json: async () => ({ gemini: [{ id: 'm1', label: 'Model 1' }] }) };
            return { ok: false, json: async () => ({}) };
        }));
    });
    afterEach(() => {
        setStoredAiConfig(null);
        useAppStore.setState({ transcriptionEnabled: true, translationEnabled: false, translationTargetLanguage: null });
        vi.unstubAllGlobals();
    });

    /** The settings save: accepted, it stores the target language with the rest, in one write. */
    const accepts = () => vi.fn().mockImplementation(async (updates: Partial<AppSettings>) => {
        if ('translation_target_language' in updates) storedTarget = updates.translation_target_language ?? null;
        return true;
    });
    const changingRequests = () => vi.mocked(fetch).mock.calls.filter(([url, init]) => init?.method === 'POST' && url !== '/api/client-log');

    async function reset() {
        fireEvent.click(screen.getByText('Reset to defaults'));
        const confirm = await screen.findByRole('dialog', { name: 'Reset to defaults' });
        fireEvent.click(within(confirm).getByRole('button', { name: 'Confirm' }));
    }
    const aiPrefs = () => {
        const { transcriptionEnabled, translationEnabled, translationTargetLanguage } = useAppStore.getState();
        return { transcriptionEnabled, translationEnabled, translationTargetLanguage };
    };
    const BEFORE = { transcriptionEnabled: false, translationEnabled: true, translationTargetLanguage: 'zh-TW' };

    it('is one save, target language included, so opening the AI tab does not bring it back', async () => {
        const save = renderModal(accepts());
        await reset();
        await waitFor(() => expect(aiPrefs()).toEqual({ transcriptionEnabled: true, translationEnabled: false, translationTargetLanguage: null }));
        expect(save).toHaveBeenCalledOnce();
        expect(changingRequests()).toEqual([]);
        expect(storedTarget).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'AI' }));
        await screen.findByLabelText('API Key');
        expect(useAppStore.getState().translationTargetLanguage).toBeNull();
    });

    it('done on the AI tab, the tab shows the stored result', async () => {
        renderModal(accepts());
        fireEvent.click(screen.getByRole('button', { name: 'AI' }));
        await screen.findByLabelText('API Key');
        expect(screen.getByLabelText('Target Language')).toHaveValue('zh-TW');
        await reset();
        await waitFor(() => expect(screen.getByRole('switch', { name: 'Translation' })).toHaveAttribute('aria-checked', 'false'));
        fireEvent.click(screen.getByRole('switch', { name: 'Translation' }));
        expect(screen.getByLabelText('Target Language')).toHaveValue('');
    });

    it('refused settings leave everything as it was, and the dialog says so', async () => {
        renderModal(vi.fn().mockResolvedValue(false));
        await reset();
        expect(await screen.findByText(i18n.t('settings.saveFailed'))).toBeInTheDocument();
        expect(changingRequests()).toEqual([]);
        expect(storedTarget).toBe('zh-TW');
        expect(aiPrefs()).toEqual(BEFORE);
    });

    it('covers the read status sent to the phone', async () => {
        const save = renderModal(undefined, { ...settings, sync_read_to_phone: true });
        await reset();
        await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ sync_read_to_phone: false })));
    });
});
