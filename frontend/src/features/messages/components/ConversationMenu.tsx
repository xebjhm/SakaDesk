import React, { useMemo, useRef, useState } from 'react';
import { MoreVertical, Mail, Image, Calendar, Palette, Star, Eye } from 'lucide-react';
import type { Message, BackgroundSettings } from '../../../types';
import type { Letter } from '../letters';
import type { LettersStatus } from '../hooks/useRoomExtras';
import { SentLettersModal } from '../../../core/modals/SentLettersModal';
import { MediaGalleryModal } from '../../../core/media/MediaGalleryModal';
import type { GetMessageSender } from '../../../core/media/messageSender';
import { BackgroundModal } from '../../../core/modals/BackgroundModal';
import { FavoritesModal } from '../../../core/modals/FavoritesModal';
import { useAppStore } from '../../../store/appStore';
import { resizedAvatarUrl, type AvatarWidth } from '../mediaUrl';
import { useAvatarWidth } from '../hooks/useAvatarWidth';
import { useTranslation } from '../../../i18n';
import { cn } from '../../../utils/classnames';
import { IconButton, Menu, MenuItem } from '../../../design/primitives';

// Re-export for backward compatibility
export type { BackgroundSettings } from '../../../types';

interface ChatHeaderMenuProps {
    conversationPath: string;
    isGroupChat: boolean;
    messages: Message[];
    /** The room list's load state, shown by the media gallery (`loading` only before any message arrived). */
    messagesStatus?: 'loading' | 'error' | 'ready';
    /** Reload the room list (the media gallery's Retry). */
    onRetryMessages?: () => void;
    memberName: string;
    /** Full-size avatar URL; the media gallery and favourites get resized variants for their small avatars. */
    memberAvatar?: string;
    /**
     * Group rooms: each message's own sender (full-size avatar) and member folder, for the gallery
     * and the favourites. Not used in a 1:1 room, where `memberName` / `memberAvatar` and
     * `conversationPath` are the sender's.
     */
    getSender?: GetMessageSender;
    getMemberPath?: (message: Message) => string | undefined;
    activeService?: string; // Service ID for API calls
    /** Opens the date-search calendar (owned by MessagesFeature; the date pills open it too). */
    onOpenCalendar: () => void;
    onBackgroundChange?: (settings: BackgroundSettings) => void;
    /** Takes a message's favourite away (the Favourites dialog). */
    onRemoveFavorite?: (messageId: number) => void;
    /** The room's sent letters (the timeline's list), for the overview. */
    letters: readonly Letter[];
    /** Whether the letters are loading, loaded or unavailable (the overview says so). */
    lettersStatus: LettersStatus;
    /** Jumps the chat to a letter chosen in the overview. */
    onJumpToLetter: (id: number) => void;
    /** True on a light header (Sakurazaka): neutral hover on the sheet; otherwise the glass over the gradient. */
    light?: boolean;
    /** Unread messages in the room; 0 keeps "Reveal all unread" focusable with a reason. */
    unreadCount?: number;
    /** Opens the reveal-all confirm (MessagesFeature's ConfirmDialog). */
    onRevealAll?: () => void;
}

type ModalType = 'letters' | 'media' | 'calendar' | 'background' | 'favorites' | null;

/** `getSender` with its avatars resized to `width`; undefined stays undefined. */
function withAvatarWidth(getSender: GetMessageSender | undefined, width: AvatarWidth): GetMessageSender | undefined {
    if (!getSender) return undefined;
    return (message) => {
        const { name, avatar } = getSender(message);
        return { name, avatar: resizedAvatarUrl(avatar, width) };
    };
}

export const ConversationMenu: React.FC<ChatHeaderMenuProps> = ({
    conversationPath,
    isGroupChat,
    messages,
    messagesStatus = 'ready',
    onRetryMessages,
    memberName,
    memberAvatar,
    getSender,
    getMemberPath,
    letters,
    lettersStatus,
    onJumpToLetter,
    activeService,
    onOpenCalendar,
    onBackgroundChange,
    onRemoveFavorite,
    light = false,
    unreadCount = 0,
    onRevealAll,
}) => {
    const { t } = useTranslation();
    const [showMenu, setShowMenu] = useState(false);
    const [activeModal, setActiveModal] = useState<ModalType>(null);
    // Not remounted on a room change: the menu and its dialogs belong to the room they were opened in.
    const [menuRoom, setMenuRoom] = useState(conversationPath);
    if (menuRoom !== conversationPath) {
        setMenuRoom(conversationPath);
        setShowMenu(false);
        setActiveModal(null);
    }
    // Resized variants matched to the screen: the gallery's voice rows draw the avatar at 48 CSS px,
    // the favourites cards at 40 CSS px.
    const galleryAvatarPx = useAvatarWidth(48);
    const favoritesAvatarPx = useAvatarWidth(40);
    const galleryAvatar = resizedAvatarUrl(memberAvatar, galleryAvatarPx);
    const favoritesAvatar = resizedAvatarUrl(memberAvatar, favoritesAvatarPx);
    const senderSource = isGroupChat ? getSender : undefined;
    const gallerySender = useMemo(() => withAvatarWidth(senderSource, galleryAvatarPx), [senderSource, galleryAvatarPx]);
    const favoritesSender = useMemo(() => withAvatarWidth(senderSource, favoritesAvatarPx), [senderSource, favoritesAvatarPx]);

    const triggerRef = useRef<HTMLButtonElement>(null);
    const setTargetMessageId = useAppStore((state) => state.setTargetMessageId);

    const handleJumpToMessage = (messageId: number) => {
        setActiveModal(null);
        setShowMenu(false);
        setTargetMessageId(messageId);
    };

    const menuItems = [
        { id: 'calendar' as ModalType, icon: Calendar, label: t('conversationMenu.dateSearch'), blockedReason: undefined },
        { id: 'favorites' as ModalType, icon: Star, label: t('conversationMenu.favorites'), blockedReason: undefined },
        { id: 'media' as ModalType, icon: Image, label: t('conversationMenu.media'), blockedReason: undefined },
        { id: 'background' as ModalType, icon: Palette, label: t('conversationMenu.background'), blockedReason: undefined },
        {
            id: 'letters' as ModalType, icon: Mail, label: t('conversationMenu.sentLetters'),
            blockedReason: isGroupChat ? t('conversationMenu.sentLettersGroupChat') : undefined,
        },
    ];

    const handleMenuItemClick = (modalType: ModalType) => {
        setShowMenu(false);
        if (modalType === 'calendar') {
            onOpenCalendar();
            return;
        }
        setActiveModal(modalType);
    };

    return (
        <>
            {/* Three-dot menu button */}
            <div className="relative">
                <IconButton
                    ref={triggerRef}
                    data-tour="chat_menu"
                    className={cn(
                        'h-9 w-9 text-current hover:text-current focus-visible:ring-expressive-header-focus focus-visible:ring-offset-0',
                        light ? 'hover:bg-sunken aria-expanded:bg-sunken' : 'hover:bg-header-glass aria-expanded:bg-header-glass',
                    )}
                    aria-label={t('common.moreOptions')}
                    title={t('common.moreOptions')}
                    aria-haspopup="menu"
                    aria-expanded={showMenu}
                    icon={<MoreVertical className="h-5 w-5" />}
                    onClick={() => setShowMenu((s) => !s)}
                />
                {showMenu && (
                    <Menu
                        aria-label={t('common.moreOptions')}
                        onClose={() => setShowMenu(false)}
                        returnFocusRef={triggerRef}
                        ignoreRefs={[triggerRef]}
                        className="absolute right-0 top-full mt-1 w-48"
                    >
                        {menuItems.map((item) => (
                            <MenuItem
                                key={item.id}
                                // Pre-D2: the menu's icons carry the group accent.
                                icon={<item.icon className="h-4 w-4 text-accent" />}
                                disabledReason={item.blockedReason}
                                logTarget={item.id === 'letters' ? 'sent_letters' : undefined}
                                onClick={() => handleMenuItemClick(item.id)}
                            >
                                {item.label}
                            </MenuItem>
                        ))}
                        {onRevealAll && (
                            <MenuItem
                                // Neutral (R-e): the accents of the items above are grandfathered (DESIGN_SYSTEM §4).
                                icon={<Eye className="h-4 w-4 text-secondary" />}
                                disabledReason={unreadCount === 0 ? t('conversationMenu.revealAllNone') : undefined}
                                logTarget="reveal_all"
                                onClick={() => {
                                    setShowMenu(false);
                                    onRevealAll();
                                }}
                            >
                                {t('conversationMenu.revealAll')}
                            </MenuItem>
                        )}
                    </Menu>
                )}
            </div>

            {/* Modals */}
            <SentLettersModal
                isOpen={activeModal === 'letters'}
                onClose={() => setActiveModal(null)}
                letters={letters}
                status={lettersStatus}
                onSelectLetter={onJumpToLetter}
            />

            <MediaGalleryModal
                isOpen={activeModal === 'media'}
                onClose={() => setActiveModal(null)}
                messages={messages}
                listStatus={messagesStatus}
                onRetryList={onRetryMessages}
                memberName={memberName}
                memberAvatar={galleryAvatar}
                serviceId={activeService}
                memberPath={conversationPath}
                getSender={gallerySender}
                getMemberPath={isGroupChat ? getMemberPath : undefined}
                onSourceJump={handleJumpToMessage}
            />

            <BackgroundModal
                isOpen={activeModal === 'background'}
                onClose={() => setActiveModal(null)}
                conversationPath={conversationPath}
                onSettingsChange={(settings) => {
                    onBackgroundChange?.(settings);
                }}
            />

            <FavoritesModal
                isOpen={activeModal === 'favorites'}
                onClose={() => setActiveModal(null)}
                messages={messages}
                listStatus={messagesStatus}
                onRetryList={onRetryMessages}
                memberName={memberName}
                memberAvatar={favoritesAvatar}
                getSender={favoritesSender}
                serviceId={activeService}
                getMemberPath={isGroupChat ? getMemberPath : () => conversationPath}
                onJumpToMessage={handleJumpToMessage}
                onRemoveFavorite={onRemoveFavorite}
            />
        </>
    );
};
