import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../__tests__/mocks/server';
import i18n from '../../i18n';
import { useAppStore } from '../../store/appStore';
import { clientLog } from '../../utils/clientLog';
import { saveReadState } from './readStateStore';
import type { Message } from '../../types';

vi.mock('../../utils/clientLog', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../utils/clientLog')>()),
    clientLog: vi.fn(),
}));
vi.mock('./readStateStore', async (importOriginal) => ({
    ...(await importOriginal<typeof import('./readStateStore')>()),
    saveReadState: vi.fn(),
}));

const SERVICE = 'hinatazaka46';
const A = { dir: '日向坂46/messages/34 空野 ひかり/58 空野 ひかり', name: '空野 ひかり', ids: [10, 20, 30], total: 3, max: 30 };
const B = { dir: '日向坂46/messages/12 海辺 しずく/20 海辺 しずく', name: '海辺 しずく 🍓', ids: [4, 5], total: 2, max: 5 };
type Room = typeof A;
const mediaSrc = (room: Room) => `/api/content/media/${SERVICE}/messages/p/${room.ids[0]}.jpg`;

// Stand-ins: the sidebar is one button per room; the menu records its props; the list offers its callbacks.
vi.mock('./components/MemberList', () => ({
    MemberList: ({ onSelectGroup }: { onSelectGroup: (dir: string, group: boolean, name: string) => void }) => (
        <nav>
            <button type="button" onClick={() => onSelectGroup(A.dir, false, A.name)}>open A</button>
            <button type="button" onClick={() => onSelectGroup(B.dir, false, B.name)}>open B</button>
        </nav>
    ),
}));
interface MenuProps {
    messages: Message[];
    memberAvatar?: string;
    unreadCount: number;
    onRevealAll: () => void;
    onOpenCalendar: () => void;
}
let menu: MenuProps;
vi.mock('./components/ConversationMenu', () => ({
    ConversationMenu: (p: MenuProps) => { menu = p; return null; },
}));
interface ListProps { memberId: string; onMediaClick: (url: string, type: string) => void; onAvatarClick: () => void }
let list: ListProps;
vi.mock('./components/MessageList', () => ({
    MessageList: (p: ListProps) => { list = p; return <div data-testid="list">{p.memberId}</div>; },
}));

import { MessagesFeature } from './MessagesFeature';

let gateB: Promise<void>;
function serve() {
    server.use(
        http.get('/api/content/messages_by_path', async ({ request }) => {
            const room = new URL(request.url).searchParams.get('path') === A.dir ? A : B;
            if (room === B) await gateB;
            return HttpResponse.json({
                member: { id: room.name, name: room.name, path: room.dir, thumbnail_local: null, thumbnail: null, portrait: `https://cdn.example/${room.max}.jpg`, phone_image: null },
                messages: room.ids.map((id) => ({
                    id, timestamp: '2024-01-15T09:00:00Z', type: 'picture', content: null, is_favorite: true,
                    media_file: `messages/p/${id}.jpg`, width: 10, height: 10,
                })),
                total_count: room.total,
                max_message_id: room.max,
            });
        }),
        http.get('/api/chat/letters_local', () => HttpResponse.json({ letters: [] })),
        http.get('/api/chat/message_dates/*', () => HttpResponse.json({ dates: [] })),
        http.get('/api/account/profile', () => HttpResponse.json({ name: 'me', avatars: [] })),
        http.get('/api/content/profile_images', () => HttpResponse.json({ kinds: {} })),
        http.get('/api/chat/streak/:id', () => HttpResponse.json({ status: 'unavailable' })),
    );
}

const shows = (room: Room) => waitFor(() => expect(screen.getByTestId('list')).toHaveTextContent(room.dir));
// By text: an open dialog may take the sidebar out of the accessibility tree; a notification needs no click.
const open = (id: 'A' | 'B') => fireEvent.click(screen.getByText(`open ${id}`));

async function mountOnA() {
    render(<MessagesFeature appSettings={null} syncVersion={0} />);
    await shows(A);
}

describe('MessagesFeature room switch', () => {
    beforeAll(async () => { await i18n.changeLanguage('en'); });
    beforeEach(() => {
        gateB = Promise.resolve();
        vi.mocked(saveReadState).mockClear();
        vi.mocked(clientLog).mockClear();
        useAppStore.setState({
            activeService: SERVICE,
            selectedConversations: { [SERVICE]: { path: A.dir, name: A.name, isGroupChat: false } },
        });
        serve();
    });

    it('shows nothing of the previous room while an uncached room loads (FEMM-2)', async () => {
        let release!: () => void;
        gateB = new Promise((r) => { release = r; });
        await mountOnA();
        expect(menu.unreadCount).toBe(3);
        expect(menu.memberAvatar).toBeDefined();
        expect(screen.getByText('3 unread')).toBeInTheDocument();

        open('B');
        expect(menu.unreadCount).toBe(0);
        expect(menu.messages).toEqual([]);
        expect(menu.memberAvatar).toBeUndefined();
        expect(screen.queryByText('3 unread')).toBeNull();

        await act(async () => { release(); });
        await shows(B);
        expect(menu.unreadCount).toBe(2);
        expect(menu.messages.map((m) => m.id)).toEqual(B.ids);
    });

    it('Reveal all never saves the previous room\'s position for a room still loading (FEMM-2)', async () => {
        let release!: () => void;
        gateB = new Promise((r) => { release = r; });
        await mountOnA();
        open('B');
        act(() => menu.onRevealAll());
        fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }));
        expect(saveReadState).not.toHaveBeenCalled();
        expect(clientLog).toHaveBeenCalledWith('chat_load', { outcome: 'reveal_skipped', reason: 'room_not_loaded' });

        await act(async () => { release(); });
        await shows(B);
        act(() => menu.onRevealAll());
        fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }));
        expect(saveReadState).toHaveBeenCalledTimes(1);
        expect(saveReadState).toHaveBeenCalledWith(B.dir, { lastReadId: B.max, readCount: B.total, revealedIds: [] });
        await waitFor(() => expect(menu.unreadCount).toBe(0));
    });

    it.each([
        ['the reveal-all confirm', () => menu.onRevealAll()],
        ['the calendar', () => menu.onOpenCalendar()],
        ['the member profile', () => list.onAvatarClick()],
        ['the media viewer', () => list.onMediaClick(mediaSrc(A), 'picture')],
    ])('closes %s when the room changes, and it stays closed once the new room is in (FEMM-7)', async (_name, openDialog) => {
        await mountOnA();
        act(() => openDialog());
        expect(await screen.findByRole('dialog')).toBeInTheDocument();
        open('B');
        await shows(B);
        expect(screen.queryByRole('dialog')).toBeNull();
    });
});
