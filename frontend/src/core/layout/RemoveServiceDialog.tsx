// frontend/src/core/layout/RemoveServiceDialog.tsx
import React, { useRef } from 'react';
import { AlertTriangle } from 'lucide-react';
import { useTranslation } from '../../i18n';
import { Button, Modal } from '../../design/primitives';

interface RemoveServiceDialogProps {
    /** Display name of the group. */
    name: string;
    /** The question, or that the removal could not be confirmed (its button tries again). */
    step: 'confirm' | 'failed';
    /** The removal is running: the dialog stays open, its button loads and nothing closes it. */
    busy: boolean;
    onConfirm: () => void;
    onCancel: () => void;
}

/**
 * Asks before a group is removed and stays open until the answer is known. It looks like
 * `ConfirmDialog` (variant `warning`), which has no loading state.
 */
export const RemoveServiceDialog: React.FC<RemoveServiceDialogProps> = ({ name, step, busy, onConfirm, onCancel }) => {
    const { t } = useTranslation();
    const cancelRef = useRef<HTMLButtonElement>(null);
    const failed = step === 'failed';
    return (
        <Modal
            isOpen
            scope="brand"
            dismissible={!busy}
            onClose={onCancel}
            title={t(failed ? 'serviceRail.removeFailedTitle' : 'serviceRail.removeTitle', { name })}
            icon={
                <span className="flex h-8 w-8 items-center justify-center rounded-full border border-semantic-warning bg-semantic-warning-icon text-semantic-warning">
                    <AlertTriangle className="h-4 w-4" />
                </span>
            }
            logId="confirm"
            initialFocusRef={cancelRef}
            className="max-w-md"
            footer={
                <>
                    <Button ref={cancelRef} variant="secondary" disabledReason={busy ? t('sync.pleaseWait') : undefined} onClick={onCancel}>{t('common.cancel')}</Button>
                    <Button variant="warning" loading={busy} logTarget="remove_service" onClick={onConfirm}>
                        {t(failed ? 'common.retry' : 'serviceRail.removeConfirm')}
                    </Button>
                </>
            }
        >
            <p role={failed ? 'alert' : undefined} className="whitespace-pre-line break-words text-body text-secondary">
                {t(failed ? 'serviceRail.removeFailedMessage' : 'serviceRail.removeMessage', { name })}
            </p>
        </Modal>
    );
};
