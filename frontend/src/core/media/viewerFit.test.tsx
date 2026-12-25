/**
 * Every viewer fills the window with the photo or video, enlarging small media: on a large or
 * high-resolution screen a 768 x 1024 photo or a 540 x 720 video used to sit small in the middle.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import i18n from '../../i18n';
import { server } from '../../__tests__/mocks/server';
import { resetDialogStack } from '../../design/dialog/dialogStack';
import type { Message } from '../../types';
import { formatDateTime } from '../../utils/classnames';
import { MediaViewerModal } from './PhotoDetailModal';
import { MediaGalleryModal } from './MediaGalleryModal';
import { FavoritesModal } from '../modals/FavoritesModal';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));
vi.mock('react-virtuoso', async () => (await import('../../__tests__/virtuosoMock')).virtuosoMock);
beforeAll(async () => { await i18n.changeLanguage('en'); });
beforeEach(() => {
    resetDialogStack();
    Element.prototype.scrollIntoView = vi.fn();
    window.HTMLMediaElement.prototype.play = (() => Promise.resolve()) as never;
    window.HTMLMediaElement.prototype.pause = (() => undefined) as never;
    window.HTMLMediaElement.prototype.load = (() => undefined) as never;
    server.use(http.patch('/api/app-state/prefs', () => HttpResponse.json({})));
});
afterEach(() => vi.unstubAllGlobals());

const fitWidth = (el: Element) => (el as HTMLElement).style.getPropertyValue('--media-fit-width');

function loadImage(img: HTMLImageElement, width: number, height: number) {
    Object.defineProperty(img, 'naturalWidth', { configurable: true, value: width });
    Object.defineProperty(img, 'naturalHeight', { configurable: true, value: height });
    fireEvent.load(img);
}

function loadVideo(video: HTMLVideoElement, width: number, height: number) {
    Object.defineProperty(video, 'videoWidth', { configurable: true, value: width });
    Object.defineProperty(video, 'videoHeight', { configurable: true, value: height });
    fireEvent.loadedMetadata(video);
}

const message = (id: number, type: 'picture' | 'video') => ({
    id, content: null, timestamp: '2026-11-03T04:00:00Z', type, is_favorite: true,
    media_file: `messages/a/${type}/${id}.${type === 'picture' ? 'jpg' : 'mp4'}`,
}) as unknown as Message;

describe('the media viewer', () => {
    it('fits a photo to 90 % of the window', () => {
        render(
            <MediaViewerModal
                mediaItems={[{ src: '/a.jpg', type: 'picture', timestamp: '2026-11-01T00:00:00Z' }]}
                currentIndex={0} onClose={vi.fn()} onNavigate={vi.fn()}
            />,
        );
        const img = screen.getByTestId('viewer-stage').querySelector('img')!;
        loadImage(img, 768, 1024);
        expect(fitWidth(img)).toBe('min(90vw, calc(90vh * 768 / 1024))');
    });

    it('fits a video a little shorter, leaving room for the transcript below it', () => {
        render(
            <MediaViewerModal
                mediaItems={[{ src: '/v.mp4', type: 'video', timestamp: '2026-11-01T00:00:00Z' }]}
                currentIndex={0} onClose={vi.fn()} onNavigate={vi.fn()}
            />,
        );
        const video = screen.getByTestId('viewer-stage').querySelector('video')!;
        loadVideo(video, 540, 720);
        expect(fitWidth(video)).toBe('min(90vw, calc(80vh * 540 / 720))');
    });
});

describe('the media gallery detail view', () => {
    beforeEach(() => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 404, json: async () => ({}) }));
    });

    it('fits the photo to the window, beside the caption row', async () => {
        render(<MediaGalleryModal isOpen onClose={vi.fn()} messages={[message(2, 'picture')]} memberName="春野 ひなた" serviceId="hinatazaka46" />);
        await userEvent.click(screen.getAllByRole('button', { name: /^Open photo from/ })[0]);
        const img = screen.getByTestId('viewer-stage').querySelector('img')!;
        loadImage(img, 768, 1024);
        expect(fitWidth(img)).toBe('min(calc(90vw - 2rem), calc(80vh * 768 / 1024))');
    });
});

describe('the favorites detail view', () => {
    beforeEach(() => {
        vi.stubGlobal('IntersectionObserver', class {
            observe = vi.fn(); unobserve = vi.fn(); disconnect = vi.fn();
        });
    });

    it('fits the photo to the window, beside the caption row', async () => {
        const picture = message(3, 'picture');
        render(<FavoritesModal isOpen onClose={vi.fn()} messages={[picture]} memberName="春野 ひなた" serviceId="hinatazaka46" />);
        const name = i18n.t('media.gallery.openPhoto', { date: formatDateTime(picture.timestamp) });
        await userEvent.click(within(screen.getByTestId('modal-body')).getByRole('button', { name }));
        const viewer = screen.getByRole('dialog', { name: 'Media viewer' });
        const img = within(viewer).getByRole('img', { name: 'Favorites' }) as HTMLImageElement;
        loadImage(img, 768, 1024);
        expect(fitWidth(img)).toBe('min(calc(90vw - 2rem), calc(80vh * 768 / 1024))');
    });

    it('fits the video the same way', async () => {
        render(<FavoritesModal isOpen onClose={vi.fn()} messages={[message(4, 'video')]} memberName="春野 ひなた" serviceId="hinatazaka46" />);
        const card = within(screen.getByTestId('modal-body')).getAllByRole('button').find((b) => b.querySelector('[data-testid="video-skeleton"], video'))!;
        await userEvent.click(card);
        const video = screen.getByRole('dialog', { name: 'Media viewer' }).querySelector('video')!;
        loadVideo(video, 540, 720);
        expect(fitWidth(video)).toBe('min(calc(90vw - 2rem), calc(80vh * 540 / 720))');
    });
});
