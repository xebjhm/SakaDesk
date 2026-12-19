import { describe, it, expect, vi, beforeAll } from 'vitest';
import { render, screen } from '@testing-library/react';
import i18n from '../../../i18n';
import { HubEntryCard, HubParkedCard } from './HubEntryCard';
import { HUB_CARDS } from './hubCards';

beforeAll(async () => { await i18n.changeLanguage('en'); });
const card = (id: string) => HUB_CARDS.find((c) => c.id === id)!;

describe('hub entry cards', () => {
    it('lays out icon and title on one row, then the count as a figure, then the description', () => {
        render(<HubEntryCard card={card('album')} line={{ key: 'memories.home.countAlbum', count: 8412 }} onOpen={vi.fn()} />);
        const button = screen.getByTestId('memories-hub-card-album');
        expect(button.querySelector('[data-figure-numeral]')).toHaveTextContent('8,412');
        expect(button).toHaveTextContent('Leaf through their photos month by month');
        expect(button).toHaveClass('items-start');
        // As the approved mock: an ink figure (the hero's year and the countdown keep the accent)
        // and a semibold serif title at the heading size.
        expect(button.querySelector('[data-figure-numeral]')).toHaveClass('text-primary');
        expect(button.querySelector('[data-figure-numeral]')).not.toHaveClass('text-accent-strong');
        expect(screen.getByText('Album')).toHaveClass('font-display', 'text-heading', 'font-semibold');
    });

    it('the favourites card is cork with the board’s washi strip; its figure is in ink', () => {
        render(<HubEntryCard card={card('favorites')} line={{ key: 'memories.home.countFavorites', count: 79 }} onOpen={vi.fn()} />);
        const tile = screen.getByTestId('memories-hub-card-favorites').parentElement!;
        // Light cork: the cork drawn as a ground layer at 30 % over the tile, never the full cork.
        expect(tile).not.toHaveClass('bg-memories-cork');
        const ground = screen.getByTestId('memories-hub-cork-ground');
        expect(ground).toHaveClass('bg-memories-cork', 'opacity-30');
        expect(ground).toHaveAttribute('aria-hidden', 'true');
        expect(screen.getByTestId('memories-hub-cork-washi')).toHaveClass('bg-memories-washi');
        expect(tile.querySelector('[data-figure-numeral]')).toHaveClass('text-primary');
    });

    it('the radio card is night with the ON AIR tag; its figure is in the night ink', () => {
        render(<HubEntryCard card={card('radio')} line={{ key: 'memories.home.countVoices', count: 539 }} onOpen={vi.fn()} />);
        const tile = screen.getByTestId('memories-hub-card-radio').parentElement!;
        expect(tile).toHaveClass('bg-memories-night', 'text-memories-night-ink');
        expect(tile).toHaveTextContent('ON AIR');
        // the tag is the card's mood, not a stray line outside the button: hidden from assistive technology
        expect(screen.getByText('ON AIR').closest('[aria-hidden="true"]')).not.toBeNull();
        expect(screen.getByRole('button')).not.toHaveAccessibleName(/ON AIR/);
        expect(tile.querySelector('[data-figure-numeral]')).toHaveClass('text-memories-night-ink');
    });

    it('the parked gacha is a dashed tile with its corner label and no figure', () => {
        render(<HubParkedCard card={card('gacha')} />);
        const still = screen.getByTestId('memories-hub-card-gacha');
        expect(still.parentElement).toHaveClass('border-dashed');
        expect(screen.getByTestId('memories-hub-card-gacha-label')).toHaveTextContent('Coming soon');
        expect(still.querySelector('[data-figure-numeral]')).toBeNull();
        expect(still).toHaveTextContent('Draw three memories a day');
    });
});
