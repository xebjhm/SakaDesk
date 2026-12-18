import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Pill } from './Pill';

describe('Pill', () => {
    it('selected follows the accent roles (spec section 8): subtle fill, border, strong text', () => {
        render(<Pill selected>All</Pill>);
        const pill = screen.getByRole('button', { name: 'All' });
        expect(pill).toHaveAttribute('aria-pressed', 'true');
        expect(pill).toHaveClass('bg-accent-subtle', 'text-accent-strong', 'ring-accent-border');
        expect(pill).not.toHaveClass('bg-sunken');
    });

    it('unselected stays a quiet white pill', () => {
        render(<Pill>Favorite</Pill>);
        const pill = screen.getByRole('button', { name: 'Favorite' });
        expect(pill).toHaveAttribute('aria-pressed', 'false');
        expect(pill).toHaveClass('bg-pill', 'text-secondary');
    });

    it('tone="oshi" selected uses the oshi roles, not the accent', () => {
        render(<Pill selected tone="oshi">Favorite</Pill>);
        const pill = screen.getByRole('button', { name: 'Favorite' });
        expect(pill).toHaveClass('bg-semantic-oshi-subtle', 'text-semantic-oshi', 'ring-semantic-oshi');
        expect(pill).not.toHaveClass('bg-accent-subtle', 'text-accent-strong', 'ring-accent-border');
    });

    it('tone="oshi" unselected stays a quiet white pill', () => {
        render(<Pill tone="oshi">Favorite</Pill>);
        expect(screen.getByRole('button', { name: 'Favorite' })).toHaveClass('bg-pill', 'text-secondary');
    });

    it('tone="star" selected is neutral: never the accent, never oshi (the ★ filter; its icon is the yellow star)', () => {
        render(<Pill selected tone="star">Favorites</Pill>);
        const pill = screen.getByRole('button', { name: 'Favorites' });
        expect(pill).toHaveAttribute('aria-pressed', 'true');
        expect(pill).toHaveClass('bg-sunken', 'text-primary', 'ring-strong');
        expect(pill).not.toHaveClass('bg-accent-subtle', 'text-accent-strong', 'ring-accent-border', 'bg-semantic-oshi-subtle');
    });

    it('disabledReason holds the pill: aria-disabled, focusable, dimmed, the press ignored, the reason as title and description', async () => {
        const onClick = vi.fn();
        render(
            <>
                <Pill selected aria-describedby="cap" disabledReason="Saving the image" onClick={onClick}>Full</Pill>
                <p id="cap">The photo fills the poster</p>
            </>,
        );
        const pill = screen.getByRole('button', { name: 'Full' });
        expect(pill).toHaveAttribute('aria-disabled', 'true');
        expect(pill).not.toBeDisabled();
        expect(pill).toHaveAttribute('aria-pressed', 'true');
        expect(pill).toHaveAttribute('title', 'Saving the image');
        expect(pill).toHaveAccessibleDescription('The photo fills the poster Saving the image');
        expect(pill).toHaveClass('aria-disabled:opacity-40');
        await userEvent.click(pill);
        pill.focus();
        await userEvent.keyboard('{Enter}');
        expect(onClick).not.toHaveBeenCalled();
        expect(pill).toHaveFocus();
    });

    it('a reason wins over a caller\'s native disabled: the held pill stays focusable', () => {
        render(<Pill disabled disabledReason="Saving the image">Full</Pill>);
        const pill = screen.getByRole('button', { name: 'Full' });
        expect(pill).not.toBeDisabled();
        expect(pill).toHaveAttribute('aria-disabled', 'true');
        pill.focus();
        expect(pill).toHaveFocus();
    });

    it('without a reason a pill is live and passes the caller\'s own attributes through', async () => {
        const onClick = vi.fn();
        render(<Pill title="All messages" aria-describedby="cap" onClick={onClick}>All</Pill>);
        const pill = screen.getByRole('button', { name: 'All' });
        expect(pill).not.toHaveAttribute('aria-disabled');
        expect(pill).toHaveAttribute('title', 'All messages');
        expect(pill).toHaveAttribute('aria-describedby', 'cap');
        await userEvent.click(pill);
        expect(onClick).toHaveBeenCalledTimes(1);
    });
});
