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
// The calm wait before the quiet re-read of the recap years is 0 here, so a read that fails twice
// shows its failed state at once (its length is pinned in MemoriesFeature.quietReread.test.tsx).
vi.mock('./shared/useMemoriesQuery', async (importOriginal) => ({
    ...await importOriginal<typeof import('./shared/useMemoriesQuery')>(), REFRESH_WHILE_MS: 0,
}));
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

    it('a personal link: no year steps while the list is read', async () => {
        vi.mocked(fetchRecapYears).mockReturnValueOnce(new Promise(() => {}));
        link({ page: 'recap', year: YEAR, personal: true });
        render(<MemoriesFeature service={SERVICE} />);
        expect(screen.getByRole('status')).toBeInTheDocument();
        expect(steps()).toEqual([]);
        expect(fetchRecapMembers).not.toHaveBeenCalled();
    });
});

describe('a recap link whose year list cannot be read', () => {
    it('keeps its target: Retry reads the list again and opens the linked year\'s member list', async () => {
        // The first read and its quiet re-read both answer 503.
        vi.mocked(fetchRecapYears).mockResolvedValueOnce({ status: 'rejected', httpStatus: 503 }).mockResolvedValueOnce({ status: 'rejected', httpStatus: 503 });
        link({ page: 'recap', year: 2025 });
        render(<MemoriesFeature service={SERVICE} />);
        const retry = await screen.findByRole('button', { name: i18n.t('common.retry') });
        expect(screen.getByText(i18n.t('recap.entry.loadFailed'))).toBeInTheDocument();
        expect(screen.queryByTestId('memories-home')).toBeNull();
        expect(fetchRecapMembers).not.toHaveBeenCalled();
        expect(skips()).toEqual([['memories_skip', { target: 'recap', reason: 'shelf_failed' }]]);
        vi.mocked(fetchRecapYears).mockResolvedValueOnce(ok<RecapYears>({ years: [2025, YEAR] }));
        await userEvent.click(retry);
        expect(await screen.findByRole('button', { name: new RegExp(A.name) })).toBeInTheDocument();
        // The first read, its quiet re-read, and Retry's read.
        expect(fetchRecapYears).toHaveBeenCalledTimes(3);
        expect(vi.mocked(fetchRecapMembers).mock.calls.map(([, year]) => year)).toEqual([2025]);
        expect(skips()).toHaveLength(1);
    });

    it('a list link keeps its year; Back leaves to the home', async () => {
        vi.mocked(fetchRecapYears).mockResolvedValueOnce({ status: 'timeout' }).mockResolvedValueOnce({ status: 'timeout' });
        link({ page: 'recap', year: YEAR });
        render(<MemoriesFeature service={SERVICE} />);
        expect(await screen.findByText(i18n.t('memories.common.timeout'))).toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: i18n.t('memories.common.back') }));
        expect(await screen.findByTestId('memories-home')).toBeInTheDocument();
    });
});

describe('focus after the year list\'s Retry', () => {
    // The first read of the year list and its quiet re-read answer 503 (`beforeEach` below); the held failed card's
    // Retry takes focus, as the real page does.
    beforeEach(() => {
        vi.mocked(fetchRecapYears).mockResolvedValueOnce({ status: 'rejected', httpStatus: 503 }).mockResolvedValueOnce({ status: 'rejected', httpStatus: 503 });
    });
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
});

describe('focus after a recap link that opens straight onto the list', () => {
    it('with no opening to play and no failure, the list\'s heading takes the focus that was on <body>', async () => {
        link({ page: 'recap', year: YEAR });
        render(<MemoriesFeature service={SERVICE} />);
        await screen.findByRole('button', { name: new RegExp(A.name) });
        await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 })));
    });

    it('focus on a control stays there', async () => {
        const members = deferred<PollResult<RecapOverview>>();
        vi.mocked(fetchRecapMembers).mockReturnValueOnce(members.promise);
        link({ page: 'recap', year: YEAR });
        render(<MemoriesFeature service={SERVICE} />);
        const back = await screen.findByRole('button', { name: i18n.t('memories.common.back') });
        back.focus();
        await act(async () => { members.resolve(ok<RecapOverview>({ ...overviewFixture(), year: YEAR })); });
        await screen.findByRole('button', { name: new RegExp(A.name) });
        expect(document.activeElement).toBe(back);
    });
});
