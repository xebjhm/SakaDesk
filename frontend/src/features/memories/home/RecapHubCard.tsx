import React from 'react';
import { Sparkles } from 'lucide-react';
import { Button, Figure, Spinner } from '../../../design/primitives';
import { useDelayedLoading } from '../../../design/loading';
import { useTranslation } from '../../../i18n';
import { PaperTile } from '../shared/PaperTile';
import { HUB_CARD_BUTTON, HUB_CARD_STILL, HubCardFace } from './HubEntryCard';

/**
 * The recap card: the shelf is still loading (nothing clickable), failed (retry),
 * has nothing open yet (closed), or opens a year (partial while that year is still running).
 */
export type RecapCardState =
    | { kind: 'loading' }
    | { kind: 'failed' }
    | { kind: 'closed' }
    | { kind: 'open'; year: number; partial: boolean };

interface RecapHubCardProps {
    recap: RecapCardState;
    onOpenRecap: (year: number) => void;
    onRetry: () => void;
}

/** The recap card's face: the shared hub face with this state's line under the title. */
const CardFace: React.FC<{ sub: React.ReactNode }> = ({ sub }) => {
    const { t } = useTranslation();
    return (
        <>
            <HubCardFace icon={Sparkles} title={t('memories.home.recapCard')} />
            {sub !== null && sub !== undefined && <span className="text-small text-secondary">{sub}</span>}
        </>
    );
};

/**
 * The hub's year-recap card, in the grid. In the season the home's `RecapHero` replaces
 * it for the season's own year, so the card opens a finished year (out of the season, or an older
 * shelf year in it) and draws that year as its ink figure. A still-running year never reaches the
 * card today (it is open only in December, the season, as the season's year); the card would read
 * it as "{year}年の、ここまで", kept so a partial year is never mislabelled. While the
 * shelf of yearbooks loads it is a neutral, non-interactive card with a labelled `Spinner` from the 200 ms reveal (also through
 * the router's one quiet re-read after a fast failure that can heal by itself); if the shelf could not be read
 * it offers a retry; before Dec 1 with no past year on the shelf it is a quiet card
 * saying when it opens. Its one control (the open button, or Retry) is marked `data-recap-action`,
 * where `MemoriesHome` hands focus after a Retry.
 */
export const RecapHubCard: React.FC<RecapHubCardProps> = ({ recap, onOpenRecap, onRetry }) => {
    const { t } = useTranslation();
    const quiet = HUB_CARD_STILL;
    /** The loading face stays neutral (title only) for the 200 ms reveal, so a fast shelf never flashes. */
    const loadingShown = useDelayedLoading(recap.kind === 'loading');
    let body: React.ReactNode;
    if (recap.kind === 'open') {
        body = (
            <button
                type="button"
                data-recap-action=""
                onClick={() => onOpenRecap(recap.year)}
                className={HUB_CARD_BUTTON}
            >
                <CardFace
                    sub={(
                        <Figure
                            value={recap.year}
                            phrase={t(recap.partial ? 'recap.entry.partial' : 'recap.entry.year', { year: recap.year })}
                            size="sm"
                            grouping={false}
                            tone="ink"
                        />
                    )}
                />
            </button>
        );
    } else if (recap.kind === 'loading') {
        body = (
            // The Spinner is the status (named by its visible label, static under reduced motion).
            <div data-testid="memories-recap-loading" aria-busy="true" className={quiet}>
                <CardFace sub={loadingShown ? <Spinner size="sm" tone="muted" label={t('common.loading')} labelVisibility="always" /> : null} />
            </div>
        );
    } else if (recap.kind === 'failed') {
        body = (
            <div data-testid="memories-recap-failed" role="alert" className={quiet}>
                <CardFace
                    sub={(
                        <span className="flex flex-col items-start gap-2">
                            <span>{t('recap.entry.loadFailed')}</span>
                            <Button variant="secondary" size="sm" data-recap-action="" onClick={onRetry}>{t('common.retry')}</Button>
                        </span>
                    )}
                />
            </div>
        );
    } else {
        body = (
            <div data-testid="memories-recap-closed" className={quiet}>
                <CardFace sub={t('memories.home.opensOn')} />
            </div>
        );
    }
    return (
        <PaperTile data-testid="memories-recap-card" className="h-full">
            {body}
        </PaperTile>
    );
};
