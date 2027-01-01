import React, { useEffect, useState } from 'react';
import { FolderX } from 'lucide-react';
import { useTranslation } from '../../i18n';
import { Button, Modal } from '../../design/primitives';
import { clientLog } from '../../utils/clientLog';
import { shortenPath } from '../outputFolder';
import type { FolderChange } from '../hooks/useSettings';
import { GateQuietRow, type QuitState } from './GateQuietRow';

export interface FolderMissingScreenProps {
    /** The configured output folder. */
    folder: string;
    /** i18n key of why the last choice of another folder did not work; null when none. */
    errorKey?: string | null;
    /** Reads the status again; resolves once it is answered. The screen goes when the folder is back. */
    onRetry: () => Promise<void>;
    /** Opens the folder picker, saves the choice and reads the status again. */
    onChangeFolder: () => Promise<FolderChange>;
    onReport: () => void;
    quit: QuitState;
    onQuit: () => void;
}

/**
 * The configured output folder cannot be found (an unplugged drive, a folder that was moved or
 * deleted): a brand dialog that is not dismissible, as nothing can be read or saved without it.
 * Each press of Retry and of "choose another folder" leaves one `gate_action` breadcrumb, and its
 * `outcome` another (a Retry only when the folder is still missing). Never the path.
 */
export const FolderMissingScreen: React.FC<FolderMissingScreenProps> = ({ folder, errorKey = null, onRetry, onChangeFolder, onReport, quit, onQuit }) => {
    const { t } = useTranslation();
    const [busy, setBusy] = useState<'retry' | 'change' | null>(null);
    const [stillMissing, setStillMissing] = useState(false);
    // In an effect: it runs only if the screen is still here after the answer.
    useEffect(() => {
        if (stillMissing) clientLog('gate_action', { action: 'retry', outcome: 'still_missing' });
    }, [stillMissing]);

    const retry = async () => {
        clientLog('gate_action', { action: 'retry' });
        setBusy('retry');
        // Gone while the request is out, so the same line is announced again.
        setStillMissing(false);
        await onRetry();
        setBusy(null);
        setStillMissing(true);
    };
    const change = async () => {
        clientLog('gate_action', { action: 'change_folder' });
        setBusy('change');
        setStillMissing(false);
        const outcome = await onChangeFolder();
        clientLog('gate_action', { action: 'change_folder', outcome });
        setBusy(null);
    };
    const heldBy = (other: 'retry' | 'change') => (busy === other ? t('sync.pleaseWait') : undefined);

    return (
        <Modal
            isOpen
            onClose={() => {}}
            scope="brand"
            title={t('folderMissing.title')}
            icon={<FolderX />}
            dismissible={false}
            logId="folder_missing"
            className="max-w-lg"
            bodyClassName="flex flex-col gap-3"
            footer={
                <div className="flex w-full flex-col gap-3">
                    <div className="flex flex-wrap items-center justify-end gap-2">
                        <Button variant="ghost" onClick={onReport}>{t('reportFlow.menu')}</Button>
                        <Button variant="secondary" loading={busy === 'change'} disabledReason={heldBy('retry')} onClick={() => void change()}>{t('folderMissing.change')}</Button>
                        <Button variant="primary" loading={busy === 'retry'} disabledReason={heldBy('change')} onClick={() => void retry()}>{t('common.retry')}</Button>
                    </div>
                    <GateQuietRow quit={quit} onQuit={onQuit} />
                </div>
            }
        >
            <p title={folder} className="break-words text-body text-secondary">{t('folderMissing.body', { folder: shortenPath(folder) })}</p>
            <p className="text-small text-muted">{t('folderMissing.changeHint')}</p>
            <p aria-live="polite" className="text-small text-secondary">{stillMissing && t('folderMissing.stillMissing')}</p>
            {errorKey && <p role="alert" className="text-small text-status-danger">{t(errorKey)}</p>}
        </Modal>
    );
};
