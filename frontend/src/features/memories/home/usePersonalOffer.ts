import { useEffect, useRef, useState } from 'react';
import { useTranslation } from '../../../i18n';
import type { MemoriesRoute } from '../MemoriesFeature';
import { logRecapLoad, outcomeOf } from '../memoriesLog';
import { fetchPersonal } from '../recap/personal/api';
import { personalTitle, type Part } from '../recap/personal/personalCopy';

export interface PersonalOffer {
    offered: boolean;
    /** The personal poster's title rows (Plan A's own copy; name parts are drawn `lang="ja"`), or null. */
    title: Part[][] | null;
    /** How many people the fan's year was with (the payload's `people`), or null. */
    people: number | null;
    /** Opens the personal poster directly (`{ page: 'recap', year, personal: true }`), or null. */
    open: (() => void) | null;
}

const NONE: PersonalOffer = { offered: false, title: null, people: null, open: null };

/**
 * The home hero's seam to the personal poster (Plan A's `GET …/recap/{year}/personal`). It offers
 * only an `ok` payload of this year that is `offered`; every other outcome logs `recap_load`
 * `personal` as `RecapEntry` does (an aborted request, or one that ends after the hero moved on,
 * logs nothing) and offers nothing, so the hero
 * keeps the recap's own line. `go` is read through a ref: a new `go` never refetches.
 */
export function usePersonalOffer(service: string, year: number | null, go: (r: MemoriesRoute) => void): PersonalOffer {
    const { t } = useTranslation();
    const goRef = useRef(go);
    goRef.current = go;
    const [offer, setOffer] = useState<PersonalOffer>(NONE);
    useEffect(() => {
        setOffer(NONE);
        if (year === null) return undefined;
        const controller = new AbortController();
        void fetchPersonal(service, year, controller.signal).then((res) => {
            // An answer that ends after the hero moved on (another year, unmount) sets and logs nothing.
            if (controller.signal.aborted) return;
            const outcome = outcomeOf(res);
            if (outcome === null) return;
            if (res.status !== 'ok') {
                logRecapLoad('personal', outcome, res.status === 'rejected' ? { error_code: res.httpStatus } : {});
                return;
            }
            logRecapLoad('personal', res.data.offered ? 'ok' : 'empty', { count: res.data.entries.length });
            if (res.data.year !== year || !res.data.offered) return;
            setOffer({
                offered: true,
                title: personalTitle(t, service, res.data.people, res.data.single),
                people: res.data.people,
                open: () => goRef.current({ page: 'recap', year, personal: true }),
            });
        });
        return () => controller.abort();
    }, [service, year, t]);
    return offer;
}
