import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../__tests__/mocks/server';
import i18n from '../../i18n';
import { useAppStore } from '../../store/appStore';
import { resetDialogStack } from '../../design/dialog/dialogStack';
import { rearmKeyCards } from '../../shell/tour/tourMarks';
import { persisted } from '../persistence/persisted';
import { MediaViewerModal, type MediaViewerItem } from './PhotoDetailModal';
import { MediaGalleryModal } from './MediaGalleryModal';
import { VideoPlayer } from './VideoPlayer';
import { VoicePlayer } from './VoicePlayer';
import { FavoritesModal } from '../modals/FavoritesModal';
import type { Message } from '../../types';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));
vi.mock('react-virtuoso', async () => (await import('../../__tests__/virtuosoMock')).virtuosoMock);
vi.mock('../../utils/download', () => ({ downloadMedia: vi.fn() }));
vi.mock('../../utils/clipboard', () => ({
    copyImageToClipboard: vi.fn(() => Promise.resolve()),
    copyVideoToClipboard: vi.fn(() => Promise.resolve()),
}));
import { downloadMedia } from '../../utils/download';
import { copyImageToClipboard, copyVideoToClipboard } from '../../utils/clipboard';

const AT = '2026-03-03T05:33:00Z';
const photo: MediaViewerItem = { src: '/api/content/media/s/m/picture/1.jpg', type: 'picture', timestamp: AT };
const video: MediaViewerItem = { src: '/api/content/media/s/m/video/2.mp4', type: 'video', timestamp: AT };
const voice: MediaViewerItem = { src: '/api/content/media/s/m/voice/3.m4a', type: 'voice', timestamp: AT };
const D: KeyboardEventInit = { key: 'd', code: 'KeyD' };
const CTRL_C: KeyboardEventInit = { key: 'c', code: 'KeyC', ctrlKey: true };
const viewer = (item: MediaViewerItem) => (
    <MediaViewerModal mediaItems={[item]} currentIndex={0} onClose={vi.fn()} onNavigate={vi.fn()} />
);
const saved = () => vi.mocked(downloadMedia).mock.calls;

beforeAll(async () => { await i18n.changeLanguage('en'); });
beforeEach(() => {
    resetDialogStack();
    rearmKeyCards();
    vi.mocked(downloadMedia).mockClear();
    vi.mocked(copyImageToClipboard).mockClear();
    vi.mocked(copyVideoToClipboard).mockClear();
    vi.spyOn(persisted, 'prefsReady').mockReturnValue(true);
    vi.spyOn(window.HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    vi.spyOn(window.HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    vi.spyOn(window.HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    server.use(
        http.patch('/api/app-state/prefs', () => HttpResponse.json({})),
        http.get('/api/transcription/:service/:id', () => new HttpResponse(null, { status: 404 })),
        http.get('/api/media/status', () => HttpResponse.json({ state: 'idle', services: {} })),
    );
    useAppStore.setState({ goldenFingerActive: true });
});
afterEach(() => {
    vi.restoreAllMocks();
    useAppStore.setState({ goldenFingerActive: false });
});

describe('the shared viewer with golden finger on', () => {
    it.each([
        ['photo', photo, '1.jpg'],
        ['video', video, '2.mp4'],
        ['voice message', voice, '3.m4a'],
    ])('D downloads the %s once, under its dated name', (_name, item, file) => {
        render(viewer(item));
        fireEvent.keyDown(document.body, D);
        expect(saved()).toHaveLength(1);
        expect(saved()[0][0]).toBe(item.src);
        expect(saved()[0][1]).toMatch(new RegExp(`^2026-03-03_\\d{4}_${file.replace('.', '\\.')}$`));
        fireEvent.keyDown(document.body, { ...D, ctrlKey: true });
        expect(saved()).toHaveLength(1);
    });

    it('Ctrl+C copies the voice message once through the backend and shows the result', async () => {
        render(viewer(voice));
        fireEvent.keyDown(window, CTRL_C);
        expect(copyVideoToClipboard).toHaveBeenCalledTimes(1);
        expect(copyVideoToClipboard).toHaveBeenCalledWith(voice.src);
        expect(await screen.findByText('Copied to clipboard')).toHaveAttribute('aria-hidden', 'true');
    });

    it('Ctrl+C copies the photo and the video once each', () => {
        const { unmount } = render(viewer(photo));
        fireEvent.keyDown(window, CTRL_C);
        expect(copyImageToClipboard).toHaveBeenCalledTimes(1);
        unmount();
        resetDialogStack();
        render(viewer(video));
        fireEvent.keyDown(window, CTRL_C);
        expect(copyVideoToClipboard).toHaveBeenCalledTimes(1);
        expect(copyVideoToClipboard).toHaveBeenCalledWith(video.src);
    });

    it('with golden finger off D and Ctrl+C do nothing', () => {
        useAppStore.setState({ goldenFingerActive: false });
        render(viewer(photo));
        fireEvent.keyDown(document.body, D);
        fireEvent.keyDown(window, CTRL_C);
        expect(saved()).toHaveLength(0);
        expect(copyImageToClipboard).not.toHaveBeenCalled();
        expect(screen.queryByRole('button', { name: 'Download' })).toBeNull();
    });
});

describe('the key card', () => {
    const rows = () => within(screen.getByRole('group', { name: 'The keyboard works here too' })).getAllByRole('term').map((el) => el.textContent);

    it.each([['photo', photo], ['video', video], ['voice', voice]])('lists D and Ctrl+C for a %s only while golden finger is on', (_kind, item) => {
        const { unmount } = render(viewer(item));
        expect(rows().slice(-2)).toEqual(['D', 'Ctrl+C']);
        const card = screen.getByRole('group', { name: 'The keyboard works here too' });
        expect(within(card).getByText('Download')).toBeInTheDocument();
        expect(within(card).getByText('Copy')).toBeInTheDocument();
        unmount();
        resetDialogStack();
        rearmKeyCards();
        useAppStore.setState({ goldenFingerActive: false });
        render(viewer(item));
        expect(rows()).not.toContain('D');
        expect(rows()).not.toContain('Ctrl+C');
    });
});

describe('the players\' menus', () => {
    it('a chat voice bubble offers Download and Copy, and shows the copy result', async () => {
        render(<VoicePlayer src={voice.src} messageTimestamp={AT} />);
        await userEvent.click(screen.getByRole('button', { name: 'More options' }));
        await userEvent.click(screen.getByRole('menuitem', { name: 'Copy' }));
        expect(copyVideoToClipboard).toHaveBeenCalledWith(voice.src);
        expect(await screen.findByText('Copied to clipboard')).toBeInTheDocument();
        expect(screen.queryByRole('menu')).toBeNull();
        await userEvent.click(screen.getByRole('button', { name: 'More options' }));
        await userEvent.click(screen.getByRole('menuitem', { name: 'Download' }));
        expect(saved()[0][1]).toMatch(/^2026-03-03_\d{4}_3\.m4a$/);
        // An inline bubble has no D key.
        fireEvent.keyDown(document.body, D);
        expect(saved()).toHaveLength(1);
    });

    it('a chat video offers Download and Copy; neither while golden finger is off', async () => {
        const { unmount } = render(<VideoPlayer src={video.src} messageTimestamp={AT} />);
        await userEvent.click(screen.getByRole('button', { name: 'More options' }));
        await userEvent.click(screen.getByRole('menuitem', { name: 'Copy' }));
        expect(copyVideoToClipboard).toHaveBeenCalledWith(video.src);
        await userEvent.click(screen.getByRole('button', { name: 'More options' }));
        await userEvent.click(screen.getByRole('menuitem', { name: 'Download' }));
        expect(saved()[0][1]).toMatch(/^2026-03-03_\d{4}_2\.mp4$/);
        unmount();
        useAppStore.setState({ goldenFingerActive: false });
        render(<VideoPlayer src={video.src} messageTimestamp={AT} />);
        await userEvent.click(screen.getByRole('button', { name: 'More options' }));
        expect(screen.queryByRole('menuitem', { name: 'Download' })).toBeNull();
        expect(screen.queryByRole('menuitem', { name: 'Copy' })).toBeNull();
    });
});

describe('the media gallery\'s detail view', () => {
    const pic = { id: 1, content: null, timestamp: AT, type: 'picture', is_favorite: false, media_file: 'messages/a/picture/1.jpg' } as unknown as Message;

    it('D and the Download button save the photo; Ctrl+C copies it', async () => {
        Element.prototype.scrollIntoView = vi.fn();
        render(<MediaGalleryModal isOpen onClose={vi.fn()} messages={[pic]} memberName="n" serviceId="hinatazaka46" />);
        await userEvent.click(await screen.findByRole('button', { name: /^Open photo from / }));
        const dialog = await screen.findByRole('dialog', { name: 'Media viewer' });
        const src = '/api/content/media/hinatazaka46/messages/a/picture/1.jpg';
        fireEvent.keyDown(document.body, D);
        await userEvent.click(within(dialog).getByRole('button', { name: 'Download' }));
        expect(saved()).toHaveLength(2);
        for (const [url, name] of saved()) {
            expect(url).toBe(src);
            expect(name).toMatch(/^2026-03-03_\d{4}_1\.jpg$/);
        }
        fireEvent.keyDown(window, CTRL_C);
        expect(copyImageToClipboard).toHaveBeenCalledWith(src);
        await waitFor(() => expect(within(dialog).getByText('Copied to clipboard')).toBeInTheDocument());
    });
});

describe('the favourites dialog\'s voice card', () => {
    it('downloads under the message\'s date', async () => {
        let seen: IntersectionObserverCallback | null = null;
        vi.stubGlobal('IntersectionObserver', class {
            constructor(cb: IntersectionObserverCallback) { seen = cb; }
            observe = vi.fn(); unobserve = vi.fn(); disconnect = vi.fn();
        });
        try {
            const fav = { id: 7, content: null, timestamp: AT, type: 'voice', is_favorite: true, media_file: 'messages/a/voice/7.m4a' } as unknown as Message;
            render(<FavoritesModal isOpen onClose={vi.fn()} messages={[fav]} memberName="春野 ひなた" serviceId="hinatazaka46" />);
            await waitFor(() => expect(seen).not.toBeNull());
            await waitFor(() => { seen?.([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver); expect(screen.queryByTestId('voice-placeholder')).toBeNull(); });
            await userEvent.click(screen.getByRole('button', { name: 'More options' }));
            await userEvent.click(screen.getByRole('menuitem', { name: 'Download' }));
            expect(saved()[0]).toEqual([
                '/api/content/media/hinatazaka46/messages/a/voice/7.m4a',
                expect.stringMatching(/^2026-03-03_\d{4}_7\.m4a$/),
            ]);
        } finally {
            vi.unstubAllGlobals();
        }
    });
});
