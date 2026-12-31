import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '../../i18n';
import type { Message } from '../../types';
import { FavoritesModal } from './FavoritesModal';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));

const media = (id: number, type: 'picture' | 'video', day: string): Message => ({
    id, type, content: null, timestamp: `2024-01-${day}T10:00:00Z`, is_favorite: true,
    media_file: `messages/a/${type}/${id}.${type === 'picture' ? 'jpg' : 'mp4'}`,
}) as Message;
const OLD = media(1, 'picture', '10');
const NEW = media(2, 'picture', '12');

beforeAll(async () => { await i18n.changeLanguage('en'); });
beforeEach(() => {
    vi.stubGlobal('IntersectionObserver', class { observe = vi.fn(); unobserve = vi.fn(); disconnect = vi.fn(); });
});
afterEach(() => { vi.unstubAllGlobals(); });

const viewer = () => screen.getByRole('dialog', { name: 'Media viewer' });
const openFirstPhoto = async () => {
    await userEvent.click(within(screen.getByTestId('modal-body')).getAllByRole('button', { name: /^Open photo/ })[0]);
    return viewer();
};

describe('FavoritesModal viewer (the shared media viewer)', () => {
    it('its link closes the viewer and jumps to that message', async () => {
        const onJump = vi.fn();
        render(<FavoritesModal isOpen onClose={vi.fn()} messages={[OLD, NEW]} memberName="春野 ひなた" serviceId="hinatazaka46" onJumpToMessage={onJump} />);
        const v = await openFirstPhoto(); // newest first: message 2
        await userEvent.click(within(v).getByRole('button', { name: 'View in chat' }));
        expect(onJump).toHaveBeenCalledWith(2);
        expect(screen.queryByRole('dialog', { name: 'Media viewer' })).toBeNull();
    });

    it('offers no link without a jump handler', async () => {
        render(<FavoritesModal isOpen onClose={vi.fn()} messages={[OLD]} memberName="春野 ひなた" serviceId="hinatazaka46" />);
        const v = await openFirstPhoto();
        expect(within(v).queryByRole('button', { name: 'View in chat' })).toBeNull();
    });

    it('steps to the older favourite, whose link then jumps to it', async () => {
        const onJump = vi.fn();
        render(<FavoritesModal isOpen onClose={vi.fn()} messages={[OLD, NEW]} memberName="春野 ひなた" serviceId="hinatazaka46" onJumpToMessage={onJump} />);
        await openFirstPhoto();
        await userEvent.keyboard('{ArrowLeft}');
        expect(viewer().querySelector('img')).toHaveAttribute('src', '/api/content/media/hinatazaka46/messages/a/picture/1.jpg');
        await userEvent.click(within(viewer()).getByRole('button', { name: 'View in chat' }));
        expect(onJump).toHaveBeenCalledWith(1);
    });

    it('Escape closes only the viewer, then the dialog', async () => {
        const onClose = vi.fn();
        render(<FavoritesModal isOpen onClose={onClose} messages={[OLD]} memberName="春野 ひなた" serviceId="hinatazaka46" onJumpToMessage={vi.fn()} />);
        await openFirstPhoto();
        await userEvent.keyboard('{Escape}');
        expect(screen.queryByRole('dialog', { name: 'Media viewer' })).toBeNull();
        expect(screen.getByRole('dialog', { name: 'Favorites' })).toBeInTheDocument();
        expect(onClose).not.toHaveBeenCalled();
        await userEvent.keyboard('{Escape}');
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('a video keeps the app player, its sound flag and the subtitles\' folder', async () => {
        const video = { ...media(4, 'video', '11'), is_muted: true } as Message;
        const getMemberPath = vi.fn(() => 'room/path');
        render(<FavoritesModal isOpen onClose={vi.fn()} messages={[video]} memberName="春野 ひなた" serviceId="hinatazaka46" getMemberPath={getMemberPath} onJumpToMessage={vi.fn()} />);
        await userEvent.click(screen.getByRole('button', { name: /^Open video/ }));
        const el = viewer().querySelector('video')!;
        expect(el).not.toHaveAttribute('controls');
        expect(getMemberPath).toHaveBeenCalledWith(video);
        expect(within(viewer()).queryByRole('button', { name: 'Mute' })).toBeNull();
        expect(within(viewer()).getByTestId('viewer-sender')).toHaveTextContent('春野 ひなた');
    });
});
