import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import i18n from '../../i18n';
import { FavoritesModal } from './FavoritesModal';
import { resetDialogStack } from '../../design/dialog/dialogStack';
import type { Message } from '../../types';
import { clientLog } from '../../utils/clientLog';
import { formatDateTime } from '../../utils/classnames';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));
beforeAll(async () => { await i18n.changeLanguage('en'); });
let ioCallback: IntersectionObserverCallback | null = null;
let ioOptions: IntersectionObserverInit | undefined;
const observe = vi.fn();
const disconnect = vi.fn();
beforeEach(() => {
    resetDialogStack();
    ioCallback = null;
    observe.mockClear();
    disconnect.mockClear();
    vi.stubGlobal('IntersectionObserver', class {
        constructor(cb: IntersectionObserverCallback, opts?: IntersectionObserverInit) { ioCallback = cb; ioOptions = opts; }
        observe = observe; unobserve = vi.fn(); disconnect = disconnect;
    });
});
afterEach(() => { vi.unstubAllGlobals(); });
const scrollIntoView = () => act(() => {
    ioCallback?.([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
});

const video = { id: 5, content: null, timestamp: '2026-11-03T04:00:00Z', type: 'video', is_favorite: true, media_file: 'messages/a/video/5.mp4' } as unknown as Message;

const renderModal = () => {
    render(<FavoritesModal isOpen onClose={vi.fn()} messages={[video]} memberName="春野 ひなた" serviceId="hinatazaka46" />);
};
const getVideo = () => screen.getByTestId('modal-body').querySelector('video') as HTMLVideoElement;

describe('FavoritesModal video cards', () => {
    it('mounts no <video> until the card scrolls into view', () => {
        renderModal();
        expect(observe).toHaveBeenCalled();
        expect(screen.getByTestId('modal-body').querySelector('video')).toBeNull();
        expect(screen.getByTestId('video-skeleton')).toBeInTheDocument();
        scrollIntoView();
        expect(getVideo()).toHaveAttribute('src', expect.stringContaining('5.mp4'));
        expect(disconnect).toHaveBeenCalled();
    });

    it('shows a shimmer sweep and a centred Film icon, static under reduced motion', () => {
        renderModal();
        const skeleton = screen.getByTestId('video-skeleton');
        expect(skeleton).toHaveClass('bg-skeleton', 'flex', 'items-center', 'justify-center', 'overflow-hidden');
        expect(skeleton).not.toHaveClass('animate-pulse');
        expect(screen.getByTestId('video-shimmer')).toHaveClass('animate-shimmer-sweep', 'via-pill', 'motion-reduce:hidden');
        expect(skeleton.querySelector('svg')).toHaveClass('text-secondary');
    });

    it('keeps the loading video laid out but invisible', () => {
        renderModal();
        scrollIntoView();
        expect(getVideo()).toHaveClass('opacity-0');
        expect(getVideo()).not.toHaveClass('hidden');
    });

    it('swaps the skeleton for the video once loaded', () => {
        renderModal();
        scrollIntoView();
        fireEvent.loadedData(getVideo());
        expect(screen.queryByTestId('video-skeleton')).toBeNull();
        expect(getVideo()).not.toHaveClass('opacity-0');
    });

    it('swaps the skeleton once metadata loads, when the engine stops there', () => {
        renderModal();
        scrollIntoView();
        fireEvent.loadedMetadata(getVideo());
        expect(screen.queryByTestId('video-skeleton')).toBeNull();
        expect(getVideo()).not.toHaveClass('opacity-0');
    });

    it('stops the shimmer and logs a breadcrumb when the video fails to load', () => {
        vi.mocked(clientLog).mockClear();
        renderModal();
        scrollIntoView();
        fireEvent.error(getVideo());
        expect(screen.queryByTestId('video-skeleton')).toBeNull();
        expect(clientLog).toHaveBeenCalledWith('favorite_video_error', { phase: 'load' });
    });

    it('roots the observer at the dialog body so rootMargin pre-loading works inside it', () => {
        renderModal();
        expect(ioOptions?.root).toBe(screen.getByTestId('modal-body'));
        expect(ioOptions?.rootMargin).toBe('200px');
    });

    it('disconnects the observer on unmount, and after the card has been seen', () => {
        const { unmount } = render(<FavoritesModal isOpen onClose={vi.fn()} messages={[video]} memberName="x" serviceId="hinatazaka46" />);
        disconnect.mockClear();
        unmount();
        expect(disconnect).toHaveBeenCalled();
        disconnect.mockClear();
        renderModal();
        scrollIntoView();
        expect(disconnect).toHaveBeenCalled();
    });

    it('logs the eager-mount fallback once per open when IntersectionObserver is missing', () => {
        vi.stubGlobal('IntersectionObserver', undefined);
        vi.mocked(clientLog).mockClear();
        const two = { ...video, id: 6, media_file: 'messages/a/video/6.mp4' } as unknown as Message;
        const { rerender } = render(<FavoritesModal isOpen onClose={vi.fn()} messages={[video, two]} memberName="x" />);
        expect(screen.getByTestId('modal-body').querySelectorAll('video')).toHaveLength(2);
        rerender(<FavoritesModal isOpen onClose={vi.fn()} messages={[video, two]} memberName="y" />);
        expect(vi.mocked(clientLog).mock.calls.filter(([e]) => e === 'favorite_video_lazy_unsupported')).toHaveLength(1);
    });

    it('releases the card video when the dialog closes', () => {
        const load = vi.mocked(HTMLMediaElement.prototype.load);
        load.mockClear();
        const { unmount } = render(<FavoritesModal isOpen onClose={vi.fn()} messages={[video]} memberName="x" serviceId="hinatazaka46" />);
        scrollIntoView();
        const el = getVideo();
        expect(el).toHaveAttribute('src', expect.stringContaining('5.mp4'));
        unmount();
        expect(el.getAttribute('src')).toBeNull();
        expect(load).toHaveBeenCalledTimes(1);
    });

    it('does not log the fallback when IntersectionObserver exists', () => {
        vi.mocked(clientLog).mockClear();
        renderModal();
        expect(clientLog).not.toHaveBeenCalledWith('favorite_video_lazy_unsupported');
    });
});

describe('FavoritesModal button names (FEMM-12)', () => {
    it('names the picture and the video button by what they open and its date', () => {
        const picture = { ...video, id: 8, type: 'picture', timestamp: '2026-11-02T04:00:00Z', media_file: 'messages/a/picture/8.jpg' } as unknown as Message;
        render(<FavoritesModal isOpen onClose={vi.fn()} messages={[video, picture]} memberName="春野 ひなた" serviceId="hinatazaka46" />);
        const name = (key: string, message: Message) => i18n.t(key, { date: formatDateTime(message.timestamp) });
        expect(screen.getByRole('button', { name: name('media.gallery.openPhoto', picture) })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: name('media.gallery.openVideo', video) })).toBeInTheDocument();
    });
});

describe('FavoritesModal voice cards', () => {
    const voice = { id: 7, content: null, timestamp: '2026-11-03T04:00:00Z', type: 'voice', is_favorite: true, media_file: 'messages/a/voice/7.m4a' } as unknown as Message;
    const renderVoice = () => {
        render(<FavoritesModal isOpen onClose={vi.fn()} messages={[voice]} memberName="春野 ひなた" serviceId="hinatazaka46" />);
    };
    const getAudio = () => screen.getByTestId('modal-body').querySelector('audio') as HTMLAudioElement | null;

    it('mounts no <audio> (so no metadata request) until the card scrolls into view', () => {
        renderVoice();
        expect(observe).toHaveBeenCalled();
        expect(getAudio()).toBeNull();
        expect(screen.getByTestId('voice-placeholder')).toBeInTheDocument();
        scrollIntoView();
        expect(getAudio()).toHaveAttribute('src', expect.stringContaining('7.m4a'));
        expect(screen.queryByTestId('voice-placeholder')).toBeNull();
        expect(disconnect).toHaveBeenCalled();
    });

    it('uses the same observer settings as the video cards', () => {
        renderVoice();
        expect(ioOptions?.root).toBe(screen.getByTestId('modal-body'));
        expect(ioOptions?.rootMargin).toBe('200px');
    });

    it('mounts the player immediately when IntersectionObserver is missing', () => {
        vi.stubGlobal('IntersectionObserver', undefined);
        renderVoice();
        expect(getAudio()).toHaveAttribute('src', expect.stringContaining('7.m4a'));
    });
});
