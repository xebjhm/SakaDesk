import { describe, it, expect, vi, beforeAll } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '../../../i18n';
import type { Message } from '../../../types';
import { ConversationMenu } from './ConversationMenu';

describe('ConversationMenu trigger', () => {
    it('keeps a visible keyboard focus ring in the header focus colour, never the accent', () => {
        render(
            <ConversationMenu
                conversationPath="p"
                isGroupChat={false}
                messages={[]}
                memberName="テスト 🌸"
                onOpenCalendar={vi.fn()}
                letters={[]}
                lettersStatus="ready"
                onJumpToLetter={vi.fn()}
            />,
        );
        const trigger = screen.getByRole('button', { name: /./ });
        // Header text on a gradient header, the strong title tone on Sakurazaka's light one (accent.ts headerFocus).
        expect(trigger).toHaveClass('focus-visible:ring-2', 'focus-visible:ring-expressive-header-focus', 'focus-visible:ring-offset-0');
        expect(trigger.className).not.toContain('focus-visible:ring-accent');
    });

    it('marks the trigger for the tour', () => {
        expect(renderMenu()).toHaveAttribute('data-tour', 'chat_menu');
    });

    const renderMenu = (light?: boolean) => {
        render(
            <ConversationMenu
                conversationPath="p"
                isGroupChat={false}
                messages={[]}
                memberName="テスト 🌸"
                onOpenCalendar={vi.fn()}
                letters={[]}
                lettersStatus="ready"
                onJumpToLetter={vi.fn()}
                light={light}
            />,
        );
        return screen.getByRole('button', { name: /./ });
    };

    it('uses the header glass for hover and open on a gradient header, never the light grey', () => {
        const trigger = renderMenu();
        expect(trigger).toHaveClass('hover:bg-header-glass');
        expect(trigger.className).not.toContain('bg-sunken');
        expect(trigger).toHaveAttribute('aria-expanded', 'false');
        fireEvent.click(trigger);
        // Open: aria-expanded drives the open-state background.
        expect(trigger).toHaveAttribute('aria-expanded', 'true');
        expect(trigger).toHaveClass('aria-expanded:bg-header-glass');
        expect(screen.getByRole('menu')).toBeInTheDocument();
    });

    it('keeps a visible neutral hover and open state on the light header', () => {
        const trigger = renderMenu(true);
        expect(trigger).toHaveClass('hover:bg-sunken');
        expect(trigger.className).not.toContain('header-glass');
        expect(trigger).toHaveAttribute('aria-expanded', 'false');
        fireEvent.click(trigger);
        expect(trigger).toHaveAttribute('aria-expanded', 'true');
        expect(trigger).toHaveClass('aria-expanded:bg-sunken');
        expect(screen.getByRole('menu')).toBeInTheDocument();
    });
});

describe('ConversationMenu reveal all (UI health #3)', () => {
    beforeAll(async () => { await i18n.changeLanguage('en'); });

    const open = (unreadCount: number, onRevealAll = vi.fn()) => {
        render(
            <ConversationMenu
                conversationPath="p"
                isGroupChat={false}
                messages={[]}
                memberName="テスト 🌸"
                onOpenCalendar={vi.fn()}
                letters={[]}
                lettersStatus="ready"
                onJumpToLetter={vi.fn()}
                unreadCount={unreadCount}
                onRevealAll={onRevealAll}
            />,
        );
        fireEvent.click(screen.getByRole('button', { name: /./ }));
        return onRevealAll;
    };

    it('offers Reveal all unread and calls onRevealAll', async () => {
        const onRevealAll = open(3);
        const item = screen.getByRole('menuitem', { name: /Reveal all unread/ });
        // A new utility item is neutral (R-e), not accent.
        expect(item.querySelector('svg')).toHaveClass('text-secondary');
        expect(item.querySelector('svg')).not.toHaveClass('text-accent');
        await userEvent.click(item);
        expect(onRevealAll).toHaveBeenCalledTimes(1);
        expect(screen.queryByRole('menu')).toBeNull();
    });

    it('keeps the item focusable with a reason when nothing is unread', async () => {
        const onRevealAll = open(0);
        const item = screen.getByRole('menuitem', { name: /Reveal all unread/ });
        expect(item).toHaveAttribute('aria-disabled', 'true');
        expect(item).toHaveAttribute('title', 'Nothing is unread in this chat');
        expect(item).toHaveAccessibleDescription('Nothing is unread in this chat');
        await userEvent.click(item);
        expect(onRevealAll).not.toHaveBeenCalled();
        expect(screen.getByRole('menu')).toBeInTheDocument();
    });
});

describe('ConversationMenu room change (FEMM-7)', () => {
    beforeAll(async () => { await i18n.changeLanguage('en'); });

    const favourite = {
        id: 7, content: null, timestamp: '2026-11-03T04:00:00Z', type: 'picture', is_favorite: true, media_file: 'messages/a/picture/7.jpg',
    } as unknown as Message;
    const menuFor = (conversationPath: string) => (
        <ConversationMenu
            conversationPath={conversationPath}
            isGroupChat={false}
            messages={[favourite]}
            memberName="春野 ひなた"
            activeService="hinatazaka46"
            onOpenCalendar={vi.fn()}
            letters={[]}
            lettersStatus="ready"
            onJumpToLetter={vi.fn()}
        />
    );

    it('closes the open dialog, and the viewer opened from it', async () => {
        const { rerender } = render(menuFor('room-a'));
        await userEvent.click(screen.getByRole('button', { name: 'More options' }));
        await userEvent.click(screen.getByRole('menuitem', { name: 'Favorites' }));
        const dialog = screen.getByRole('dialog', { name: 'Favorites' });
        await userEvent.click(within(dialog).getAllByRole('button').find((b) => b.querySelector('img'))!);
        expect(screen.getByRole('dialog', { name: 'Media viewer' })).toBeInTheDocument();

        rerender(menuFor('room-a')); // a refresh of the same room keeps them
        expect(screen.getByRole('dialog', { name: 'Media viewer' })).toBeInTheDocument();

        rerender(menuFor('room-b'));
        expect(screen.queryByRole('dialog', { name: 'Media viewer' })).toBeNull();
        expect(screen.queryByRole('dialog', { name: 'Favorites' })).toBeNull();
    });

    it('closes the open menu', async () => {
        const { rerender } = render(menuFor('room-a'));
        await userEvent.click(screen.getByRole('button', { name: 'More options' }));
        expect(screen.getByRole('menu')).toBeInTheDocument();
        rerender(menuFor('room-b'));
        expect(screen.queryByRole('menu')).toBeNull();
    });
});

describe('ConversationMenu favourites while the room loads (FEMM-2 follow-up)', () => {
    beforeAll(async () => { await i18n.changeLanguage('en'); });

    const openFavourites = async (messagesStatus: 'loading' | 'error' | 'ready', onRetryMessages = vi.fn()) => {
        render(
            <ConversationMenu
                conversationPath="room-a"
                isGroupChat={false}
                messages={[]}
                messagesStatus={messagesStatus}
                onRetryMessages={onRetryMessages}
                memberName="春野 ひなた"
                activeService="hinatazaka46"
                onOpenCalendar={vi.fn()}
                letters={[]}
                lettersStatus="ready"
                onJumpToLetter={vi.fn()}
            />,
        );
        await userEvent.click(screen.getByRole('button', { name: 'More options' }));
        await userEvent.click(screen.getByRole('menuitem', { name: 'Favorites' }));
        return within(screen.getByRole('dialog', { name: 'Favorites' }));
    };
    const none = () => i18n.t('favorites.noFavorites');

    it('waits instead of saying there are none', async () => {
        const dialog = await openFavourites('loading');
        expect(dialog.queryByText(none())).toBeNull();
        expect(dialog.getByRole('status')).toBeInTheDocument();
    });

    it('shows a failed load with its Retry', async () => {
        const retry = vi.fn();
        const dialog = await openFavourites('error', retry);
        expect(dialog.queryByText(none())).toBeNull();
        await userEvent.click(within(dialog.getByRole('alert')).getByRole('button', { name: 'Try again' }));
        expect(retry).toHaveBeenCalledTimes(1);
    });

    it('says there are none once the room is loaded', async () => {
        const dialog = await openFavourites('ready');
        expect(dialog.getByText(none())).toBeInTheDocument();
    });
});
