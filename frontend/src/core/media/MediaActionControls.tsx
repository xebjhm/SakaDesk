import React from 'react';
import { Copy, Download } from 'lucide-react';
import { useTranslation } from '../../i18n';
import { cn } from '../../utils/classnames';
import { Button, IconButton, LiveRegion, MenuItem, type ButtonProps, type IconButtonProps } from '../../design/primitives';
import { InlineToast } from '../common/InlineToast';
import type { MediaActions } from './useMediaActions';

interface MediaActionToastProps {
    /** `MediaActions.toastMessage`. */
    message: string | null;
    /**
     * `top` (default): at the top centre of the viewer or player it is rendered in (a positioned
     * box), as a larger pill. `inline`: in the flow, centred under what is above it (a voice card).
     */
    placement?: 'top' | 'inline';
}

/**
 * The copy result of `useMediaActions` / `useClipboardShortcut`. The visible text is hidden from
 * assistive tech; the message is announced through the app's live region (`useInlineToast`
 * announces it when it is shown, and `LiveRegion` again for the place it is drawn in; the host
 * reads the two as one).
 */
export const MediaActionToast: React.FC<MediaActionToastProps> = ({ message, placement = 'top' }) => (
    <>
        <LiveRegion message={message ?? ''} />
        <InlineToast
            message={message}
            className={placement === 'top' ? 'absolute left-1/2 top-4 z-20 -translate-x-1/2 rounded-pill px-4 py-2 text-small' : 'mx-auto mt-2'}
        />
    </>
);

interface MediaDownloadButtonProps {
    /** `MediaActions.download`. */
    onDownload: () => void;
    /** `overlay` over a dark viewer (default), `ghost` in a dialog footer. */
    variant?: ButtonProps['variant'];
    className?: string;
}

/** The Download button of a viewer. The caller shows it only while `MediaActions.active`. */
export const MediaDownloadButton: React.FC<MediaDownloadButtonProps> = ({ onDownload, variant = 'overlay', className }) => {
    const { t } = useTranslation();
    return (
        <Button variant={variant} size="sm" className={cn(className)} onClick={onDownload}>
            <Download className="h-4 w-4" />
            {t('common.download')}
        </Button>
    );
};

interface MediaActionIconButtonsProps {
    actions: Pick<MediaActions, 'download' | 'copy'>;
    /** `overlay` on a dark viewer surface; default the icon button's own. */
    variant?: IconButtonProps['variant'];
}

/** Download and Copy as icon buttons (a compact bar). The caller shows them only while `MediaActions.active`. */
export const MediaActionIconButtons: React.FC<MediaActionIconButtonsProps> = ({ actions, variant }) => {
    const { t } = useTranslation();
    return (
        <>
            <IconButton variant={variant} aria-label={t('common.download')} title={t('common.download')} icon={<Download />} onClick={actions.download} />
            <IconButton variant={variant} aria-label={t('common.copy')} title={t('common.copy')} icon={<Copy />} onClick={actions.copy} />
        </>
    );
};

interface MediaActionMenuItemsProps {
    actions: Pick<MediaActions, 'download' | 'copy'>;
    /** Runs after either item (the menu closes). */
    onDone?: () => void;
}

/** The Download and Copy items of a player's "⋯" menu. The caller shows them only while `MediaActions.active`. */
export const MediaActionMenuItems: React.FC<MediaActionMenuItemsProps> = ({ actions, onDone }) => {
    const { t } = useTranslation();
    return (
        <>
            <MenuItem icon={<Download className="h-4 w-4" />} onClick={() => { actions.download(); onDone?.(); }}>{t('common.download')}</MenuItem>
            <MenuItem icon={<Copy className="h-4 w-4" />} onClick={() => { actions.copy(); onDone?.(); }}>{t('common.copy')}</MenuItem>
        </>
    );
};
