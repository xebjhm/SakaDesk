import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { VirtuosoMockContext } from 'react-virtuoso';
import i18n from '../../../i18n';

vi.mock('../../../utils/clientLog', () => ({ clientLog: vi.fn() }));
vi.mock('../../../shell/openChat', () => ({ openChat: vi.fn() }));
vi.mock('../api', async (importOriginal) => {
    const real = await importOriginal<typeof import('../api')>();
    return { ...real, fetchNameMoments: vi.fn(), fetchDay: vi.fn(), fetchCapsule: vi.fn() };
});
vi.mock('../../messages/letters', async (importOriginal) => {
    const real = await importOriginal<typeof import('../../messages/letters')>();
    return { ...real, fetchLocalLetters: vi.fn() };
});
import { clientLog } from '../../../utils/clientLog';
import { openChat } from '../../../shell/openChat';
import { fetchCapsule, fetchDay, fetchNameMoments } from '../api';
import { fetchLocalLetters } from '../../messages/letters';
import { MEMBER_PATH, memoryMessage } from '../__fixtures__/memories';
import { dayPayload } from '../day/__fixtures__';
import { CorkBoard } from '../favorites/CorkBoard';
import { NOTE, PRINT, VOICE } from '../favorites/__fixtures__';
import { GachaCard } from '../gacha/GachaCard';
import { gachaPull, missingPull } from '../gacha/__fixtures__';
import { CardDetail } from '../memoir/CardDetail';
import { NameMoments } from '../memoir/NameMoments';
import { SentLetter } from '../memoir/SentLetter';
import { card } from '../memoir/__fixtures__';
import { NowPlaying } from '../radio/NowPlaying';
import { radioTrack } from '../radio/__fixtures__';
import { NicknameProvider } from './useNickname';
import { stopMemoriesVoices } from './voicePlayback';

beforeAll(async () => { await i18n.changeLanguage('en'); });
beforeEach(() => {
    act(() => stopMemoriesVoices());
    vi.mocked(clientLog).mockClear();
    vi.mocked(openChat).mockClear();
    vi.mocked(fetchCapsule).mockReset().mockResolvedValue({ notes: [] });
    vi.mocked(fetchDay).mockReset().mockResolvedValue(dayPayload({ messages: [] }));
});

const JUMP = { name: 'View in chat' };
const jumpLogs = () => vi.mocked(clientLog).mock.calls.filter(([e]) => e === 'memories_jump').map(([, f]) => f);
const withNickname = (ui: React.ReactElement) => <NicknameProvider nickname="みーぱん">{ui}</NicknameProvider>;

describe('direct "View in chat" on Memories surfaces', () => {
    it('cork board: every pinned item jumps on its own, without opening the film strip', async () => {
        const onOpen = vi.fn();
        render(withNickname(<CorkBoard items={[NOTE, PRINT, VOICE]} onOpen={onOpen} />));
        for (const item of [NOTE, PRINT, VOICE]) {
            const article = screen.getByTestId(`cork-item-${item.id}`);
            const jump = within(article).getByRole('button', JUMP);
            // A sibling of the card's own button, never inside it.
            expect(jump.parentElement).toBe(article);
            await userEvent.click(jump);
            expect(openChat).toHaveBeenLastCalledWith({
                service: item.service, path: item.member_path, name: item.name, is_group_chat: false, quiet: true, message_id: item.id,
            });
        }
        expect(onOpen).not.toHaveBeenCalled();
        expect(jumpLogs()).toEqual(Array(3).fill({ target: 'favorites', has_target: true }));
    });

    it('gacha card: jumps to the pulled message; a missing one offers none', async () => {
        const pull = gachaPull();
        const props = { favorited: false, onToggleFavorite: vi.fn(), onContext: vi.fn(), reducedMotion: true };
        const { unmount } = render(withNickname(<GachaCard pull={pull} {...props} />));
        await userEvent.click(screen.getByRole('button', JUMP));
        expect(openChat).toHaveBeenCalledWith({
            service: 'hinatazaka46', path: MEMBER_PATH, name: '空野 ひかり', is_group_chat: false, quiet: true, message_id: pull.message.id,
        });
        expect(jumpLogs()).toEqual([{ target: 'gacha', has_target: true }]);
        expect(props.onContext).not.toHaveBeenCalled();
        unmount();
        render(withNickname(<GachaCard pull={missingPull()} {...props} />));
        expect(screen.queryByRole('button', JUMP)).toBeNull();
    });

    it('radio: the track on air jumps to its voice message', async () => {
        const track = radioTrack(31);
        const { rerender } = render(<NowPlaying track={track} name="空野 ひかり" analyser={null} playing={false} />);
        await userEvent.click(screen.getByRole('button', JUMP));
        expect(openChat).toHaveBeenLastCalledWith({
            service: 'hinatazaka46', path: MEMBER_PATH, name: '空野 ひかり', is_group_chat: false, quiet: true, message_id: 31,
        });
        // 全員: no name is given, so the room's own is used.
        rerender(<NowPlaying track={track} name={null} analyser={null} playing={false} />);
        await userEvent.click(screen.getByRole('button', JUMP));
        expect(openChat).toHaveBeenLastCalledWith(expect.objectContaining({ name: '空野 ひかり', message_id: 31 }));
        expect(jumpLogs()).toEqual(Array(2).fill({ target: 'radio', has_target: true }));
    });

    it('name moments: the button beside a row jumps; the row still opens the film strip', async () => {
        vi.mocked(fetchNameMoments).mockReset().mockResolvedValue({
            years: [2024],
            items: [{ message: memoryMessage({ id: 4 }), sentence: '%%%、おはよう🌸' }],
        });
        render(
            <VirtuosoMockContext.Provider value={{ viewportHeight: 600, itemHeight: 60 }}>
                {withNickname(<NameMoments service="hinatazaka46" memberPath={MEMBER_PATH} name="空野 ひかり" onBack={vi.fn()} />)}
            </VirtuosoMockContext.Provider>,
        );
        const row = await screen.findByTestId('name-moment');
        const item = row.closest('[role="listitem"]') as HTMLElement;
        const jump = within(item).getByRole('button', JUMP);
        expect(row).not.toContainElement(jump);
        await userEvent.click(jump);
        expect(openChat).toHaveBeenCalledWith({
            service: 'hinatazaka46', path: MEMBER_PATH, name: '空野 ひかり', is_group_chat: false, quiet: true, message_id: 4,
        });
        expect(jumpLogs()).toEqual([{ target: 'names', has_target: true }]);
        expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('avatar-change card: each paper jumps to its own message and closes the card', async () => {
        const onClose = vi.fn();
        const change = card({
            key: 'change.avatar.1', date: '2024-08-01', face: null,
            detail: { days: 30, new_url: '/api/content/media/new.jpg' },
            refs: {
                old_last: memoryMessage({ id: 70, ts: '2024-07-31T10:00:00Z', text: 'またね' }),
                new_first: memoryMessage({ id: 71, ts: '2024-08-01T10:00:00Z', text: 'ただいま' }),
            },
        });
        render(withNickname(<CardDetail service="hinatazaka46" memberPath={MEMBER_PATH} name="空野 ひかり" card={change} onClose={onClose} />));
        const papers = within(screen.getByTestId('card-detail-change')).getAllByRole('button', JUMP);
        expect(papers).toHaveLength(2);
        await userEvent.click(papers[0]);
        expect(openChat).toHaveBeenLastCalledWith(expect.objectContaining({ path: MEMBER_PATH, message_id: 70 }));
        await userEvent.click(papers[1]);
        expect(openChat).toHaveBeenLastCalledWith(expect.objectContaining({ path: MEMBER_PATH, message_id: 71 }));
        expect(jumpLogs()).toEqual(Array(2).fill({ target: 'binder', has_target: true }));
        expect(onClose).toHaveBeenCalledTimes(2);
    });

    it('sent letter: the viewer\'s link opens her chat at the letter through the shared jump and logs it', async () => {
        vi.mocked(fetchLocalLetters).mockReset().mockResolvedValue([
            { id: 1, text: 'はじめての手紙です🌸', created_at: '2024-08-01T03:00:00Z', image_url: null, width: null, height: null },
        ]);
        const onClose = vi.fn();
        render(<SentLetter service="hinatazaka46" name="空野 ひかり" letter={{ member_path: MEMBER_PATH, id: 1 }} onClose={onClose} />);
        await screen.findByText('はじめての手紙です🌸');
        await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /chat/i }));
        expect(openChat).toHaveBeenCalledWith({ service: 'hinatazaka46', path: MEMBER_PATH, name: '空野 ひかり', is_group_chat: false, quiet: true, letter_id: 1 });
        expect(jumpLogs()).toEqual([{ target: 'letters', has_target: true }]);
        expect(onClose).toHaveBeenCalled();
    });
});
