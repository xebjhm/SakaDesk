import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../../shell/openChat', () => ({ openChat: vi.fn() }));
vi.mock('../../../utils/clientLog', () => ({ clientLog: vi.fn() }));
import { openChat } from '../../../shell/openChat';
import { clientLog } from '../../../utils/clientLog';
import { memoryMessage } from '../__fixtures__/memories';
import { albumViewerItems } from '../album/albumViewer';
import { jumpToChat } from './jumpToChat';
import { memoryViewerItem } from './viewerItem';

beforeEach(() => { vi.mocked(openChat).mockClear(); vi.mocked(clientLog).mockClear(); });

const photo = memoryMessage({ id: 21, type: 'picture', text: null, ts: '2024-09-14T04:15:00Z', media_url: '/api/content/media/x/21.jpg' });

describe('memoryViewerItem', () => {
    it('builds the viewer item: the full file, her name, the message for subtitles', () => {
        const item = memoryViewerItem(photo, { name: '空野 ひかり', sourceLabel: 'View in chat', from: 'album' });
        expect(item).toMatchObject({
            src: '/api/content/media/x/21.jpg', type: 'picture', timestamp: photo.ts,
            memberName: '空野 ひかり', sourceLabel: 'View in chat', messageId: 21, service: photo.service,
        });
    });

    it('its link runs before, jumps, then after', () => {
        const order: string[] = [];
        vi.mocked(openChat).mockImplementation(() => { order.push('jump'); });
        const item = memoryViewerItem(photo, {
            name: '空野 ひかり', sourceLabel: 'x', from: 'timeline',
            onBeforeJump: () => order.push('before'), onAfterJump: () => order.push('after'),
        });
        item.onSourceJump!();
        expect(order).toEqual(['before', 'jump', 'after']);
        expect(openChat).toHaveBeenCalledWith({ service: photo.service, path: photo.member_path, name: '空野 ひかり', is_group_chat: false, quiet: true, message_id: 21 });
        expect(clientLog).toHaveBeenCalledWith('memories_jump', { target: 'timeline', has_target: true });
    });

    it('is what the album viewer hands out', () => {
        const { items } = albumViewerItems([photo], { nameOf: () => '空野 ひかり', sourceLabel: 'View in chat' });
        const own = memoryViewerItem(photo, { name: '空野 ひかり', sourceLabel: 'View in chat', from: 'album' });
        expect({ ...items[0], onSourceJump: undefined }).toEqual({ ...own, onSourceJump: undefined });
    });
});

describe('jumpToChat without a message', () => {
    it('opens the chat where it was and says so in the log', () => {
        jumpToChat({ service: 'hinatazaka46', member_path: photo.member_path }, '空野 ひかり', 'letters');
        expect(openChat).toHaveBeenCalledWith({ service: 'hinatazaka46', path: photo.member_path, name: '空野 ひかり', is_group_chat: false, quiet: true });
        expect(clientLog).toHaveBeenCalledWith('memories_jump', { target: 'letters', has_target: false });
    });
});
