import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '../../i18n';
import { clientLog } from '../../utils/clientLog';
import { shortenPath } from '../outputFolder';
import type { FolderChange } from '../hooks/useSettings';
import { FolderMissingScreen, type FolderMissingScreenProps } from './FolderMissingScreen';

vi.mock('../../utils/clientLog', async (orig) => ({ ...(await orig<typeof import('../../utils/clientLog')>()), clientLog: vi.fn() }));

const FOLDER = 'E:\\バックアップ🌸';
const mount = (props: Partial<FolderMissingScreenProps> = {}) => {
    const all: FolderMissingScreenProps = {
        folder: FOLDER, onRetry: vi.fn(async () => {}), onChangeFolder: vi.fn(async (): Promise<FolderChange> => 'not_picked'),
        onReport: vi.fn(), quit: 'idle', onQuit: vi.fn(), ...props,
    };
    return { ...render(<FolderMissingScreen {...all} />), props: all };
};
const button = (key: string) => screen.getByRole('button', { name: i18n.t(key) });

beforeEach(async () => {
    await i18n.changeLanguage('en');
    vi.mocked(clientLog).mockClear();
});

describe('FolderMissingScreen', () => {
    it('names the folder, offers the ways forward and cannot be dismissed', async () => {
        const { props } = mount();
        const dialog = screen.getByRole('dialog', { name: i18n.t('folderMissing.title') });
        expect(dialog).toHaveAttribute('data-scope', 'brand');
        expect(screen.getByText(i18n.t('folderMissing.body', { folder: FOLDER }))).toHaveAttribute('title', FOLDER);
        expect(screen.getByText(i18n.t('folderMissing.changeHint'))).toBeInTheDocument();
        await userEvent.keyboard('{Escape}');
        expect(dialog).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: i18n.t('common.close') })).toBeNull();
        await userEvent.click(button('reportFlow.menu'));
        await userEvent.click(button('sync.gate.quit'));
        expect(props.onReport).toHaveBeenCalledTimes(1);
        expect(props.onQuit).toHaveBeenCalledTimes(1);
    });

    it('a long path loses its middle; the whole of it is in the tooltip', () => {
        const folder = `E:\\${'長いフォルダ名'.repeat(12)}\\SakaDesk`;
        mount({ folder });
        expect(screen.getByText(i18n.t('folderMissing.body', { folder: shortenPath(folder) }))).toHaveAttribute('title', folder);
    });

    it('Retry is busy until it is answered, then says softly that the folder is still missing', async () => {
        let answer = () => {};
        mount({ onRetry: () => new Promise<void>((resolve) => { answer = resolve; }) });
        await userEvent.click(button('common.retry'));
        expect(button('common.retry')).toHaveAttribute('aria-busy', 'true');
        expect(button('folderMissing.change')).toHaveAttribute('aria-disabled', 'true');
        expect(screen.queryByText(i18n.t('folderMissing.stillMissing'))).toBeNull();
        await act(async () => { answer(); });
        expect(screen.getByText(i18n.t('folderMissing.stillMissing'))).toHaveAttribute('aria-live', 'polite');
        expect(button('common.retry')).not.toHaveAttribute('aria-busy');
        expect(vi.mocked(clientLog).mock.calls.filter(([event]) => event === 'gate_action')).toEqual([
            ['gate_action', { action: 'retry' }],
            ['gate_action', { action: 'retry', outcome: 'still_missing' }],
        ]);
    });

    it('a choice that did not work shows its reason; nothing logged holds the path', async () => {
        mount({ errorKey: 'settings.outputDirError.root', onChangeFolder: async () => 'refused' });
        expect(screen.getByRole('alert')).toHaveTextContent(i18n.t('settings.outputDirError.root'));
        await userEvent.click(button('folderMissing.change'));
        await waitFor(() => expect(clientLog).toHaveBeenCalledWith('gate_action', { action: 'change_folder', outcome: 'refused' }));
        expect(JSON.stringify(vi.mocked(clientLog).mock.calls)).not.toContain('バックアップ');
    });
});
