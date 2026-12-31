import React, { useState, useCallback, useEffect, useRef, useLayoutEffect } from 'react';
import type { Message } from '../../../types';
import { cn } from '../../../utils/classnames';
import { VoicePlayer } from '../../../core/media/VoicePlayer';
import { VideoPlayer } from '../../../core/media/VideoPlayer';
import { PhotoPlayer } from '../../../core/media/PhotoPlayer';
import { Video, MessageSquare, Volume2, Image as ImageIcon, Star } from 'lucide-react';
import { MessageContextMenu } from './MessageContextMenu';
import { useTranslation } from '../../../i18n';
import { TranscribeButton } from '../../../core/media/TranscribeButton';
import { TranscriptPanel } from '../../../core/media/TranscriptPanel';
import { useTranscription } from '../../../hooks/useTranscription';
import { useMessageTranslation } from '../../../hooks/useMessageTranslation';
import { logTranslationHidden, useFormerTranslationTarget, useTranslationTarget } from '../../../hooks/useTranslationTarget';
import { TranslateButton } from '../../../core/common/TranslateButton';
import { InlineTranslation } from '../../../core/common/InlineTranslation';
import { ROW_ACTION_BUTTON, ROW_ACTION_REVEAL, ViewInChatButton } from '../../../core/common/ViewInChatButton';
import { useAppStore } from '../../../store/appStore';
import { useJustBecame } from '../../../hooks/useJustBecame';
import { useInert } from '../../../hooks/useInert';
import { buildMediaUrl, CHAT_MEDIA_BOX, fitChatMedia, MEDIA_API_BASE, thumbnailUrl, type ChatMediaBox, type ThumbWidth } from '../mediaUrl';
import { groupTokens } from '../../../design/tokens';
import { serviceGroupId } from '../../../config/serviceGroup';
import { Avatar, SKELETON_PULSE, Spinner } from '../../../design/primitives';
import { useDelayedLoading } from '../../../design/loading';
import { openExternal } from '../../../utils/openExternal';
import { dateTimeFormat } from '../../../utils/intlCache';
import { MESSAGE_TEXT } from '../../../core/common/messageText';
import { markedTextAt, requestCopyText, textToCopy } from '../../../core/common/copyText';
import { replaceNickname } from '../utils/nickname';

interface MessageBubbleProps {
    message: Message;
    member_name: string;
    member_avatar?: string;
    api_base?: string;
    isUnread?: boolean;
    onReveal?: () => void;
    onLongPress?: () => void;
    onToggleFavorite?: (messageId: number, currentState: boolean) => void;
    /** The ★ as the user sees it (an unsaved or just-saved toggle); default `message.is_favorite`. */
    isFavorite?: boolean;
    onAvatarClick?: () => void;
    onMediaClick?: (mediaUrl: string, type: string, timestamp?: string) => void;
    service?: string;
    /** Relative path from output_dir to the member directory (for transcription API) */
    memberPath?: string;
    /** User's nickname for %%% placeholder replacement in translations */
    userNickname?: string;
    /** First message of a run (same sender, same day, ≤ 5 min apart): shows avatar, name and time. */
    runStart?: boolean;
    /** IANA zone for the time label (Memories passes `Asia/Tokyo`); default: the machine's local clock. */
    timeZone?: string;
    /** A keepsake view (Memories): no context menu, long-press or favourite actions. Translate and transcript still work with `memberPath`. */
    readOnly?: boolean;
    /**
     * Opt-in lazy loading for the picture (Memories' read-only day lists, which are not
     * virtualised). Default: the photo's own default (`eager` for a bubble), as in the chat.
     */
    mediaLoading?: 'lazy' | 'eager';
    /**
     * Opt-in: draw the picture from the thumbnail route at this width (`thumbnailUrl`), falling
     * back to the full file on error. The click still hands the full file to `onMediaClick`, so
     * the viewer shows it. Default: the full file, as in the chat.
     */
    mediaThumbWidth?: ThumbWidth;
    /**
     * The box photos and videos are fitted into: the chat passes `useChatMediaBox` (it grows with
     * the chat column). Default: the narrow 320 x 500 box.
     */
    mediaBox?: ChatMediaBox;
    /**
     * Given, the row offers "View in chat" (`ViewInChatButton`) in its trailing column, shown on
     * hover and on keyboard focus like the favourite button, for every kind of message. Not on a
     * sheltered bubble. Memories' read-only lists pass it; the chat itself does not.
     */
    onJump?: () => void;
}

/** `HH:MM` of `date` on the local clock, or in `timeZone` when given. */
function clockLabel(date: Date, timeZone: string | undefined): string {
    if (!timeZone) return `${date.getHours().toString().padStart(2, '0')}:${date.getMinutes().toString().padStart(2, '0')}`;
    if (Number.isNaN(date.getTime())) return '';
    return dateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone }).format(date);
}

const SHELTER_ICONS = {
    video: Video,
    text: MessageSquare,
    voice: Volume2,
    picture: ImageIcon,
};

type ShelterKind = 'picture' | 'video' | 'voice' | 'text';
/** Official unread shelters: `classic` = filled with a white icon, `light` = white with a coloured border and icon. */
const SHELTER_CLASSES: Record<ShelterKind, { classic: string; light: string }> = {
    picture: { classic: 'bg-group-shelter-picture text-inverse', light: 'border-2 border-group-shelter-picture bg-card text-group-shelter-picture' },
    video: { classic: 'bg-group-shelter-video text-inverse', light: 'border-2 border-group-shelter-video bg-card text-group-shelter-video' },
    voice: { classic: 'bg-group-shelter-voice text-inverse', light: 'border-2 border-group-shelter-voice bg-card text-group-shelter-voice' },
    text: { classic: 'bg-group-shelter-text text-inverse', light: 'border-2 border-group-shelter-text bg-card text-group-shelter-text' },
};
const shelterKind = (type: string): ShelterKind =>
    type === 'picture' || type === 'video' || type === 'voice' ? type : 'text';

interface ShelterOverlayProps {
    type: string;
    service?: string;
    /** The bubble's corner classes (the shelter covers the bubble exactly). */
    corners: string;
    /** Translated name, by kind ("Show unread photo"). */
    label: string;
    /** `viaKeyboard`: the click came from Enter or Space (a click event with `detail` 0). */
    onReveal: (viaKeyboard: boolean) => void;
    /** Long-press (reveal all) start / end. */
    onPressStart: () => void;
    onPressEnd: () => void;
}

/**
 * The official unread shelter over a hidden bubble. A native button, so Enter and Space reveal it
 * too (UI health #3); declared at module level, so a bubble re-render never remounts it.
 */
const ShelterOverlay: React.FC<ShelterOverlayProps> = ({ type, service, corners, label, onReveal, onPressStart, onPressEnd }) => {
    const kind = shelterKind(type);
    const Icon = SHELTER_ICONS[kind];
    const look = groupTokens[serviceGroupId(service ?? null)].official.shelterStyle;
    return (
        <button
            type="button"
            data-testid="unread-shelter"
            aria-label={label}
            className={cn(
                'absolute inset-0 z-10 flex cursor-pointer items-center justify-center transition-colors',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface',
                corners,
                SHELTER_CLASSES[kind][look],
            )}
            onClick={(e) => {
                e.stopPropagation();
                onReveal(e.detail === 0);
            }}
            onMouseDown={onPressStart}
            onMouseUp={onPressEnd}
            onMouseLeave={onPressEnd}
            onTouchStart={onPressStart}
            onTouchEnd={onPressEnd}
        >
            <Icon aria-hidden="true" className="h-8 w-8" />
        </button>
    );
};

// URL regex pattern for detecting links in text
const URL_REGEX = /(https?:\/\/[^\s<>"{}|\\^`[\]]+)/g;

// Media container: a box of unknown size is at least this tall.
const DEFAULT_MEDIA_HEIGHT = 200;

interface MediaContainerProps {
    message: Message;
    /** The box the media is fitted into (`chatMediaBoxFor` the chat column). */
    box: ChatMediaBox;
    isVideo?: boolean;
    /**
     * Picture only: the photo has not loaded yet. The box pulses (`SKELETON_PULSE` on `bg-sunken`);
     * under reduced motion, where the pulse stops, a labelled spinner shows from `reveal` instead.
     */
    pending?: boolean;
    children: React.ReactNode;
}

/**
 * Container for media that uses pre-calculated dimensions to prevent layout jitter.
 * Falls back to default dimensions if width/height not available.
 */
const MediaContainer: React.FC<MediaContainerProps> = ({ message, box, isVideo = false, pending = false, children }) => {
    const { t } = useTranslation();
    // After `reveal`, so a photo from the cache never flashes the spinner.
    const showSpinner = useDelayedLoading(pending);
    let containerStyle: React.CSSProperties = {
        minHeight: DEFAULT_MEDIA_HEIGHT,
    };

    // If dimensions are available, fit them in the box (keeping the shape, never enlarging)
    if (message.width && message.height) {
        const fitted = fitChatMedia(message.width, message.height, box);
        containerStyle = { width: fitted.width, height: fitted.height };
    }

    return (
        <div
            data-testid="bubble-media-box"
            className={cn(
                "relative rounded-sm overflow-hidden mb-2 flex items-center justify-center",
                isVideo ? "bg-viewer-stage" : pending ? cn("bg-sunken", SKELETON_PULSE) : "bg-elevated"
            )}
            style={containerStyle}
        >
            {children}
            {!isVideo && showSpinner && (
                // Only under reduced motion (the pulse is static there); its label then shows too.
                <div className="pointer-events-none absolute inset-0 hidden items-center justify-center motion-reduce:flex">
                    <Spinner size="sm" tone="muted" label={t('media.photoLoading')} />
                </div>
            )}
        </div>
    );
};

// Component to render text with clickable URLs; a click opens the browser (openExternal).
const LinkifiedText: React.FC<{ text: string }> = ({ text }) => {
    const parts = text.split(URL_REGEX);

    return (
        <>
            {parts.map((part, index) => {
                if (URL_REGEX.test(part)) {
                    // Reset regex lastIndex since we're using global flag
                    URL_REGEX.lastIndex = 0;
                    return (
                        <a
                            key={index}
                            href={part}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="break-all text-accent-strong hover:underline"
                            onClick={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                openExternal(part, 'message');
                            }}
                            onAuxClick={(e) => {
                                if (e.button !== 1) return;
                                e.preventDefault();
                                e.stopPropagation();
                                openExternal(part, 'message');
                            }}
                        >
                            {part}
                        </a>
                    );
                }
                return <span key={index}>{part}</span>;
            })}
        </>
    );
};

const MessageBubbleComponent: React.FC<MessageBubbleProps> = ({
    message,
    member_name,
    member_avatar,
    api_base = MEDIA_API_BASE,
    isUnread = false,
    onReveal,
    onLongPress,
    onToggleFavorite,
    isFavorite,
    onAvatarClick,
    onMediaClick,
    service,
    memberPath,
    userNickname,
    runStart = true,
    timeZone,
    readOnly = false,
    mediaLoading,
    mediaThumbWidth,
    mediaBox = CHAT_MEDIA_BOX,
    onJump,
}) => {
    const { t } = useTranslation();
    const starred = isFavorite ?? message.is_favorite;
    const time = clockLabel(new Date(message.timestamp), timeZone);
    // Card radius; the first bubble of a run keeps a small top-left corner.
    const bubbleCorners = cn('rounded-card', runStart && 'rounded-tl-tail');

    // Context menu state
    const [contextMenu, setContextMenu] = useState<{ x: number; y: number; copy?: { text: string; selection: boolean } } | null>(null);

    // Handle right-click to show context menu
    const handleContextMenu = useCallback((e: React.MouseEvent) => {
        e.preventDefault();
        // What "Copy text" would copy: the text under the pointer (her words, a translation, a
        // transcript line), else the message's own text. Read now: opening the menu moves focus,
        // which may drop the selection.
        const holder = markedTextAt(e.target) ?? e.currentTarget.querySelector('[data-message-text]');
        setContextMenu({ x: e.clientX, y: e.clientY, copy: holder ? textToCopy(holder) : undefined });
    }, []);

    // Handle long press for touch devices (favorites context menu)
    const [longPressTimerFavorite, setLongPressTimerFavorite] = useState<ReturnType<typeof setTimeout> | null>(null);

    const handleTouchStartFavorite = useCallback((e: React.TouchEvent) => {
        const touch = e.touches[0];
        const timer = setTimeout(() => {
            setContextMenu({ x: touch.clientX, y: touch.clientY });
        }, 600);
        setLongPressTimerFavorite(timer);
    }, []);

    const handleTouchEndFavorite = useCallback(() => {
        if (longPressTimerFavorite) {
            clearTimeout(longPressTimerFavorite);
            setLongPressTimerFavorite(null);
        }
    }, [longPressTimerFavorite]);

    const handleToggleFavorite = useCallback(() => {
        if (onToggleFavorite) {
            onToggleFavorite(message.id, starred);
        }
    }, [onToggleFavorite, message.id, starred]);

    // Encode path segments for special chars (spaces, CJK characters)
    // media_file is relative to service dir (e.g., "messages/62 谷川 紗良/.../voice/346492.m4a")
    // API expects full path from output dir (e.g., "櫻坂46/messages/62 谷川 紗良/.../voice/346492.m4a")
    const mediaUrl = message.media_file && service
        ? buildMediaUrl(service, message.media_file, api_base)
        : null;
    const pictureThumb = mediaUrl && mediaThumbWidth !== undefined ? thumbnailUrl(mediaUrl, mediaThumbWidth) : undefined;
    // The picture (message and shown src) that has loaded or failed: a new message in this bubble,
    // or a new src for the same one, loads again, so the box never sits blank without its pulse.
    const photoKey = `${message.id}|${pictureThumb ?? mediaUrl ?? ''}`;
    const [photoSettledKey, setPhotoSettledKey] = useState<string | null>(null);
    const photoPending = photoSettledKey !== photoKey;
    const settlePhoto = useCallback(() => setPhotoSettledKey(photoKey), [photoKey]);

    // Transcription — only active for voice and non-muted video messages
    const isTranscribable = message.type === 'voice' || (message.type === 'video' && !message.is_muted);
    const transcriptionEnabled = useAppStore(s => s.transcriptionEnabled);
    // Only a transcript that can show is asked for (UI health P-C3): transcription on, bubble revealed.
    const lookupTranscript = isTranscribable && transcriptionEnabled && !isUnread;
    const {
        transcription,
        state: transcriptionState,
        trigger: triggerTranscription,
        retrigger: retriggerTranscription,
        error: transcriptionError,
        notSaved: transcriptNotSaved,
    } = useTranscription(
        lookupTranscript ? service : undefined,
        lookupTranscript ? message.id : undefined,
        lookupTranscript ? memberPath : undefined,
    );

    // Feature toggles
    const translationEnabled = useAppStore(s => s.translationEnabled);
    const hasTranscriptFooter = transcriptionEnabled && isTranscribable && !isUnread;

    // Translation — active for messages with text content
    const hasTextContent = !!message.content && message.content.trim().length > 0;
    // Undefined when there is no target (a Japanese interface with no language chosen in Settings).
    const translationTargetLanguage = useTranslationTarget();
    // Translations stored before the interface language became the default stay visible.
    const formerTranslationTarget = useFormerTranslationTarget();
    // A revealed text message with translation on: where the Translate button and a translation go.
    const translatable = translationEnabled && hasTextContent && !isUnread;
    // With no target there is no button and no translation is shown, a stored one included.
    const canTranslate = translatable && !!translationTargetLanguage;
    useEffect(() => {
        if (translatable && !translationTargetLanguage) logTranslationHidden('message');
    }, [translatable, translationTargetLanguage]);
    const {
        translation,
        language: translationLanguage,
        state: translationState,
        trigger: triggerTranslation,
        retrigger: retriggerTranslation,
        error: translationError,
    } = useMessageTranslation({
        service: hasTextContent && !isUnread ? service : undefined,
        messageId: hasTextContent && !isUnread ? message.id : undefined,
        memberPath: hasTextContent && !isUnread ? memberPath : undefined,
        targetLanguage: translationTargetLanguage,
        storedLanguage: formerTranslationTarget,
        userNickname,
    });

    // Playback time sync between player and transcript panel
    const [playerTime, setPlayerTime] = useState(0);
    // `seq` grows with every click, so clicking the same transcript line again seeks again.
    const [seekTarget, setSeekTarget] = useState<{ time: number; seq: number } | undefined>(undefined);
    const handleTranscriptSeek = useCallback((time: number) => {
        setSeekTarget(prev => ({ time, seq: (prev?.seq ?? 0) + 1 }));
    }, []);

    // Auto-expand only on user-triggered completions (loading → done
    // transition). Prevents Virtuoso remounts from re-expanding cached
    // panels as messages scroll back into view.
    const transcriptionJustCompleted = useJustBecame(transcriptionState, 'done', 'loading');
    const translationJustCompleted = useJustBecame(translationState, 'done', 'loading');

    // Long press timer for shelter overlay - use ref to persist across renders
    const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const handleTouchStart = useCallback(() => {
        if (isUnread && onLongPress) {
            longPressTimerRef.current = setTimeout(onLongPress, 600);
        }
    }, [isUnread, onLongPress]);
    const handleTouchEnd = useCallback(() => {
        if (longPressTimerRef.current) {
            clearTimeout(longPressTimerRef.current);
            longPressTimerRef.current = null;
        }
    }, []);

    // A keyboard reveal unmounts the focused shelter button; focus then moves to the revealed bubble
    // (a mouse reveal never takes focus). The reveal lands within the click's own render, so the flag
    // is dropped one task later: a reveal that did not take effect must not pull focus when a later
    // reveal-all flips the bubble.
    const focusAfterReveal = useRef(false);
    const reveal = useCallback((viaKeyboard: boolean) => {
        focusAfterReveal.current = viaKeyboard;
        onReveal?.();
        if (viaKeyboard) setTimeout(() => { focusAfterReveal.current = false; }, 0);
    }, [onReveal]);
    // The hidden bubble's own controls and text leave the Tab order and the accessibility tree.
    const contentRef = useRef<HTMLDivElement>(null);
    useInert(contentRef, isUnread);
    useLayoutEffect(() => {
        if (isUnread || !focusAfterReveal.current) return;
        focusAfterReveal.current = false;
        const el = contentRef.current;
        if (!el) return;
        // Focusable only for this programmatic focus: a permanent tabindex would let a mouse click
        // focus every bubble (a later key press then draws the ring) and drop focus to <body> when
        // the clicked bubble scrolls out of the virtual list.
        el.setAttribute('tabindex', '-1');
        el.addEventListener('blur', () => el.removeAttribute('tabindex'), { once: true });
        el.focus({ preventScroll: true });
    }, [isUnread]);

    const favoriteStar = starred && (
        <Star className="h-3.5 w-3.5 shrink-0 fill-current text-semantic-star drop-shadow-sm" />
    );
    // The favourite button in the trailing column: shown, and only then clickable, while the pointer
    // is over the row or keyboard focus is in it (UI health A-K4). It calls the same handler as the
    // context menu. Not on a sheltered (inert) or keepsake bubble. Its name stays the same and
    // `aria-pressed` carries the state; the tooltip says what a press does.
    const starToggle = !readOnly && !isUnread && onToggleFavorite && (
        <button
            type="button"
            aria-pressed={starred}
            aria-label={t('messageList.favorite')}
            title={starred ? t('favorites.removeFromFavorites') : t('favorites.addToFavorites')}
            onClick={handleToggleFavorite}
            className={cn(ROW_ACTION_BUTTON, ROW_ACTION_REVEAL)}
        >
            <Star aria-hidden="true" className={cn('h-3.5 w-3.5', starred && 'fill-current text-semantic-star')} />
        </button>
    );
    // "View in chat" beside it, revealed the same way (the shared row action).
    // The row's menu copies her words (the selection, when some of this row is selected) and a
    // shown translation, for everyone. The app's one host does the copy and the toast.
    const menuCopy = contextMenu?.copy;
    const copyText = !isUnread && menuCopy?.text
        ? () => requestCopyText({ ...menuCopy, surface: 'message' })
        : undefined;
    const copyTranslation = canTranslate && translation
        ? () => requestCopyText({ text: userNickname ? replaceNickname(translation, userNickname) : translation, surface: 'translation', selection: false })
        : undefined;
    const jumpButton = !isUnread && onJump && <ViewInChatButton display="row" onJump={onJump} />;
    const translateButton = canTranslate && translationState !== 'done' && (
        <div className={cn(
            'transition-opacity duration-fast ease-standard',
            // Revealed on row hover and whenever the button (or the row) has keyboard focus
            translationState === 'loading' || translationState === 'error' ? 'opacity-100' : 'opacity-0 focus-within:opacity-100 group-hover/row:opacity-100 group-focus-within/row:opacity-100',
        )}>
            <TranslateButton
                state={translationState}
                onClick={triggerTranslation}
                error={translationError}
                iconOnly
            />
        </div>
    );

    return (
        <div
            // Feature-tour anchor: chat rows only, not the read-only keepsakes.
            data-tour={readOnly ? undefined : 'favorite'}
            className={cn('group/row relative flex gap-3', runStart ? 'pt-3' : 'pt-1')}
            onContextMenu={handleContextMenu}
            onTouchStart={readOnly ? undefined : handleTouchStartFavorite}
            onTouchEnd={readOnly ? undefined : handleTouchEndFavorite}
            onTouchCancel={readOnly ? undefined : handleTouchEndFavorite}
        >
            {/* Context Menu */}
            {contextMenu && (
                <MessageContextMenu
                    x={contextMenu.x}
                    y={contextMenu.y}
                    isFavorite={starred}
                    onToggleFavorite={readOnly ? undefined : handleToggleFavorite}
                    onCopyText={copyText}
                    onCopyTranslation={copyTranslation}
                    onJump={readOnly && !isUnread ? onJump : undefined}
                    onClose={() => setContextMenu(null)}
                />
            )}

            {/* Avatar column: the avatar shows once, at the top of a run */}
            <div className="w-10 shrink-0">
                {/* Only a clickable avatar (it opens a profile card) is a button; the room
                    author (member 0) gets no handler, so a plain, non-focusable span of the same box. */}
                {runStart && onAvatarClick && (
                    <button
                        type="button"
                        data-testid="message-avatar"
                        onClick={(e) => {
                            e.stopPropagation();
                            onAvatarClick();
                        }}
                        className="flex cursor-pointer rounded-pill transition-shadow duration-fast ease-standard hover:ring-2 hover:ring-accent-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
                    >
                        <Avatar src={member_avatar} name={member_name} size="md" />
                    </button>
                )}
                {runStart && !onAvatarClick && (
                    <span data-testid="message-avatar" className="flex rounded-pill">
                        <Avatar src={member_avatar} name={member_name} size="md" />
                    </span>
                )}
            </div>

            <div className="relative flex min-w-0 max-w-[min(80%,42rem)] flex-col">
                {/* Name, time and favorite star: once per run */}
                {runStart && (
                    <div className="mb-1 flex items-center gap-2">
                        <span lang="ja" className="text-small font-semibold text-accent-strong">{member_name}</span>
                        <time className="text-caption tabular-nums text-muted" dateTime={message.timestamp}>{time}</time>
                        {/* The button shows the star while it is up, so the header's fades. */}
                        {favoriteStar && (
                            <span className={cn('flex', starToggle && 'transition-opacity duration-fast ease-standard group-hover/row:opacity-0 group-has-[:focus-visible]/row:opacity-0')}>
                                {favoriteStar}
                            </span>
                        )}
                    </div>
                )}

                {/* Bubble Container */}
                <div className="relative">
                    {isUnread && (
                        <ShelterOverlay
                            type={message.type}
                            service={service}
                            corners={bubbleCorners}
                            label={t(`messageList.revealUnread.${shelterKind(message.type)}`)}
                            onReveal={reveal}
                            onPressStart={handleTouchStart}
                            onPressEnd={handleTouchEnd}
                        />
                    )}

                    <div
                        ref={contentRef}
                        className={cn(
                            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface',
                            'border border-group-bubble bg-card shadow-card transition-opacity duration-base ease-standard',
                            bubbleCorners,
                            // The footer carries the bottom radius so bubble and footer read as one shape
                            hasTranscriptFooter && 'rounded-b-none',
                            message.type === 'voice' ? 'overflow-visible p-0' : 'overflow-hidden p-3',
                            isUnread && 'pointer-events-none opacity-0', // Hide content but keep layout
                        )}
                    >

                        {/* Picture */}
                        {message.type === 'picture' && mediaUrl && (
                            <MediaContainer message={message} box={mediaBox} pending={photoPending}>
                                <PhotoPlayer
                                    variant="bubble"
                                    src={pictureThumb ?? mediaUrl}
                                    fallbackSrc={pictureThumb ? mediaUrl : undefined}
                                    loading={mediaLoading}
                                    alt={t('messageList.attachment')}
                                    actionLabel={t('messageList.openPhoto')}
                                    onClick={() => onMediaClick?.(mediaUrl, 'picture', message.timestamp)}
                                    onLoad={settlePhoto}
                                    onError={settlePhoto}
                                />
                            </MediaContainer>
                        )}

                        {/* Video */}
                        {message.type === 'video' && mediaUrl && (
                            <MediaContainer message={message} box={mediaBox} isVideo>
                                <VideoPlayer
                                    key={mediaUrl}
                                    src={mediaUrl}
                                    messageTimestamp={message.timestamp}
                                    noAudio={message.is_muted}
                                    className="w-full h-full"
                                    videoClassName="w-full h-full object-contain"
                                    onTimeUpdate={setPlayerTime}
                                    seekTo={seekTarget}
                                    transcriptionSegments={transcription?.segments}
                                />
                            </MediaContainer>
                        )}

                        {/* Voice */}
                        {message.type === 'voice' && mediaUrl && (
                            <VoicePlayer
                                key={mediaUrl}
                                src={mediaUrl}
                                messageTimestamp={message.timestamp}
                                onTimeUpdate={setPlayerTime}
                                seekTo={seekTarget}
                                joinedBelow={hasTranscriptFooter}
                                tailCorner={runStart}
                            />
                        )}

                        {/* Text */}
                        {message.content && (
                            <div lang="ja" {...MESSAGE_TEXT} className={cn(
                                'whitespace-pre-wrap break-words text-body text-primary',
                                message.type === 'voice' && 'p-3 pt-2',
                            )}>
                                <LinkifiedText text={message.content} />
                            </div>
                        )}

                        {/* Inline translation display */}
                        {canTranslate && translation && (
                            <InlineTranslation
                                translation={translation}
                                variant="message"
                                lang={translationLanguage}
                                onRerun={retriggerTranslation}
                                defaultExpanded={translationJustCompleted}
                                messageId={message.id}
                            />
                        )}

                        {/* Fallback for missing content */}
                        {!message.content && !mediaUrl && (
                            <div className="text-small italic text-muted">
                                {t('messageList.noContent')}
                            </div>
                        )}
                    </div>
                </div>

                {/* Transcription footer — only for voice/video, hidden when unread shelter is active */}
                {hasTranscriptFooter && (
                    <div
                        data-testid="transcript-footer"
                        className="rounded-b-card border-x border-b border-group-bubble bg-accent-subtle px-3 py-1.5"
                    >
                        {transcriptionState !== 'done' ? (
                            <TranscribeButton
                                state={transcriptionState}
                                onClick={triggerTranscription}
                                error={transcriptionError}
                                variant="dark"
                            />
                        ) : (
                            transcription && (
                                <TranscriptPanel
                                    segments={transcription.segments}
                                    noSpeech={transcription.no_speech}
                                    notSaved={transcriptNotSaved}
                                    currentTime={playerTime}
                                    onSeek={handleTranscriptSeek}
                                    onRerun={retriggerTranscription}
                                    variant="dark"
                                    defaultExpanded={transcriptionJustCompleted}
                                    messageId={message.id}
                                />
                            )
                        )}
                    </div>
                )}
                {/* Trailing column at the bubble's bottom-right, for every message, absolutely positioned
                    so it reserves no flow width (the bubble never reflows when the translate button unmounts): the one translate
                    icon; the favourite button and "View in chat" (on hover or focus) sit beside it, so on a one-line message it does not reach up
                    to the message above; later bubbles of a run also get the star and the time (on hover). A run
                    start keeps star and time in its header. */}
                {(translateButton || !runStart || starToggle || jumpButton) && (
                    <div data-testid="message-trailing" className="absolute bottom-0 left-full ml-3 flex flex-col items-start justify-end gap-1 whitespace-nowrap pb-1">
                        <div className="flex items-center gap-1">
                            {starToggle ? (
                                <span className="relative flex">
                                    {starToggle}
                                    {/* A later bubble's star shares the button's place and gives way to it. */}
                                    {!runStart && starred && (
                                        <span
                                            data-testid="favorite-mark"
                                            className="pointer-events-none absolute inset-0 flex items-center justify-center transition-opacity duration-fast ease-standard group-hover/row:opacity-0 group-has-[:focus-visible]/row:opacity-0"
                                        >
                                            {favoriteStar}
                                        </span>
                                    )}
                                </span>
                            ) : !runStart && favoriteStar}
                            {jumpButton}
                            {translateButton}
                        </div>
                        {!runStart && (
                            <time
                                className="text-caption tabular-nums text-muted opacity-0 transition-opacity duration-fast ease-standard group-hover/row:opacity-100 group-has-[:focus-visible]/row:opacity-100"
                                dateTime={message.timestamp}
                            >
                                {time}
                            </time>
                        )}
                    </div>
                )}
            </div>
        </div>
    );
};

export const MessageBubble = React.memo(MessageBubbleComponent);
