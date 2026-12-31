import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { StrictMode } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '../../i18n';
import { resetDialogStack } from '../../design/dialog/dialogStack';
import { keyCardSeen, markKeyCardSeen, rearmKeyCards, type KeyCardKind } from '../../shell/tour/tourMarks';
import { clientLog } from '../../utils/clientLog';
import { persisted } from '../persistence/persisted';
import { KEY_CARD_ROWS } from './KeyCard';
import { MediaViewerModal, type MediaViewerItem } from './PhotoDetailModal';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));

const at = '2026-11-01T00:00:00Z';
const photo: MediaViewerItem = { src: '/a.jpg', type: 'picture', timestamp: at };
const photo2: MediaViewerItem = { src: '/b.jpg', type: 'picture', timestamp: at };
const video: MediaViewerItem = { src: '/v.mp4', type: 'video', timestamp: at };
const voice: MediaViewerItem = { src: '/v.m4a', type: 'voice', timestamp: at };

const viewer = (items: MediaViewerItem[], index = 0, onNavigate = vi.fn(), onClose = vi.fn()) => (
    <MediaViewerModal mediaItems={items} currentIndex={index} onClose={onClose} onNavigate={onNavigate} />
);
const card = () => screen.queryByRole('group', { name: 'The keyboard works here too' });
const showButton = () => screen.getByRole('button', { name: 'Keyboard shortcuts' });
const cardLogs = () => vi.mocked(clientLog).mock.calls.filter(([event]) => event === 'key_card').map(([, fields]) => fields);

beforeAll(async () => { await i18n.changeLanguage('en'); });
beforeEach(() => {
    resetDialogStack();
    rearmKeyCards();
    vi.mocked(clientLog).mockClear();
    vi.spyOn(persisted, 'prefsReady').mockReturnValue(true);
    vi.spyOn(window.HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    vi.spyOn(window.HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    vi.spyOn(window.HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); });

describe('KEY_CARD_ROWS', () => {
    it('lists the photo, video and voice keys in order', () => {
        const flat = (kind: KeyCardKind) => KEY_CARD_ROWS[kind].map((r) => [r.keys.join(' + '), r.labelKey]);
        expect(flat('photo')).toEqual([
            ['← →', 'keyCard.otherPhoto'],
            ['↑ ↓ + keyCard.wheel', 'keyCard.zoom'],
            ['keyCard.doubleClick', 'keyCard.zoomToggle'],
            ['keyCard.drag', 'keyCard.move'],
            ['Esc', 'keyCard.close'],
        ]);
        expect(flat('video')).toEqual([
            ['Space', 'keyCard.playPause'],
            ['↑ ↓', 'keyCard.volume'],
            ['M', 'keyCard.mute'],
            ['F', 'keyCard.fullscreen'],
            ['← →', 'keyCard.otherItem'],
        ]);
        // ← / → step between items in the viewer; the 5-second skip is the chat bubble's.
        expect(flat('voice')).toEqual([
            ['Space', 'keyCard.playPause'],
            ['↑ ↓', 'keyCard.volume'],
            ['M', 'keyCard.mute'],
            ['← →', 'keyCard.otherItem'],
        ]);
    });
});

describe('the key card in the viewer', () => {
    it('shows on the first photo, with translated rows, and is marked at once', () => {
        render(viewer([photo]));
        const shown = card()!;
        expect(shown).toBeInTheDocument();
        expect(within(shown).getAllByRole('term').map((el) => el.textContent)).toEqual(['↑ ↓ / Wheel', 'Double-click', 'Drag', 'Esc']);
        expect(within(shown).getAllByRole('definition').map((el) => el.textContent)).toEqual([
            'Zoom in or out', 'Zoom in, or back to fit', 'Move around when zoomed in', 'Close',
        ]);
        expect(keyCardSeen('photo')).toBe(true);
        expect(keyCardSeen('video')).toBe(false);
        expect(cardLogs()).toEqual([{ phase: 'shown', kind: 'photo' }]);
    });

    it.each<[string, MediaViewerItem[], string[]]>([
        ['photos', [photo, photo2], ['← →', '↑ ↓ / Wheel', 'Double-click', 'Drag', 'Esc']],
        ['a video', [video], ['Space', '↑ ↓', 'M', 'F']],
        ['videos', [video, photo], ['Space', '↑ ↓', 'M', 'F', '← →']],
        ['a video without sound', [{ ...video, isMuted: true }], ['Space', 'F']],
        ['a video without sound among others', [{ ...video, isMuted: true }, photo], ['Space', 'F', '← →']],
        ['a voice message', [voice], ['Space', '↑ ↓', 'M']],
        ['voice messages', [voice, photo], ['Space', '↑ ↓', 'M', '← →']],
    ])('lists only the keys that do something for %s', (_name, items, keys) => {
        render(viewer(items));
        expect(within(card()!).getAllByRole('term').map((el) => el.textContent)).toEqual(keys);
    });

    it('stays visible when effects run twice', () => {
        render(<StrictMode>{viewer([photo])}</StrictMode>);
        expect(card()).toBeInTheDocument();
        expect(cardLogs()).toHaveLength(1);
    });

    it('does not show the second time the viewer opens', () => {
        render(viewer([photo])).unmount();
        render(viewer([photo]));
        expect(card()).toBeNull();
    });

    it.each([['video', video, 'Full screen'], ['voice', voice, 'Mute']] as const)('shows the %s card on the first %s', (kind, item, label) => {
        render(viewer([item]));
        expect(within(card()!).getByText(label)).toBeInTheDocument();
        expect(keyCardSeen(kind)).toBe(true);
    });

    it('stays while stepping between photos and changes with an unseen kind', () => {
        const items = [photo, photo2, video];
        const { rerender } = render(viewer(items, 0));
        rerender(viewer(items, 1));
        expect(within(card()!).getByText('Drag')).toBeInTheDocument();
        rerender(viewer(items, 2));
        expect(within(card()!).queryByText('Drag')).toBeNull();
        expect(within(card()!).getByText('Full screen')).toBeInTheDocument();
        expect(cardLogs()).toEqual([{ phase: 'shown', kind: 'photo' }, { phase: 'shown', kind: 'video' }]);
    });

    it('goes away when stepping to a kind already seen, and does not return with the first one', () => {
        markKeyCardSeen('video');
        const { rerender } = render(viewer([photo, video], 0));
        rerender(viewer([photo, video], 1));
        expect(card()).toBeNull();
        rerender(viewer([photo, video], 0));
        expect(card()).toBeNull();
    });

    it('takes no focus, is not a dialog and leaves the keys to the viewer', async () => {
        const onNavigate = vi.fn();
        const onClose = vi.fn();
        render(viewer([photo, photo2], 0, onNavigate, onClose));
        expect(card()).toBeInTheDocument();
        expect(screen.getAllByRole('dialog')).toHaveLength(1);
        expect(screen.getByRole('dialog')).toHaveFocus();
        await userEvent.keyboard('{ArrowRight}');
        expect(onNavigate).toHaveBeenCalledWith(1);
        await userEvent.keyboard('{Escape}');
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('a click on its text or padding does nothing; one beside it still closes the viewer', async () => {
        const onClose = vi.fn();
        render(viewer([photo], 0, vi.fn(), onClose));
        expect(card()).not.toHaveClass('pointer-events-none');
        await userEvent.click(within(card()!).getByText('Zoom in or out'));
        await userEvent.click(card()!);
        expect(onClose).not.toHaveBeenCalled();
        expect(card()).toBeInTheDocument();
        await userEvent.click(screen.getByRole('dialog'));
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('a press on it does not drag the zoomed photo', () => {
        render(viewer([photo]));
        fireEvent.keyDown(screen.getByRole('dialog'), { key: 'ArrowUp' });
        const stage = screen.getByTestId('viewer-stage');
        fireEvent.pointerDown(within(card()!).getByText('Drag'), { pointerId: 1, button: 0 });
        expect(stage).toHaveClass('cursor-grab');
        expect(stage).not.toHaveClass('cursor-grabbing');
    });

    it('"Got it" hides it and the keys keep working', async () => {
        const onNavigate = vi.fn();
        render(viewer([photo, photo2], 0, onNavigate));
        await userEvent.click(screen.getByRole('button', { name: 'Got it' }));
        expect(card()).toBeNull();
        expect(cardLogs()).toEqual([{ phase: 'shown', kind: 'photo' }, { phase: 'dismissed', kind: 'photo' }]);
        expect(screen.getByRole('dialog')).toHaveFocus();
        await userEvent.keyboard('{ArrowRight}');
        expect(onNavigate).toHaveBeenCalledWith(1);
    });

    it('the keyboard button shows the card again and hides it', async () => {
        markKeyCardSeen('photo');
        render(viewer([photo]));
        expect(showButton()).toHaveAttribute('title', 'Keyboard shortcuts');
        expect(showButton()).toHaveAttribute('aria-expanded', 'false');
        await userEvent.click(showButton());
        expect(card()).toBeInTheDocument();
        expect(showButton()).toHaveAttribute('aria-expanded', 'true');
        await userEvent.click(showButton());
        expect(card()).toBeNull();
        expect(cardLogs()).toEqual([{ phase: 'reopened', kind: 'photo' }, { phase: 'dismissed', kind: 'photo' }]);
    });

    it('after a mouse click on the keyboard button, Space plays the video as the card says', async () => {
        markKeyCardSeen('video');
        render(viewer([video]));
        await userEvent.click(showButton());
        const play = vi.mocked(window.HTMLMediaElement.prototype.play);
        play.mockClear();
        await userEvent.keyboard(' ');
        expect(card()).toBeInTheDocument();
        expect(play).toHaveBeenCalled();
    });

    it('pressed from the keyboard, the button keeps the focus', async () => {
        markKeyCardSeen('photo');
        render(viewer([photo]));
        showButton().focus();
        await userEvent.keyboard('{Enter}');
        expect(card()).toBeInTheDocument();
        expect(showButton()).toHaveFocus();
    });

    it('before the prefs are loaded it shows and writes nothing, but the button works', async () => {
        vi.mocked(persisted.prefsReady).mockReturnValue(false);
        const setPref = vi.spyOn(persisted, 'setPref');
        render(viewer([photo]));
        expect(card()).toBeNull();
        expect(cardLogs()).toEqual([{ phase: 'skipped', kind: 'photo', reason: 'prefs_not_loaded' }]);
        await userEvent.click(showButton());
        expect(card()).toBeInTheDocument();
        expect(setPref).not.toHaveBeenCalled();
    });
});
