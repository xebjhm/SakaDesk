import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '../../../i18n';
import { useAppStore } from '../../../store/appStore';
import { resetDialogStack } from '../../../design/dialog/dialogStack';
import { installMediaTileHarness } from '../../../__tests__/mediaTileHarness';

vi.mock('../../../utils/clientLog', () => ({ clientLog: vi.fn() }));
vi.mock('../../../shell/openChat', () => ({ openChat: vi.fn() }));
vi.mock('../../../utils/download', () => ({ downloadMedia: vi.fn() }));
vi.mock('../../../utils/clipboard', () => ({
    copyImageToClipboard: vi.fn(() => Promise.resolve()),
    copyVideoToClipboard: vi.fn(() => Promise.resolve()),
}));
import { clientLog } from '../../../utils/clientLog';
import { openChat } from '../../../shell/openChat';
import { downloadMedia } from '../../../utils/download';
import { copyVideoToClipboard } from '../../../utils/clipboard';
import { GachaCard } from '../gacha/GachaCard';
import { gachaPull } from '../gacha/__fixtures__';
import { NowPlaying } from '../radio/NowPlaying';
import { radioTrack } from '../radio/__fixtures__';
import { NicknameProvider } from './useNickname';

beforeAll(async () => { await i18n.changeLanguage('en'); });
beforeEach(() => {
    resetDialogStack();
    installMediaTileHarness();
    vi.mocked(clientLog).mockClear();
    vi.mocked(openChat).mockClear();
    vi.mocked(downloadMedia).mockClear();
    vi.mocked(copyVideoToClipboard).mockClear();
});
afterEach(() => {
    vi.unstubAllGlobals();
    useAppStore.setState({ goldenFingerActive: false });
});

const card = (message: Parameters<typeof gachaPull>[1]) => render(
    <NicknameProvider nickname="みーぱん">
        <GachaCard pull={gachaPull({ reason: 'photo' }, message)} favorited={false} onToggleFavorite={vi.fn()} onContext={vi.fn()} reducedMotion />
    </NicknameProvider>,
);

describe('the gacha card\'s photo or video', () => {
    it('opens the shared media viewer, whose link jumps to her chat', async () => {
        card({ id: 31, type: 'picture', text: null, media_url: '/api/content/media/hinatazaka46/x/picture/31.jpg' });
        await userEvent.click(screen.getByRole('button', { name: 'Open photo' }));
        const viewer = await screen.findByRole('dialog', { name: 'Media viewer' });
        expect(viewer.querySelector('img')).toHaveAttribute('src', '/api/content/media/hinatazaka46/x/picture/31.jpg');
        expect(within(viewer).queryByRole('button', { name: 'Download' })).toBeNull();
        await userEvent.click(within(viewer).getByRole('button', { name: 'View in chat' }));
        expect(screen.queryByRole('dialog', { name: 'Media viewer' })).toBeNull();
        expect(openChat).toHaveBeenCalledWith(expect.objectContaining({ message_id: 31 }));
        expect(clientLog).toHaveBeenCalledWith('memories_jump', { target: 'gacha', has_target: true });
    });

    it('with golden finger on the viewer has Download', async () => {
        useAppStore.setState({ goldenFingerActive: true });
        card({ id: 31, type: 'picture', text: null, media_url: '/api/content/media/hinatazaka46/x/picture/31.jpg' });
        await userEvent.click(screen.getByRole('button', { name: 'Open photo' }));
        const viewer = await screen.findByRole('dialog', { name: 'Media viewer' });
        await userEvent.click(within(viewer).getByRole('button', { name: 'Download' }));
        expect(downloadMedia).toHaveBeenCalledWith('/api/content/media/hinatazaka46/x/picture/31.jpg', expect.stringMatching(/_31\.jpg$/));
    });

    it('a video is named as one; a still without a file is not a button', () => {
        const { unmount } = card({ id: 32, type: 'video', text: null, media_url: '/api/content/media/hinatazaka46/x/video/32.mp4' });
        expect(screen.getByRole('button', { name: 'Open video' })).toBeInTheDocument();
        unmount();
        card({ id: 33, type: 'picture', text: null, media_url: null, media_file: null });
        expect(screen.queryByRole('button', { name: 'Open photo' })).toBeNull();
    });
});

describe('the radio\'s track on air', () => {
    const track = radioTrack(5);
    const src = track.message.media_url as string;

    it('offers Download and Copy for the voice only while golden finger is on', async () => {
        const { rerender } = render(<NowPlaying track={track} name="空野 ひかり" analyser={null} playing={false} />);
        const bar = screen.getByTestId('now-playing');
        expect(within(bar).queryByRole('button', { name: 'Download' })).toBeNull();
        expect(within(bar).queryByRole('button', { name: 'Copy' })).toBeNull();
        expect(within(bar).getByRole('button', { name: 'View in chat' })).toBeInTheDocument();

        useAppStore.setState({ goldenFingerActive: true });
        rerender(<NowPlaying track={track} name="空野 ひかり" analyser={null} playing={false} />);
        await userEvent.click(within(bar).getByRole('button', { name: 'Download' }));
        expect(downloadMedia).toHaveBeenCalledWith(src, expect.stringMatching(/^2024-09-22_\d{4}_5\.m4a$/));
        await userEvent.click(within(bar).getByRole('button', { name: 'Copy' }));
        expect(copyVideoToClipboard).toHaveBeenCalledWith(src);
        expect(await within(bar).findByText('Copied to clipboard')).toHaveAttribute('aria-hidden', 'true');
    });
});
