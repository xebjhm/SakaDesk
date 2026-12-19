import React, { useEffect, useMemo } from 'react';
import { useTranslation } from '../../../i18n';
import { logMemoriesSkip } from '../memoriesLog';
import { SectionHeading } from '../shared/SectionHeading';
import type { BinderCard, BinderPayload, BinderShelfKey } from '../types';
import { cardCopy } from './cardCopy';
import { CardTile } from './CardTile';
import type { PostcardSender } from './Postcard';
import { SHELVES } from './binderModel';

// Literal keys, so the i18n scanner and readers see every one of them.
const SHELF_COPY: Record<BinderShelfKey, { title: string; subtitle: string }> = {
    first: { title: 'memories.shelves.first.title', subtitle: 'memories.shelves.first.subtitle' },
    anniversary: { title: 'memories.shelves.anniversary.title', subtitle: 'memories.shelves.anniversary.subtitle' },
    numbers: { title: 'memories.shelves.numbers.title', subtitle: 'memories.shelves.numbers.subtitle' },
    special: { title: 'memories.shelves.special.title', subtitle: 'memories.shelves.special.subtitle' },
    records: { title: 'memories.shelves.records.title', subtitle: 'memories.shelves.records.subtitle' },
    moments: { title: 'memories.shelves.moments.title', subtitle: 'memories.shelves.moments.subtitle' },
    you: { title: 'memories.shelves.you.title', subtitle: 'memories.shelves.you.subtitle' },
    change: { title: 'memories.shelves.change.title', subtitle: 'memories.shelves.change.subtitle' },
    graduation: { title: 'memories.shelves.graduation.title', subtitle: 'memories.shelves.graduation.subtitle' },
};

interface BinderProps {
    binder: BinderPayload;
    onOpen: (card: BinderCard) => void;
    /** Who sent the 特別な日 postcards (her name, and the ♥ when she is the fan's 推し). */
    sender?: PostcardSender;
}

/**
 * The 卡冊 binder (spec 5.3): one shelf per payload shelf in {@link SHELVES} order, each headed by
 * a `SectionHeading` (an `h3` under her name: the serif Japanese title, `lang="ja"` in every
 * language, its subtitle and a hairline rule; the section is named by the title), then a wrapping
 * row of {@link CardTile}s (the 特別な日 shelf's earned cards are postcard stacks). Cards whose key this build has no copy for are left out and counted
 * in one `memories_skip` `unknown_card` per binder.
 */
export const Binder: React.FC<BinderProps> = ({ binder, onOpen, sender }) => {
    const { t } = useTranslation();
    const { shelves, unknown } = useMemo(() => {
        let skipped = 0;
        const out = SHELVES.flatMap((key) => {
            const shelf = binder.shelves.find((s) => s.key === key);
            if (!shelf) return [];
            const cards = shelf.cards.filter((c) => {
                const known = cardCopy(c.key) !== null;
                if (!known) skipped += 1;
                return known;
            });
            return cards.length ? [{ key, cards }] : [];
        });
        return { shelves: out, unknown: skipped };
    }, [binder]);

    useEffect(() => {
        if (unknown) logMemoriesSkip('binder', 'unknown_card', { count: unknown });
    }, [binder, unknown]);

    return (
        <div data-testid="binder" className="flex flex-col gap-8 p-4">
            {shelves.map((shelf) => (
                <section key={shelf.key} data-testid="binder-shelf" data-shelf={shelf.key} aria-labelledby={`binder-shelf-${shelf.key}`}>
                    <div className="mb-3">
                        <SectionHeading
                            title={t(SHELF_COPY[shelf.key].title)}
                            caption={t(SHELF_COPY[shelf.key].subtitle)}
                            level={3}
                            lang="ja"
                            id={`binder-shelf-${shelf.key}`}
                            captionTestId="binder-shelf-subtitle"
                        />
                    </div>
                    <div className="flex flex-wrap gap-4">
                        {shelf.cards.map((card) => <CardTile key={card.key} card={card} onOpen={onOpen} sender={sender} />)}
                    </div>
                </section>
            ))}
        </div>
    );
};
