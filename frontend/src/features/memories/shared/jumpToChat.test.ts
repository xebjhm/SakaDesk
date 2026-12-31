import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../shell/openChat', () => ({ openChat: vi.fn() }));
vi.mock('../../../utils/clientLog', () => ({ clientLog: vi.fn() }));
import { openChat } from '../../../shell/openChat';
import { clientLog } from '../../../utils/clientLog';
import { jumpToChat } from './jumpToChat';
import { memoryMessage } from '../__fixtures__/memories';

describe('jumpToChat', () => {
    it('opens her chat at the message and logs the jump without the path', () => {
        const msg = memoryMessage({ id: 4242 });
        jumpToChat(msg, '空野 ひかり', 'album');
        expect(openChat).toHaveBeenCalledWith({
            service: 'hinatazaka46',
            path: msg.member_path,
            name: '空野 ひかり',
            is_group_chat: false,
            quiet: true,
            message_id: 4242,
        });
        expect(clientLog).toHaveBeenCalledWith('memories_jump', { target: 'album', has_target: true });
        const logged = JSON.stringify(vi.mocked(clientLog).mock.calls);
        expect(logged).not.toContain('messages/');
        expect(logged).not.toContain('空野');
    });

    it('opens her chat at a sent letter (letter_id, no message_id) and logs a target', () => {
        const { service, member_path } = memoryMessage({ id: 1 });
        vi.mocked(openChat).mockClear();
        jumpToChat({ service, member_path, letter_id: 7 }, '空野 ひかり', 'letters');
        expect(openChat).toHaveBeenCalledWith({
            service, path: member_path, name: '空野 ひかり', is_group_chat: false, quiet: true, letter_id: 7,
        });
        expect(clientLog).toHaveBeenCalledWith('memories_jump', { target: 'letters', has_target: true });
    });

    it('without an id or a letter the chat opens where it was', () => {
        const { service, member_path } = memoryMessage({ id: 1 });
        vi.mocked(openChat).mockClear();
        jumpToChat({ service, member_path }, '空野 ひかり', 'letters');
        expect(openChat).toHaveBeenCalledWith({ service, path: member_path, name: '空野 ひかり', is_group_chat: false, quiet: true });
        expect(clientLog).toHaveBeenCalledWith('memories_jump', { target: 'letters', has_target: false });
    });
});
