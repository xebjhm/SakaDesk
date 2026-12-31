import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import i18n from '../../i18n';
import { resetDialogStack } from '../../design/dialog/dialogStack';
import { SettingsModal } from './SettingsModal';
import type { AppSettings } from '../../features/messages/MessagesFeature';

// Settings opened while the saved settings are not loaded: the dialog says so instead of not opening.

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));
beforeAll(async () => { await i18n.changeLanguage('en'); });
beforeEach(() => {
    resetDialogStack();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, json: async () => ({}) }));
});

const saved: AppSettings = { output_dir: '/データ', auto_sync_enabled: true, sync_interval_minutes: 15, is_configured: true };

function dialogWith(appSettings: AppSettings | null, readFailed: boolean, onReadAgain = vi.fn()) {
    return (
        <SettingsModal appSettings={appSettings} readFailed={readFailed} onReadAgain={onReadAgain} outputDirInput=""
            onSelectFolder={() => {}} onSaveSettings={vi.fn().mockResolvedValue(true)} onClose={() => {}}
            activeService="hinatazaka46" onVerifyAndFix={() => {}} onDeepResync={() => {}} onReplayTour={() => {}} />
    );
}

describe('SettingsModal without settings', () => {
    it('a failed read is said, with a button that reads again and no controls', () => {
        const onReadAgain = vi.fn();
        render(dialogWith(null, true, onReadAgain));
        expect(screen.getByRole('dialog', { name: 'Settings' })).toBeInTheDocument();
        expect(screen.getByRole('alert')).toHaveTextContent(i18n.t('settings.readFailed'));
        expect(screen.queryByRole('switch')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: i18n.t('loading.retry') }));
        expect(onReadAgain).toHaveBeenCalledOnce();
    });

    it('a read still running shows no failure, and the controls follow once the settings are there', () => {
        const { rerender } = render(dialogWith(null, false));
        expect(screen.queryByRole('alert')).toBeNull();
        expect(screen.getByRole('status')).toBeInTheDocument();
        rerender(dialogWith(saved, false));
        expect(screen.getAllByRole('dialog', { name: 'Settings' })).toHaveLength(1);
        expect(screen.getAllByRole('switch').length).toBeGreaterThan(0);
    });
});
