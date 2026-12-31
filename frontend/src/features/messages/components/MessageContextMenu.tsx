import React from 'react';
import { Copy, Languages, Star } from 'lucide-react';
import { cn } from '../../../utils/classnames';
import { useTranslation } from '../../../i18n';
import { Menu, MenuItem } from '../../../design/primitives';
import { ViewInChatIcon } from '../../../core/common/ViewInChatButton';

interface MessageContextMenuProps {
    x: number;
    y: number;
    /** With `onToggleFavorite`: the favourite item's state. */
    isFavorite?: boolean;
    /** Omitted: no favourite item (a read-only surface). */
    onToggleFavorite?: () => void;
    /** Given: a "Copy text" item (there is text to copy). */
    onCopyText?: () => void;
    /** Given: a "Copy translation" item (a translation is shown). */
    onCopyTranslation?: () => void;
    /** Given: a "View in chat" item. */
    onJump?: () => void;
    onClose: () => void;
}

const ROW_HEIGHT = 40;

/**
 * The one right-click menu of a message, wherever it is shown: the chat (favourite, copy), a
 * read-only message in Memories (copy, view in chat) and any marked message text (copy). It
 * draws only the items it is given handlers for; with none it draws nothing.
 */
export const MessageContextMenu: React.FC<MessageContextMenuProps> = ({
    x, y, isFavorite = false, onToggleFavorite, onCopyText, onCopyTranslation, onJump, onClose,
}) => {
    const { t } = useTranslation();
    const count = [onToggleFavorite, onCopyText, onCopyTranslation, onJump].filter(Boolean).length;
    if (count === 0) return null;
    const run = (action: () => void) => () => { action(); onClose(); };
    return (
        <Menu aria-label={t('messageList.messageActions')} onClose={onClose} point={{ x, y }} estimatedSize={{ width: 200, height: count * ROW_HEIGHT + 8 }}>
            {onToggleFavorite && (
                <MenuItem
                    icon={<Star className={cn('h-4 w-4', isFavorite ? 'fill-current text-semantic-star drop-shadow-sm' : 'text-muted')} />}
                    onClick={run(onToggleFavorite)}
                >
                    {isFavorite ? t('favorites.removeFromFavorites') : t('favorites.addToFavorites')}
                </MenuItem>
            )}
            {onCopyText && (
                <MenuItem icon={<Copy className="h-4 w-4 text-muted" />} onClick={run(onCopyText)}>
                    {t('messageList.copyText')}
                </MenuItem>
            )}
            {onCopyTranslation && (
                <MenuItem icon={<Languages className="h-4 w-4 text-muted" />} onClick={run(onCopyTranslation)}>
                    {t('messageList.copyTranslation')}
                </MenuItem>
            )}
            {onJump && (
                <MenuItem icon={<ViewInChatIcon className="h-4 w-4 text-muted" />} onClick={run(onJump)}>
                    {t('memories.common.jumpToChat')}
                </MenuItem>
            )}
        </Menu>
    );
};
