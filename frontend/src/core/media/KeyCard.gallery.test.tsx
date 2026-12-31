import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '../../i18n';
import { resetDialogStack } from '../../design/dialog/dialogStack';
import { keyCardSeen, markKeyCardSeen, rearmKeyCards } from '../../shell/tour/tourMarks';
import type { Message } from '../../types';
import { clientLog } from '../../utils/clientLog';
import { persisted } from '../persistence/persisted';
import { MediaGalleryModal } from './MediaGalleryModal';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));
vi.mock('react-virtuoso', async () => (await import('../../__tests__/virtuosoMock')).virtuosoMock);

const EXT = { picture: 'jpg', video: 'mp4', voice: 'm4a' } as const;
const message = (id: number, type: keyof typeof EXT, extra: Partial<Message> = {}) => ({
    id, content: null, timestamp: `2026-11-0${id}T04:00:00Z`, type, is_favorite: false, media_file: `messages/a/${type}/${id}.${EXT[type]}`, ...extra,
}) as unknown as Message;

const TAB = { picture: 'Photos', video: 'Videos', voice: 'Voice messages' } as const;
const openTab = (type: keyof typeof TAB) => userEvent.click(screen.getByRole('tab', { name: TAB[type] }));
const openFirst = async (type: 'picture' | 'video') => {
    await openTab(type);
    await userEvent.click(screen.getAllByRole('button', { name: type === 'video' ? /^Open video from/ : /^Open photo from/ })[0]);
};
const gallery = (messages: Message[]) => render(
    <MediaGalleryModal isOpen onClose={vi.fn()} messages={messages} memberName="春野 ひなた" serviceId="hinatazaka46" />,
);
const card = () => screen.queryByRole('group', { name: 'The keyboard works here too' });
const showButton = () => screen.getByRole('button', { name: 'Keyboard shortcuts' });
const keys = () => within(card()!).getAllByRole('term').map((el) => el.textContent);
const cardLogs = () => vi.mocked(clientLog).mock.calls.filter(([event]) => event === 'key_card').map(([, fields]) => fields);
const videoSrc = () => document.querySelector('video')?.getAttribute('src') ?? '';
const volume = () => Number(document.querySelector<HTMLInputElement>('input[type="range"][step="0.01"]')!.value);

beforeAll(async () => { await i18n.changeLanguage('en'); });
beforeEach(() => {
    resetDialogStack();
    rearmKeyCards();
    vi.mocked(clientLog).mockClear();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 404, json: async () => ({}) }));
    vi.spyOn(persisted, 'prefsReady').mockReturnValue(true);
    vi.spyOn(window.HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    vi.spyOn(window.HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    vi.spyOn(window.HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("the key card in the gallery's own detail view", () => {
    it.each<[string, 'picture' | 'video', Message[], string[]]>([
        ['one photo', 'picture', [message(1, 'picture')], ['↑ ↓ / Wheel', 'Double-click', 'Drag', 'Esc']],
        ['photos', 'picture', [message(1, 'picture'), message(2, 'picture')], ['← →', '↑ ↓ / Wheel', 'Double-click', 'Drag', 'Esc']],
        ['one video among photos', 'video', [message(1, 'video'), message(2, 'picture')], ['Space', '↑ ↓', 'M', 'F']],
        ['videos', 'video', [message(1, 'video'), message(2, 'video')], ['Space', '↑ ↓', 'M', 'F', '← →']],
        ['a video without sound', 'video', [message(1, 'video', { is_muted: true })], ['Space', 'F']],
    ])('shows on the first open and is marked: %s', async (_name, type, messages, expected) => {
        gallery(messages);
        await openFirst(type);
        expect(keys()).toEqual(expected);
        const kind = type === 'picture' ? 'photo' : 'video';
        expect(keyCardSeen(kind)).toBe(true);
        expect(cardLogs()).toEqual([{ phase: 'shown', kind }]);
        expect(screen.getByRole('dialog', { name: 'Media viewer' })).toHaveFocus();
    });

    it('closing the detail view drops an open card; it does not come back with the next item', async () => {
        gallery([message(1, 'video')]);
        await openFirst('video');
        expect(card()).toBeInTheDocument();
        await userEvent.keyboard('{Escape}');
        expect(card()).toBeNull();
        await openFirst('video');
        expect(showButton()).toBeInTheDocument();
        expect(card()).toBeNull();
    });

    it('a click on the card does not close the viewer; "Got it" hides it and keeps the focus inside', async () => {
        gallery([message(1, 'video')]);
        await openFirst('video');
        await userEvent.click(within(card()!).getByText('Mute'));
        await userEvent.click(card()!);
        expect(card()).toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: 'Got it' }));
        expect(card()).toBeNull();
        expect(screen.getByRole('dialog', { name: 'Media viewer' })).toHaveFocus();
        expect(cardLogs()).toEqual([{ phase: 'shown', kind: 'video' }, { phase: 'dismissed', kind: 'video' }]);
    });

    it('every key on the video card works there, also right after the keyboard button was clicked', async () => {
        markKeyCardSeen('video');
        const requestFullscreen = vi.fn().mockResolvedValue(undefined);
        Object.defineProperty(window.HTMLElement.prototype, 'requestFullscreen', { configurable: true, value: requestFullscreen });
        try {
            gallery([message(1, 'video'), message(2, 'video')]);
            await openFirst('video');
            expect(card()).toBeNull();
            await userEvent.click(showButton());
            expect(keys()).toEqual(['Space', '↑ ↓', 'M', 'F', '← →']);

            const play = vi.mocked(window.HTMLMediaElement.prototype.play);
            play.mockClear();
            await userEvent.keyboard(' ');
            expect(play).toHaveBeenCalled();
            const before = volume();
            await userEvent.keyboard('{ArrowDown}');
            expect(volume()).toBeCloseTo(before - 0.05);
            await userEvent.keyboard('{ArrowUp}');
            expect(volume()).toBeCloseTo(before);
            await userEvent.keyboard('m');
            expect(screen.getByRole('button', { name: 'Unmute' })).toBeInTheDocument();
            await userEvent.keyboard('f');
            expect(requestFullscreen).toHaveBeenCalledTimes(1);
            expect(videoSrc()).toContain('/2.mp4');
            await userEvent.keyboard('{ArrowLeft}');
            expect(videoSrc()).toContain('/1.mp4');
            // The card stays while stepping between videos.
            expect(card()).toBeInTheDocument();
        } finally {
            Reflect.deleteProperty(window.HTMLElement.prototype, 'requestFullscreen');
        }
    });

    it('the voice tab has neither card nor button', async () => {
        gallery([message(1, 'voice')]);
        await openTab('voice');
        expect(card()).toBeNull();
        expect(screen.queryByRole('button', { name: 'Keyboard shortcuts' })).toBeNull();
        expect(keyCardSeen('voice')).toBe(false);
    });
});
