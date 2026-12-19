import React from 'react';
import type { LucideIcon } from 'lucide-react';
import { Figure } from '../../../design/primitives';
import { useTranslation } from '../../../i18n';
import { cn } from '../../../utils/classnames';
import { PaperTile } from '../shared/PaperTile';
import type { HubCardDef, HubCardLine } from './hubCards';

/** The clickable face of a hub card: left-aligned, the accent only as the hover glow and focus ring. */
export const HUB_CARD_BUTTON =
    'flex h-full w-full flex-col items-start gap-3 rounded-card px-5 py-5 text-left transition-shadow hover:shadow-accent-glow-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent';

/** A hub card's still face (the parked card and the non-clickable recap states). */
export const HUB_CARD_STILL = 'flex h-full w-full flex-col items-start gap-3 rounded-card px-5 py-5 text-left';

type HubSurface = 'cork' | 'night';

/**
 * The tile of a card with its own surface (no hairline on either): the favourites card is light
 * cork (the cork drawn as a ground layer at 30 % over the white tile, as in the mock), the radio
 * card the night.
 */
const SURFACE: Record<HubSurface, string> = {
    cork: 'border-transparent',
    night: 'bg-memories-night text-memories-night-ink border-transparent',
};

interface HubCardFaceProps {
    icon: LucideIcon;
    title: React.ReactNode;
    /** The card's line (`hubCardLine`): a count drawn as a figure, or a number-free line; none when null. */
    line?: HubCardLine;
    /** The card's one-line description. */
    desc?: React.ReactNode;
    /** The card's own surface: the text is ink on the cork and the night ink on the night. */
    surface?: HubSurface;
    /** A quieter title (`text-secondary`) for a card that is not offered yet; default unchanged. */
    quiet?: boolean;
}

/**
 * Every hub entry card's face (the approved mock): the icon and the semibold serif title on one
 * row, the count as a serif `Figure` (its localised phrase read once), then the one-line
 * description. The figure is ink (the hero's year and the countdown are the home's accent
 * figures), the night ink on the night.
 */
export const HubCardFace: React.FC<HubCardFaceProps> = ({ icon: Icon, title, line, desc, surface, quiet }) => {
    const { t } = useTranslation();
    const night = surface === 'night';
    const ink = night ? 'text-memories-night-ink' : 'text-primary';
    const quietInk = night ? 'text-memories-night-ink' : surface === 'cork' ? 'text-primary' : 'text-secondary';
    let lineNode: React.ReactNode = null;
    if (line) {
        lineNode = line.count === undefined
            ? <span className={cn('text-small', quietInk)}>{t(line.key)}</span>
            : (
                <Figure
                    value={line.count}
                    phrase={t(line.key, { count: line.count })}
                    size="sm"
                    tone={night ? 'night' : 'ink'}
                />
            );
    }
    return (
        <>
            <span className="flex items-center gap-2">
                <Icon aria-hidden="true" className={cn('h-6 w-6 shrink-0', night ? 'text-memories-night-ink' : 'text-muted')} />
                <span className={cn('font-display text-heading font-semibold', quiet ? 'text-secondary' : ink)}>{title}</span>
            </span>
            {lineNode}
            {desc !== null && desc !== undefined && <span className={cn('text-small', quietInk)}>{desc}</span>}
        </>
    );
};

interface HubEntryCardProps {
    card: HubCardDef;
    /** The line under the title (`hubCardLine`: a count above zero or a number-free zero line), or null for none. */
    line: HubCardLine;
    onOpen: () => void;
}

/**
 * One routed entry card of the hub (album, memoir, favorites, radio, calendar) on a `PaperTile`.
 * The favourites card is cork with the board's washi strip at the top right; the radio card is the
 * night with its ON AIR tag (the lamp is a non-text dot); the tag is the card's mood, hidden from
 * assistive technology, so nothing is read outside the button that names the card.
 */
export const HubEntryCard: React.FC<HubEntryCardProps> = ({ card, line, onOpen }) => {
    const { t } = useTranslation();
    return (
        <PaperTile className={cn('relative h-full', card.surface && SURFACE[card.surface])}>
            {card.surface === 'cork' && (
                <span data-testid="memories-hub-cork-ground" aria-hidden="true" className="pointer-events-none absolute inset-0 rounded-card bg-memories-cork opacity-30" />
            )}
            {card.surface === 'cork' && (
                <span
                    data-testid="memories-hub-cork-washi"
                    aria-hidden="true"
                    className="pointer-events-none absolute right-6 top-0 z-10 h-4 w-16 -rotate-3 bg-memories-washi motion-reduce:rotate-0"
                />
            )}
            {card.surface === 'night' && (
                <span aria-hidden="true" className="pointer-events-none absolute right-4 top-4 flex items-center gap-1 text-caption text-memories-night-ink">
                    <span className="h-1.5 w-1.5 rounded-pill bg-memories-onair" />
                    {t('memories.radio.onAir')}
                </span>
            )}
            <button type="button" data-testid={`memories-hub-card-${card.id}`} onClick={onOpen} className={cn(HUB_CARD_BUTTON, 'relative')}>
                <HubCardFace
                    icon={card.icon}
                    title={t(card.titleKey)}
                    line={line}
                    desc={card.descKey ? t(card.descKey) : undefined}
                    surface={card.surface}
                />
            </button>
        </PaperTile>
    );
};

/**
 * A parked entry card (`HubCardDef.parked`): a dashed `PaperTile` with the still face (a quieter
 * title and its description) and a small neutral "Coming soon" label in the top-right corner
 * (after the face, so a screen reader reads "title, description, Coming soon"). Not a button and
 * not focusable, so neither a click nor Tab reaches a page that is not offered yet. Not dimmed: the
 * title stays readable.
 */
export const HubParkedCard: React.FC<{ card: HubCardDef }> = ({ card }) => {
    const { t } = useTranslation();
    return (
        <PaperTile locked className="relative h-full">
            <div data-testid={`memories-hub-card-${card.id}`} data-parked="true" className={HUB_CARD_STILL}>
                <HubCardFace icon={card.icon} title={t(card.titleKey)} desc={card.descKey ? t(card.descKey) : undefined} quiet />
                <span
                    data-testid={`memories-hub-card-${card.id}-label`}
                    className="absolute right-2 top-2 rounded-pill bg-sunken px-2 py-0.5 text-caption font-semibold text-secondary ring-1 ring-inset ring-strong"
                >
                    {t('memories.home.comingSoon')}
                </span>
            </div>
        </PaperTile>
    );
};
