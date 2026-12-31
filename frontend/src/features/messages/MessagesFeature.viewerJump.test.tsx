import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../__tests__/mocks/server';
import i18n from '../../i18n';
import { useAppStore } from '../../store/appStore';
import { MessagesFeature } from './MessagesFeature';

vi.mock('react-virtuoso', async () => (await import('../../__tests__/virtuosoMock')).virtuosoMock);

const SERVICE = 'hinatazaka46';
const ROOM = '日向坂46/messages/34 空野 ひかり/58 空野 ひかり';
const member = { id: '58', name: '空野 ひかり', path: ROOM, thumbnail_local: null, thumbnail: null, portrait: null, phone_image: null };

function serve() {
    server.use(
        http.get('/api/content/groups', () => HttpResponse.json({ groups: [], last_sync: {} })),
        http.get('/api/content/messages_by_path', () => HttpResponse.json({
            member,
            messages: [
                { id: 1, timestamp: '2024-01-15T09:00:00Z', type: 'text', content: 'こんにちは', is_favorite: false, media_file: null, width: null, height: null },
                { id: 2, timestamp: '2024-01-15T09:05:00Z', type: 'picture', content: null, is_favorite: false, media_file: 'messages/34/58/picture/2.jpg', width: 300, height: 400 },
            ],
            total_count: 2,
            max_message_id: 2,
        })),
        http.get('/api/chat/letters_local', () => HttpResponse.json({ letters: [] })),
        http.get('/api/account/profile', () => HttpResponse.json({ name: 'me', avatars: [] })),
        http.get('/api/content/profile_images', () => HttpResponse.json({ kinds: {} })),
        http.get('/api/chat/streak/:id', () => HttpResponse.json({ status: 'unavailable' })),
    );
}

describe("MessagesFeature's media viewer", () => {
    beforeAll(async () => { await i18n.changeLanguage('en'); });
    beforeEach(() => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        useAppStore.setState({
            activeService: SERVICE,
            selectedConversations: { [SERVICE]: { path: ROOM, name: '空野 ひかり', isGroupChat: false } },
            targetMessageId: null,
        });
        serve();
    });

    it('its "View in chat" link closes the viewer and targets that message in the open chat', async () => {
        render(<MessagesFeature appSettings={null} syncVersion={0} />);
        // The bubble can be replaced right after it first appears (first render, then the data
        // load): click the current one until the viewer shows.
        await screen.findByRole('button', { name: i18n.t('messageList.openPhoto') });
        await waitFor(() => {
            if (!screen.queryByRole('dialog', { name: 'Media viewer' })) {
                fireEvent.click(screen.getByRole('button', { name: i18n.t('messageList.openPhoto') }));
            }
            expect(screen.getByRole('dialog', { name: 'Media viewer' })).toBeInTheDocument();
        });
        const viewer = screen.getByRole('dialog', { name: 'Media viewer' });

        // The same target the favourites and media dialogs set; the list consumes it and scrolls.
        const targets: Array<number | null> = [];
        const stop = useAppStore.subscribe((s) => { targets.push(s.targetMessageId); });
        await userEvent.click(within(viewer).getByRole('button', { name: 'View in chat' }));
        stop();

        expect(targets).toContain(2);
        await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Media viewer' })).toBeNull());
    });
});
