import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '../../i18n';
import { MediaGalleryModal } from './MediaGalleryModal';
import type { Message } from '../../types';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));
vi.mock('react-virtuoso', async () => (await import('../../__tests__/virtuosoMock')).virtuosoMock);

const item = (id: number, type: 'voice' | 'picture', timestamp: string) => ({
    id, content: null, timestamp, type, is_favorite: false, media_file: `messages/r/${type}/${id}.${type === 'voice' ? 'm4a' : 'jpg'}`, media_duration: 12,
}) as unknown as Message;
const ROOM_A = [
    item(7, 'voice', '2026-11-03T04:00:00Z'), item(3, 'voice', '2026-10-01T04:00:00Z'), item(8, 'picture', '2026-11-04T04:00:00Z'),
];
const ROOM_B = [item(21, 'voice', '2026-11-05T04:00:00Z'), item(20, 'voice', '2026-11-02T04:00:00Z'), item(22, 'picture', '2026-11-06T04:00:00Z')];

const gallery = (room: 'a' | 'b', memberPath: string | undefined = room) => (
    <MediaGalleryModal
        isOpen
        onClose={vi.fn()}
        messages={room === 'a' ? ROOM_A : ROOM_B}
        memberName={room === 'a' ? '春野 ひなた' : '海辺 しずく 🍓'}
        memberPath={memberPath}
        serviceId="hinatazaka46"
    />
);
const playing = () => document.querySelector('audio')?.getAttribute('src') ?? '';

describe('MediaGalleryModal room change', () => {
    beforeAll(async () => { await i18n.changeLanguage('en'); });
    beforeEach(() => {
        Element.prototype.scrollIntoView = vi.fn();
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 404, json: async () => ({}) }));
    });
    afterEach(() => vi.unstubAllGlobals());

    it.each([
        ['with the room\'s path', 'a', 'b'],
        ['by the list alone', 'same', 'same'],
    ])('the voice tab plays the new room\'s newest voice, not the one chosen before (FEMM-3): %s', async (_name, pathA, pathB) => {
        const { rerender } = render(gallery('a', pathA));
        await userEvent.click(screen.getByRole('tab', { name: 'Voice messages' }));
        await userEvent.click(screen.getAllByRole('button', { name: /春野 ひなた/, pressed: false })[0]);
        expect(playing()).toContain('/3.m4a');

        rerender(gallery('b', pathB));
        expect(playing()).toContain('/21.m4a');
        expect(screen.getAllByRole('button', { name: /海辺 しずく/, pressed: true })).toHaveLength(1);
    });

    it('closes the viewer opened in the previous room (FEMM-7)', async () => {
        const { rerender } = render(gallery('a'));
        await userEvent.click(screen.getByRole('button', { name: /^Open photo from / }));
        expect(await screen.findByRole('dialog', { name: 'Media viewer' })).toBeInTheDocument();
        rerender(gallery('b'));
        expect(screen.queryByRole('dialog', { name: 'Media viewer' })).toBeNull();
    });
});
