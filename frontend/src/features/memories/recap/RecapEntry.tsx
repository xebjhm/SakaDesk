import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Heart, Sparkles } from 'lucide-react';
import { useTranslation } from '../../../i18n';
import { Button, Card, EmptyState, IconButton, StatusBlock } from '../../../design/primitives';
import { settleDelay } from '../../../design/loading';
import { logRecapLoad, logRecapOpening, logRecapPersonal, outcomeOf } from '../memoriesLog';
import type { PollResult } from '../../../utils/pollJson';
import { useFeatureUse } from '../../../core/usage/useFeatureUse';
import { RECAP_FACES, fetchMemberRecap, fetchRecapMembers, hasRecap, type RecapFaces, type RecapOverview, type RecapOverviewMember, type RecapPayload } from './api';
import { jstNow, offeredRecapYears, recapAvailability } from './availability';
import { Opening } from './Opening';
import { RecapPlayer } from './RecapPlayer';
import { RecapPreparing } from './RecapPreparing';
import { PosterPage, type PosterSurface } from './poster/PosterPage';
import { fetchPersonal, type RecapPersonal } from './personal/api';
import { PersonalPosterPage, type PersonalSurface } from './personal/PersonalPosterPage';
import { personalTitle, type Part } from './personal/personalCopy';
import { yearHeadingKey } from './slopeGroups';
import { readWithQuietReread } from './quietReread';
import { safeMemberId } from './safeMemberId';
import { PageHeader } from '../shared/PageHeader';
import { PaperGround } from '../shared/PaperGround';
import { HER_YOU } from '../shared/nicknameMask';

export { RECAP_MIN_YEAR } from './availability';

interface RecapEntryProps {
    service: string;
    year: number;
    /** The fan's nickname for this service (`%%%`); a gentle word stands in when unset. */
    nickname?: string;
    /**
     * The years the chooser offers, ascending (`offeredRecapYears`). When unset, every year up
     * to the newest open one (JST unlocks) is offered. `null` while the router's year list is not
     * read yet: the entry asks for nothing and shows the wait of the page it is opening (the
     * "My year" poster's or the list's), the same mounted wait that goes on when the list answers,
     * so a deep link waits once. Meanwhile no year steps are drawn: the only year is
     * the route's until the list offers others.
     */
    years?: readonly number[] | null;
    /**
     * The router's year list could not be read (`years` is then `null`): the recap's failed state
     * with Retry ({@link onRetryYears}), keeping the route, so Retry goes on to the same poster or
     * list; Back returns to the home.
     */
    yearsFailure?: 'timeout' | 'error' | null;
    /** Reads the router's year list again (Retry of {@link yearsFailure}). */
    onRetryYears?: () => void;
    /** Open the personal poster as soon as it is offered (the home's "My year"); Back then returns to the home. */
    openPersonal?: boolean;
    onBack: () => void;
}

/**
 * Why a load failed: `timeout` (the poll gave up waiting), `cannotOpen` (a 404 or 400: the request
 * names no person, or asks in a way that cannot succeed, so asking again would fail the same) or
 * any other `error` (a 503, a network failure: Retry may succeed).
 */
type LoadFailure = 'timeout' | 'error' | 'cannotOpen';
type Load<T> = { status: 'loading' } | { status: 'ok'; data: T } | { status: 'error'; failure: LoadFailure };

/** The failure of a finished, unanswered load (`outcomeOf` not `ok`). */
function failureOf(res: PollResult<unknown>, outcome: string): LoadFailure {
    if (res.status === 'rejected' && (res.httpStatus === 404 || res.httpStatus === 400)) return 'cannotOpen';
    return outcome === 'timeout' ? 'timeout' : 'error';
}

/** The breadcrumb fields of a failed load: the HTTP status of a rejected one, and `cannot_open` when no Retry is offered. */
function failureLog(res: PollResult<unknown>): { error_code?: number; reason?: 'cannot_open' } {
    if (res.status !== 'rejected') return {};
    return failureOf(res, 'rejected') === 'cannotOpen' ? { error_code: res.httpStatus, reason: 'cannot_open' } : { error_code: res.httpStatus };
}

/** A member recap load, tagged with the member path it was requested for. */
type MemberLoad = { path: string | null; load: Load<RecapPayload> };

/** What an opened member shows: her story, or the year poster page (opened from its end or the cover). */
type View = { kind: 'player' } | { kind: 'poster'; surface: PosterSurface };

/** The payload's `faces` when it is one of `RECAP_FACES` (a log code), else undefined. */
const safeFaces = (faces: unknown): RecapFaces | undefined =>
    (RECAP_FACES as readonly unknown[]).includes(faces) ? (faces as RecapFaces) : undefined;

/**
 * The entry's wait (the overview, a recap route before the year list answers, the home's "My year"
 * while its poster is asked for): the staged Memories loading state (`ui_wait` surface
 * `memories_recap`).
 */
const Status: React.FC = () => {
    const { t } = useTranslation();
    return (
        <StatusBlock
            kind="loading"
            surface="memories_recap"
            variant="pane"
            slowHint={t('memories.common.slow')}
            verySlowHint={t('memories.common.verySlow')}
        />
    );
};

/**
 * A failed load: the recap failure copy, or the Memories timeout copy, each with Retry; for
 * `cannotOpen` a gentle line that the recap cannot be opened, with no Retry (it would fail the
 * same). Back is the page header's (`EntryPage`), never a second one on the card. With `takeFocus`
 * (a card that replaces a wait: a member's, the list's, "My year"'s, the year list's) Retry, or for
 * `cannotOpen` the page heading, takes focus when focus had fallen to `<body>` (the wait's Back, or
 * the Retry pressed before it, was focused). Exported for the gallery's `failed` entry shot.
 */
export const Failed: React.FC<{ failure: LoadFailure; onRetry: () => void; takeFocus?: boolean }> = ({ failure, onRetry, takeFocus = false }) => {
    const { t } = useTranslation();
    const boxRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (!takeFocus || document.activeElement !== document.body) return;
        const target = failure === 'cannotOpen'
            ? boxRef.current?.closest('[data-testid="recap-entry"]')?.querySelector<HTMLElement>('h1')
            : boxRef.current?.querySelector<HTMLElement>('button');
        target?.focus();
    // On mount only: the card that replaced the wait.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    const block = failure === 'cannotOpen' ? (
        <StatusBlock kind="error" surface="memories_recap" variant="pane" title={t('recap.entry.cannotOpen')} />
    ) : failure === 'timeout' ? (
        <StatusBlock
            kind="timeout"
            surface="memories_recap"
            variant="pane"
            title={t('memories.common.timeout')}
            hint={t('memories.common.timeoutHint')}
            onRetry={onRetry}
            retryLabel={t('common.retry')}
        />
    ) : (
        <StatusBlock
            kind="error"
            surface="memories_recap"
            variant="pane"
            title={t('recap.entry.loadFailed')}
            onRetry={onRetry}
            retryLabel={t('common.retry')}
        />
    );
    return <div ref={boxRef} className="contents">{block}</div>;
};

/**
 * The recap entry's page (DESIGN_SYSTEM "Memories paper"): the paper ground under the page header
 * titled with the recap's line (the page's one `h1`), its content scrolling below. The member list
 * wears it, and so do a member's wait, failed load and quiet card (Back to the list), and the wait
 * for the home's "My year", so the ground and the header stay put when a load ends. The opening and
 * the poster pages are full-screen pieces of their own. Exported for the gallery's entry shots.
 */
export const EntryPage = React.forwardRef<HTMLDivElement, {
    service: string;
    onBack: () => void;
    /** Back's name when it leads to the member list rather than out of the recap. */
    backLabel?: string;
    subtitle?: React.ReactNode;
    right?: React.ReactNode;
    children: React.ReactNode;
}>(({ service, onBack, backLabel, subtitle, right, children }, ref) => {
    const { t } = useTranslation();
    return (
        <PaperGround ref={ref} data-testid="recap-entry" data-service={service} className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <PageHeader service={service} title={t(yearHeadingKey(service))} onBack={onBack} backLabel={backLabel} subtitle={subtitle} wrapSubtitle right={right} />
            <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-6">{children}</div>
        </PaperGround>
    );
});
EntryPage.displayName = 'EntryPage';

/**
 * The quiet card's title: 来年のあなたへ for the current year; a past year (where
 * "next year" has already come) uses a wording true in any year.
 */
const emptyTitleKey = (past: boolean) => (past ? 'recap.entry.emptyTitlePast' : 'recap.entry.emptyTitle');

/**
 * Nothing (or too little) to look back on: a gentle card, never a "0". With `takeFocus` (a
 * member's load, whose card replaces the wait) the page's `h1` takes focus when focus had fallen
 * to `<body>`, as {@link Failed} hands it to Retry (the card has no control of its own).
 */
const NotYet: React.FC<{ past: boolean; takeFocus?: boolean }> = ({ past, takeFocus = false }) => {
    const { t } = useTranslation();
    const boxRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (!takeFocus || document.activeElement !== document.body) return;
        boxRef.current?.closest('[data-testid="recap-entry"]')?.querySelector<HTMLElement>('h1')?.focus();
    // On mount only: the card that replaced the wait.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return (
        <div ref={boxRef} className="flex flex-1 items-center justify-center">
            <EmptyState
                icon={<Sparkles />}
                title={t(emptyTitleKey(past))}
                description={t('recap.entry.emptyBody')}
            />
        </div>
    );
};

interface MemberRowProps {
    member: RecapOverviewMember;
    onOpen: () => void;
}

const MemberRow: React.FC<MemberRowProps> = ({ member, onOpen }) => {
    const { t } = useTranslation();
    return (
        <li>
            <Card className="flex items-center p-0">
                <button
                    type="button"
                    data-member-path={member.member_path}
                    onClick={onOpen}
                    className="flex min-w-0 flex-1 items-center gap-3 rounded-card px-4 py-3 text-left transition-shadow hover:shadow-accent-glow-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                    <span lang="ja" className="min-w-0 flex-1 truncate font-display text-title text-primary">{member.name}</span>
                    {member.oshi && (
                        <Heart role="img" aria-label={t('recap.entry.oshi')} className="h-4 w-4 fill-semantic-oshi text-semantic-oshi-solid" />
                    )}
                    {member.title_key && (
                        <span className="rounded-full bg-expressive-soft px-3 py-1 text-caption text-secondary">{t(member.title_key)}</span>
                    )}
                </button>
            </Card>
        </li>
    );
};

/** The quiet card above the member list: "My {year}", the poster's title (`personalTitle`) and one button. */
const PersonalCard: React.FC<{ title: Part[][]; year: number; onOpen: () => void }> = ({ title, year, onOpen }) => {
    const { t } = useTranslation();
    return (
        <Card data-testid="recap-personal-card" className="flex flex-col items-center gap-2 px-4 py-4 text-center">
            <p className="text-small text-secondary">{t('recap.personal.cardTitle', { year })}</p>
            <p className="font-display text-title text-primary">
                {title.map((row, i) => (
                    <span key={i} className="block">
                        {row.map((p, j) => (p.name ? <span key={j} lang="ja">{p.text}</span> : <React.Fragment key={j}>{p.text}</React.Fragment>))}
                    </span>
                ))}
            </p>
            <Button variant="secondary" size="sm" data-testid="recap-personal-open" onClick={onOpen}>{t('recap.personal.open')}</Button>
        </Card>
    );
};

/** A member without a recap this year: a quiet, forward-looking card (never a count). */
const QuietMember: React.FC<{ member: RecapOverviewMember; past: boolean }> = ({ member, past }) => {
    const { t } = useTranslation();
    return (
        <li data-testid="recap-quiet-member">
            <Card className="flex items-center gap-3 px-4 py-3">
                <span lang="ja" className="min-w-0 flex-1 truncate text-body text-secondary">{member.name}</span>
                <span className="text-caption text-muted">{t(emptyTitleKey(past))}</span>
            </Card>
        </li>
    );
};

/**
 * The year recap entry: a year chooser over the offered years and the members who
 * have a recap that year (`hasRecap`: tier `full` or `standard`, with their role-title
 * chips), then the others (`short`, `none`) as quiet 来年のあなたへ cards in the overview's
 * order (a wording true in any year for past years). The opening, its single-member skip,
 * the partial-year note, the empty state and the members breadcrumb all count the same
 * `hasRecap` list. When two or more members have a recap, the multi-member opening plays
 * first (once per year in this visit; not when the home's "My year" opened the poster, nor once
 * the year's list has been shown).
 * Choosing a member plays her recap; a member whose loaded recap has no slides gets the
 * quiet card instead (spec §9 Semantics: `slides` empty, whatever the tier). The end of the
 * story opens the poster page when the recap has one, else returns to the member list; the
 * cover's Poster opens it too, and its Watch again plays the story from the cover (after loading
 * the member's payload again when the page stored a press the payload lacked). The story and the
 * poster draw the same word for the fan: their nickname, or the fallback word when they set none.
 * While a member's recap is built, `RecapPreparing` says
 * that photos are being chosen (spec §6.5). Every way out of a member (the player's Close or
 * Esc, its end without a poster, the poster page's Back or Esc, the page header's Back to the list
 * from her wait, failed load or quiet card, the wait's own Back from its very-slow stage) returns
 * focus to that member's row; a member's failed load offers Retry. Back from her "cannot be
 * opened" reads the year's member list again (its loading and failed states; `recap_load`
 * `members` with `reason` `after_cannot_open`), and focus waits on the heading for her row, which
 * the list read again may no longer hold. When the multi-member
 * opening ends, or a Retry (the year list's, the list's own, "My year"'s) leads to the list, focus
 * that fell to the page goes to the list's heading; a Retry into a recap or the poster leaves it to
 * that page (the player, the poster's heading), and one that fails again to the new Retry. The
 * list shown for the first time in the entry (no opening to play, no failure) hands focus that is
 * on `<body>` to its heading too; focus on a control stays there.
 * When the year's personal poster is offered, a quiet card above the list and the opening's last
 * slide open it as a page of its own (Back returns to the list, focus on the card's button); a
 * failed load is logged and never shown there. With `openPersonal` (the home's "My year") the
 * opening is skipped and the poster opens as soon as it is offered (the loading state meanwhile,
 * never the list); Back from it (the generic Back label) returns to the home. When it is not
 * offered, the list shows and `recap_personal` `skip` (`surface` `home`, `not_offered`) records
 * the dropped intent. Its load (and its Retry) reads by the home offer's rule: a first fast
 * failure that can heal by itself is read once more, quietly, after the calm wait, the wait still
 * shown; when it fails (twice, or once for an answer below 500 that is not accepted or a
 * timeout), the recap's quiet failed state shows with Retry (Back returns to the home) and
 * `recap_personal` `load_failed` (`surface` `home`, the outcome as `reason`) records it. Each personal answer logs `recap_load` with its
 * `attempt`; one for another year logs `year_mismatch`, never `ok`.
 * The member list, a member's wait, failed load and quiet card, and the "My year" wait share one
 * paper page (`EntryPage`): the page header's title is the page's `h1` (the heading that takes
 * focus), the list puts the year chevrons at its right and the partial-year line as its subtitle
 * (wrapping under the title when the row is narrow). The opening, the player and the poster pages
 * keep their own full-screen grounds. A year step shows the wait until that year's list answers:
 * the list and the partial line are only ever drawn for the year they were loaded for.
 */
export const RecapEntry: React.FC<RecapEntryProps> = ({ service, year: initialYear, nickname, years, yearsFailure = null, onRetryYears, openPersonal, onBack }) => {
    const { t } = useTranslation();
    useFeatureUse('recap');
    // The router's year list is not read yet (or failed): nothing is asked for meanwhile, and the
    // only year is the route's (no year steps: the router's list is the only source of a year).
    const held = years === null;
    const yearList = useMemo(() => {
        const list = new Set(held ? [] : years ?? offeredRecapYears(recapAvailability(), null));
        list.add(initialYear);
        return [...list].sort((a, b) => a - b);
    }, [held, years, initialYear]);
    const [year, setYear] = useState(initialYear);
    const olderYear = [...yearList].reverse().find((y) => y < year);
    const newerYear = yearList.find((y) => y > year);
    // Years whose opening has played, was skipped by opening the personal poster straight away, or
    // whose list has been shown, in this visit.
    const [openingSeen, setOpeningSeen] = useState<ReadonlySet<number>>(() => new Set(openPersonal ? [initialYear] : []));
    const [attempt, setAttempt] = useState(0);
    // Reads of the member list after Back from a member's "cannot be opened" (her row may be stale:
    // a folder renamed during a sync); the flag tags that read's breadcrumb.
    const [listReread, setListReread] = useState(0);
    const rereadAfterCannotOpen = useRef(false);
    // Tagged with the year it was requested for: after a year step, the previous year's list (or
    // its partial line) is never drawn, nor clickable, for even one render before the effect runs.
    const [overviewLoad, setOverview] = useState<{ year: number; load: Load<RecapOverview> }>({ year: initialYear, load: { status: 'loading' } });
    const overview = useMemo<Load<RecapOverview>>(
        () => (overviewLoad.year === year ? overviewLoad.load : { status: 'loading' }),
        [overviewLoad, year],
    );
    // The personal year poster of this year: a failed load is logged, and shown only on the home's "My year".
    const [personal, setPersonal] = useState<Load<RecapPersonal>>({ status: 'loading' });
    const [personalOpen, setPersonalOpen] = useState<PersonalSurface | null>(null);
    // Back from the personal page: focus returns to the card's button.
    const personalBack = useRef(false);
    // The home's "My year": open the poster once this year's answer offers it (cleared by any other answer).
    const personalFromHome = useRef(openPersonal === true);
    // Its wait: while the poster is being opened the page shows the loading state, never the list.
    const [awaitingPoster, setAwaitingPoster] = useState(openPersonal === true);
    // Its failed load: the quiet failed state with Retry (Back returns to the home), never the list.
    const [personalFailed, setPersonalFailed] = useState<LoadFailure | null>(null);
    const [personalAttempt, setPersonalAttempt] = useState(0);
    const [selected, setSelected] = useState<string | null>(null);
    const [memberAttempt, setMemberAttempt] = useState(0);
    // Tagged with its member path: a payload is shown only for the member it was loaded for, so
    // opening member B never mounts the player (or logs breadcrumbs) with member A's recap.
    const [memberLoad, setMemberLoad] = useState<MemberLoad>({ path: null, load: { status: 'loading' } });
    const recap: Load<RecapPayload> = memberLoad.path === selected ? memberLoad.load : { status: 'loading' };
    // Bumped on every open, so reopening a member remounts the player.
    const [run, setRun] = useState(0);
    const [view, setView] = useState<View>({ kind: 'player' });
    // The one place that decides the fan's word inside her words: their nickname, or 「あなた」
    // (`HER_YOU`, in every UI language) when they set none (`fallback`). The story and the poster
    // both draw `word`.
    const ownNickname = nickname?.trim() ?? '';
    const fan = { word: ownNickname || HER_YOU, fallback: ownNickname === '' };
    const past = year < jstNow().year;
    // Years whose single-member skip was logged in this visit (retries and year steps don't repeat it).
    const skipLogged = useRef<Set<number>>(new Set());
    // Years counted as opened because their list was shown (their opening never played) whose
    // `list_shown` skip is not logged yet: a later read with two or more members logs it once.
    const listMarked = useRef<Set<number>>(new Set());
    // The member the fan left (any way back): focus returns to her row once the list shows it.
    const returnFocus = useRef<string | null>(null);
    const listRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (held) return;
        const controller = new AbortController();
        const reread = rereadAfterCannotOpen.current ? { reason: 'after_cannot_open' as const } : {};
        rereadAfterCannotOpen.current = false;
        setOverview({ year, load: { status: 'loading' } });
        void fetchRecapMembers(service, year, controller.signal).then((res) => {
            const outcome = outcomeOf(res);
            if (outcome === null) return;
            if (res.status === 'ok') {
                const count = res.data.members.filter(hasRecap).length;
                logRecapLoad('members', count ? 'ok' : 'empty', { count, ...reread });
                if (count === 1 && !skipLogged.current.has(year)) {
                    skipLogged.current.add(year);
                    logRecapOpening('skip', { reason: 'single_member', count });
                }
                if (count >= 2 && listMarked.current.delete(year)) {
                    logRecapOpening('skip', { reason: 'list_shown', count });
                }
                setOverview({ year, load: { status: 'ok', data: res.data } });
            } else {
                logRecapLoad('members', outcome, { ...failureLog(res), ...reread });
                setOverview({ year, load: { status: 'error', failure: failureOf(res, outcome) } });
            }
        });
        return () => controller.abort();
    }, [service, year, attempt, listReread, held]);

    useEffect(() => {
        if (held) return undefined;
        // The home's "My year" finds the poster not offered (the list shows instead): one breadcrumb, codes only.
        const dropHomeIntent = () => {
            if (!personalFromHome.current) return;
            personalFromHome.current = false;
            setAwaitingPoster(false);
            logRecapPersonal('skip', { surface: 'home', reason: 'not_offered' });
        };
        setPersonal({ status: 'loading' });
        setPersonalOpen(null);
        // The home's "My year" (and its Retry) shows a failure, so it reads by the home offer's rule
        // (`readWithQuietReread`): a first fast failure that can heal by itself is read once more,
        // quietly, after the calm wait, its wait still on screen. The list's own read shows nothing
        // for a failure (the card is left out), so it reads once.
        // An answer that ends after the page moved on (a year step, leaving) sets and logs nothing.
        return readWithQuietReread(
            (signal) => fetchPersonal(service, year, signal),
            (res, readAttempt, again) => {
                if (res.status === 'ok') {
                    // An answer for another year offers nothing: its own outcome, never `ok`.
                    if (res.data.year !== year) logRecapLoad('personal', 'year_mismatch', { attempt: readAttempt });
                    else logRecapLoad('personal', res.data.offered ? 'ok' : 'empty', { count: res.data.entries.length, attempt: readAttempt });
                    if (!(res.data.year === year && res.data.offered)) dropHomeIntent();
                    setPersonal({ status: 'ok', data: res.data });
                    return;
                }
                // Narrowing only: an `ok` answer returned above, and the helper never passes an aborted one on.
                const outcome = outcomeOf(res);
                if (outcome === null || outcome === 'ok' || outcome === 'aborted') return;
                logRecapLoad('personal', outcome, { ...failureLog(res), attempt: readAttempt });
                // The quiet re-read follows: the wait stays (nothing shown, nothing stored yet).
                if (again) return;
                const failure = failureOf(res, outcome);
                // The home's "My year": its failed load is shown (Retry asks again), with its reason code.
                if (personalFromHome.current) {
                    logRecapPersonal('load_failed', { surface: 'home', reason: outcome });
                    setPersonalFailed(failure);
                }
                setPersonal({ status: 'error', failure });
            },
            () => logRecapLoad('personal', 'aborted', { reason: 'wait_cancelled', attempt: 1 }),
            personalFromHome.current,
        );
    }, [service, year, attempt, personalAttempt, held]);

    const offered = personal.status === 'ok' && personal.data.year === year && personal.data.offered ? personal.data : null;
    const offeredTitle = useMemo(
        () => (offered ? personalTitle(t, service, offered.people, offered.single) : undefined),
        [offered, t, service],
    );

    // Opened from the home: the poster as soon as it is offered. An answer that does not offer it
    // (not offered, failed) already dropped the intent in the load (`recap_personal` `skip`).
    useEffect(() => {
        if (!personalFromHome.current || !offered) return;
        personalFromHome.current = false;
        setAwaitingPoster(false);
        setPersonalOpen('home');
    }, [offered]);

    useEffect(() => {
        if (personalOpen !== null || !personalBack.current) return;
        personalBack.current = false;
        listRef.current?.querySelector<HTMLElement>('[data-testid="recap-personal-open"]')?.focus();
    }, [personalOpen]);

    useEffect(() => {
        if (!selected) return;
        const controller = new AbortController();
        const startedAt = performance.now();
        let hold: ReturnType<typeof setTimeout> | undefined;
        // Every member load ends with exactly one `recap_load` line: its own outcome, or `aborted`
        // when the wait ends first (Back, unmount, another member). Never both.
        let ended = false;
        // A wait that was revealed stays at least `minVisible` (design/loading.ts); a fast one never shows.
        const commit = (load: Load<RecapPayload>) => {
            const wait = settleDelay(performance.now() - startedAt);
            if (wait === 0) setMemberLoad({ path: selected, load });
            else hold = setTimeout(() => setMemberLoad({ path: selected, load }), wait);
        };
        setMemberLoad({ path: selected, load: { status: 'loading' } });
        void fetchMemberRecap(service, year, selected, controller.signal).then((res) => {
            if (ended) return; // the wait already ended (and logged `aborted`)
            const outcome = outcomeOf(res);
            if (outcome === null) return;
            ended = true;
            const waitMs = Math.round(performance.now() - startedAt);
            if (res.status === 'ok') {
                const count = res.data.slides.length;
                const memberId = safeMemberId(res.data.member.id);
                const kind = safeFaces(res.data.faces);
                logRecapLoad('member', count ? 'ok' : 'empty', {
                    count, member_id: memberId, ...(kind ? { kind } : {}), wait_ms: waitMs,
                    ...(ownNickname ? {} : { fallback: 'no_nickname' }),
                });
                commit({ status: 'ok', data: res.data });
            } else {
                logRecapLoad('member', outcome, { wait_ms: waitMs, ...failureLog(res) });
                commit({ status: 'error', failure: failureOf(res, outcome) });
            }
        });
        return () => {
            if (!ended) {
                ended = true;
                logRecapLoad('member', 'aborted', { wait_ms: Math.round(performance.now() - startedAt) });
            }
            controller.abort();
            clearTimeout(hold);
        };
    // The nickname only labels the breadcrumb; it never refetches.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [service, year, selected, memberAttempt]);

    // Closing drops the payload, so reopening (even the same member) loads and opens it afresh.
    const openMember = (path: string | null) => {
        setMemberLoad({ path: null, load: { status: 'loading' } });
        setRun((n) => n + 1);
        setView({ kind: 'player' });
        setSelected(path);
    };
    // Every way out of a member (the player's Close / Esc and its end without a poster, the poster
    // page's Back / Esc, the quiet card's Back, the wait's Back, the failed card's Back): back to
    // the list, with focus on the row the fan opened.
    const backToRow = () => {
        returnFocus.current = selected;
        // Back from "cannot be opened": the list (and the row that led nowhere) may be stale, so the
        // year's member list is read again, with its ordinary loading and failed states (loading
        // from this very render, so the kept list is never drawn, nor focused, meanwhile).
        if (recap.status === 'error' && recap.failure === 'cannotOpen') {
            rereadAfterCannotOpen.current = true;
            setOverview({ year, load: { status: 'loading' } });
            setListReread((n) => n + 1);
        }
        openMember(null);
    };

    useEffect(() => {
        const path = returnFocus.current;
        const list = listRef.current;
        if (path === null || list === null) return;
        // The fan moved focus elsewhere meanwhile (the app's navigation, the year chevrons, another
        // row): leave it there and forget the row. Only `<body>` and the heading the effect focused
        // itself hold focus for her row.
        const heading = list.querySelector<HTMLElement>('h1');
        const active = document.activeElement;
        if (active && active !== document.body && active !== heading) {
            returnFocus.current = null;
            return;
        }
        const row = Array.from(list.querySelectorAll<HTMLElement>('[data-member-path]')).find((el) => el.dataset.memberPath === path);
        if (row) {
            row.focus();
            returnFocus.current = null;
            return;
        }
        // No row yet: the heading holds focus meanwhile. The row is remembered until the overview
        // has loaded (a list without her row lets it go).
        heading?.focus();
        if (overview.status !== 'loading') returnFocus.current = null;
    }, [selected, overview]);

    // The opening ended or was closed, or a Retry was pressed (the year list's, the list's own or
    // "My year"'s: its card is gone): the list then shows with nothing focused. Once it has loaded,
    // its heading takes focus, unless the fan already moved it elsewhere (or a failed card's Retry
    // took it again).
    const headingOwed = useRef(false);
    useEffect(() => {
        if (!headingOwed.current || listRef.current === null || overview.status === 'loading') return;
        headingOwed.current = false;
        const active = document.activeElement;
        if (active && active !== document.body) return;
        listRef.current.querySelector<HTMLElement>('h1')?.focus();
    }, [openingSeen, overview, held, yearsFailure, personalFailed, awaitingPoster]);

    // A year whose list has been shown in this visit counts as opened: a later read of the same
    // list (Back from "cannot be opened", a year step away and back) with two or more members never
    // leads into the opening (the year is kept in `listMarked` for that read's `list_shown` line).
    // The list page can mount without the overview changing (its answer
    // came while the "My year" poster, a member or a wait was drawn over it), so the effect also
    // follows every state that draws something else in its place.
    useEffect(() => {
        if (listRef.current === null || overview.status !== 'ok' || openingSeen.has(year)) return;
        const shownYear = year;
        listMarked.current.add(shownYear);
        setOpeningSeen((prev) => new Set(prev).add(shownYear));
    }, [overview, year, openingSeen, selected, personalOpen, offered, personalFailed, awaitingPoster, yearsFailure]);
    // The year's list shown for the first time in this entry (a link or the home card that opens
    // straight onto it, with no opening to play and no failure): its heading takes focus that is
    // on `<body>`, by the same rule as after a Retry. The opening, while it plays, keeps its own.
    const listShown = useRef(false);
    useEffect(() => {
        if (listShown.current || listRef.current === null || overview.status !== 'ok') return;
        listShown.current = true;
        const active = document.activeElement;
        if (active && active !== document.body) return;
        listRef.current.querySelector<HTMLElement>('h1')?.focus();
    });

    // The router's year list could not be read: the recap's failed state with Retry, on the
    // entry's page (Back returns to the home). The route is kept, so Retry goes on to it.
    if (yearsFailure !== null) {
        return (
            <EntryPage key="years" service={service} onBack={onBack}>
                <Failed failure={yearsFailure} onRetry={() => { headingOwed.current = true; onRetryYears?.(); }} takeFocus />
            </EntryPage>
        );
    }

    if (selected) {
        // A member's wait, failure and quiet card: the list's page, Back (to the list) in its header.
        // Its own key: the list mounts afresh after Back, so focus is free to go to her row.
        const memberPage = (body: React.ReactNode) => (
            <EntryPage key="member" service={service} onBack={backToRow} backLabel={t('recap.poster.backToList')}>{body}</EntryPage>
        );
        if (recap.status === 'loading') return memberPage(<RecapPreparing onCancel={backToRow} />);
        if (recap.status === 'error') {
            return memberPage(<Failed failure={recap.failure} onRetry={() => setMemberAttempt((n) => n + 1)} takeFocus />);
        }
        const data = recap.data;
        if (data.slides.length === 0) return memberPage(<NotYet past={past} takeFocus />);
        if (view.kind === 'poster' && data.poster) {
            return (
                <PosterPage
                    key={selected}
                    recap={data}
                    service={service}
                    memberPath={selected}
                    nickname={fan.word}
                    nicknameFallback={fan.fallback}
                    surface={view.surface}
                    onRecap={(next) => setMemberLoad({ path: selected, load: { status: 'ok', data: next } })}
                    onWatchAgain={(reload) => {
                        // A press the payload lacks was stored: load the member's payload again first,
                        // so the story (and the next poster page) start from the stored choice.
                        // (Its wait shows at once: the player never mounts on the payload it replaces.)
                        if (reload) {
                            setMemberLoad({ path: selected, load: { status: 'loading' } });
                            setMemberAttempt((n) => n + 1);
                        }
                        setRun((n) => n + 1);
                        setView({ kind: 'player' });
                    }}
                    onBack={backToRow}
                />
            );
        }
        // The player logs `recap_play` `end` itself; its end (or the cover's Poster) opens the
        // poster page when the recap has one, else its end returns to the list.
        return (
            <RecapPlayer
                key={`${selected}:${run}`}
                recap={data}
                nickname={fan.word}
                serviceId={service}
                onClose={backToRow}
                onEnd={data.poster ? () => setView({ kind: 'poster', surface: 'end' }) : backToRow}
                onPoster={data.poster ? () => setView({ kind: 'poster', surface: 'cover' }) : undefined}
            />
        );
    }

    if (personalOpen !== null && offered) {
        return (
            <PersonalPosterPage
                key={year}
                data={offered}
                service={service}
                nickname={fan.fallback ? null : fan.word}
                surface={personalOpen}
                onBack={() => {
                    // Opened by the home's "My year": Back returns to the home.
                    if (personalOpen === 'home') {
                        onBack();
                        return;
                    }
                    personalBack.current = true;
                    setPersonalOpen(null);
                }}
            />
        );
    }

    // The home's "My year" whose poster failed to load: the recap's failed state (Retry, or none when
    // it cannot be opened), on the list's page (Back returns to the home), never the list.
    if (personalFailed !== null) {
        return (
            <EntryPage key="list" service={service} onBack={onBack}>
                <Failed failure={personalFailed} onRetry={() => { headingOwed.current = true; setPersonalFailed(null); setPersonalAttempt((n) => n + 1); }} takeFocus />
            </EntryPage>
        );
    }

    // The home's "My year" while its poster is asked for: the loading state, never a flash of the list.
    // (The list's key: when the poster is not offered, the same page stays and the list fills it.)
    if (awaitingPoster) return <EntryPage key="list" service={service} onBack={onBack}><Status /></EntryPage>;

    const members = overview.status === 'ok' ? overview.data.members.filter(hasRecap) : [];
    const quiet = overview.status === 'ok' && members.length > 0 ? overview.data.members.filter((m) => !hasRecap(m)) : [];
    if (overview.status === 'ok' && overview.data.year === year && members.length >= 2 && !openingSeen.has(year)) {
        const seenYear = year;
        return (
            <Opening
                key={seenYear}
                overview={overview.data}
                serviceId={service}
                onPersonal={offered ? () => setPersonalOpen('opening') : undefined}
                personalTitle={offeredTitle}
                onDone={() => {
                    headingOwed.current = true;
                    setOpeningSeen((prev) => new Set(prev).add(seenYear));
                }}
            />
        );
    }

    // The year chevrons sit in the page header's right slot.
    const yearSteps = (
        <>
            <span className={olderYear !== undefined ? undefined : 'invisible'}>
                <IconButton size="sm" aria-label={t('recap.entry.olderYear')} icon={<ChevronLeft />} onClick={() => { if (olderYear !== undefined) setYear(olderYear); }} />
            </span>
            <span className="min-w-20 text-title tabular-nums text-primary">{t('recap.entry.year', { year })}</span>
            <span className={newerYear !== undefined ? undefined : 'invisible'}>
                <IconButton size="sm" aria-label={t('recap.entry.newerYear')} icon={<ChevronRight />} onClick={() => { if (newerYear !== undefined) setYear(newerYear); }} />
            </span>
        </>
    );
    return (
        <EntryPage
            key="list"
            ref={listRef}
            service={service}
            onBack={onBack}
            right={held ? undefined : yearSteps}
            subtitle={overview.status === 'ok' && overview.data.phase === 'partial' && members.length > 0 ? t('recap.entry.partial', { year }) : undefined}
        >
            {overview.status === 'loading' && <Status />}
            {overview.status === 'error' && <Failed failure={overview.failure} onRetry={() => { headingOwed.current = true; setAttempt((n) => n + 1); }} takeFocus />}
            {offered && offeredTitle && (
                <div className="mx-auto w-full max-w-md">
                    <PersonalCard title={offeredTitle} year={year} onOpen={() => setPersonalOpen('list')} />
                </div>
            )}
            {overview.status === 'ok' && members.length === 0 && <NotYet past={past} />}
            {members.length > 0 && (
                <section className="mx-auto flex w-full max-w-md flex-col gap-3">
                    <p className="text-center text-small text-secondary">{t('recap.entry.choose')}</p>
                    <ul className="flex flex-col gap-3">
                        {members.map((m) => (
                            <MemberRow
                                key={m.member_path}
                                member={m}
                                onOpen={() => openMember(m.member_path)}
                            />
                        ))}
                    </ul>
                    {quiet.length > 0 && (
                        <ul className="flex flex-col gap-2">
                            {quiet.map((m) => <QuietMember key={m.member_path} member={m} past={past} />)}
                        </ul>
                    )}
                </section>
            )}
        </EntryPage>
    );
};
