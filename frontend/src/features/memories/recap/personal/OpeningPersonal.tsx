/**
 * The last opening slide's way to the personal year poster (posters spec §4.4): the poster's title
 * and a button, read from `OpeningPersonalContext` (`openingPersonalContext.ts`), which `Opening`
 * provides. The button is sized for the stage as the cover's quieter button is: a stage type step
 * (`text-stage-16`, the title's step), a pill, `min-h-0`.
 */
import React, { useContext } from 'react';
import { useTranslation } from '../../../../i18n';
import { Button } from '../../../../design/primitives';
import { OpeningPersonalContext } from './openingPersonalContext';

/** Drawn only on the last slide and only when the poster is offered: its title, then the button. */
export const OpeningPersonalButton: React.FC<{ slideKey: string }> = ({ slideKey }) => {
    const { t } = useTranslation();
    const { lastKey, onPersonal, title } = useContext(OpeningPersonalContext);
    if (!onPersonal || lastKey !== slideKey) return null;
    return (
        <div className="mt-6 flex flex-col items-center gap-3">
            {title && (
                <p data-testid="opening-personal-title" className="font-display text-stage-16 text-secondary">
                    {title.map((row, i) => (
                        <span key={i} className="block">
                            {row.map((p, j) => (p.name ? <span key={j} lang="ja">{p.text}</span> : <React.Fragment key={j}>{p.text}</React.Fragment>))}
                        </span>
                    ))}
                </p>
            )}
            <Button
                variant="secondary"
                size="sm"
                data-testid="opening-personal"
                className="pointer-events-auto min-h-0 rounded-pill px-6 py-2 text-stage-16 font-medium"
                // The player's step zones must not take the press as a step.
                onClick={(e) => { e.stopPropagation(); onPersonal(); }}
            >
                {t('recap.personal.open')}
            </Button>
        </div>
    );
};
