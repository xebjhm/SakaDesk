import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '../../i18n';
import { useAppStore } from '../../store/appStore';
import type { Message } from '../../types';
import { MediaGalleryModal } from './MediaGalleryModal';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));
vi.mock('react-virtuoso', async () => (await import('../../__tests__/virtuosoMock')).virtuosoMock);

const ROOM = '日向坂46/messages/43 日向坂46';
const SENDERS: Record<string, { name: string; avatar: string; path: string }> = {
    1: { name: '春野 ひなた', avatar: '/a1.jpg', path: `${ROOM}/1 春野 ひなた` },
    2: { name: '海辺 しずく 🍓', avatar: '/a2.jpg', path: `${ROOM}/2 海辺 しずく 🍓` },
};
const item = (id: number, member: string, type: 'voice' | 'picture', day: string) => ({
    id, member_id: member, member_name: SENDERS[member].name, content: null, timestamp: `2026-11-${day}T04:00:00Z`, type,
    is_favorite: false, media_file: `messages/43 日向坂46/x/${id}.${type === 'voice' ? 'm4a' : 'jpg'}`, media_duration: 12,
}) as unknown as Message;
const MESSAGES = [item(11, '1', 'voice', '05'), item(12, '2', 'voice', '04'), item(13, '2', 'picture', '03')];

const senderOf = (m: Message) => SENDERS[String(m.member_id)];
let fetchMock: ReturnType<typeof vi.fn>;
const asked = () => fetchMock.mock.calls.map(([url]) => decodeURIComponent(String(url)));

function renderGallery(getMemberPath: (m: Message) => string | undefined = (m) => senderOf(m).path) {
    render(
        <MediaGalleryModal
            isOpen onClose={vi.fn()} messages={MESSAGES} memberName="部屋 🏠" memberAvatar="/room.jpg"
            memberPath={ROOM} serviceId="hinatazaka46"
            getSender={(m) => ({ name: senderOf(m).name, avatar: senderOf(m).avatar })}
            getMemberPath={getMemberPath}
        />,
    );
}

describe('MediaGalleryModal in a group room (FEMM-4)', () => {
    beforeAll(async () => { await i18n.changeLanguage('en'); });
    beforeEach(() => {
        useAppStore.setState({ transcriptionEnabled: true });
        Element.prototype.scrollIntoView = vi.fn();
        fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 404, json: async () => ({}) });
        vi.stubGlobal('fetch', fetchMock);
    });
    afterEach(() => {
        vi.unstubAllGlobals();
        useAppStore.setState({ transcriptionEnabled: true });
    });

    it('names each voice by its own sender and asks for its transcript in that member\'s folder', async () => {
        renderGallery();
        await userEvent.click(screen.getByRole('tab', { name: i18n.t('media.tabs.voice') }));
        const first = screen.getByRole('button', { name: /春野 ひなた/, pressed: true });
        const second = screen.getByRole('button', { name: /海辺 しずく 🍓/, pressed: false });
        expect(first.querySelector('img')).toHaveAttribute('src', '/a1.jpg');
        expect(second.querySelector('img')).toHaveAttribute('src', '/a2.jpg');
        expect(screen.queryByText('部屋 🏠')).toBeNull();

        await waitFor(() => {
            expect(asked()).toContain(`/api/transcription/hinatazaka46/11?member_path=${SENDERS[1].path}`);
            expect(asked()).toContain(`/api/transcription/hinatazaka46/12?member_path=${SENDERS[2].path}`);
        });
        expect(asked().some((url) => url.endsWith(`member_path=${ROOM}`))).toBe(false);
    });

    it('sends the chosen voice to transcription with its own member folder', async () => {
        renderGallery();
        await userEvent.click(screen.getByRole('tab', { name: i18n.t('media.tabs.voice') }));
        await userEvent.click(screen.getByRole('button', { name: /海辺 しずく 🍓/, pressed: false }));
        await userEvent.click(screen.getByRole('button', { name: i18n.t('transcription.transcribe') }));
        await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/transcription/transcribe', expect.anything()));
        const call = fetchMock.mock.calls.find(([url]) => url === '/api/transcription/transcribe')!;
        expect(JSON.parse((call[1] as RequestInit).body as string)).toMatchObject({ message_id: 12, member_path: SENDERS[2].path });
    });

    it('names the sender in the detail view', async () => {
        renderGallery();
        await userEvent.click(screen.getByRole('button', { name: /^Open photo from / }));
        const viewer = await screen.findByRole('dialog', { name: i18n.t('common.mediaViewer') });
        expect(within(viewer).getByText('海辺 しずく 🍓')).toBeInTheDocument();
    });

    it('a member without a known folder never falls back to the room\'s folder', async () => {
        renderGallery(() => undefined);
        await userEvent.click(screen.getByRole('tab', { name: i18n.t('media.tabs.voice') }));
        expect(screen.getByRole('button', { name: /春野 ひなた/, pressed: true })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: i18n.t('transcription.transcribe') })).toBeNull();
        expect(asked().some((url) => url.includes('member_path='))).toBe(false);
    });

    it('with transcription off, the voice rows look nothing up and say nothing about a transcript (FEMM-10)', async () => {
        useAppStore.setState({ transcriptionEnabled: false });
        renderGallery();
        await userEvent.click(screen.getByRole('tab', { name: i18n.t('media.tabs.voice') }));
        expect(screen.getByRole('button', { name: /春野 ひなた/, pressed: true })).toBeInTheDocument();
        expect(asked().some((url) => url.startsWith('/api/transcription/'))).toBe(false);
        expect(screen.queryByText(i18n.t('transcription.noTranscript'))).toBeNull();
    });
});
