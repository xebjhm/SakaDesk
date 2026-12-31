import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { useRef } from 'react';
import i18n from '../../i18n';
import { useAppStore } from '../../store/appStore';
import { FeatureActiveContext } from '../../design/featureActive';
import { resetDialogStack } from '../../design/dialog/dialogStack';
import { useMediaActions, useMediaActionsActive, saveMedia, type MediaActionTarget } from './useMediaActions';
import { MediaActionIconButtons, MediaActionToast, MediaDownloadButton } from './MediaActionControls';

vi.mock('../../utils/clientLog', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../utils/clientLog')>()),
    clientLog: vi.fn(),
}));
vi.mock('../../utils/download', () => ({ downloadMedia: vi.fn() }));
vi.mock('../../utils/clipboard', () => ({
    copyImageToClipboard: vi.fn(() => Promise.resolve()),
    copyVideoToClipboard: vi.fn(() => Promise.resolve()),
}));
import { clientLog } from '../../utils/clientLog';
import { downloadMedia } from '../../utils/download';
import { copyImageToClipboard, copyVideoToClipboard } from '../../utils/clipboard';

const PHOTO: MediaActionTarget = { src: '/api/content/media/s/messages/a/picture/12.jpg', type: 'picture', timestamp: '2026-03-03T05:33:00Z' };
const VOICE: MediaActionTarget = { src: '/api/content/media/s/messages/a/voice/13.m4a', type: 'voice', timestamp: '2026-03-03T05:33:00Z' };
const VIDEO: MediaActionTarget = { src: '/api/content/media/s/messages/a/video/14.mp4', type: 'video' };
const CTRL_C: KeyboardEventInit = { key: 'c', code: 'KeyC', ctrlKey: true };

beforeAll(async () => { await i18n.changeLanguage('en'); });
beforeEach(() => {
    resetDialogStack();
    vi.mocked(clientLog).mockClear();
    vi.mocked(downloadMedia).mockClear();
    vi.mocked(copyImageToClipboard).mockReset().mockResolvedValue(undefined);
    vi.mocked(copyVideoToClipboard).mockReset().mockResolvedValue(undefined);
    useAppStore.setState({ goldenFingerActive: true });
});
afterEach(() => { useAppStore.setState({ goldenFingerActive: false }); });

describe('useMediaActions', () => {
    it('reports golden finger and saves under the dated name', () => {
        const { result } = renderHook(() => useMediaActions(PHOTO));
        expect(result.current.active).toBe(true);
        act(() => result.current.download());
        expect(downloadMedia).toHaveBeenCalledTimes(1);
        const [src, name] = vi.mocked(downloadMedia).mock.calls[0];
        expect(src).toBe(PHOTO.src);
        expect(name).toMatch(/^2026-03-03_\d{4}_12\.jpg$/);
        saveMedia(VIDEO.src);
        expect(vi.mocked(downloadMedia).mock.calls[1]).toEqual([VIDEO.src, '14.mp4']);
    });

    it('copies a picture through the page and a video or voice file through the backend, with a toast', async () => {
        const photo = renderHook(() => useMediaActions(PHOTO));
        act(() => photo.result.current.copy());
        expect(copyImageToClipboard).toHaveBeenCalledWith(PHOTO.src);
        await waitFor(() => expect(photo.result.current.toastMessage).toBe('Copied to clipboard'));

        const voice = renderHook(() => useMediaActions(VOICE));
        act(() => voice.result.current.copy());
        expect(copyVideoToClipboard).toHaveBeenCalledWith(VOICE.src);
        await waitFor(() => expect(voice.result.current.toastMessage).toBe('Copied to clipboard'));

        const video = renderHook(() => useMediaActions(VIDEO));
        act(() => video.result.current.copy());
        expect(copyVideoToClipboard).toHaveBeenCalledWith(VIDEO.src);
        expect(clientLog).not.toHaveBeenCalled();
    });

    it('a failed copy shows the failure toast and leaves a breadcrumb with codes only', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        vi.mocked(copyVideoToClipboard).mockRejectedValue(new TypeError('Clipboard API error: 501'));
        const { result } = renderHook(() => useMediaActions(VOICE));
        act(() => result.current.copy());
        await waitFor(() => expect(result.current.toastMessage).toBe('Failed to copy'));
        expect(clientLog).toHaveBeenCalledWith('media_playback', { phase: 'copy', kind: 'voice', outcome: 'failed', error_type: 'typeerror' });
        vi.mocked(console.warn).mockRestore();
    });

    it('with golden finger off nothing is offered, copied or bound to a key', () => {
        useAppStore.setState({ goldenFingerActive: false });
        const { result } = renderHook(() => useMediaActions(PHOTO, { copyKey: true, downloadKey: true }));
        expect(result.current.active).toBe(false);
        act(() => result.current.copy());
        fireEvent.keyDown(window, CTRL_C);
        fireEvent.keyDown(window, { key: 'd', code: 'KeyD' });
        expect(copyImageToClipboard).not.toHaveBeenCalled();
        expect(downloadMedia).not.toHaveBeenCalled();
        expect(result.current.toastMessage).toBeNull();
        expect(renderHook(() => useMediaActionsActive()).result.current).toBe(false);
    });

    it('without a media item the actions do nothing', () => {
        const { result } = renderHook(() => useMediaActions(null, { copyKey: true, downloadKey: true }));
        act(() => { result.current.copy(); result.current.download(); });
        fireEvent.keyDown(window, CTRL_C);
        fireEvent.keyDown(window, { key: 'd', code: 'KeyD' });
        expect(copyImageToClipboard).not.toHaveBeenCalled();
        expect(downloadMedia).not.toHaveBeenCalled();
    });

    it('Ctrl+C copies only when asked to, while its gate allows it and no text is selected', () => {
        renderHook(() => useMediaActions(PHOTO));
        fireEvent.keyDown(window, CTRL_C);
        expect(copyImageToClipboard).not.toHaveBeenCalled();

        let open = false;
        renderHook(() => useMediaActions(PHOTO, { copyKey: () => open }));
        fireEvent.keyDown(window, CTRL_C);
        expect(copyImageToClipboard).not.toHaveBeenCalled();
        open = true;
        const selection = vi.spyOn(window, 'getSelection').mockReturnValue({ isCollapsed: false } as Selection);
        expect(fireEvent.keyDown(window, CTRL_C)).toBe(true);
        expect(copyImageToClipboard).not.toHaveBeenCalled();
        expect(clientLog).toHaveBeenCalledWith('media_playback', { phase: 'copy', kind: 'picture', outcome: 'left_to_selection' });
        selection.mockRestore();
        expect(fireEvent.keyDown(window, CTRL_C)).toBe(false);
        expect(copyImageToClipboard).toHaveBeenCalledTimes(1);
    });

    it('D downloads; not with Ctrl / Alt / Meta, in a field, when already handled, or in a hidden feature', () => {
        const { unmount } = renderHook(() => useMediaActions(PHOTO, { downloadKey: true }));
        fireEvent.keyDown(window, { key: 'd', code: 'KeyD', ctrlKey: true });
        fireEvent.keyDown(window, { key: 'd', code: 'KeyD', altKey: true });
        fireEvent.keyDown(window, { key: 'd', code: 'KeyD', metaKey: true });
        const field = document.body.appendChild(document.createElement('input'));
        fireEvent.keyDown(field, { key: 'd', code: 'KeyD' });
        const taken = (e: KeyboardEvent) => e.preventDefault();
        document.addEventListener('keydown', taken);
        fireEvent.keyDown(document.body, { key: 'd', code: 'KeyD' });
        document.removeEventListener('keydown', taken);
        expect(downloadMedia).not.toHaveBeenCalled();
        expect(fireEvent.keyDown(document.body, { key: 'D', code: 'KeyD', shiftKey: true })).toBe(false);
        expect(downloadMedia).toHaveBeenCalledTimes(1);
        field.remove();
        unmount();

        renderHook(() => useMediaActions(PHOTO, { downloadKey: true }), {
            wrapper: ({ children }) => <FeatureActiveContext.Provider value={false}>{children}</FeatureActiveContext.Provider>,
        });
        fireEvent.keyDown(window, { key: 'd', code: 'KeyD' });
        expect(downloadMedia).toHaveBeenCalledTimes(1);
    });

    it('D is left to a dialog the media is not in', () => {
        const Box = () => {
            const box = useRef<HTMLDivElement>(null);
            useMediaActions(PHOTO, { downloadKey: true, box });
            return <div ref={box} />;
        };
        render(<><Box /><div role="dialog"><button type="button">Other</button></div></>);
        fireEvent.keyDown(screen.getByRole('button', { name: 'Other' }), { key: 'd', code: 'KeyD' });
        expect(downloadMedia).not.toHaveBeenCalled();
        fireEvent.keyDown(document.body, { key: 'd', code: 'KeyD' });
        expect(downloadMedia).toHaveBeenCalledTimes(1);
    });
});

describe('the media action controls', () => {
    it('the toast is hidden from assistive tech and draws nothing without a message', () => {
        const { rerender, container } = render(<MediaActionToast message={null} />);
        expect(container).toBeEmptyDOMElement();
        rerender(<MediaActionToast message="コピーしました 📋" />);
        expect(screen.getByText('コピーしました 📋')).toHaveAttribute('aria-hidden', 'true');
        expect(screen.getByText('コピーしました 📋')).toHaveClass('bg-toast', 'absolute');
        rerender(<MediaActionToast message="コピーしました 📋" placement="inline" />);
        expect(screen.getByText('コピーしました 📋')).not.toHaveClass('absolute');
    });

    it('the Download button and the icon buttons call the actions', () => {
        const actions = { download: vi.fn(), copy: vi.fn() };
        render(<><MediaDownloadButton onDownload={actions.download} /><MediaActionIconButtons actions={actions} /></>);
        for (const button of screen.getAllByRole('button', { name: 'Download' })) fireEvent.click(button);
        expect(actions.download).toHaveBeenCalledTimes(2);
        fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
        expect(actions.copy).toHaveBeenCalledTimes(1);
    });
});
