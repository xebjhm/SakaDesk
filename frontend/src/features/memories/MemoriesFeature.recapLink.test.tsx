import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '../../i18n';
import { useAppStore } from '../../store/appStore';
import type { PollResult } from '../../utils/pollJson';
import type { RecapPayload, RecapOverview, RecapYears } from './recap/api';
import type { RecapPersonal } from './recap/personal/api';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));
import { clientLog } from '../../utils/clientLog';
vi.mock('./useMemoriesUiReporter', () => ({ useMemoriesUiReporter: vi.fn() }));
vi.mock('./MemoriesHome', () => ({ MemoriesHome: () => <div data-testid="memories-home" /> }));
// The recap's reads, answered by each test (the year list, a year's members, a member, her poster).
vi.mock('./recap/api', async (importOriginal) => {
    const real = await importOriginal<typeof import('./recap/api')>();
    return { ...real, fetchRecapYears: vi.fn(), fetchRecapMembers: vi.fn(), fetchMemberRecap: vi.fn() };
});
import { fetchMemberRecap, fetchRecapMembers, fetchRecapYears } from './recap/api';
vi.mock('./recap/personal/api', async (importOriginal) => {
    const real = await importOriginal<typeof import('./recap/personal/api')>();
    return { ...real, fetchPersonal: vi.fn() };
});
import { fetchPersonal } from './recap/personal/api';
// The entry is tested with stand-in slides (`cover` the gate), as in RecapEntry.test.tsx.
vi.mock('./recap/slideRegistry', async (importOriginal) => {
    const real = await importOriginal<typeof import('./recap/slideRegistry')>();
    const { fakeRegistry } = await import('./recap/__fixtures__/fakeSlides');
    return { ...real, SLIDE_REGISTRY: fakeRegistry(real.SLIDE_KEYS) };
});
import { overviewFixture, recapCase } from './recap/__fixtures__/v8';
import { MemoriesFeature } from './MemoriesFeature';

const SERVICE = 'hinatazaka46';
const YEAR = 2026;
const [A] = overviewFixture().members;
const PATH_A = A.member_path;
const PATH_B = '日向坂46/messages/12 月丘 みのり/12 月丘 みのり';

const ok = <T,>(data: T): PollResult<T> => ({ status: 'ok', data });
const personalNotOffered = (year: number): RecapPersonal => ({
    year, phase: 'partial', offered: false, people: 0, single: null, entries: [], footer: { people: 0, letters: 0, oyasumi: 0 },
});

/** A read the test answers itself. */
function deferred<T>() {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>((r) => { resolve = r; });
    return { promise, resolve };
}

function link(route: Parameters<ReturnType<typeof useAppStore.getState>['openMemoriesAt']>[1]) {
    act(() => { useAppStore.getState().openMemoriesAt(SERVICE, route); });
}

const skips = () => vi.mocked(clientLog).mock.calls.filter(([e]) => e === 'memories_skip');

beforeAll(async () => { await i18n.changeLanguage('ja'); });
beforeEach(() => {
    vi.mocked(clientLog).mockClear();
    useAppStore.setState({ selectedServices: [SERVICE], activeService: SERVICE, activeFeatures: {}, memoriesDeepLink: null });
    vi.mocked(fetchRecapYears).mockReset().mockResolvedValue(ok<RecapYears>({ years: [YEAR] }));
    vi.mocked(fetchRecapMembers).mockReset().mockImplementation((_s, year) => Promise.resolve(ok<RecapOverview>({ ...overviewFixture(), year })));
    vi.mocked(fetchMemberRecap).mockReset().mockResolvedValue(ok<RecapPayload>(recapCase('standard')));
    vi.mocked(fetchPersonal).mockReset().mockImplementation((_s, year) => Promise.resolve(ok(personalNotOffered(year))));
});
afterEach(() => { vi.useRealTimers(); });

describe('a recap link waits once', () => {
    // Only the clock is faked from here on: the reads are answered by the test.
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
        vi.setSystemTime(new Date('2026-12-10T12:00:00+09:00'));
    });
    const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

    it('a year link that opens Memories: one status node from the link to the list, its slow line counted from the link', async () => {
        const years = deferred<PollResult<RecapYears>>();
        vi.mocked(fetchRecapYears).mockReturnValueOnce(years.promise);
        vi.mocked(fetchRecapMembers).mockReturnValueOnce(new Promise(() => {}));
        link({ page: 'recap', year: YEAR });
        render(<MemoriesFeature service={SERVICE} />);
        const status = screen.getByRole('status');
        await advance(2000);
        await act(async () => { years.resolve(ok({ years: [YEAR] })); });
        expect(fetchRecapMembers).toHaveBeenCalledTimes(1);
        expect(screen.getByRole('status')).toBe(status);
        await advance(999);
        expect(screen.queryByText(i18n.t('memories.common.slow'))).toBeNull();
        await advance(1);
        // 3 s after the link, not after the year list answered.
        expect(screen.getByText(i18n.t('memories.common.slow'))).toBeInTheDocument();
        expect(screen.getAllByRole('status')).toEqual([status]);
    });

    it('a member link: the member\'s wait from the link on, one node, its slow line counted from the link', async () => {
        const years = deferred<PollResult<RecapYears>>();
        vi.mocked(fetchRecapYears).mockReturnValueOnce(years.promise);
        vi.mocked(fetchMemberRecap).mockReturnValueOnce(new Promise(() => {}));
        link({ page: 'recap', year: YEAR, memberPath: PATH_A });
        render(<MemoriesFeature service={SERVICE} />);
        const status = screen.getByRole('status');
        // Nothing is asked for before the year list answers.
        expect(fetchMemberRecap).not.toHaveBeenCalled();
        await advance(2000);
        await act(async () => { years.resolve(ok({ years: [YEAR] })); });
        expect(fetchMemberRecap).toHaveBeenCalledWith(SERVICE, YEAR, PATH_A, expect.anything());
        expect(screen.getByRole('status')).toBe(status);
        await advance(1000);
        expect(screen.getByText(i18n.t('recap.entry.preparingSlow'))).toBeInTheDocument();
        expect(screen.getAllByRole('status')).toEqual([status]);
    });
});

describe('the held wait offers no year of its own', () => {
    const steps = () => [i18n.t('recap.entry.olderYear'), i18n.t('recap.entry.newerYear')]
        .flatMap((name) => screen.queryAllByRole('button', { name }));

    it('a year link: no year steps while the list is read; then only the list\'s years are asked for', async () => {
        const years = deferred<PollResult<RecapYears>>();
        vi.mocked(fetchRecapYears).mockReturnValueOnce(years.promise);
        link({ page: 'recap', year: YEAR });
        render(<MemoriesFeature service={SERVICE} />);
        expect(screen.getByRole('status')).toBeInTheDocument();
        expect(steps()).toEqual([]);
        await act(async () => { years.resolve(ok({ years: [2025, YEAR] })); });
        const older = await screen.findByRole('button', { name: i18n.t('recap.entry.olderYear') });
        await userEvent.click(older);
        await waitFor(() => expect(fetchRecapMembers).toHaveBeenCalledTimes(2));
        expect(vi.mocked(fetchRecapMembers).mock.calls.map(([, year]) => year)).toEqual([YEAR, 2025]);
    });

    it('Back during a held member wait opens the held list wait (as Back from her loaded recap does), not the home', async () => {
        vi.mocked(fetchRecapYears).mockReturnValueOnce(new Promise(() => {}));
        link({ page: 'recap', year: YEAR, memberPath: PATH_A });
        render(<MemoriesFeature service={SERVICE} />);
        await userEvent.click(screen.getByRole('button', { name: i18n.t('recap.poster.backToList') }));
        expect(screen.queryByTestId('memories-home')).toBeNull();
        expect(screen.getByRole('button', { name: i18n.t('memories.common.back') })).toBeInTheDocument();
        expect(screen.getByRole('status')).toBeInTheDocument();
        expect(steps()).toEqual([]);
        expect(fetchRecapMembers).not.toHaveBeenCalled();
        expect(fetchMemberRecap).not.toHaveBeenCalled();
    });

    it('a member link and a personal link: no year steps while the list is read', async () => {
        for (const route of [{ page: 'recap', year: YEAR, memberPath: PATH_A }, { page: 'recap', year: YEAR, personal: true }] as const) {
            vi.mocked(fetchRecapYears).mockReturnValueOnce(new Promise(() => {}));
            link(route);
            const { unmount } = render(<MemoriesFeature service={SERVICE} />);
            expect(screen.getByRole('status')).toBeInTheDocument();
            expect(steps()).toEqual([]);
            expect(fetchRecapMembers).not.toHaveBeenCalled();
            unmount();
        }
    });
});

describe('a recap link whose year list cannot be read', () => {
    it('keeps its target: Retry reads the list again and opens the linked member\'s recap of the linked year', async () => {
        vi.mocked(fetchRecapYears).mockResolvedValueOnce({ status: 'rejected', httpStatus: 503 });
        link({ page: 'recap', year: YEAR, memberPath: PATH_A });
        render(<MemoriesFeature service={SERVICE} />);
        const retry = await screen.findByRole('button', { name: i18n.t('common.retry') });
        expect(screen.getByText(i18n.t('recap.entry.loadFailed'))).toBeInTheDocument();
        expect(screen.queryByTestId('memories-home')).toBeNull();
        expect(fetchMemberRecap).not.toHaveBeenCalled();
        expect(skips()).toEqual([['memories_skip', { target: 'recap', reason: 'shelf_failed' }]]);
        await userEvent.click(retry);
        expect(await screen.findByTestId('fake-cover')).toBeInTheDocument();
        expect(fetchRecapYears).toHaveBeenCalledTimes(2);
        expect(vi.mocked(fetchMemberRecap).mock.calls.map(([, year, path]) => [year, path])).toEqual([[YEAR, PATH_A]]);
        expect(skips()).toHaveLength(1);
    });

    it('a list link keeps its year; Back leaves to the home', async () => {
        vi.mocked(fetchRecapYears).mockResolvedValueOnce({ status: 'timeout' });
        link({ page: 'recap', year: YEAR });
        render(<MemoriesFeature service={SERVICE} />);
        expect(await screen.findByText(i18n.t('memories.common.timeout'))).toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: i18n.t('memories.common.back') }));
        expect(await screen.findByTestId('memories-home')).toBeInTheDocument();
    });
});

describe('focus after the year list\'s Retry', () => {
    // The first read of the year list answers 503 (`beforeEach` below); the held failed card's
    // Retry takes focus, as the real page does.
    beforeEach(() => { vi.mocked(fetchRecapYears).mockResolvedValueOnce({ status: 'rejected', httpStatus: 503 }); });
    const retryAfter503 = async () => {
        const retry = await screen.findByRole('button', { name: i18n.t('common.retry') });
        await waitFor(() => expect(document.activeElement).toBe(retry));
        return retry;
    };

    it('(a) a list link: once the member list shows, its heading takes the focus the gone Retry held', async () => {
        link({ page: 'recap', year: YEAR });
        render(<MemoriesFeature service={SERVICE} />);
        await userEvent.click(await retryAfter503());
        const row = await screen.findByRole('button', { name: new RegExp(A.name) });
        expect(row).toBeInTheDocument();
        await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 })));
    });

    it('(a) focus the fan moved meanwhile stays where it is', async () => {
        const members = deferred<PollResult<RecapOverview>>();
        vi.mocked(fetchRecapMembers).mockReturnValueOnce(members.promise);
        link({ page: 'recap', year: YEAR });
        render(<MemoriesFeature service={SERVICE} />);
        await userEvent.click(await retryAfter503());
        const back = await screen.findByRole('button', { name: i18n.t('memories.common.back') });
        back.focus();
        await act(async () => { members.resolve(ok<RecapOverview>({ ...overviewFixture(), year: YEAR })); });
        await screen.findByRole('button', { name: new RegExp(A.name) });
        expect(document.activeElement).toBe(back);
    });

    it('(b) a member link: Retry into her recap puts focus on the player, as a normal open does', async () => {
        link({ page: 'recap', year: YEAR, memberPath: PATH_A });
        render(<MemoriesFeature service={SERVICE} />);
        await userEvent.click(await retryAfter503());
        const root = await screen.findByTestId('recap-root');
        await waitFor(() => expect(document.activeElement).toBe(root));
    });
});

describe('focus after a recap link', () => {
    /** Where focus lands on a normal open (Memories on the recap list, a click on her row): its test id. */
    async function normalOpen(): Promise<string | null> {
        const { unmount } = render(<MemoriesFeature service={SERVICE} initialRoute={{ page: 'recap', year: YEAR }} />);
        await userEvent.click(await screen.findByRole('button', { name: new RegExp(A.name) }));
        const root = await screen.findByTestId('recap-root');
        await waitFor(() => expect(document.activeElement).toBe(root));
        const target = document.activeElement?.getAttribute('data-testid') ?? null;
        unmount();
        return target;
    }

    it('with Memories closed, a member link lands focus where a normal open does (the player)', async () => {
        const normal = await normalOpen();
        expect(normal).toBe('recap-root');
        link({ page: 'recap', year: YEAR, memberPath: PATH_A });
        render(<MemoriesFeature service={SERVICE} />);
        const root = await screen.findByTestId('recap-root');
        await waitFor(() => expect(document.activeElement).toBe(root));
        expect(document.activeElement?.getAttribute('data-testid')).toBe(normal);
    });

    it('with a recap already open, a link to another member lands focus on the new player', async () => {
        render(<MemoriesFeature service={SERVICE} initialRoute={{ page: 'recap', year: YEAR, memberPath: PATH_A }} />);
        const first = await screen.findByTestId('recap-root');
        await waitFor(() => expect(document.activeElement).toBe(first));
        link({ page: 'recap', year: YEAR, memberPath: PATH_B });
        await waitFor(() => expect(vi.mocked(fetchMemberRecap).mock.lastCall?.[2]).toBe(PATH_B));
        const root = await screen.findByTestId('recap-root');
        expect(root).not.toBe(first);
        await waitFor(() => expect(document.activeElement).toBe(root));
    });

    it('with a recap already open, a link to the same member opens it afresh with focus on the player', async () => {
        render(<MemoriesFeature service={SERVICE} initialRoute={{ page: 'recap', year: YEAR, memberPath: PATH_A }} />);
        const first = await screen.findByTestId('recap-root');
        link({ page: 'recap', year: YEAR, memberPath: PATH_A });
        await waitFor(() => expect(screen.getByTestId('recap-root')).not.toBe(first));
        await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('recap-root')));
    });
});

describe('a link to a member with no recap that year', () => {
    it('shows the quiet card, never a failed state with Retry', async () => {
        vi.mocked(fetchMemberRecap).mockResolvedValue(ok<RecapPayload>({ ...recapCase('standard'), tier: 'none', slides: [], poster: null }));
        link({ page: 'recap', year: YEAR, memberPath: PATH_B });
        render(<MemoriesFeature service={SERVICE} />);
        expect(await screen.findByText(i18n.t('recap.entry.emptyTitle'))).toBeInTheDocument();
        expect(screen.queryByRole('alert')).toBeNull();
        expect(screen.queryByRole('button', { name: i18n.t('common.retry') })).toBeNull();
        // Its focus target, as on a normal open of her: the page's heading.
        expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }));
    });
});
