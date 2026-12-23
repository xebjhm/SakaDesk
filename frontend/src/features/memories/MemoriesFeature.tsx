import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { MemoriesHome, type RecapCardState } from './MemoriesHome';
import { RecapEntry } from './recap/RecapEntry';
import { fetchRecapYears } from './recap/api';
import { readWithQuietReread } from './recap/quietReread';
import { defaultRecapYear, offeredRecapYears, recapAvailability } from './recap/availability';
import { logMemoriesOpen, logMemoriesPage, logMemoriesSkip, logRecapLoad } from './memoriesLog';
import { OnThisDayPage } from './onThisDay/OnThisDayPage';
import { AlbumPage } from './album/AlbumPage';
import { FavoritesPage } from './favorites/FavoritesPage';
import { MemoirPage } from './memoir/MemoirPage';
import { NicknameProvider } from './shared/useNickname';
import { RadioPage } from './radio/RadioPage';
import { CalendarAlbumPage } from './calendar/CalendarAlbumPage';
import { DayPage } from './calendar/DayPage';
import { useAppStore } from '../../store/appStore';
import { useMemoriesUiReporter } from './useMemoriesUiReporter';

/** Pages of the Memories router (the core pages, then the fun wave's). */
export type MemoriesRoute =
    | { page: 'home' }
    /** `personal`: open the personal year poster directly (only the home's "My year" sets it). */
    | { page: 'recap'; year: number; personal?: true }
    /** `monthDay` is `MM-DD`; `year` set = the detail (A) of that year. */
    | { page: 'onThisDay'; monthDay?: string; year?: number }
    | { page: 'album'; memberPath?: string }
    /** `cardKey` (binder tab, a notification deep link) opens that earned card's detail once. */
    | { page: 'memoir'; memberPath?: string; tab?: 'binder' | 'timeline' | 'names' | 'day24'; cardKey?: string }
    | { page: 'favorites'; memberPath?: string }
    | { page: 'radio'; memberPath?: string }
    /** Parked: kept as a type so old callers compile; `openRoute` sends it to the hub. */
    | { page: 'gacha' }
    /** `month` is `YYYY-MM` (JST). */
    | { page: 'calendar'; month?: string; memberPath?: string }
    /**
     * `date` is `YYYY-MM-DD` (JST); `from` is where back returns (`DayOrigin`, home when unset);
     * `memberPath` filters the day to one person (the calendar's member filter, kept on back).
     */
    | { page: 'day'; date: string; from?: DayOrigin; memberPath?: string };

/**
 * Where a day page was opened from: `'calendar'` (back returns to the day's month with the same
 * member filter) or her memoir 24h tab (back returns to that tab).
 */
export type DayOrigin = 'calendar' | { page: 'memoir'; memberPath: string; tab: 'day24' };

/** A core page's route (the four pages added by the core wave). */
export type CoreRoute = Extract<MemoriesRoute, { page: 'onThisDay' | 'album' | 'memoir' | 'favorites' }>;

/** What every core page receives from the router. */
export interface CorePageProps {
    service: string;
    route: CoreRoute;
    go: (next: MemoriesRoute) => void;
}

/** The routes that have a page today. The gacha is parked (its hub card says "Coming soon"). */
type OpenRoute = Exclude<MemoriesRoute, { page: 'gacha' }>;

const HOME: OpenRoute = { page: 'home' };

/** A parked page's route (an old caller, a stored link) opens the hub instead. */
function openRoute(route: MemoriesRoute): OpenRoute {
    return route.page === 'gacha' ? HOME : route;
}

/** The breadcrumb of a page that was asked for: the page, or the skip of a parked one. */
function logOpened(page: MemoriesRoute['page']): void {
    if (page === 'gacha') logMemoriesSkip('gacha', 'page_parked');
    else logMemoriesPage(page);
}

type ShelfState = { status: 'loading' } | { status: 'failed'; failure: 'timeout' | 'error' } | { status: 'ready'; years: number[] };
const LOADING: ShelfState = { status: 'loading' };

interface MemoriesFeatureProps {
    service: string;
    /** The fan's nickname for this service (`%%%` in her messages). */
    nickname?: string;
    /** The page to open on first render (a deep link); a service change still returns home. */
    initialRoute?: MemoriesRoute;
}

/**
 * The Memories router. A notification click stores a deep link in the app store
 * (`memoriesDeepLink`); the router opens it when it is for this service (on mount, while already
 * open on another page, or once a service switch reaches it), logs the page and clears the link.
 * The recap entry is keyed on its route and the link it came from, so a link that arrives while a
 * recap page is open (another year, the personal poster, or the same route again) shows
 * that route's page.
 */
export const MemoriesFeature: React.FC<MemoriesFeatureProps> = ({ service, nickname, initialRoute }) => {
    useMemoriesUiReporter();
    const deepLink = useAppStore((s) => s.memoriesDeepLink);
    const clearMemoriesDeepLink = useAppStore((s) => s.clearMemoriesDeepLink);
    // The route is tagged with its service so a service change falls back to home on the same
    // render (no flash of the old service's page), and with the nonce of the deep link it came
    // from (null for any other route).
    // Only a route that has a page is ever stored: a parked one is mapped on every write.
    const [state, setState] = useState<{ service: string; route: OpenRoute; linkNonce: number | null }>(() => (
        deepLink?.service === service
            ? { service, route: openRoute(deepLink.route), linkNonce: deepLink.nonce }
            : { service, route: openRoute(initialRoute ?? HOME), linkNonce: null }
    ));
    // A deep link for this service not stored yet wins on this very render (derived, not stored),
    // so neither the old page nor home is ever committed before the linked page; a service change
    // reads as home the same way. The layout effect below then stores the link (or re-tags on a
    // service change, so switching back to the earlier service does not restore its old page).
    const pending = deepLink && deepLink.service === service && deepLink.nonce !== state.linkNonce ? deepLink : null;
    const route = pending ? openRoute(pending.route) : state.service === service ? state.route : HOME;
    const linkNonce = pending ? pending.nonce : state.linkNonce;
    // Stored from a layout effect, never by a state update during render: React does not keep a
    // render-phase update when it later renders an update queued before it (a landing's route
    // rewrite), so the stored nonce could fall back to the earlier link's and remount the recap
    // page. A layout effect's update is an ordinary one, kept in order, and it is processed before
    // the link is consumed (the consume effect below is passive), so the link never reads as gone.
    useLayoutEffect(() => {
        if (pending) setState({ service, route: openRoute(pending.route), linkNonce: pending.nonce });
        else if (state.service !== service) setState({ service, route: HOME, linkNonce: null });
    }, [pending, service, state.service]);

    // A route given on mount opens without a `go`: log it like one (once, also under StrictMode).
    // A deep link present on mount is logged by the effect below instead.
    const initialPage = useRef(deepLink?.service === service ? undefined : initialRoute?.page);
    useEffect(() => {
        const page = initialPage.current;
        initialPage.current = undefined;
        if (page && page !== 'home') logOpened(page);
    }, []);

    // Log and consume the deep link once its page is committed. The store is read again so a
    // StrictMode re-run (same closure, link already cleared) logs nothing.
    useEffect(() => {
        if (!deepLink || deepLink.service !== service) return;
        if (useAppStore.getState().memoriesDeepLink?.nonce !== deepLink.nonce) return;
        logOpened(deepLink.route.page);
        clearMemoriesDeepLink(deepLink.nonce);
        // eslint-disable-next-line react-hooks/exhaustive-deps -- a link is consumed once per nonce (or service change)
    }, [deepLink?.nonce, service]);

    const go = (next: MemoriesRoute) => {
        setState((s) => ({ ...s, service, route: openRoute(next) }));
        logOpened(next.page);
    };

    // The shelf of yearbooks (years with a recap), tagged with its service. Loading,
    // failed and loaded (possibly empty) are kept apart: the hub never offers a year
    // it has not confirmed.
    // Tagged with its service and attempt so a service change or a retry reads as loading
    // on the same render.
    const [attempt, setAttempt] = useState(0);
    const [shelf, setShelf] = useState<{ service: string; attempt: number; state: ShelfState }>({
        service, attempt, state: LOADING,
    });
    const shelfState: ShelfState = shelf.service === service && shelf.attempt === attempt ? shelf.state : LOADING;

    useEffect(() => {
        logMemoriesOpen(service);
    }, [service]);

    // A fast failure that can heal by itself (`healsBySelf`: a 5xx answer, such as the 503 while the
    // index is stale during a sync, a network failure, a skipped poll) is read once more, quietly,
    // after the calm wait (`REFRESH_WHILE_MS`): the shelf stays loading meanwhile (the card's loading
    // state, a recap link's one held wait). Only a second failure is the failed state; any other
    // answer that is not accepted, or a timeout, is shown at once. A pressed Retry reads by the same recipe. Each read logs `recap_load` `years` with its
    // `attempt` (0 its first read, 1 the quiet re-read); an unmount or a service change cancels the
    // wait, logged as `aborted` with `reason` `wait_cancelled`.
    useEffect(() => readWithQuietReread(
        (signal) => fetchRecapYears(service, signal),
        (res, readAttempt, again) => {
            if (res.status === 'ok') {
                const years = Array.isArray(res.data.years) ? res.data.years.filter((y) => Number.isInteger(y)) : [];
                logRecapLoad('years', years.length ? 'ok' : 'empty', { count: years.length, attempt: readAttempt });
                setShelf({ service, attempt, state: { status: 'ready', years } });
                return;
            }
            // A `skipped` poll (the same request already in flight) is a failure here too: the
            // card offers a retry rather than spinning forever.
            logRecapLoad('years', res.status, { ...(res.status === 'rejected' ? { error_code: res.httpStatus } : {}), attempt: readAttempt });
            if (!again) setShelf({ service, attempt, state: { status: 'failed', failure: res.status === 'timeout' ? 'timeout' : 'error' } });
        },
        () => logRecapLoad('years', 'aborted', { reason: 'wait_cancelled', attempt: 1 }),
    ), [service, attempt]);

    // Unlocks are JST (Dec 1 opens the current year; from Jan 1 the year just ended comes first).
    const avail = recapAvailability();
    const dataYears = shelfState.status === 'ready' ? shelfState.years : null;
    // Only the recap page uses the unknown-shelf fallback (every year up to the newest open one).
    const offered = offeredRecapYears(avail, dataYears);
    const openYear = defaultRecapYear(avail, offered);
    let card: RecapCardState;
    if (shelfState.status === 'loading') card = { kind: 'loading' };
    else if (shelfState.status === 'failed') card = { kind: 'failed' };
    else if (openYear === null) card = { kind: 'closed' };
    else card = { kind: 'open', year: openYear, partial: avail.currentOpen && openYear === avail.year };

    // A recap route opens no year before the list offers it. While the list is loading the entry
    // is mounted held (`years` null: nothing asked for), showing the wait of the page it opens, so
    // the wait that starts when a link arrives is the one that goes on until the recap shows. When
    // the list failed the entry shows the recap's failed state with Retry and keeps the route
    // (`shelf_failed`, once per failed load of the year list (service and Retry count)): Retry
    // reads the list again and goes on to the same poster or list. A year the loaded list does not offer (the current year before
    // Dec 1, a year without a recap: a stale or hand-made link) lands where the list itself puts
    // the fan: the year it opens first (`year_not_offered`; its list, also for a "My year" link, never
    // the poster of a year that was not asked for), or the hub when no year is open
    // (`recap_not_open`). The page drawn follows at once; the route is rewritten, and each landing
    // logs one line.
    const shelfFailed = route.page === 'recap' && shelfState.status === 'failed';
    const failedKey = shelfFailed ? `${service}|${attempt}` : null;
    const loggedFailure = useRef<string | null>(null);
    useEffect(() => {
        if (failedKey === null || loggedFailure.current === failedKey) return;
        loggedFailure.current = failedKey;
        logMemoriesSkip('recap', 'shelf_failed');
    }, [failedKey]);
    let landing: OpenRoute | null = null;
    let landingReason: 'year_not_offered' | 'recap_not_open' | null = null;
    if (route.page === 'recap' && shelfState.status === 'ready' && !offered.includes(route.year)) {
        landing = openYear === null ? HOME : { page: 'recap', year: openYear };
        landingReason = openYear === null ? 'recap_not_open' : 'year_not_offered';
    }
    const shown = landing ?? route;
    const landingKey = landing && route.page === 'recap' ? `${service}|${route.year}|${landingReason}|${linkNonce}` : null;
    // One line per landing: a landing is the route's year and reason with the link it came from
    // (its nonce; null for the route given on mount), and the effect runs once per key. A second
    // identical link is a new key, so it logs its own line whenever it comes. A key never comes
    // back: the stored nonce only moves on to a newer link (it is stored by the layout effect
    // above, never dropped), and the rewrite leaves the route on an offered year. StrictMode's
    // effect re-run is on mount only, while the year list is still loading (no landing yet).
    useEffect(() => {
        if (landing === null || landingKey === null || landingReason === null) return;
        logMemoriesSkip('recap', landingReason);
        setState((s) => (s.service === service ? { ...s, route: landing } : s));
    // The landing is decided by its key (the route's year, why it lands and the link it came from).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [landingKey]);

    // The season's hero leads only with the season's own year (the year just ended in January, this
    // year in December): an older shelf year, or a load still running or failed, keeps the quiet card.
    const seasonLeads = avail.season && card.kind === 'open' && card.year === avail.maxYear;

    let page: React.ReactNode;
    if (shown.page === 'recap') {
        // The entry copies its route into state on mount (the fan steps years and opens members
        // inside it), so each route, and each deep link even to the route already open, mounts a
        // new one. The key leaves out the year list's state: the held entry is the one that opens.
        page = (
            <RecapEntry
                key={`${shown.year}|${shown.personal === true}|${linkNonce ?? ''}`}
                service={service}
                year={shown.year}
                openPersonal={shown.personal === true}
                nickname={nickname}
                years={shelfState.status === 'ready' ? offered : null}
                yearsFailure={shelfState.status === 'failed' ? shelfState.failure : null}
                onRetryYears={() => setAttempt((n) => n + 1)}
                onBack={() => go(HOME)}
            />
        );
    } else if (shown.page === 'home') {
        page = (
            <MemoriesHome
                service={service}
                recap={card}
                recapFirst={seasonLeads}
                onOpenRecap={(year) => go({ page: 'recap', year })}
                onRetry={() => setAttempt((n) => n + 1)}
                go={go}
            />
        );
    } else if (shown.page === 'onThisDay') {
        page = <OnThisDayPage service={service} route={shown} go={go} />;
    } else if (shown.page === 'album') {
        page = <AlbumPage service={service} route={shown} go={go} />;
    } else if (shown.page === 'favorites') {
        page = <FavoritesPage service={service} route={shown} go={go} />;
    } else if (shown.page === 'radio') {
        page = <RadioPage service={service} route={shown} go={go} />;
    } else if (shown.page === 'calendar') {
        page = <CalendarAlbumPage service={service} route={shown} go={go} />;
    } else if (shown.page === 'day') {
        page = <DayPage service={service} route={shown} go={go} />;
    } else {
        page = <MemoirPage service={service} route={shown} go={go} />;
    }
    return <NicknameProvider nickname={nickname}>{page}</NicknameProvider>;
};
