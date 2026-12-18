import React from 'react';
import type { LucideIcon } from 'lucide-react';
import { Card } from '../../../design/primitives';
import { useTranslation } from '../../../i18n';
import type { HubCardDef, HubCardLine } from './hubCards';

/** The clickable face of a hub card: neutral, the accent only as the hover glow and focus ring. */
export const HUB_CARD_BUTTON =
    'flex h-full w-full flex-col items-center justify-center gap-2 rounded-card px-4 py-5 text-primary transition-shadow hover:shadow-accent-glow-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent';

/** A hub card's still face (also used by the non-clickable recap states). */
export const HUB_CARD_STILL = 'flex h-full w-full flex-col items-center justify-center gap-2 px-4 py-5 text-primary';

interface HubCardFaceProps {
    icon: LucideIcon;
    title: React.ReactNode;
    /** The line under the title (a count, a state); nothing when null. */
    sub?: React.ReactNode;
    /** A quieter title (`text-secondary`) for a card that is not offered yet; default unchanged. */
    quiet?: boolean;
}

/** Icon disc, serif title and one quiet line: every hub entry card looks like this. */
export const HubCardFace: React.FC<HubCardFaceProps> = ({ icon: Icon, title, sub, quiet }) => (
    <>
        <span aria-hidden="true" className="flex rounded-full bg-expressive-soft p-3 text-muted">
            <Icon className="h-6 w-6" />
        </span>
        <span className={quiet ? 'font-display text-title text-secondary' : 'font-display text-title'}>{title}</span>
        {sub !== null && sub !== undefined && <span className="text-small tabular-nums text-secondary">{sub}</span>}
    </>
);

interface HubEntryCardProps {
    card: HubCardDef;
    /** The line under the title (`hubCardLine`: a count above zero or a number-free zero line), or null for none. */
    line: HubCardLine;
    onOpen: () => void;
}

/** One routed entry card of the hub (album, memoir, favorites, radio, calendar). */
export const HubEntryCard: React.FC<HubEntryCardProps> = ({ card, line, onOpen }) => {
    const { t } = useTranslation();
    let sub: string | null = null;
    if (line) sub = line.count === undefined ? t(line.key) : t(line.key, { count: line.count });
    return (
        <Card className="h-full p-0">
            <button type="button" data-testid={`memories-hub-card-${card.id}`} onClick={onOpen} className={HUB_CARD_BUTTON}>
                <HubCardFace icon={card.icon} title={t(card.titleKey)} sub={sub} />
            </button>
        </Card>
    );
};

/**
 * A parked entry card (`HubCardDef.parked`): the same still face with a quieter title and a small
 * neutral "Coming soon" label in the top-right corner (after the face, so a screen reader reads
 * "title, Coming soon"). Not a button and not focusable, so neither a click nor Tab reaches a page
 * that is not offered yet. Not dimmed: the title stays readable.
 */
export const HubParkedCard: React.FC<{ card: HubCardDef }> = ({ card }) => {
    const { t } = useTranslation();
    return (
        <Card className="h-full p-0">
            <div data-testid={`memories-hub-card-${card.id}`} data-parked="true" className={`relative ${HUB_CARD_STILL}`}>
                <HubCardFace icon={card.icon} title={t(card.titleKey)} quiet />
                <span
                    data-testid={`memories-hub-card-${card.id}-label`}
                    className="absolute right-2 top-2 rounded-pill bg-sunken px-2 py-0.5 text-caption font-semibold text-secondary ring-1 ring-inset ring-strong"
                >
                    {t('memories.home.comingSoon')}
                </span>
            </div>
        </Card>
    );
};
