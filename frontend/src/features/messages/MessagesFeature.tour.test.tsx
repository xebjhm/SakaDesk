import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../__tests__/mocks/server';
import { ContentArea } from '../../core/layout/ContentArea';
import i18n from '../../i18n';
import { openChat } from '../../shell/openChat';
import { setTourShowing } from '../../shell/tour/tourShowing';
import { useAppStore, type FeatureId } from '../../store/appStore';
import { clientLog } from '../../utils/clientLog';
import { MessagesFeature } from './MessagesFeature';

vi.mock('react-virtuoso', async () => (await import('../../__tests__/virtuosoMock')).virtuosoMock);
vi.mock('../incomingCall/preloadAudio', () => ({ preloadAudio: () => Promise.resolve() }));
vi.mock('../callPopup/callPopupApi', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../callPopup/callPopupApi')>()),
    isCallPopupActive: () => Promise.resolve(false),
}));
vi.mock('../blogs', () => ({ BlogsFeature: () => <div>blogs</div> }));
vi.mock('../../utils/clientLog', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../utils/clientLog')>()),
    clientLog: vi.fn(),
}));

const SERVICE = 'hinatazaka46';
const ROOM = '日向坂46/messages/34 空野 ひかり/58 空野 ひかり';
const SECOND_ROOM = '日向坂46/messages/35 海辺 しずく/59 海辺 しずく';
const member = { id: '58', name: '空野 ひかり', path: ROOM, thumbnail_local: null, thumbnail: '/t.jpg', portrait: null, phone_image: null };
const SETTINGS = { sync_read_to_phone: true, incoming_call_enabled: true } as never;
/** Group ids of the remote reads, in order. */
let reads: number[];
/** Holds the room's answer back until it is called. */
let answerRoom: (() => void) | null;

beforeAll(async () => { await i18n.changeLanguage('en'); });
beforeEach(() => {
    reads = [];
    answerRoom = null;
    vi.mocked(clientLog).mockClear();
    vi.spyOn(window.HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    vi.spyOn(window.HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    useAppStore.setState({
        activeService: SERVICE,
        activeFeatures: { [SERVICE]: 'blogs' },
        selectedConversations: { [SERVICE]: { path: ROOM, name: '空野 ひかり', isGroupChat: false } },
    });
    server.use(
        http.get('/api/content/groups', () => HttpResponse.json({ groups: [], last_sync: {} })),
        http.get('/api/content/messages_by_path', () => HttpResponse.json({
            member,
            messages: [
                { id: 1, timestamp: '2024-01-15T09:00:00Z', type: 'text', content: 'こんにちは', is_favorite: false, media_file: null, width: null, height: null },
                { id: 2, timestamp: '2024-01-15T10:00:00Z', type: 'voice', content: null, is_favorite: false, media_file: 'messages/34/58/voice/2.m4a', width: null, height: null },
            ],
            total_count: 2,
            max_message_id: 2,
        })),
        http.post('/api/ui-state', () => new HttpResponse(null, { status: 204 })),
        http.post('/api/chat/mark-room-read-remote', async ({ request }) => {
            reads.push((await request.json() as { group_id: number }).group_id);
            return HttpResponse.json({ ok: true });
        }),
        http.get('/api/chat/letters_local', () => HttpResponse.json({ letters: [] })),
        http.get('/api/chat/message_dates/*', () => HttpResponse.json({ dates: [] })),
        http.get('/api/account/profile', () => HttpResponse.json({ name: 'me', avatars: [] })),
        http.get('/api/content/profile_images', () => HttpResponse.json({ kinds: {} })),
        http.get('/api/chat/streak/:id', () => HttpResponse.json({ status: 'unavailable' })),
    );
});
afterEach(() => {
    answerRoom?.();
    act(() => setTourShowing(false));
    useAppStore.setState({ activeFeatures: {} });
    vi.restoreAllMocks();
});

const renderArea = () => render(
    <ContentArea service={SERVICE} messagesContent={<MessagesFeature appSettings={SETTINGS} syncVersion={0} />} />,
);
const show = (feature: FeatureId) => useAppStore.getState().setActiveFeature(SERVICE, feature);
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 80)); });
const call = () => screen.queryByTestId('call-overlay');
/** Blogs is open; the tour starts and shows Messages. */
const tourShowsMessages = async () => {
    renderArea();
    act(() => { setTourShowing(true); show('messages'); });
    await screen.findByText('こんにちは');
    await settle();
};

describe('Messages shown by the feature tour', () => {
    it('without the tour, opening the room rings and marks it read on the phone', async () => {
        renderArea();
        act(() => show('messages'));
        await waitFor(() => expect(call()).toBeInTheDocument());
        expect(reads).toEqual([34]);
    });

    it('does not ring or mark the room read, also when the tour goes back to Blogs; opening it later does', async () => {
        await tourShowsMessages();
        expect(call()).toBeNull();
        expect(reads).toEqual([]);
        expect(clientLog).toHaveBeenCalledWith('chat_load', { outcome: 'deferred', reason: 'tour_read_sync' });
        // As the runner ends: the earlier feature first, then the flag.
        act(() => { show('blogs'); setTourShowing(false); });
        await settle();
        expect(call()).toBeNull();
        expect(reads).toEqual([]);
        act(() => show('messages'));
        await waitFor(() => expect(call()).toBeInTheDocument());
        expect(reads).toEqual([34]);
    });

    it('counts the room as opened when the tour ends and the user stays on it', async () => {
        await tourShowsMessages();
        act(() => setTourShowing(false));
        await waitFor(() => expect(call()).toBeInTheDocument());
        await settle();
        expect(reads).toEqual([34]);
    });

    it('does not mark a room read twice that the user had open before the tour', async () => {
        renderArea();
        act(() => show('messages'));
        await waitFor(() => expect(reads).toEqual([34]));
        act(() => setTourShowing(true));
        await settle();
        act(() => setTourShowing(false));
        await settle();
        expect(reads).toEqual([34]);
    });

    it('opens only the chat of a notification that ends the tour', async () => {
        await tourShowsMessages();
        act(() => {
            openChat({ service: SERVICE, path: SECOND_ROOM, name: '海辺 しずく', is_group_chat: false });
            setTourShowing(false);
        });
        await waitFor(() => expect(reads).toEqual([35]));
        await settle();
        expect(reads).toEqual([35]);
        const rung = vi.mocked(clientLog).mock.calls.filter(([event]) => event === 'call_ring').map(([, f]) => f?.group_id);
        expect(rung).toEqual([35]);
    });

    it('marks the timeline while the room loads', async () => {
        const held = new Promise<void>((resolve) => { answerRoom = resolve; });
        server.use(http.get('/api/content/messages_by_path', async () => {
            await held;
            return HttpResponse.json({ member, messages: [], total_count: 0, max_message_id: 0 });
        }));
        renderArea();
        act(() => show('messages'));
        expect(await screen.findByTestId('chat-timeline')).toHaveAttribute('data-chat-loading');
        answerRoom!();
        await waitFor(() => expect(screen.getByTestId('chat-timeline')).not.toHaveAttribute('data-chat-loading'));
    });
});
