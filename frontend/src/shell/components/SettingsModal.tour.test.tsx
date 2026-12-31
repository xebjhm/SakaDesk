import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '../../i18n';
import { SettingsModal } from './SettingsModal';

beforeAll(async () => { await i18n.changeLanguage('en'); });

describe('SettingsModal feature tour', () => {
    beforeEach(() => { vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, json: async () => ({}) })); });
    afterEach(() => { vi.unstubAllGlobals(); });

    it('has a row on the General tab whose button closes Settings, then asks for the tour', async () => {
        const calls: string[] = [];
        render(
            <SettingsModal
                appSettings={{ output_dir: '/out', auto_sync_enabled: false, sync_interval_minutes: 30, is_configured: true }}
                outputDirInput="/out"
                onSelectFolder={() => {}}
                onSaveSettings={vi.fn().mockResolvedValue(true)}
                onClose={() => calls.push('close')}
                activeService="hinatazaka46"
                onVerifyAndFix={() => {}}
                onDeepResync={() => {}}
                onReplayTour={() => calls.push('replay')}
            />,
        );
        expect(screen.getByRole('heading', { name: 'Feature tour' })).toBeInTheDocument();
        const button = screen.getByRole('button', { name: 'Watch again' });
        expect(button).toHaveAccessibleDescription('A short walk through where things are.');
        await userEvent.click(button);
        expect(calls).toEqual(['close', 'replay']);
    });
});
