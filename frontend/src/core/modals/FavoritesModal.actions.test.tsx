import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import { useState } from 'react';
import { render, screen, fireEvent, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '../../i18n';
import { FavoritesModal } from './FavoritesModal';
import type { Message } from '../../types';
import { formatDateTime } from '../../utils/classnames';
import { useAppStore } from '../../store/appStore';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));
beforeAll(async () => { await i18n.changeLanguage('en'); });

const fav = (id: number, content = `ことば${id} 🌸`) => ({
    id, content, timestamp: `2026-11-0${id}T04:00:00Z`, type: 'text', is_favorite: true,
}) as unknown as Message;

const views = () => screen.getAllByRole('button', { name: 'View in chat' });
const removes = () => screen.getAllByRole('button', { name: 'Remove from favorites' });

/** The dialog over a list whose stars really go out, as the chat's do. */
function Host({ initial, onRemove }: { initial: Message[]; onRemove?: (id: number) => void }) {
    const [messages, setMessages] = useState(initial);
    return (
        <FavoritesModal
            isOpen onClose={vi.fn()} messages={messages} memberName="春野 ひなた"
            onRemoveFavorite={(id) => {
                onRemove?.(id);
                setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, is_favorite: false } : m)));
            }}
        />
    );
}

describe('FavoritesModal: back to the chat', () => {
    it('jumps to the item\'s own message', async () => {
        const onJump = vi.fn();
        render(<FavoritesModal isOpen onClose={vi.fn()} messages={[fav(1), fav(2)]} memberName="n" onJumpToMessage={onJump} />);
        await userEvent.click(views()[1]); // newest first
        expect(onJump).toHaveBeenCalledWith(1);
        expect(views()[1]).toHaveAccessibleDescription(formatDateTime(fav(1).timestamp));
    });

    it('jumps from the text of a text message too, unless the user is selecting it', async () => {
        const onJump = vi.fn();
        render(<FavoritesModal isOpen onClose={vi.fn()} messages={[fav(1)]} memberName="n" onJumpToMessage={onJump} />);
        const text = screen.getByText('ことば1 🌸');
        expect(text).toHaveClass('cursor-pointer');
        const selection = vi.spyOn(window, 'getSelection').mockReturnValue({ isCollapsed: false } as Selection);
        fireEvent.click(text);
        expect(onJump).not.toHaveBeenCalled();
        selection.mockRestore();
        fireEvent.click(text);
        expect(onJump).toHaveBeenCalledWith(1);
    });

    it('offers neither action when the caller gives none', () => {
        render(<FavoritesModal isOpen onClose={vi.fn()} messages={[fav(1)]} memberName="n" />);
        expect(screen.queryByRole('button', { name: 'View in chat' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Remove from favorites' })).toBeNull();
        expect(screen.getByText('ことば1 🌸')).not.toHaveClass('cursor-pointer');
    });
});

describe('FavoritesModal: removing', () => {
    it('removes the item and keeps the focus in the list', async () => {
        const onRemove = vi.fn();
        render(<Host initial={[fav(1), fav(2), fav(3)]} onRemove={onRemove} />);
        await userEvent.click(removes()[1]);
        expect(onRemove).toHaveBeenCalledWith(2);
        expect(screen.queryByText('ことば2 🌸')).toBeNull();
        expect(removes()[1]).toHaveFocus(); // the item that took its place
        await userEvent.click(removes()[1]);
        expect(removes()[0]).toHaveFocus(); // the last one went: the one before it
    });

    it('moves the focus to the dialog when the last favourite goes', async () => {
        render(<Host initial={[fav(1)]} />);
        await userEvent.click(removes()[0]);
        const dialog = screen.getByRole('dialog', { name: 'Favorites' });
        expect(within(dialog).getByText('No favorites yet')).toBeInTheDocument();
        expect(dialog).toHaveFocus();
    });
});

describe('FavoritesModal: a video in the viewer', () => {
    afterEach(() => { vi.unstubAllGlobals(); useAppStore.setState({ transcriptionEnabled: false }); });
    const video = { ...fav(4), type: 'video', content: null, media_file: 'messages/a/video/4.mp4' } as unknown as Message;

    const open = async (props: { getMemberPath?: (m: Message) => string | undefined } = {}) => {
        render(<FavoritesModal isOpen onClose={vi.fn()} messages={[video]} memberName="春野 ひなた" serviceId="hinatazaka46" {...props} />);
        await userEvent.click(screen.getByRole('button', { name: /^Open video/ }));
        return screen.getByRole('dialog', { name: 'Media viewer' });
    };

    it('plays in the app\'s own player, not with the browser\'s controls', async () => {
        const viewer = await open();
        const el = viewer.querySelector('video')!;
        expect(el).not.toHaveAttribute('controls');
        expect(within(viewer).getByRole('slider', { name: i18n.t('media.seek') })).toBeInTheDocument();
        // The player's own keys: M mutes.
        const before = within(viewer).getByRole('button', { name: 'Mute' });
        expect(before).toBeInTheDocument();
        fireEvent.keyDown(document.body, { key: 'm' });
        expect(within(viewer).getByRole('button', { name: 'Unmute' })).toBeInTheDocument();
        // The frame's caption stays.
        expect(within(viewer).getByText('春野 ひなた')).toHaveAttribute('lang', 'ja');
    });

    it('looks up the video\'s subtitles in its own member folder', async () => {
        const fetchMock = vi.fn((_url: string) => Promise.resolve({ ok: false, status: 404, json: async () => ({}) }));
        vi.stubGlobal('fetch', fetchMock);
        useAppStore.setState({ transcriptionEnabled: true });
        await open({ getMemberPath: (m) => `room/member-${m.id}` });
        expect(fetchMock.mock.calls.some(([url]) => decodeURIComponent(String(url)).includes('room/member-4'))).toBe(true);
    });
});
