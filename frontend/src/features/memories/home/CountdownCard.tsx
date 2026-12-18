import React from 'react';
import { Figure } from '../../../design/primitives';
import { cn } from '../../../utils/classnames';
import { dateTimeFormat } from '../../../utils/intlCache';
import { useTranslation } from '../../../i18n';
import type { MemoriesRoute } from '../MemoriesFeature';
import { PaperTile } from '../shared/PaperTile';
import type { HubCountdown } from '../types';

/** A placeholder no translation contains, swapped back for her name. */
const NAME_MARK = '\u0000';

interface CountdownCardProps {
    countdown: HubCountdown | null;
    go: (next: MemoriesRoute) => void;
    className?: string;
}

/**
 * A serif occasion line with her name put back as a `lang="ja"` span. The span carries
 * `font-display` itself: `[lang="ja"]` resets the family to sans, so the name would otherwise
 * fall out of the line's face.
 */
function withName(text: string, name: string): React.ReactNode[] {
    return text.split(NAME_MARK).flatMap((part, i) => (
        i === 0 ? [part] : [<span key={i} lang="ja" className="font-display">{name}</span>, part]
    ));
}

/**
 * The hub's 誕生日・記念日 card in the today row (`home.html`): the next birthday or membership
 * anniversary of a current member, on a `PaperTile`. Before the day the days left lead as a
 * figure, then the occasion ("{name} 的生日", a gentler anniversary line) in serif and its date
 * quiet under it; the button's name is the whole sentence ("12 days until …'s birthday"), the
 * drawn block is hidden from screen readers. On the day it says "today" (never "0", no figure),
 * and only the anniversary's own line names its year, with her name under it. The anniversary is
 * the fan's own subscription date: the copy never implies she knows it. Clicking opens her memoir.
 * Renders nothing for `null`.
 */
export const CountdownCard: React.FC<CountdownCardProps> = ({ countdown, go, className }) => {
    const { t, i18n } = useTranslation();
    if (!countdown) return null;
    const { kind, name, days_left: daysLeft } = countdown;
    const today = daysLeft <= 0;
    const open = () => go({ page: 'memoir', memberPath: countdown.member_path });
    const buttonClass = 'flex h-full w-full rounded-card px-6 py-5 text-left text-primary transition-shadow hover:shadow-accent-glow-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent';

    if (today) {
        // Her name goes in as a marker, then back as a `lang="ja"` span inside the localised sentence.
        const text = kind === 'birthday'
            ? t('memories.home.birthdayToday', { name: NAME_MARK })
            : t('memories.home.anniversaryToday', { years: countdown.years });
        return (
            <PaperTile className={cn('h-full', className)}>
                <button type="button" data-testid="memories-hub-countdown" onClick={open} className={cn(buttonClass, 'flex-col justify-center gap-1')}>
                    <span data-testid="memories-hub-countdown-occasion" className="font-display text-title font-semibold tabular-nums">{withName(text, name)}</span>
                    {kind === 'anniversary' && <span lang="ja" className="truncate text-small text-secondary">{name}</span>}
                </button>
            </PaperTile>
        );
    }

    const sentence = kind === 'birthday'
        ? t('memories.home.birthdayIn', { name, count: daysLeft })
        : t('memories.home.anniversaryIn', { name, count: daysLeft });
    const occasion = kind === 'birthday'
        ? t('memories.paper.countdownBirthday', { name: NAME_MARK })
        : t('memories.paper.countdownAnniversary', { name: NAME_MARK });
    const date = dateTimeFormat(i18n.language, { month: 'long', day: 'numeric', timeZone: 'UTC' }).format(new Date(`${countdown.date}T00:00:00Z`));
    return (
        <PaperTile className={cn('h-full', className)}>
            <button type="button" data-testid="memories-hub-countdown" aria-label={sentence} onClick={open} className={buttonClass}>
                <span aria-hidden="true" className="flex min-w-0 flex-col justify-center gap-2">
                    <Figure value={daysLeft} phrase={t('memories.paper.countdownDays', { count: daysLeft })} size="md" />
                    <span data-testid="memories-hub-countdown-occasion" className="font-display text-title font-semibold">{withName(occasion, name)}</span>
                    <span data-testid="memories-hub-countdown-date" className="text-small text-secondary">{date}</span>
                </span>
            </button>
        </PaperTile>
    );
};
