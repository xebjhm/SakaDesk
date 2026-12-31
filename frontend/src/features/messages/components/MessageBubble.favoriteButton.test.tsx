import { describe, it, expect, vi, beforeAll } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '../../../i18n';
import type { Message } from '../../../types';
import { MessageBubble } from './MessageBubble';

const msg: Message = { id: 7, content: 'またね', timestamp: '2024-01-15T10:30:00Z', type: 'text', is_favorite: false };
const button = () => screen.getByRole('button', { name: i18n.t('messageList.favorite') });

describe('MessageBubble favourite button for the mouse', () => {
    beforeAll(async () => { await i18n.changeLanguage('en'); });

    it('shows on row hover, and only then takes a click', async () => {
        const onToggleFavorite = vi.fn();
        render(<MessageBubble message={msg} member_name="n" onToggleFavorite={onToggleFavorite} />);
        expect(button()).toHaveClass('opacity-0', 'pointer-events-none', 'group-hover/row:opacity-100', 'group-hover/row:pointer-events-auto');
        button().click();
        expect(onToggleFavorite).toHaveBeenCalledWith(7, false);
    });

    it('says what a press does, in a neutral colour until it is a favourite', () => {
        const { rerender } = render(<MessageBubble message={msg} member_name="n" onToggleFavorite={vi.fn()} />);
        expect(button()).toHaveAttribute('title', 'Add to favorites');
        expect(button()).toHaveClass('text-secondary');
        expect(button().className).not.toContain('text-accent');
        expect(button().querySelector('svg')).not.toHaveClass('text-semantic-star');
        rerender(<MessageBubble message={msg} member_name="n" isFavorite onToggleFavorite={vi.fn()} />);
        expect(button()).toHaveAttribute('title', 'Remove from favorites');
        expect(button().querySelector('svg')).toHaveClass('fill-current', 'text-semantic-star');
    });

    it('sits outside the bubble and out of the flow, so it covers no media control and moves nothing', () => {
        const { container } = render(<MessageBubble message={msg} member_name="n" runStart={false} isFavorite onToggleFavorite={vi.fn()} />);
        const trailing = container.querySelector('[data-testid="message-trailing"]') as HTMLElement;
        expect(trailing).toContainElement(button());
        expect(trailing).toHaveClass('absolute', 'left-full');
        // A later bubble's own star shares the button's place and gives way to it.
        const mark = container.querySelector('[data-testid="favorite-mark"]') as HTMLElement;
        expect(mark.parentElement).toBe(button().parentElement);
        expect(mark).toHaveClass('pointer-events-none', 'group-hover/row:opacity-0', 'group-has-[:focus-visible]/row:opacity-0');
    });

    it('fades the header star of a run start while the button shows, so there is never a second star', () => {
        const { container, rerender } = render(<MessageBubble message={msg} member_name="n" runStart isFavorite onToggleFavorite={vi.fn()} />);
        const star = () => container.querySelector('time')!.parentElement!.querySelector('svg')!.parentElement!;
        expect(star()).toHaveClass('group-hover/row:opacity-0', 'group-has-[:focus-visible]/row:opacity-0');
        // A read-only bubble has no button to take its place.
        rerender(<MessageBubble message={msg} member_name="n" runStart isFavorite readOnly />);
        expect(star()).not.toHaveClass('group-hover/row:opacity-0');
    });

    it('keeps the right-click menu and the tour anchor', async () => {
        const { container } = render(<MessageBubble message={msg} member_name="n" onToggleFavorite={vi.fn()} />);
        expect(container.firstElementChild).toHaveAttribute('data-tour', 'favorite');
        await userEvent.pointer({ keys: '[MouseRight]', target: screen.getByText('またね') });
        expect(screen.getByRole('menuitem', { name: 'Add to favorites' })).toBeInTheDocument();
    });
});
