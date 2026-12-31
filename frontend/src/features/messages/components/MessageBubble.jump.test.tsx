import { describe, it, expect, vi, beforeAll } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '../../../i18n';
import type { Message } from '../../../types';
import { MessageBubble } from './MessageBubble';

const base = { id: 7, timestamp: '2024-01-15T10:30:00Z', is_favorite: false };
const KINDS: Array<[string, Message]> = [
    ['text', { ...base, type: 'text', content: 'またね' }],
    ['picture', { ...base, type: 'picture', content: null, media_file: 'messages/a/picture/7.jpg' }],
    ['video', { ...base, type: 'video', content: null, media_file: 'messages/a/video/7.mp4' }],
    ['voice', { ...base, type: 'voice', content: null, media_file: 'messages/a/voice/7.m4a' }],
];
const jump = () => screen.getByRole('button', { name: 'View in chat' });

describe('MessageBubble "View in chat" (onJump)', () => {
    beforeAll(async () => { await i18n.changeLanguage('en'); });

    it.each(KINDS)('a read-only %s row offers the jump on hover and on keyboard focus', async (_kind, message) => {
        const onJump = vi.fn();
        const { container } = render(<MessageBubble message={message} member_name="n" service="hinatazaka46" readOnly onJump={onJump} />);
        const trailing = container.querySelector('[data-testid="message-trailing"]') as HTMLElement;
        expect(trailing).toContainElement(jump());
        // The favourite button's pattern: hidden until the row is hovered or holds keyboard focus.
        expect(jump()).toHaveClass(
            'opacity-0', 'pointer-events-none',
            'group-hover/row:opacity-100', 'group-hover/row:pointer-events-auto',
            'focus-visible:opacity-100', 'group-has-[:focus-visible]/row:opacity-100',
        );
        jump().click();
        expect(onJump).toHaveBeenCalledTimes(1);
        jump().focus();
        expect(jump()).toHaveFocus();
        await userEvent.keyboard('{Enter}');
        expect(onJump).toHaveBeenCalledTimes(2);
    });

    it('shows nothing without onJump (the chat itself)', () => {
        render(<MessageBubble message={KINDS[0][1]} member_name="n" readOnly />);
        expect(screen.queryByRole('button', { name: 'View in chat' })).toBeNull();
    });

    it('stays off a sheltered (unread) bubble', () => {
        render(<MessageBubble message={KINDS[0][1]} member_name="n" isUnread onJump={vi.fn()} />);
        expect(screen.queryByRole('button', { name: 'View in chat' })).toBeNull();
    });

    it('sits beside the favourite button when both are given', () => {
        render(<MessageBubble message={KINDS[0][1]} member_name="n" onToggleFavorite={vi.fn()} onJump={vi.fn()} />);
        const star = screen.getByRole('button', { name: i18n.t('messageList.favorite') });
        expect(star.closest('[data-testid="message-trailing"]')).toContainElement(jump());
    });
});
