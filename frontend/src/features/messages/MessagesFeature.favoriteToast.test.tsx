import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../__tests__/mocks/server';
import i18n from '../../i18n';
import { useAppStore } from '../../store/appStore';
import { FeatureActiveContext } from '../../design/featureActive';
import { LiveRegionHost } from '../../design/primitives';
import { Z_INDEX } from '../../constants/zIndex';
import { FAVORITE_TOAST_MS } from './components/FavoriteToast';
import { MessagesFeature } from './MessagesFeature';

vi.mock('react-virtuoso', async () => (await import('../../__tests__/virtuosoMock')).virtuosoMock);

const SERVICE = 'hinatazaka46';
const ROOM = '日向坂46/messages/34 空野 ひかり/58 空野 ひかり';
const member = { id: '58', name: '空野 ひかり', path: ROOM, thumbnail_local: null, thumbnail: null, portrait: null, phone_image: null };
let archived = false;
const props = { appSettings: null, syncVersion: 0 };

const toast = () => screen.queryByTestId('favorite-toast');
/**
 * The message's favourite button. The message is unread at first, so it is revealed; the bubble can be
 * replaced right after it first appears, so the reveal is tried on the current one until it holds.
 */
async function starButton() {
    await waitFor(() => {
        const shelter = screen.queryByTestId('unread-shelter');
        if (shelter) fireEvent.click(shelter);
        expect(screen.getByRole('button', { name: 'Favorite' })).toBeInTheDocument();
    });
    return screen.getByRole('button', { name: 'Favorite' });
}
const answer = (success: boolean) => () => HttpResponse.json({ success, message_id: 1, is_favorite: success });

async function openFavourites() {
    await userEvent.click(await screen.findByRole('button', { name: 'More options' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Favorites' }));
    return screen.getByRole('dialog', { name: 'Favorites' });
}

describe('the favourite toast', () => {
    beforeAll(async () => { await i18n.changeLanguage('en'); });
    beforeEach(() => {
        archived = false;
        vi.spyOn(console, 'error').mockImplementation(() => {});
        useAppStore.setState({
            activeService: SERVICE,
            targetMessageId: null,
            selectedConversations: { [SERVICE]: { path: ROOM, name: '空野 ひかり', isGroupChat: false } },
        });
        server.use(
            http.get('/api/content/groups', () => HttpResponse.json({ groups: [], last_sync: {} })),
            http.get('/api/content/messages_by_path', () => HttpResponse.json({
                member,
                messages: [{ id: 1, timestamp: '2024-01-15T09:00:00Z', type: 'text', content: 'こんにちは', is_favorite: archived, media_file: null, width: null, height: null }],
                total_count: 1,
                max_message_id: 1,
            })),
            http.get('/api/chat/letters_local', () => HttpResponse.json({ letters: [] })),
            http.get('/api/account/profile', () => HttpResponse.json({ name: 'me', avatars: [] })),
            http.get('/api/content/profile_images', () => HttpResponse.json({ kinds: {} })),
            http.get('/api/chat/streak/:id', () => HttpResponse.json({ status: 'unavailable' })),
        );
    });
    afterEach(() => { vi.useRealTimers(); });

    it('confirms adding once it is saved, announces it, and goes by itself', async () => {
        server.use(http.post('/api/favorites/:id', answer(true)));
        render(<><LiveRegionHost /><MessagesFeature {...props} /></>);
        fireEvent.click(await starButton());
        await waitFor(() => expect(toast()).toHaveTextContent('Added to favorites'));
        expect(toast()).toHaveAttribute('aria-hidden', 'true');
        expect(toast()).toHaveStyle({ zIndex: Z_INDEX.TOAST });
        expect(toast()).toHaveClass('pointer-events-none');
        await waitFor(() => expect(screen.getAllByRole('status').map((el) => el.textContent)).toContain('Added to favorites'));
        await waitFor(() => expect(toast()).toBeNull(), { timeout: FAVORITE_TOAST_MS + 1000 });
    });

    it('confirms removing', async () => {
        archived = true;
        server.use(http.delete('/api/favorites/:id', answer(true)));
        render(<MessagesFeature {...props} />);
        fireEvent.click(await starButton());
        await waitFor(() => expect(toast()).toHaveTextContent('Removed from favorites'));
    });

    it('says so softly when it could not be saved, and puts the star back', async () => {
        server.use(http.post('/api/favorites/:id', answer(false)));
        render(<MessagesFeature {...props} />);
        const star = await starButton();
        fireEvent.click(star);
        await waitFor(() => expect(toast()).toHaveTextContent("Couldn't save that. Please try again a little later."));
        expect(star).toHaveAttribute('aria-pressed', 'false');
    });

    it('does not show over another feature', async () => {
        server.use(http.post('/api/favorites/:id', answer(true)));
        const ui = (active: boolean) => <FeatureActiveContext.Provider value={active}><MessagesFeature {...props} /></FeatureActiveContext.Provider>;
        const { rerender } = render(ui(true));
        fireEvent.click(await starButton());
        await waitFor(() => expect(toast()).not.toBeNull());
        rerender(ui(false));
        expect(toast()).toBeNull();
    });

    it('removes from the Favourites dialog, with the toast outside the inert app', async () => {
        archived = true;
        server.use(http.delete('/api/favorites/:id', answer(true)));
        const { container } = render(<MessagesFeature {...props} />);
        await starButton();
        const dialog = await openFavourites();
        await userEvent.click(within(dialog).getByRole('button', { name: 'Remove from favorites' }));
        expect(within(dialog).queryByText('こんにちは')).toBeNull();
        await waitFor(() => expect(toast()).toHaveTextContent('Removed from favorites'));
        expect(container).not.toContainElement(toast());
    });

    it('brings the item back in the dialog when removing failed', async () => {
        archived = true;
        let settle!: (r: Response) => void;
        server.use(http.delete('/api/favorites/:id', () => new Promise<Response>((r) => { settle = r; })));
        render(<MessagesFeature {...props} />);
        await starButton();
        const dialog = await openFavourites();
        await userEvent.click(within(dialog).getByRole('button', { name: 'Remove from favorites' }));
        expect(within(dialog).queryByText('こんにちは')).toBeNull();
        await waitFor(() => expect(settle).toBeDefined());
        await act(async () => { settle(HttpResponse.json({ success: false })); });
        expect(await within(dialog).findByText('こんにちは')).toBeInTheDocument();
        expect(toast()).toHaveTextContent("Couldn't save that");
    });

    it('closes the dialog and hands the message to the chat\'s jump', async () => {
        archived = true;
        const seen: (number | null)[] = [];
        const stop = useAppStore.subscribe((s) => { seen.push(s.targetMessageId); });
        render(<MessagesFeature {...props} />);
        await starButton();
        const dialog = await openFavourites();
        await userEvent.click(within(dialog).getByRole('button', { name: 'View in chat' }));
        expect(screen.queryByRole('dialog', { name: 'Favorites' })).toBeNull();
        expect(seen).toContain(1);
        await waitFor(() => expect(useAppStore.getState().targetMessageId).toBeNull()); // the list took it
        stop();
    });
});
