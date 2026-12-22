import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import i18n from '../../i18n';
import { useAppStore } from '../../store/appStore';
import type { PollResult } from '../../utils/pollJson';
import type { RecapOverview, RecapYears } from './recap/api';
import type { RecapPersonal } from './recap/personal/api';
import type { RecapCardState } from './MemoriesHome';
import { REFRESH_WHILE_MS } from './shared/useMemoriesQuery';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));
import { clientLog } from '../../utils/clientLog';
vi.mock('./useMemoriesUiReporter', () => ({ useMemoriesUiReporter: vi.fn() }));
// The home, reduced to the recap card's state and its Retry.
vi.mock('./MemoriesHome', () => ({
    MemoriesHome: ({ recap, onRetry }: { recap: RecapCardState; onRetry: () => void }) => (
        <div data-testid="memories-home" data-card={recap.kind}>
            <button type="button" onClick={onRetry}>retry</button>
        </div>
    ),
}));
vi.mock('./recap/api', async (importOriginal) => {
    const real = await importOriginal<typeof import('./recap/api')>();
    return { ...real, fetchRecapYears: vi.fn(), fetchRecapMembers: vi.fn(), fetchMemberRecap: vi.fn() };
});
import { fetchRecapMembers, fetchRecapYears } from './recap/api';
vi.mock('./recap/personal/api', async (importOriginal) => {
    const real = await importOriginal<typeof import('./recap/personal/api')>();
    return { ...real, fetchPersonal: vi.fn() };
});
import { fetchPersonal } from './recap/personal/api';
import { overviewFixture } from './recap/__fixtures__/v8';
import { PERSONAL_VARIANTS } from './recap/personal/personalVariants';
import { MemoriesFeature } from './MemoriesFeature';

const SERVICE = 'hinatazaka46';
const OTHER = 'sakurazaka46';
const YEAR = 2026;
const ok = <T,>(data: T): PollResult<T> => ({ status: 'ok', data });
const personalNotOffered = (year: number): RecapPersonal => ({
    year, phase: 'partial', offered: false, people: 0, single: null, entries: [], footer: { people: 0, letters: 0, oyasumi: 0 },
});

const card = () => screen.getByTestId('memories-home').getAttribute('data-card');
const yearsLines = () => vi.mocked(clientLog).mock.calls
    .filter(([e, f]) => e === 'recap_load' && (f as { target?: string }).target === 'years')
    .map(([, f]) => f);
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeAll(async () => { await i18n.changeLanguage('ja'); });
beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
    vi.setSystemTime(new Date('2026-12-10T12:00:00+09:00'));
    vi.mocked(clientLog).mockClear();
    useAppStore.setState({ selectedServices: [SERVICE, OTHER], activeService: SERVICE, activeFeatures: {}, memoriesDeepLink: null });
    vi.mocked(fetchRecapYears).mockReset().mockResolvedValue(ok<RecapYears>({ years: [YEAR] }));
    vi.mocked(fetchRecapMembers).mockReset().mockImplementation((_s, year) => Promise.resolve(ok<RecapOverview>({ ...overviewFixture(), year })));
    vi.mocked(fetchPersonal).mockReset().mockImplementation((_s, year) => Promise.resolve(ok(personalNotOffered(year))));
});
afterEach(() => { vi.useRealTimers(); });

describe('the home\'s recap card reads the years once more, quietly', () => {
    it('a 503 keeps the loading card through the calm wait, then reads again and opens', async () => {
        vi.mocked(fetchRecapYears).mockResolvedValueOnce({ status: 'rejected', httpStatus: 503 });
        render(<MemoriesFeature service={SERVICE} />);
        await advance(0);
        expect(card()).toBe('loading');
        await advance(REFRESH_WHILE_MS - 1);
        expect(fetchRecapYears).toHaveBeenCalledTimes(1);
        expect(card()).toBe('loading');
        await advance(1);
        expect(fetchRecapYears).toHaveBeenCalledTimes(2);
        expect(card()).toBe('open');
        expect(yearsLines()).toEqual([
            { target: 'years', outcome: 'rejected', error_code: 503, attempt: 0 },
            { target: 'years', outcome: 'ok', count: 1, attempt: 1 },
        ]);
    });

    // The calm wait is 5 s by the spec (the quiet second read). Written as numbers, not the
    // constant, so changing `REFRESH_WHILE_MS` alone fails here.
    it('the quiet re-read comes exactly 5 s after the first answer', async () => {
        expect(REFRESH_WHILE_MS).toBe(5000);
        vi.mocked(fetchRecapYears).mockResolvedValueOnce({ status: 'rejected', httpStatus: 503 });
        render(<MemoriesFeature service={SERVICE} />);
        await advance(0);
        await advance(4999);
        expect(fetchRecapYears).toHaveBeenCalledTimes(1);
        await advance(1);
        expect(fetchRecapYears).toHaveBeenCalledTimes(2);
    });

    it.each([
        ['a network failure', { status: 'failed', error: new Error('x') }],
        ['a skipped poll', { status: 'skipped' }],
    ] as const)('after %s, only a second failure shows the failed card', async (_case, first) => {
        vi.mocked(fetchRecapYears).mockResolvedValueOnce(first).mockResolvedValueOnce({ status: 'rejected', httpStatus: 503 });
        render(<MemoriesFeature service={SERVICE} />);
        await advance(0);
        expect(card()).toBe('loading');
        await advance(REFRESH_WHILE_MS);
        expect(card()).toBe('failed');
        expect(fetchRecapYears).toHaveBeenCalledTimes(2);
        expect(yearsLines().map((f) => (f as { attempt?: number }).attempt)).toEqual([0, 1]);
    });

    it('a timeout has already waited its whole limit: the failed card at once, never a second read', async () => {
        vi.mocked(fetchRecapYears).mockResolvedValueOnce({ status: 'timeout' });
        render(<MemoriesFeature service={SERVICE} />);
        await advance(0);
        expect(card()).toBe('failed');
        await advance(REFRESH_WHILE_MS);
        expect(fetchRecapYears).toHaveBeenCalledTimes(1);
        expect(yearsLines()).toEqual([{ target: 'years', outcome: 'timeout', attempt: 0 }]);
    });

    it('a pressed Retry follows the same recipe: its read, one quiet re-read after the calm wait, then the card', async () => {
        vi.mocked(fetchRecapYears)
            .mockResolvedValueOnce({ status: 'rejected', httpStatus: 503 })
            .mockResolvedValueOnce({ status: 'rejected', httpStatus: 503 })
            .mockResolvedValueOnce({ status: 'rejected', httpStatus: 503 })
            .mockResolvedValueOnce(ok<RecapYears>({ years: [YEAR] }));
        render(<MemoriesFeature service={SERVICE} />);
        await advance(REFRESH_WHILE_MS);
        expect(card()).toBe('failed');
        act(() => { screen.getByRole('button', { name: 'retry' }).click(); });
        await advance(0);
        expect(card()).toBe('loading');
        await advance(REFRESH_WHILE_MS - 1);
        expect(card()).toBe('loading');
        expect(fetchRecapYears).toHaveBeenCalledTimes(3);
        await advance(1);
        expect(fetchRecapYears).toHaveBeenCalledTimes(4);
        expect(card()).toBe('open');
        expect(yearsLines().map((f) => (f as { attempt?: number }).attempt)).toEqual([0, 1, 0, 1]);
    });

    it.each([400, 404])('a %i cannot heal: the failed card at once, never a second read', async (status) => {
        vi.mocked(fetchRecapYears).mockResolvedValueOnce({ status: 'rejected', httpStatus: status });
        render(<MemoriesFeature service={SERVICE} />);
        await advance(0);
        expect(card()).toBe('failed');
        await advance(REFRESH_WHILE_MS);
        expect(fetchRecapYears).toHaveBeenCalledTimes(1);
        expect(yearsLines()).toEqual([{ target: 'years', outcome: 'rejected', error_code: status, attempt: 0 }]);
    });

    it('unmounting during the wait cancels the re-read', async () => {
        vi.mocked(fetchRecapYears).mockResolvedValueOnce({ status: 'rejected', httpStatus: 503 });
        const { unmount } = render(<MemoriesFeature service={SERVICE} />);
        await advance(0);
        unmount();
        await advance(REFRESH_WHILE_MS);
        expect(fetchRecapYears).toHaveBeenCalledTimes(1);
        // One line says the pending quiet re-read was dropped.
        expect(yearsLines()).toEqual([
            { target: 'years', outcome: 'rejected', error_code: 503, attempt: 0 },
            { target: 'years', outcome: 'aborted', reason: 'wait_cancelled', attempt: 1 },
        ]);
    });

    it('a years answer that ignores its signal and ends after unmount sets and logs nothing', async () => {
        let answer!: (r: PollResult<RecapYears>) => void;
        vi.mocked(fetchRecapYears).mockReturnValueOnce(new Promise((r) => { answer = r; }));
        const { unmount } = render(<MemoriesFeature service={SERVICE} />);
        await advance(0);
        unmount();
        await act(async () => { answer({ status: 'rejected', httpStatus: 503 }); });
        await advance(REFRESH_WHILE_MS);
        expect(yearsLines()).toEqual([]);
        expect(fetchRecapYears).toHaveBeenCalledTimes(1);
    });

    it('a service change during the wait cancels the old service\'s re-read', async () => {
        vi.mocked(fetchRecapYears).mockResolvedValueOnce({ status: 'rejected', httpStatus: 503 });
        const { rerender } = render(<MemoriesFeature service={SERVICE} />);
        await advance(0);
        rerender(<MemoriesFeature service={OTHER} />);
        await advance(REFRESH_WHILE_MS);
        expect(vi.mocked(fetchRecapYears).mock.calls.map(([s]) => s)).toEqual([SERVICE, OTHER]);
        expect(card()).toBe('open');
        expect(yearsLines()).toContainEqual({ target: 'years', outcome: 'aborted', reason: 'wait_cancelled', attempt: 1 });
    });
});

describe('a recap link whose first years read fails once', () => {
    it('waits once: one status node through the calm wait and the re-read, then the list, never a failed card', async () => {
        vi.mocked(fetchRecapYears).mockResolvedValueOnce({ status: 'rejected', httpStatus: 503 });
        act(() => { useAppStore.getState().openMemoriesAt(SERVICE, { page: 'recap', year: YEAR }); });
        render(<MemoriesFeature service={SERVICE} />);
        const status = screen.getByRole('status');
        await advance(REFRESH_WHILE_MS - 1);
        expect(screen.queryByRole('alert')).toBeNull();
        expect(fetchRecapMembers).not.toHaveBeenCalled();
        expect(screen.getByRole('status')).toBe(status);
        await advance(1);
        expect(fetchRecapYears).toHaveBeenCalledTimes(2);
        expect(fetchRecapMembers).toHaveBeenCalledTimes(1);
        await advance(0);
        expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument();
        expect(screen.queryByRole('alert')).toBeNull();
        expect(vi.mocked(clientLog).mock.calls.filter(([e]) => e === 'memories_skip')).toEqual([]);
    });
});

describe('the recap page\'s "My year" reads its poster once more, quietly', () => {
    const personalLines = () => vi.mocked(clientLog).mock.calls
        .filter(([e, f]) => e === 'recap_load' && (f as { target?: string }).target === 'personal')
        .map(([, f]) => f);
    const failedLines = () => vi.mocked(clientLog).mock.calls
        .filter(([e, f]) => e === 'recap_personal' && (f as { phase?: string }).phase === 'load_failed');
    const offered = (year: number): RecapPersonal => ({ ...PERSONAL_VARIANTS['two-four'](), year });
    const openMyYear = () => render(<MemoriesFeature service={SERVICE} initialRoute={{ page: 'recap', year: YEAR, personal: true }} />);

    it('a 503 keeps the wait through the calm wait, then reads again and opens the poster', async () => {
        vi.mocked(fetchPersonal)
            .mockResolvedValueOnce({ status: 'rejected', httpStatus: 503 })
            .mockImplementationOnce((_s, year) => Promise.resolve(ok(offered(year))));
        openMyYear();
        await advance(0);
        const status = screen.getByRole('status');
        await advance(4999);
        expect(fetchPersonal).toHaveBeenCalledTimes(1);
        expect(screen.queryByRole('alert')).toBeNull();
        expect(screen.getByRole('status')).toBe(status);
        await advance(1);
        expect(fetchPersonal).toHaveBeenCalledTimes(2);
        await advance(0);
        expect(screen.getByTestId('personal-page')).toBeInTheDocument();
        expect(screen.queryByRole('alert')).toBeNull();
        expect(personalLines()).toEqual([
            { target: 'personal', outcome: 'rejected', error_code: 503, attempt: 0 },
            { target: 'personal', outcome: 'ok', count: 4, attempt: 1 },
        ]);
        expect(failedLines()).toEqual([]);
    });

    it.each([
        ['a 503', { status: 'rejected', httpStatus: 503 }],
        ['a network failure', { status: 'failed', error: new Error('x') }],
        ['a skipped poll', { status: 'skipped' }],
    ] as const)('after %s, only a second failure shows the failed state, logged once', async (_case, first) => {
        vi.mocked(fetchPersonal).mockResolvedValueOnce(first).mockResolvedValueOnce({ status: 'rejected', httpStatus: 503 });
        openMyYear();
        await advance(0);
        expect(screen.queryByRole('alert')).toBeNull();
        await advance(5000);
        await advance(0);
        expect(fetchPersonal).toHaveBeenCalledTimes(2);
        expect(screen.getByRole('alert')).toBeInTheDocument();
        expect(personalLines().map((f) => (f as { attempt?: number }).attempt)).toEqual([0, 1]);
        // The shown failure names the second answer (a 503 here), once.
        expect(failedLines()).toEqual([['recap_personal', { phase: 'load_failed', surface: 'home', reason: 'rejected' }]]);
    });

    it.each([
        ['a timeout', { status: 'timeout' }],
        ['a 404', { status: 'rejected', httpStatus: 404 }],
    ] as const)('%s is shown at once, never read again', async (_case, first) => {
        vi.mocked(fetchPersonal).mockResolvedValueOnce(first);
        openMyYear();
        await advance(0);
        expect(screen.getByRole('alert')).toBeInTheDocument();
        await advance(5000);
        expect(fetchPersonal).toHaveBeenCalledTimes(1);
        expect(failedLines()).toHaveLength(1);
    });

    it('Retry reads by the same recipe', async () => {
        vi.mocked(fetchPersonal)
            .mockResolvedValueOnce({ status: 'rejected', httpStatus: 503 })
            .mockResolvedValueOnce({ status: 'rejected', httpStatus: 503 })
            .mockResolvedValueOnce({ status: 'rejected', httpStatus: 503 })
            .mockImplementationOnce((_s, year) => Promise.resolve(ok(offered(year))));
        openMyYear();
        await advance(0);
        await advance(5000);
        await advance(0);
        act(() => { screen.getByRole('button', { name: i18n.t('common.retry') }).click(); });
        await advance(0);
        expect(screen.queryByRole('alert')).toBeNull();
        await advance(4999);
        expect(fetchPersonal).toHaveBeenCalledTimes(3);
        expect(screen.queryByRole('alert')).toBeNull();
        await advance(1);
        await advance(0);
        expect(fetchPersonal).toHaveBeenCalledTimes(4);
        expect(screen.getByTestId('personal-page')).toBeInTheDocument();
        expect(personalLines().map((f) => (f as { attempt?: number }).attempt)).toEqual([0, 1, 0, 1]);
    });

    it('leaving during the wait cancels the re-read, said once', async () => {
        vi.mocked(fetchPersonal).mockResolvedValueOnce({ status: 'rejected', httpStatus: 503 });
        const { unmount } = openMyYear();
        await advance(0);
        unmount();
        await advance(5000);
        expect(fetchPersonal).toHaveBeenCalledTimes(1);
        expect(personalLines()).toEqual([
            { target: 'personal', outcome: 'rejected', error_code: 503, attempt: 0 },
            { target: 'personal', outcome: 'aborted', reason: 'wait_cancelled', attempt: 1 },
        ]);
    });

    it('the list\'s own personal read (no "My year") still reads once: a failure only leaves its card out', async () => {
        vi.mocked(fetchPersonal).mockResolvedValueOnce({ status: 'rejected', httpStatus: 503 });
        render(<MemoriesFeature service={SERVICE} initialRoute={{ page: 'recap', year: YEAR }} />);
        await advance(0);
        await advance(5000);
        expect(fetchPersonal).toHaveBeenCalledTimes(1);
        expect(screen.queryByTestId('recap-personal-card')).toBeNull();
        expect(personalLines()).toEqual([{ target: 'personal', outcome: 'rejected', error_code: 503, attempt: 0 }]);
    });
});
