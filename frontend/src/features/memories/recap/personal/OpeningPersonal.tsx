/**
 * The last opening slide's way to the personal year poster (decisions §3.1). `Opening` provides
 * the context: the key of its last slide, the action (null when the poster is not offered) and the
 * poster's title (`personalTitle`, as the entry card draws it). The story player hands callbacks
 * only to the gate slide, so the slide reads them here.
 */
import React, { createContext, useContext } from 'react';
import { useTranslation } from '../../../../i18n';
import { Button } from '../../../../design/primitives';
import type { Part } from './personalCopy';

export interface OpeningPersonalValue {
    lastKey: string | null;
    onPersonal: (() => void) | null;
    title: Part[][] | null;
}

export const OpeningPersonalContext = createContext<OpeningPersonalValue>({ lastKey: null, onPersonal: null, title: null });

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
                data-testid="opening-personal"
                className="pointer-events-auto"
                // The player's step zones must not take the press as a step.
                onClick={(e) => { e.stopPropagation(); onPersonal(); }}
            >
                {t('recap.personal.open')}
            </Button>
        </div>
    );
};
