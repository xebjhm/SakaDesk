import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from '../../../i18n';
import type { MemoriesRoute } from '../MemoriesFeature';
import { logRecapLoad } from '../memoriesLog';
import { fetchPersonal, type RecapPersonal } from '../recap/personal/api';
import { readWithQuietReread } from '../recap/quietReread';
import { personalTitle, type Part } from '../recap/personal/personalCopy';

export interface PersonalOffer {
    offered: boolean;
    /** The personal poster's title rows (`personalTitle`; name parts are drawn `lang="ja"`), or null. */
    title: Part[][] | null;
    /** How many people the fan's year was with (the payload's `people`), or null. */
    people: number | null;
    /** Opens the personal poster directly (`{ page: 'recap', year, personal: true }`), or null. */
    open: (() => void) | null;
}

const NONE: PersonalOffer = { offered: false, title: null, people: null, open: null };

/** What an offered answer keeps: the service and year it was for, and the people the title is drawn from. */
type Offered = { service: string; year: number; people: number; single: RecapPersonal['single'] };

/**
 * The home hero's seam to the personal poster (`GET …/recap/{year}/personal`). It offers
 * only an `ok` payload of this year that is `offered`. Every answer logs `recap_load` `personal`
 * with `surface` `home` (so it is told apart from the recap page's own load): `ok` / `empty`, an
 * `ok` answer for another year as `year_mismatch`, or the failure's outcome, each with its `attempt`.
 * A first failure that can heal by itself (`healsBySelf`: a 5xx answer, a network failure, a
 * skipped poll) is read once more, quietly, after the calm wait (`REFRESH_WHILE_MS`, attempt 1);
 * a second failure, or a first one that cannot heal by itself (any other answer that is not
 * accepted, or a timeout), gives no offer. An aborted request, or one that ends after the hero
 * moved on (another year, unmount, which also cancel the wait and the re-read), logs nothing;
 * a cancelled wait logs `aborted` with `reason` `wait_cancelled` (attempt 1, the re-read that
 * never ran). Without an offer the hero keeps the recap's own line. The title is drawn at render from the kept `people` / `single`, so a language
 * switch redraws it without asking again; `go` is read through a ref, so a new `go` never refetches.
 */
export function usePersonalOffer(service: string, year: number | null, go: (r: MemoriesRoute) => void): PersonalOffer {
    const { t } = useTranslation();
    const goRef = useRef(go);
    goRef.current = go;
    const [offered, setOffered] = useState<Offered | null>(null);
    useEffect(() => {
        setOffered(null);
        if (year === null) return undefined;
        // An answer that ends after the hero moved on (another year, unmount) sets and logs nothing.
        return readWithQuietReread(
            (signal) => fetchPersonal(service, year, signal),
            (res, attempt) => {
                // The helper never passes an aborted answer on, so every answer here logs one line.
                if (res.status !== 'ok') {
                    logRecapLoad('personal', res.status, { ...(res.status === 'rejected' ? { error_code: res.httpStatus } : {}), surface: 'home', attempt });
                    return;
                }
                if (res.data.year !== year) {
                    logRecapLoad('personal', 'year_mismatch', { surface: 'home', attempt });
                    return;
                }
                logRecapLoad('personal', res.data.offered ? 'ok' : 'empty', { count: res.data.entries.length, surface: 'home', attempt });
                if (res.data.offered) setOffered({ service, year, people: res.data.people, single: res.data.single });
            },
            () => logRecapLoad('personal', 'aborted', { reason: 'wait_cancelled', surface: 'home', attempt: 1 }),
        );
    }, [service, year]);
    return useMemo<PersonalOffer>(() => {
        // Until the effect clears it, a kept answer for another service or year is not this hero's.
        if (!offered || offered.service !== service || offered.year !== year) return NONE;
        const at = offered.year;
        return {
            offered: true,
            title: personalTitle(t, service, offered.people, offered.single),
            people: offered.people,
            open: () => goRef.current({ page: 'recap', year: at, personal: true }),
        };
    }, [offered, year, t, service]);
}
