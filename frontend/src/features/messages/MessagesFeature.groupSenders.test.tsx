import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../__tests__/mocks/server';
import i18n from '../../i18n';
import { useAppStore } from '../../store/appStore';

vi.mock('react-virtuoso', async () => (await import('../../__tests__/virtuosoMock')).virtuosoMock);
vi.mock('../../utils/clientLog', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../utils/clientLog')>()),
    clientLog: vi.fn(),
}));
// Everything is read: no shelter hides the text.
vi.mock('./readStateStore', async (importOriginal) => ({
    ...(await importOriginal<typeof import('./readStateStore')>()),
    loadReadState: () => ({ lastReadId: 99, readCount: 2, revealedIds: [] }),
    saveReadState: vi.fn(),
}));

import { MessagesFeature } from './MessagesFeature';

const SERVICE = 'hinatazaka46';
const ROOM = '日向坂46/messages/43 日向坂46';
const avatar = (n: number) => `https://cdn.example/${n}.jpg`;
const members = [
    { id: '1', name: '春野 ひなた', path: `${ROOM}/1 春野 ひなた`, thumbnail: avatar(1), portrait: null, phone_image: null },
    { id: '2', name: '海辺 しずく 🍓', path: `${ROOM}/2 海辺 しずく 🍓`, thumbnail: avatar(2), portrait: null, phone_image: null },
];
const base = { is_favorite: true, member_id: '2', member_name: '海辺 しずく 🍓' };
const messages = [
    { ...base, id: 10, timestamp: '2024-01-15T09:00:00Z', type: 'voice', content: null, media_file: 'messages/43 日向坂46/2 海辺 しずく 🍓/voice/10.m4a' },
    { ...base, id: 11, timestamp: '2024-01-15T09:01:00Z', type: 'text', content: 'おはよう 🌸' },
];

describe('MessagesFeature group room senders', () => {
    beforeAll(async () => { await i18n.changeLanguage('en'); });
    beforeEach(() => {
        useAppStore.setState({
            activeService: SERVICE,
            selectedConversations: { [SERVICE]: { path: ROOM, name: '日向坂46', isGroupChat: true } },
        });
        server.use(
            http.get('/api/content/groups', () => HttpResponse.json({ groups: [], last_sync: {} })),
            http.get('/api/content/group_messages/*', () => HttpResponse.json({
                group_path: ROOM, members, messages, total_messages: 2, max_message_id: 11,
            })),
            http.get('/api/chat/letters_local', () => HttpResponse.json({ letters: [] })),
            http.get('/api/account/profile', () => HttpResponse.json({ name: 'me', avatars: [] })),
            http.get('/api/content/profile_images', () => HttpResponse.json({ kinds: {} })),
            http.get('/api/chat/streak/:id', () => HttpResponse.json({ status: 'unavailable' })),
            http.get('/api/app-state/translations', () => HttpResponse.json({})),
            http.patch('/api/app-state/translations', () => HttpResponse.json({})),
            http.get('/api/transcription/:service/:id', () => new HttpResponse(null, { status: 404 })),
        );
    });

    it('Favourites show who wrote each message, not the room (FEMM-4)', async () => {
        render(<MessagesFeature appSettings={null} syncVersion={0} />);
        await screen.findByText('おはよう 🌸');
        // By title: the voice bubble's own menu button has the same name, without a title.
        await userEvent.click(screen.getByTitle(i18n.t('common.moreOptions')));
        await userEvent.click(screen.getByRole('menuitem', { name: i18n.t('conversationMenu.favorites') }));
        const dialog = await screen.findByRole('dialog', { name: i18n.t('favorites.title') });
        expect(within(dialog).getAllByText('海辺 しずく 🍓')).toHaveLength(2);
        expect(within(dialog).queryByText('日向坂46')).toBeNull();
        const faces = [...dialog.querySelectorAll('img')].map((img) => img.getAttribute('src'));
        expect(faces).toEqual([avatar(2), avatar(2)]);
    });
});
