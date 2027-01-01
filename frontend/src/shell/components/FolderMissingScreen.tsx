import React, { useEffect, useRef, useState } from 'react';
import { FolderX } from 'lucide-react';
import { useTranslation } from '../../i18n';
import { Button, Modal } from '../../design/primitives';
import { clientLog } from '../../utils/clientLog';
import { missingFolderErrorKey, shortenPath } from '../outputFolder';
import type { StatusRead } from '../hooks/useFirstSyncGate';
import type { FolderChange } from '../hooks/useSettings';
import { GateQuietRow, type QuitState } from './GateQuietRow';

export interface FolderMissingScreenProps {
    /** The configured output folder; it changes as soon as another choice is saved. */
    folder: string;
    /** i18n key of why the last choice of another folder did not work; null when none. */
    errorKey?: string | null;
    /** Reads the status again; resolves once it is answered or has failed. The screen goes when the folder is there. */
    onRetry: () => Promise<StatusRead>;
    /** Opens the folder picker and saves the choice; this screen then reads the status again. */
    onChangeFolder: () => Promise<FolderChange>;
    onReport: () => void;
    quit: QuitState;
    onQuit: () => void;
}

/**
 * The configured output folder cannot be found (an unplugged drive, a folder that was moved or
 * deleted): a brand dialog that is not dismissible, as nothing can be read or saved without it.
 * Each press of Retry and of "choose another folder" leaves one `gate_action` breadcrumb, and its
 * `outcome` another: what became of the choice, and after a status read that did not end this screen
 * whether the folder is still missing or the status could not be read. Never the path.
 *
 * A folder just chosen is not called unavailable before a status read has said so.
 */
export const FolderMissingScreen: React.FC<FolderMissingScreenProps> = ({ folder, errorKey = null, onRetry, onChangeFolder, onReport, quit, onQuit }) => {
    const { t } = useTranslation();
    const [busy, setBusy] = useState<'retry' | 'change' | null>(null);
    const [reading, setReading] = useState(false);
    /** What the last status read said, and the button that asked for it. */
    const [result, setResult] = useState<{ action: 'retry' | 'change_folder'; outcome: 'still_missing' | 'status_failed' } | null>(null);
    /** The folder a status has reported as missing. Another one was chosen here and is not checked yet. */
    const [missingFolder, setMissingFolder] = useState(folder);
    const unchecked = folder !== missingFolder;
    const folderRef = useRef(folder);
    folderRef.current = folder;
    // In an effect: it runs only if the screen is still here after the answer.
    useEffect(() => {
        if (result) clientLog('gate_action', { ...result });
    }, [result]);

    const readStatus = async (action: 'retry' | 'change_folder') => {
        setReading(true);
        const read = await onRetry();
        setReading(false);
        if (read === 'answered') setMissingFolder(folderRef.current);
        setResult({ action, outcome: read === 'answered' ? 'still_missing' : 'status_failed' });
    };
    const retry = async () => {
        clientLog('gate_action', { action: 'retry' });
        setBusy('retry');
        // Gone while the request is out, so the same line is announced again.
        setResult(null);
        await readStatus('retry');
        setBusy(null);
    };
    const change = async () => {
        clientLog('gate_action', { action: 'change_folder' });
        setBusy('change');
        setResult(null);
        const outcome = await onChangeFolder();
        clientLog('gate_action', { action: 'change_folder', outcome });
        if (outcome === 'saved') await readStatus('change_folder');
        setBusy(null);
    };
    let statusLine: string | null = null;
    if (unchecked && reading) statusLine = t('folderMissing.checking');
    else if (result) statusLine = t(result.outcome === 'still_missing' ? 'folderMissing.stillMissing' : 'folderMissing.checkFailed');
    const heldBy = (other: 'retry' | 'change') => (busy === other ? t('sync.pleaseWait') : undefined);

    return (
        <Modal
            isOpen
            onClose={() => {}}
            scope="brand"
            title={t(unchecked ? 'folderMissing.chosenTitle' : 'folderMissing.title')}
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
            {!unchecked && (
                <>
                    <p title={folder} className="break-words text-body text-secondary">{t('folderMissing.body', { folder: shortenPath(folder) })}</p>
                    <p className="text-small text-muted">{t('folderMissing.changeHint')}</p>
                </>
            )}
            <p aria-live="polite" className="text-small text-secondary">{statusLine}</p>
            {errorKey && <p role="alert" className="text-small text-status-danger">{t(missingFolderErrorKey(errorKey), { button: t('folderMissing.change') })}</p>}
        </Modal>
    );
};
