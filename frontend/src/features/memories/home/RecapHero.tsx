import React from 'react';
import { ChevronRight } from 'lucide-react';
import { Button, Figure } from '../../../design/primitives';
import { useTranslation } from '../../../i18n';
import { dateTimeFormat } from '../../../utils/intlCache';
import type { MemoriesRoute } from '../MemoriesFeature';
import type { Part } from '../recap/personal/personalCopy';
import { yearHeadingKey } from '../recap/slopeGroups';
import { MemoryThumb } from '../shared/MemoryThumb';
import { PaperTile } from '../shared/PaperTile';
import { PhotoCard } from '../shared/PhotoCard';
import type { RecapCardState } from './RecapHubCard';
import { usePersonalOffer } from './usePersonalOffer';
import { useRecapFan } from './useRecapFan';

interface RecapHeroProps {
    service: string;
    recap: Extract<RecapCardState, { kind: 'open' }>;
    onOpenRecap: (year: number) => void;
    go: (next: MemoriesRoute) => void;
}

/** One title row as text, a name part in Japanese. */
const PartsLine: React.FC<{ parts: Part[] }> = ({ parts }) => (
    <>{parts.map((p, i) => (p.name ? <span key={i} lang="ja">{p.text}</span> : <React.Fragment key={i}>{p.text}</React.Fragment>))}</>
);

/** The first title row without its trailing comma ("和 空野 ひかり，" → "和 空野 ひかり"). */
const withoutComma = (row: Part[]): Part[] => {
    const last = row[row.length - 1];
    if (!last || last.name) return row;
    return [...row.slice(0, -1), { text: last.text.replace(/[，,、]\s*$/, '') }].filter((p) => p.text.length > 0);
};

/**
 * The home's recap hero in the season (paper spec 3.1): a paper tile with the eyebrow,
 * the year as the key figure, the title line (the personal title's last row when it is offered,
 * else the year's heading `yearHeadingKey`: the slope line for a 坂 group, "a year walked
 * together" for any other), the quiet people line ("with {n} people ・ so
 * far" while the year is partial; her name when it is one person), the one primary action
 * "Start the recap" (marked `data-recap-action`, where `MemoriesHome` hands focus after the recap
 * card's Retry brings the hero) and the quiet "My year ›" link. At the right, a fan of up to five photos from
 * different months (decorative, `aria-hidden`), hidden below lg.
 */
export const RecapHero: React.FC<RecapHeroProps> = ({ service, recap, onOpenRecap, go }) => {
    const { t, i18n } = useTranslation();
    const offer = usePersonalOffer(service, recap.year, go);
    const fan = useRecapFan(service, recap.year);
    const monthFormat = dateTimeFormat(i18n.language, { month: 'short', timeZone: 'UTC' });
    const rows = offer.title;
    let people: React.ReactNode = null;
    if (offer.people === 1 && rows && rows.length > 1) people = <PartsLine parts={withoutComma(rows[0])} />;
    else if (offer.people !== null && offer.people > 1) {
        people = t(recap.partial ? 'memories.paper.recapPeople' : 'memories.paper.recapPeopleAll', { count: offer.people });
    }
    return (
        <section data-testid="memories-recap-hero" aria-labelledby="memories-recap-hero-year">
            <PaperTile className="flex items-center gap-8 px-10 py-8">
                <div className="flex min-w-0 flex-1 flex-col items-start gap-3">
                    <p className="text-memories-eyebrow font-semibold uppercase tracking-memories-eyebrow text-accent-strong">{t('memories.paper.recapEyebrow')}</p>
                    <h2 id="memories-recap-hero-year"><Figure value={recap.year} phrase={String(recap.year)} size="xl" grouping={false} /></h2>
                    <p data-testid="memories-recap-hero-line" className="font-display text-display font-semibold text-primary">
                        {rows ? <PartsLine parts={rows[rows.length - 1]} /> : t(yearHeadingKey(service))}
                    </p>
                    {people && <p data-testid="memories-recap-hero-people" className="text-small text-secondary">{people}</p>}
                    <div className="flex items-center gap-4">
                        <Button variant="primary" data-recap-action="" onClick={() => onOpenRecap(recap.year)}>{t('memories.paper.recapStart')}</Button>
                        {offer.open && (
                            <button
                                type="button"
                                onClick={offer.open}
                                className="flex items-center gap-1 text-small text-secondary hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                            >
                                {t('memories.paper.myYear')}
                                <ChevronRight aria-hidden="true" className="h-4 w-4" />
                            </button>
                        )}
                    </div>
                </div>
                {fan.length > 0 && (
                    <div data-testid="memories-recap-fan" aria-hidden="true" className="hidden shrink-0 items-end -space-x-8 lg:flex">
                        {fan.map((m, i) => (
                            <PhotoCard key={m.month} index={i}>
                                <MemoryThumb message={m.cover} px={160} className="block h-40 w-32 rounded-xs" />
                                <span className="mt-1 block text-center text-caption text-secondary">
                                    {monthFormat.format(new Date(Date.UTC(Number(m.month.slice(0, 4)), Number(m.month.slice(5)) - 1, 1)))}
                                </span>
                            </PhotoCard>
                        ))}
                    </div>
                )}
            </PaperTile>
        </section>
    );
};
