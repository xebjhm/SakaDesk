import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import i18n from '../../../i18n';
import type { Message } from '../../../types';
import { useAppStore } from '../../../store/appStore';
import { MESSAGE_TEXT } from '../../../core/common/messageText';
import { MessageBubble } from './MessageBubble';
import { MessageContextMenu } from './MessageContextMenu';
import { MessageTextMenuHost } from './MessageTextMenuHost';

const writeText = vi.fn();
beforeAll(async () => { await i18n.changeLanguage('en'); });
beforeEach(() => {
    writeText.mockReset().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    act(() => useAppStore.setState({ goldenFingerActive: false }));
});
afterEach(() => window.getSelection()?.removeAllRanges());

const text: Message = { id: 7, timestamp: '2024-01-15T10:30:00Z', is_favorite: false, type: 'text', content: 'ひなさん、またね' };
const item = (name: string) => screen.queryByRole('menuitem', { name });

describe('MessageContextMenu items', () => {
    it('draws only the items it has handlers for', () => {
        render(<MessageContextMenu x={1} y={1} onCopyText={vi.fn()} onJump={vi.fn()} onClose={vi.fn()} />);
        expect(item('Copy text')).toBeInTheDocument();
        expect(item('View in chat')).toBeInTheDocument();
        expect(item('Copy translation')).toBeNull();
        expect(item('Add to favorites')).toBeNull();
    });

    it('draws nothing without any handler', () => {
        render(<MessageContextMenu x={1} y={1} onClose={vi.fn()} />);
        expect(screen.queryByRole('menu')).toBeNull();
    });

    it('runs the item and closes', () => {
        const onCopyTranslation = vi.fn();
        const onClose = vi.fn();
        render(<MessageContextMenu x={1} y={1} onCopyTranslation={onCopyTranslation} onClose={onClose} />);
        fireEvent.click(item('Copy translation')!);
        expect(onCopyTranslation).toHaveBeenCalledTimes(1);
        expect(onClose).toHaveBeenCalled();
    });
});

describe('copying message text (golden finger off: it is for everyone)', () => {
    it('a chat bubble copies its text as shown, through the one host, with a toast', async () => {
        render(<><MessageTextMenuHost /><MessageBubble message={text} member_name="n" onToggleFavorite={vi.fn()} /></>);
        fireEvent.contextMenu(screen.getByText('ひなさん、またね'));
        expect(item('Add to favorites')).toBeInTheDocument();
        fireEvent.click(item('Copy text')!);
        await waitFor(() => expect(writeText).toHaveBeenCalledWith('ひなさん、またね'));
        expect(await screen.findAllByText('Copied to clipboard')).not.toHaveLength(0);
    });

    it('a read-only message offers the copy and the jump, not the favourite', () => {
        const onJump = vi.fn();
        render(<><MessageTextMenuHost /><MessageBubble message={text} member_name="n" readOnly onJump={onJump} /></>);
        fireEvent.contextMenu(screen.getByText('ひなさん、またね'));
        expect(item('Add to favorites')).toBeNull();
        expect(item('Copy text')).toBeInTheDocument();
        fireEvent.click(item('View in chat')!);
        expect(onJump).toHaveBeenCalledTimes(1);
    });

    it('a picture message has no "Copy text"', () => {
        const picture: Message = { ...text, type: 'picture', content: null, media_file: 'messages/a/picture/7.jpg' };
        const { container } = render(<><MessageTextMenuHost /><MessageBubble message={picture} member_name="n" onToggleFavorite={vi.fn()} /></>);
        fireEvent.contextMenu(container.querySelector('[data-tour="favorite"]')!);
        expect(item('Add to favorites')).toBeInTheDocument();
        expect(item('Copy text')).toBeNull();
    });

    it('marked text anywhere else gets the menu from the host', async () => {
        render(<><MessageTextMenuHost /><p {...MESSAGE_TEXT}>お手紙です</p><p>ただの文字</p></>);
        fireEvent.contextMenu(screen.getByText('ただの文字'));
        expect(screen.queryByRole('menu')).toBeNull();
        fireEvent.contextMenu(screen.getByText('お手紙です'));
        fireEvent.click(item('Copy text')!);
        await waitFor(() => expect(writeText).toHaveBeenCalledWith('お手紙です'));
    });

    it('the host copies the selection when part of the text is selected', async () => {
        render(<><MessageTextMenuHost /><p {...MESSAGE_TEXT}>おはよう、またね</p></>);
        const node = screen.getByText('おはよう、またね').firstChild!;
        const range = document.createRange();
        range.setStart(node, 0);
        range.setEnd(node, 4);
        window.getSelection()!.addRange(range);
        fireEvent.contextMenu(screen.getByText('おはよう、またね'));
        fireEvent.click(item('Copy text')!);
        await waitFor(() => expect(writeText).toHaveBeenCalledWith('おはよう'));
    });

    it('says so when the clipboard refuses', async () => {
        writeText.mockRejectedValue(new Error('denied'));
        render(<><MessageTextMenuHost /><p {...MESSAGE_TEXT}>あ</p></>);
        fireEvent.contextMenu(screen.getByText('あ'));
        fireEvent.click(item('Copy text')!);
        expect(await screen.findAllByText(i18n.t('about.goldenFingerCopyFailed'))).not.toHaveLength(0);
    });
});
