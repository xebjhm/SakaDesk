import React, { useState, useMemo, useRef, useEffect, useId } from 'react';
import { Star, StarOff, Play, X, Film } from 'lucide-react';
import type { Message } from '../../types';
import { cn, formatDateTime } from '../../utils/classnames';
import { VoicePlayer } from '../media/VoicePlayer';
import { VideoPlayer } from '../media/VideoPlayer';
import { useMediaSource } from '../media/mediaElement';
import type { GetMessageSender } from '../media/messageSender';
import { useHeldLoading } from '../media/grid/galleryStatus';
import { DETAIL_FIT_BOX, FIT_WIDTH_CLASS, useFitToBox } from '../media/fitToBox';
import { SafeImage } from '../common';
import type { BaseModalProps } from '../../types/modal';
import { Modal, Button, Card, Avatar, IconButton, StatusBlock } from '../../design/primitives';
import { useTranslation } from '../../i18n';
import { useDevicePixelRatio } from '../../hooks/useDevicePixelRatio';
import { thumbnailUrl, thumbWidthFor } from '../../features/messages/mediaUrl';
import { clientLog } from '../../utils/clientLog';
import { sortNewestFirst } from '../../utils/timeOrder';

const NO_MESSAGES: Message[] = [];

interface FavoritesModalProps extends BaseModalProps {
    messages: Message[];
    /** Whether the room's messages are loading, failed or ready: only a ready list can be empty. */
    listStatus?: 'loading' | 'error' | 'ready';
    /** Loads the room's messages again; without it the error shows no Retry. */
    onRetryList?: () => void;
    memberName: string;
    memberAvatar?: string;
    /** Group rooms: each message's own sender; default `memberName` / `memberAvatar` for every message. */
    getSender?: GetMessageSender;
    serviceId?: string;  // Service ID for building correct media URLs
    /** The sender's folder, for a video's subtitles; without it the player offers none. */
    getMemberPath?: (message: Message) => string | undefined;
    /** Closes the dialog and shows the message in the chat; without it the cards offer no "View in chat". */
    onJumpToMessage?: (messageId: number) => void;
    /** Takes the favourite away (`messages` then follows); without it the cards offer no remove button. */
    onRemoveFavorite?: (messageId: number) => void;
}

/**
 * True once the element behind the returned ref nears the viewport (an
 * IntersectionObserver rooted at the dialog body, the scroll container, so the
 * `rootMargin` pre-load applies inside it). It never goes back to false.
 * Without IntersectionObserver it is true immediately (the parent logs
 * `favorite_video_lazy_unsupported` once per open).
 */
function useInViewOnce(root: HTMLElement | null) {
    const [inView, setInView] = useState(() => typeof IntersectionObserver === 'undefined');
    const holderRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const el = holderRef.current;
        if (inView || !el || !root) return;
        const observer = new IntersectionObserver(
            (entries) => {
                if (entries.some((entry) => entry.isIntersecting)) {
                    setInView(true);
                    observer.disconnect();
                }
            },
            // Start loading slightly before the card enters view.
            { root, rootMargin: '200px', threshold: 0 },
        );
        observer.observe(el);
        return () => observer.disconnect();
    }, [inView, root]);

    return { holderRef, inView };
}

/**
 * Inline video thumbnail. The `<video>` is mounted only once the card nears the
 * viewport ({@link useInViewOnce}), so opening Favourites does not load
 * every video at once. Until the first frame is available a neutral placeholder
 * shows a shimmer sweep (hidden under reduced motion) and a centred Film icon.
 * The loading video stays laid out but invisible (never `display:none`),
 * mirroring SafeImage's skeleton mode. The placeholder goes away on whichever
 * of `loadeddata` / `loadedmetadata` fires first (some engines stop at
 * metadata). A failed video drops the placeholder, logs `favorite_video_error`
 * and leaves the native element. Without IntersectionObserver the video mounts
 * immediately (the parent logs `favorite_video_lazy_unsupported` once per open).
 * The video is released (pause, drop src, load) on unmount so closing
 * Favourites never leaves media connections open.
 */
const FavoriteVideoThumb: React.FC<{ src: string; root: HTMLElement | null }> = ({ src, root }) => {
    const [ready, setReady] = useState(false);
    const { holderRef, inView } = useInViewOnce(root);
    const videoRef = useRef<HTMLVideoElement>(null);
    useMediaSource(videoRef, inView ? src : undefined);

    return (
        <div ref={holderRef} className="relative">
            {!ready && (
                <span
                    data-testid="video-skeleton"
                    aria-hidden="true"
                    className="relative flex h-40 w-64 max-w-full items-center justify-center overflow-hidden bg-skeleton"
                >
                    <span
                        data-testid="video-shimmer"
                        className="absolute inset-y-0 left-0 w-1/2 animate-shimmer-sweep bg-gradient-to-r from-transparent via-pill to-transparent motion-reduce:hidden"
                    />
                    <Film className="relative h-8 w-8 text-secondary" />
                </span>
            )}
            {inView && (
                <video
                    ref={videoRef}
                    className={cn('max-h-64 max-w-full object-contain', !ready && 'pointer-events-none absolute left-0 top-0 opacity-0')}
                    preload="metadata"
                    onLoadedData={() => setReady(true)}
                    onLoadedMetadata={() => setReady(true)}
                    onError={() => {
                        clientLog('favorite_video_error', { phase: 'load' });
                        setReady(true);
                    }}
                />
            )}
        </div>
    );
};

/**
 * Voice card. The player (and so its `<audio>` and metadata request) mounts
 * only once the card nears the viewport ({@link useInViewOnce}); until then a
 * same-height placeholder holds the layout and no request is made.
 */
const FavoriteVoice: React.FC<{ src: string; root: HTMLElement | null }> = ({ src, root }) => {
    const { holderRef, inView } = useInViewOnce(root);
    return (
        <div ref={holderRef} className="max-w-md">
            {inView ? <VoicePlayer src={src} /> : <div data-testid="voice-placeholder" aria-hidden="true" className="h-14" />}
        </div>
    );
};

/** The widest a picture card draws its picture (`max-w-sm`), in CSS px. */
const PHOTO_CARD_CSS_PX = 384;
const PHOTO_CARD_IMAGE = {
    alt: '',
    loading: 'lazy',
    className: 'max-h-64 max-w-full object-contain',
    skeletonClassName: 'h-48 w-64 max-w-full',
} as const;

/** The full file in a picture card whose thumbnail failed (the thumbnail route answers 404 for what it cannot make). */
const FavoriteFullPhoto: React.FC<{ src: string }> = ({ src }) => {
    useEffect(() => { clientLog('media_grid', { grid: 'favorites', phase: 'thumb', outcome: 'full_file' }); }, []);
    return <SafeImage src={src} {...PHOTO_CARD_IMAGE} />;
};

/**
 * Picture card image: a thumbnail matched to the screen, loaded only near the viewport; the viewer
 * opens the full file. A GIF keeps its own file (its thumbnail is one still frame).
 */
const FavoritePhotoThumb: React.FC<{ src: string }> = ({ src }) => {
    const dpr = useDevicePixelRatio();
    const thumb = /\.gif$/i.test(src) ? src : thumbnailUrl(src, thumbWidthFor(PHOTO_CARD_CSS_PX, dpr, { large: true })) ?? src;
    return <SafeImage src={thumb} {...PHOTO_CARD_IMAGE} fallbackContent={thumb === src ? undefined : <FavoriteFullPhoto src={src} />} />;
};

/** The viewer's photo, fitted to the window (see `fitToBox`). */
const FavoritePhotoDetail: React.FC<{ src: string; alt: string }> = ({ src, alt }) => {
    const { style, measure } = useFitToBox(DETAIL_FIT_BOX, src);
    return <SafeImage src={src} alt={alt} className={cn('max-h-[80vh] max-w-full object-contain', FIT_WIDTH_CLASS)} style={style} onLoad={measure} />;
};

export const FavoritesModal: React.FC<FavoritesModalProps> = ({
    isOpen,
    onClose,
    messages,
    listStatus = 'ready',
    onRetryList,
    memberName,
    memberAvatar,
    getSender,
    serviceId,
    getMemberPath,
    onJumpToMessage,
    onRemoveFavorite,
}) => {
    const { t } = useTranslation();
    const [selectedMedia, setSelectedMedia] = useState<Message | null>(null);
    // The viewer is a sibling dialog: closing the list (a room change does) closes it too.
    if (!isOpen && selectedMedia) setSelectedMedia(null);
    // The dialog body is the scroll container: it is the IntersectionObserver root for the video and voice cards.
    const [bodyEl, setBodyEl] = useState<HTMLDivElement | null>(null);

    // Without IntersectionObserver every video and voice card mounts eagerly; leave one
    // breadcrumb per modal open (the event name predates voice cards and covers both).
    useEffect(() => {
        if (isOpen && typeof IntersectionObserver === 'undefined') {
            clientLog('favorite_video_lazy_unsupported');
        }
    }, [isOpen]);

    const idBase = useId();
    // Closed (it stays mounted in ConversationMenu): nothing to list, so no filter and no sort on
    // every change of the room (UI health P-B3).
    const source = isOpen ? messages : NO_MESSAGES;
    const favoriteMessages = useMemo(() => sortNewestFirst(source.filter(m => m.is_favorite)), [source]);

    const listLoading = useHeldLoading(isOpen && listStatus === 'loading');
    const listReady = !listLoading && listStatus === 'ready';

    const getMediaUrl = (mediaFile: string) => {
        // media_file is relative to service dir (e.g., "messages/62 谷川 紗良/.../picture/123.jpg")
        // API expects full path from output dir with service prefix
        const encodedPath = mediaFile.split('/').map(encodeURIComponent).join('/');
        return serviceId
            ? `/api/content/media/${encodeURIComponent(serviceId)}/${encodedPath}`
            : `/api/content/media/${encodedPath}`;
    };

    const senderOf = (message: Message) => getSender?.(message) ?? { name: memberName, avatar: memberAvatar };

    // The card, and the focused button with it, goes at once: the focus moves to the remove button
    // that takes its place, else the one before it, else the dialog.
    const removeFavorite = (id: number, button: HTMLElement) => {
        const buttons = Array.from(bodyEl?.querySelectorAll<HTMLElement>('[data-remove-favorite]') ?? []);
        const at = buttons.indexOf(button);
        const next = buttons[at + 1] ?? buttons[at - 1] ?? button.closest<HTMLElement>('[role="dialog"]');
        next?.focus();
        onRemoveFavorite?.(id);
    };

    // Detail view for media (photos/videos): the dark viewer
    const renderDetailView = () => {
        if (!selectedMedia) return null;
        const mediaUrl = selectedMedia.media_file ? getMediaUrl(selectedMedia.media_file) : null;
        return (
            <Modal
                isOpen
                onClose={() => setSelectedMedia(null)}
                tone="viewer"
                layout="bare"
                aria-label={t('common.mediaViewer')}
                logId="media_viewer"
            >
                <IconButton variant="overlay" className="absolute right-4 top-4" aria-label={t('common.close')} icon={<X />} onClick={() => setSelectedMedia(null)} />
                <div className="flex max-h-[90vh] w-full max-w-[90vw] flex-col items-center gap-4 p-4">
                    <div className="flex flex-1 items-center justify-center overflow-hidden rounded-card bg-viewer-stage">
                        {selectedMedia.type === 'picture' && mediaUrl && (
                            <FavoritePhotoDetail src={mediaUrl} alt={t('favorites.title')} />
                        )}
                        {selectedMedia.type === 'video' && mediaUrl && (
                            // The app's own player, as in the media gallery's detail view.
                            <VideoPlayer
                                key={mediaUrl}
                                src={mediaUrl}
                                variant="gallery"
                                autoPlay
                                messageTimestamp={selectedMedia.timestamp}
                                noAudio={selectedMedia.is_muted}
                                videoClassName="max-w-full max-h-[80vh]"
                                fitBox={DETAIL_FIT_BOX}
                                messageId={selectedMedia.id}
                                service={serviceId}
                                memberPath={getMemberPath?.(selectedMedia)}
                            />
                        )}
                    </div>
                    <p className="text-small text-viewer-muted">
                        <span lang="ja">{senderOf(selectedMedia).name}</span>
                        <span aria-hidden="true" className="mx-2">•</span>
                        <span>{formatDateTime(selectedMedia.timestamp)}</span>
                    </p>
                </div>
            </Modal>
        );
    };

    const renderMessageCard = (message: Message) => {
        const mediaUrl = message.media_file ? getMediaUrl(message.media_file) : null;
        const sender = senderOf(message);
        const dateId = `${idBase}-${message.id}`;
        // The text of a text message is a mouse shortcut for its "View in chat" button.
        const jumpFromText = onJumpToMessage && !mediaUrl
            ? () => { if (window.getSelection()?.isCollapsed !== false) onJumpToMessage(message.id); }
            : undefined;
        return (
            <Card key={message.id} className="flex flex-col gap-3 p-4">
                <div className="flex items-center gap-3">
                    <Avatar src={sender.avatar} name={sender.name} size="md" decorative />
                    <span lang="ja" className="min-w-0 flex-1 truncate text-body font-semibold text-primary">{sender.name}</span>
                    <span className="flex shrink-0 items-center gap-1 text-small text-muted">
                        <Star aria-hidden="true" className="h-4 w-4 fill-current text-semantic-star drop-shadow-sm" />
                        <span id={dateId}>{formatDateTime(message.timestamp)}</span>
                    </span>
                    {onRemoveFavorite && (
                        <IconButton
                            size="sm"
                            data-remove-favorite
                            aria-label={t('favorites.removeFromFavorites')}
                            aria-describedby={dateId}
                            title={t('favorites.removeFromFavorites')}
                            icon={<StarOff className="h-4 w-4" />}
                            onClick={(e) => removeFavorite(message.id, e.currentTarget)}
                        />
                    )}
                </div>
                <div className="pl-12">
                    {message.type === 'picture' && mediaUrl && (
                        <button
                            type="button"
                            onClick={() => setSelectedMedia(message)}
                            aria-label={t('media.gallery.openPhoto', { date: formatDateTime(message.timestamp) })}
                            className="relative block max-w-sm overflow-hidden rounded-card shadow-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                        >
                            <FavoritePhotoThumb src={mediaUrl} />
                        </button>
                    )}
                    {message.type === 'video' && mediaUrl && (
                        <button
                            type="button"
                            onClick={() => setSelectedMedia(message)}
                            aria-label={t('media.gallery.openVideo', { date: formatDateTime(message.timestamp) })}
                            className="relative block max-w-sm overflow-hidden rounded-card shadow-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                        >
                            <FavoriteVideoThumb key={mediaUrl} src={mediaUrl} root={bodyEl} />
                            <span className="absolute inset-0 flex items-center justify-center">
                                <span className="flex h-14 w-14 items-center justify-center rounded-pill bg-viewer-control text-viewer">
                                    <Play className="ml-1 h-7 w-7" />
                                </span>
                            </span>
                        </button>
                    )}
                    {message.type === 'voice' && mediaUrl && (
                        <FavoriteVoice key={mediaUrl} src={mediaUrl} root={bodyEl} />
                    )}
                    {/* The text of any kind of message: a photo, video or voice can carry some too, as in the chat. */}
                    {message.content && (
                        <p
                            lang="ja"
                            onClick={jumpFromText}
                            className={cn('whitespace-pre-wrap break-words text-body text-primary', mediaUrl && 'mt-2', jumpFromText && 'cursor-pointer')}
                        >
                            {message.content}
                        </p>
                    )}
                </div>
                {onJumpToMessage && (
                    <Button variant="ghost" size="sm" className="self-end" aria-describedby={dateId} onClick={() => onJumpToMessage(message.id)}>
                        {t('memories.common.jumpToChat')}
                    </Button>
                )}
            </Card>
        );
    };

    return (
        <>
            <Modal
                isOpen={isOpen}
                onClose={onClose}
                title={t('favorites.title')}
                icon={<Star />}
                closeLabel={t('common.close')}
                logId="favorites"
                bodyRef={setBodyEl}
                className="h-[80vh] max-w-3xl"
                bodyClassName="bg-sunken px-4 py-4"
                footer={listReady ? <p className="mr-auto text-small text-muted">{t('favorites.count', { count: favoriteMessages.length })}</p> : undefined}
            >
                {listLoading ? (
                    <StatusBlock kind="loading" surface="dialog_favorites" />
                ) : listStatus === 'error' ? (
                    <StatusBlock kind="error" surface="dialog_favorites" onRetry={onRetryList} />
                ) : favoriteMessages.length === 0 ? (
                    <StatusBlock kind="empty" surface="dialog_favorites" icon={<Star />} title={t('favorites.noFavorites')} hint={t('favorites.addHint')} />
                ) : (
                    <div className="flex flex-col gap-3">{favoriteMessages.map(renderMessageCard)}</div>
                )}
            </Modal>
            {renderDetailView()}
        </>
    );
};
