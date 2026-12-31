import { describe, it, expect, vi, beforeAll } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '../../i18n';
import { ViewInChatButton } from './ViewInChatButton';

beforeAll(async () => { await i18n.changeLanguage('en'); });

describe('ViewInChatButton', () => {
    it('is a labelled button that runs the jump', async () => {
        const onJump = vi.fn();
        render(<ViewInChatButton onJump={onJump} />);
        const button = screen.getByRole('button', { name: 'View in chat' });
        expect(button).toHaveTextContent('View in chat');
        expect(button).toHaveAttribute('data-ghost-button', 'true');
        await userEvent.click(button);
        expect(onJump).toHaveBeenCalledTimes(1);
    });

    it('takes the footer look and a description', () => {
        render(<><span id="d">Jan 1</span><ViewInChatButton variant="secondary" aria-describedby="d" onJump={vi.fn()} /></>);
        const button = screen.getByRole('button', { name: 'View in chat' });
        expect(button).not.toHaveAttribute('data-ghost-button');
        expect(button).toHaveAccessibleDescription('Jan 1');
    });

    it('as an icon keeps the same name, with a tooltip', async () => {
        const onJump = vi.fn();
        render(<ViewInChatButton display="icon" onJump={onJump} />);
        const button = screen.getByRole('button', { name: 'View in chat' });
        expect(button).toHaveAttribute('title', 'View in chat');
        expect(button).toHaveTextContent('');
        await userEvent.click(button);
        expect(onJump).toHaveBeenCalledTimes(1);
    });

    it('as a row action hides until the row is hovered or focused, and works from the keyboard', async () => {
        const onJump = vi.fn();
        render(<ViewInChatButton display="row" onJump={onJump} />);
        const button = screen.getByRole('button', { name: 'View in chat' });
        expect(button).toHaveClass(
            'opacity-0', 'pointer-events-none',
            'group-hover/row:opacity-100', 'group-hover/row:pointer-events-auto',
            'focus-visible:opacity-100', 'focus-visible:pointer-events-auto',
            'group-has-[:focus-visible]/row:opacity-100',
        );
        await userEvent.tab();
        expect(button).toHaveFocus();
        await userEvent.keyboard('{Enter}');
        expect(onJump).toHaveBeenCalledTimes(1);
    });

    it('does not click the surface around it', async () => {
        const outer = vi.fn();
        render(<div onClick={outer}><ViewInChatButton onJump={vi.fn()} /></div>);
        await userEvent.click(screen.getByRole('button', { name: 'View in chat' }));
        expect(outer).not.toHaveBeenCalled();
    });
});
