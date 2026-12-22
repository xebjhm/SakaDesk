import React, { useEffect, useMemo, useRef } from 'react';
import { useTranslation } from '../../../i18n';
import { logRecapOpening } from '../memoriesLog';
import type { RecapOverview } from './api';
import { OPENING_REGISTRY, openingPayload, openingSlides } from './openingSlides';
import { RecapPlayer } from './RecapPlayer';
import { starMembers } from './openingMembers';
import { OpeningPersonalContext, type OpeningPersonalValue } from './personal/openingPersonalContext';
import type { Part } from './personal/personalCopy';
import { HER_YOU } from '../shared/nicknameMask';

export type OpeningDone = 'end' | 'close' | 'personal';

interface OpeningProps {
    overview: RecapOverview;
    /** The service whose year this is (handed to the slides like a member's recap). */
    serviceId: string;
    /**
     * Played through (`end`), closed with Esc / ✕ (`close`), or left through the last slide's
     * poster button (`personal`, just before `onPersonal`); the entry shows the member list next.
     */
    onDone: (how: OpeningDone) => void;
    /** Opens the personal year poster from the last slide; absent when it is not offered. */
    onPersonal?: () => void;
    /** The poster's title (`personalTitle`), drawn above the button. */
    personalTitle?: Part[][];
}

/**
 * The multi-member opening 「わたしの{year}」 (spec §9.6), played through the recap's own
 * story player, so it has the same progress bar, ← / → / click stepping, Space and the
 * pause button (which hold its reveals too), Esc to close and reduced motion.
 * The last slide offers the personal year poster, with its title, when `onPersonal` is given.
 */
export const Opening: React.FC<OpeningProps> = ({ overview, serviceId, onDone, onPersonal, personalTitle }) => {
    const { t } = useTranslation();
    const slides = useMemo(() => openingSlides(overview), [overview]);
    const payload = useMemo(() => openingPayload(overview), [overview]);
    const done = useRef(false);
    const lastKey = slides[slides.length - 1]?.key ?? null;

    useEffect(() => {
        logRecapOpening('show', { count: starMembers(overview).length });
    }, [overview]);

    const finish = (how: OpeningDone, extra: { count?: number }) => {
        if (done.current) return;
        done.current = true;
        logRecapOpening(how, extra);
        onDone(how);
    };

    const personal = useMemo<OpeningPersonalValue>(() => ({
        lastKey,
        title: personalTitle ?? null,
        onPersonal: onPersonal ? () => { finish('personal', { count: slides.length }); onPersonal(); } : null,
    // `finish` reads a ref, and `onDone` only sets the entry's state: a stale copy acts the same.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }), [lastKey, onPersonal, personalTitle, slides.length]);

    return (
        <OpeningPersonalContext.Provider value={personal}>
            <RecapPlayer
                recap={payload}
                slides={slides}
                registry={OPENING_REGISTRY}
                label={t('recap.opening.label')}
                heading={t('recap.opening.starsTitle', { year: overview.year })}
                nickname={HER_YOU}
                serviceId={serviceId}
                onEnd={() => finish('end', { count: slides.length })}
                onClose={() => finish('close', {})}
            />
        </OpeningPersonalContext.Provider>
    );
};
