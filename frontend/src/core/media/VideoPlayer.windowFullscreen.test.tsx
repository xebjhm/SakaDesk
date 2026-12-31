import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { useAppStore } from '../../store/appStore';
import { VideoPlayer } from './VideoPlayer';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));
vi.mock('../../utils/clipboard', () => ({
    copyImageToClipboard: vi.fn(() => new Promise(() => {})),
    copyVideoToClipboard: vi.fn(() => new Promise(() => {})),
}));
import { copyVideoToClipboard } from '../../utils/clipboard';

describe('a chat video in the window\'s full screen', () => {
    beforeEach(() => {
        vi.mocked(copyVideoToClipboard).mockClear();
        useAppStore.setState({ goldenFingerActive: true });
        HTMLElement.prototype.showPopover = vi.fn();
        HTMLElement.prototype.hidePopover = vi.fn();
        // The desktop window refuses the browser's own full screen and takes the request itself.
        HTMLElement.prototype.requestFullscreen = vi.fn(async () => { throw new TypeError('not granted'); });
        vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ applied: true }), { status: 200 })));
    });
    afterEach(() => {
        vi.unstubAllGlobals();
        useAppStore.setState({ goldenFingerActive: false });
    });

    it('fills the window from the button and copies on Ctrl+C', async () => {
        const { container } = render(<VideoPlayer src="/v.mp4" />);
        fireEvent.keyDown(window, { key: 'c', code: 'KeyC', ctrlKey: true });
        expect(copyVideoToClipboard).not.toHaveBeenCalled();

        fireEvent.click(screen.getByRole('button', { name: 'Full screen' }));
        // jsdom does not open popovers, so it counts the lifted container as hidden.
        await screen.findByRole('button', { name: 'Exit full screen', hidden: true });
        expect(container.firstElementChild?.getAttribute('popover')).toBe('manual');

        fireEvent.keyDown(window, { key: 'c', code: 'KeyC', ctrlKey: true });
        expect(copyVideoToClipboard).toHaveBeenCalledWith('/v.mp4');
    });
});
