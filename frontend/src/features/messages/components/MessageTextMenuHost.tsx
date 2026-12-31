import React, { useEffect, useState } from 'react';
import { useTranslation } from '../../../i18n';
import { MediaActionToast } from '../../../core/media/MediaActionControls';
import { useInlineToast } from '../../../core/common/useInlineToast';
import { markedTextAt, onCopyTextRequest, requestCopyText, textToCopy, writeTextToClipboard } from '../../../core/common/copyText';
import { Z_INDEX } from '../../../constants/zIndex';
import { MessageContextMenu } from './MessageContextMenu';

/**
 * Mounted once, by the app shell. It owns the copy of message text for the whole app:
 * - it answers every `requestCopyText` (the clipboard write and the result toast);
 * - a right-click on marked message text (`MESSAGE_TEXT`) that no component has claimed opens the
 *   message menu with "Copy text". A chat bubble claims its own right-click (its menu has more
 *   items), so this covers every other surface that shows her words: Memories, favourites,
 *   letters, blog posts.
 * Copying text is for everyone; it does not need golden finger (media copy and download do).
 */
export const MessageTextMenuHost: React.FC = () => {
    const { t } = useTranslation();
    const { message, show } = useInlineToast();
    const [menu, setMenu] = useState<{ x: number; y: number; copy: { text: string; selection: boolean } } | null>(null);

    useEffect(() => onCopyTextRequest((request) => {
        void writeTextToClipboard(request).then((ok) => show(t(ok ? 'about.goldenFingerCopied' : 'about.goldenFingerCopyFailed')));
    }), [show, t]);

    useEffect(() => {
        const open = (e: MouseEvent) => {
            if (e.defaultPrevented) return;
            const holder = markedTextAt(e.target);
            if (!holder) return;
            e.preventDefault();
            // Read now: opening the menu moves focus, which may drop the selection.
            setMenu({ x: e.clientX, y: e.clientY, copy: textToCopy(holder) });
        };
        document.addEventListener('contextmenu', open);
        return () => document.removeEventListener('contextmenu', open);
    }, []);

    return (
        <>
            {menu && (
                <MessageContextMenu
                    x={menu.x}
                    y={menu.y}
                    onCopyText={() => requestCopyText({ ...menu.copy, surface: 'marked_text' })}
                    onClose={() => setMenu(null)}
                />
            )}
            {message && (
                <div className="pointer-events-none fixed inset-x-0 top-0 h-0" style={{ zIndex: Z_INDEX.TOAST }}>
                    <MediaActionToast message={message} />
                </div>
            )}
        </>
    );
};
