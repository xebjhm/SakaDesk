import { describe, it, expect, vi, afterEach } from 'vitest';
import { render } from '@testing-library/react';
import type { Message } from '../../../types';
import type { GetMessageSender } from '../../../core/media/messageSender';

const captured: Record<string, string | undefined> = {};
interface GroupProps { getSender?: GetMessageSender; getMemberPath?: (m: Message) => string | undefined }
const group: { gallery?: GroupProps; favorites?: GroupProps } = {};
const galleryList: { status?: string; retry?: () => void } = {};
vi.mock('../../../core/media/MediaGalleryModal', () => ({
    MediaGalleryModal: ({ memberAvatar, listStatus, onRetryList, getSender, getMemberPath }: { memberAvatar?: string; listStatus?: string; onRetryList?: () => void } & GroupProps) => {
        group.gallery = { getSender, getMemberPath };
        captured.gallery = memberAvatar;
        galleryList.status = listStatus;
        galleryList.retry = onRetryList;
        return null;
    },
}));
vi.mock('../../../core/modals/FavoritesModal', () => ({
    FavoritesModal: ({ memberAvatar, getSender }: { memberAvatar?: string } & GroupProps) => { group.favorites = { getSender }; captured.favorites = memberAvatar; return null; },
}));
import { ConversationMenu } from './ConversationMenu';

const LOCAL = '/api/content/media/hinatazaka46/messages/34%20A/58%20A/profile_images/thumbnail/t.jpg';
const RESIZED = '/api/content/avatar/hinatazaka46/messages/34%20A/58%20A/profile_images/thumbnail/t.jpg';

function renderMenu(memberAvatar: string) {
    render(
        <ConversationMenu
            conversationPath="p"
            isGroupChat={false}
            messages={[]}
            memberName="空野 ひかり"
            memberAvatar={memberAvatar}
            onOpenCalendar={vi.fn()}
            letters={[]}
            lettersStatus="ready"
            onJumpToLetter={vi.fn()}
        />,
    );
}

describe('ConversationMenu media gallery list state', () => {
    it('hands the room list\'s load state and retry to the gallery', () => {
        const retry = vi.fn();
        render(
            <ConversationMenu
                conversationPath="p"
                isGroupChat={false}
                messages={[]}
                messagesStatus="loading"
                onRetryMessages={retry}
                memberName="空野 ひかり"
                onOpenCalendar={vi.fn()}
                letters={[]}
                lettersStatus="ready"
                onJumpToLetter={vi.fn()}
            />,
        );
        expect(galleryList.status).toBe('loading');
        galleryList.retry!();
        expect(retry).toHaveBeenCalledTimes(1);
    });

    it('defaults to ready', () => {
        renderMenu('https://cdn.example/t.jpg');
        expect(galleryList.status).toBe('ready');
    });
});

describe('ConversationMenu avatar sizes', () => {
    const original = window.devicePixelRatio;
    afterEach(() => Object.defineProperty(window, 'devicePixelRatio', { configurable: true, writable: true, value: original }));

    it('hands the media gallery (48 CSS px) and favourites (40 CSS px) variants matched to the screen', () => {
        Object.defineProperty(window, 'devicePixelRatio', { configurable: true, writable: true, value: 1.75 });
        renderMenu(LOCAL);
        // 48 × 1.75 = 84 → 96; 40 × 1.75 = 70 → 80
        expect(captured.gallery).toBe(`${RESIZED}?w=96`);
        expect(captured.favorites).toBe(`${RESIZED}?w=80`);
    });

    it('passes a CDN avatar through unchanged', () => {
        renderMenu('https://cdn.example/t.jpg');
        expect(captured.gallery).toBe('https://cdn.example/t.jpg');
        expect(captured.favorites).toBe('https://cdn.example/t.jpg');
    });
});

describe('ConversationMenu senders (FEMM-4)', () => {
    const original = window.devicePixelRatio;
    afterEach(() => Object.defineProperty(window, 'devicePixelRatio', { configurable: true, writable: true, value: original }));
    const message = { id: 1, member_id: '58' } as Message;
    const renderRoom = (isGroupChat: boolean) => render(
        <ConversationMenu
            conversationPath="room"
            isGroupChat={isGroupChat}
            messages={[]}
            memberName="部屋 🏠"
            getSender={() => ({ name: '空野 ひかり', avatar: LOCAL })}
            getMemberPath={() => 'room/58 空野 ひかり'}
            onOpenCalendar={vi.fn()}
            letters={[]}
            lettersStatus="ready"
            onJumpToLetter={vi.fn()}
        />,
    );

    it('a group room hands both dialogs each message\'s sender, with an avatar of their own size', () => {
        Object.defineProperty(window, 'devicePixelRatio', { configurable: true, writable: true, value: 1.75 });
        renderRoom(true);
        expect(group.gallery!.getSender!(message)).toEqual({ name: '空野 ひかり', avatar: `${RESIZED}?w=96` });
        expect(group.favorites!.getSender!(message)).toEqual({ name: '空野 ひかり', avatar: `${RESIZED}?w=80` });
        expect(group.gallery!.getMemberPath!(message)).toBe('room/58 空野 ひかり');
    });

    it('a 1:1 room keeps its one name, avatar and path', () => {
        renderRoom(false);
        expect(group.gallery).toEqual({ getSender: undefined, getMemberPath: undefined });
        expect(group.favorites).toEqual({ getSender: undefined });
    });
});
