import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import i18n from '../../../i18n';

vi.mock('../../../utils/clientLog', () => ({ clientLog: vi.fn() }));
vi.mock('../recap/personal/api', () => ({ fetchPersonal: vi.fn() }));
vi.mock('../recap/personal/personalCopy', () => ({
    personalTitle: vi.fn(() => [[{ text: '和 5 個人，' }], [{ text: '走在同一條坡道上的一年' }]]),
}));
import { clientLog } from '../../../utils/clientLog';
import { fetchPersonal } from '../recap/personal/api';
import { personalTitle } from '../recap/personal/personalCopy';
import { usePersonalOffer } from './usePersonalOffer';
import { REFRESH_WHILE_MS } from '../shared/useMemoriesQuery';

const ok = (over: Record<string, unknown> = {}) => ({
    status: 'ok', data: { year: 2026, offered: true, people: 5, single: null, entries: [], ...over },
}) as never;

const go = vi.fn();
beforeEach(() => { go.mockReset(); vi.mocked(fetchPersonal).mockReset(); vi.mocked(clientLog).mockClear(); });

describe('usePersonalOffer', () => {
    it('offers the title rows, the people count and an opener when the year is offered', async () => {
        vi.mocked(fetchPersonal).mockResolvedValue(ok());
        const { result } = renderHook(() => usePersonalOffer('hinatazaka46', 2026, go));
        await waitFor(() => expect(result.current.offered).toBe(true));
        expect(result.current.title).toEqual([[{ text: '和 5 個人，' }], [{ text: '走在同一條坡道上的一年' }]]);
        expect(result.current.people).toBe(5);
        result.current.open!();
        expect(go).toHaveBeenCalledWith({ page: 'recap', year: 2026, personal: true });
        // The hero's line is told apart from the recap page's own load of the same endpoint.
        expect(clientLog).toHaveBeenCalledWith('recap_load', { target: 'personal', outcome: 'ok', count: 0, surface: 'home', attempt: 0 });
    });

    it('an ok answer for another year offers nothing and logs year_mismatch, never ok', async () => {
        vi.mocked(fetchPersonal).mockResolvedValue(ok({ year: 2025 }));
        const { result } = renderHook(() => usePersonalOffer('hinatazaka46', 2026, go));
        await waitFor(() => expect(clientLog).toHaveBeenCalledWith('recap_load', { target: 'personal', outcome: 'year_mismatch', surface: 'home', attempt: 0 }));
        expect(clientLog).not.toHaveBeenCalledWith('recap_load', expect.objectContaining({ outcome: 'ok' }));
        expect(result.current.offered).toBe(false);
    });

    it('offers nothing when the year is not offered, and logs why', async () => {
        vi.mocked(fetchPersonal).mockResolvedValue(ok({ offered: false }));
        const { result } = renderHook(() => usePersonalOffer('hinatazaka46', 2026, go));
        await waitFor(() => expect(clientLog).toHaveBeenCalledWith('recap_load', expect.objectContaining({ target: 'personal', outcome: 'empty' })));
        expect(result.current).toEqual({ offered: false, title: null, people: null, open: null });
    });

    it('offers nothing on a timeout, and logs the outcome', async () => {
        vi.mocked(fetchPersonal).mockResolvedValue({ status: 'timeout' } as never);
        const { result } = renderHook(() => usePersonalOffer('hinatazaka46', 2026, go));
        await waitFor(() => expect(clientLog).toHaveBeenCalledWith('recap_load', { target: 'personal', outcome: 'timeout', surface: 'home', attempt: 0 }));
        expect(result.current.offered).toBe(false);
    });

    it('offers nothing on a rejection, and logs the outcome with its HTTP status', async () => {
        vi.mocked(fetchPersonal).mockResolvedValue({ status: 'rejected', httpStatus: 503 } as never);
        const { result } = renderHook(() => usePersonalOffer('hinatazaka46', 2026, go));
        await waitFor(() => expect(clientLog).toHaveBeenCalledWith('recap_load', { target: 'personal', outcome: 'rejected', error_code: 503, surface: 'home', attempt: 0 }));
        expect(result.current.offered).toBe(false);
    });

    it('an answer that ends after unmount sets and logs nothing (the abort guard)', async () => {
        // The answer ignores its signal and resolves ok after the abort.
        let answer!: (r: unknown) => void;
        vi.mocked(fetchPersonal).mockImplementation(() => new Promise((r) => { answer = r as (r: unknown) => void; }) as never);
        const { unmount } = renderHook(() => usePersonalOffer('hinatazaka46', 2026, go));
        await waitFor(() => expect(fetchPersonal).toHaveBeenCalledTimes(1));
        unmount();
        await act(async () => { answer(ok()); });
        expect(clientLog).not.toHaveBeenCalled();
    });

    it('a language switch redraws the title without asking the endpoint again', async () => {
        await i18n.changeLanguage('en');
        vi.mocked(fetchPersonal).mockResolvedValue(ok());
        const { result } = renderHook(() => usePersonalOffer('hinatazaka46', 2026, go));
        await waitFor(() => expect(result.current.offered).toBe(true));
        const titled = vi.mocked(personalTitle).mock.calls.length;
        await act(async () => { await i18n.changeLanguage('ja'); });
        await waitFor(() => expect(vi.mocked(personalTitle).mock.calls.length).toBeGreaterThan(titled));
        expect(fetchPersonal).toHaveBeenCalledTimes(1);
        expect(result.current.offered).toBe(true);
        await act(async () => { await i18n.changeLanguage('en'); });
    });

    it('a service switch never shows the old group\'s offer, not even for one render', async () => {
        vi.mocked(fetchPersonal).mockResolvedValueOnce(ok()).mockReturnValue(new Promise(() => {}) as never);
        const seen: { service: string; offered: boolean }[] = [];
        const { rerender } = renderHook(({ s }) => {
            const offer = usePersonalOffer(s, 2026, go);
            seen.push({ service: s, offered: offer.offered });
            return offer;
        }, { initialProps: { s: 'hinatazaka46' } });
        await waitFor(() => expect(seen[seen.length - 1].offered).toBe(true));
        rerender({ s: 'sakurazaka46' });
        expect(fetchPersonal).toHaveBeenLastCalledWith('sakurazaka46', 2026, expect.any(AbortSignal));
        expect(seen.filter((r) => r.service === 'sakurazaka46' && r.offered)).toEqual([]);
    });

    it('asks nothing without a year, and does not ask again when only go changes', async () => {
        const { rerender } = renderHook(({ y, g }) => usePersonalOffer('hinatazaka46', y, g), { initialProps: { y: null as number | null, g: go } });
        expect(fetchPersonal).not.toHaveBeenCalled();
        vi.mocked(fetchPersonal).mockResolvedValue(ok());
        rerender({ y: 2026, g: go });
        await waitFor(() => expect(fetchPersonal).toHaveBeenCalledTimes(1));
        rerender({ y: 2026, g: vi.fn() });
        expect(fetchPersonal).toHaveBeenCalledTimes(1);
    });
});

describe('usePersonalOffer reads once more, quietly', () => {
    beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
    afterEach(() => { vi.useRealTimers(); });
    const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    const lines = () => vi.mocked(clientLog).mock.calls.filter(([e]) => e === 'recap_load').map(([, f]) => f);

    it('after a 503, no offer through the calm wait; the quiet re-read then offers it', async () => {
        vi.mocked(fetchPersonal).mockResolvedValueOnce({ status: 'rejected', httpStatus: 503 } as never).mockResolvedValueOnce(ok());
        const { result } = renderHook(() => usePersonalOffer('hinatazaka46', 2026, go));
        await advance(REFRESH_WHILE_MS - 1);
        expect(fetchPersonal).toHaveBeenCalledTimes(1);
        expect(result.current.offered).toBe(false);
        await advance(1);
        expect(fetchPersonal).toHaveBeenCalledTimes(2);
        expect(result.current.offered).toBe(true);
        expect(lines()).toEqual([
            { target: 'personal', outcome: 'rejected', error_code: 503, surface: 'home', attempt: 0 },
            { target: 'personal', outcome: 'ok', count: 0, surface: 'home', attempt: 1 },
        ]);
    });

    it('a second failure logs and gives no offer; nothing is read a third time', async () => {
        vi.mocked(fetchPersonal).mockResolvedValue({ status: 'failed', error: new Error('x') } as never);
        const { result } = renderHook(() => usePersonalOffer('hinatazaka46', 2026, go));
        await advance(REFRESH_WHILE_MS * 3);
        expect(fetchPersonal).toHaveBeenCalledTimes(2);
        expect(result.current.offered).toBe(false);
        expect(lines()).toEqual([
            { target: 'personal', outcome: 'failed', surface: 'home', attempt: 0 },
            { target: 'personal', outcome: 'failed', surface: 'home', attempt: 1 },
        ]);
    });

    it('a timeout has already waited its whole limit: no offer, and it is not read again', async () => {
        vi.mocked(fetchPersonal).mockResolvedValue({ status: 'timeout' } as never);
        const { result } = renderHook(() => usePersonalOffer('hinatazaka46', 2026, go));
        await advance(REFRESH_WHILE_MS * 2);
        expect(fetchPersonal).toHaveBeenCalledTimes(1);
        expect(result.current.offered).toBe(false);
        expect(lines()).toEqual([{ target: 'personal', outcome: 'timeout', surface: 'home', attempt: 0 }]);
    });

    it.each([400, 404])('a %i is not read again', async (status) => {
        vi.mocked(fetchPersonal).mockResolvedValue({ status: 'rejected', httpStatus: status } as never);
        renderHook(() => usePersonalOffer('hinatazaka46', 2026, go));
        await advance(REFRESH_WHILE_MS * 2);
        expect(fetchPersonal).toHaveBeenCalledTimes(1);
        expect(lines()).toEqual([{ target: 'personal', outcome: 'rejected', error_code: status, surface: 'home', attempt: 0 }]);
    });

    it('another year during the wait cancels the old year\'s re-read', async () => {
        vi.mocked(fetchPersonal).mockResolvedValueOnce({ status: 'rejected', httpStatus: 503 } as never).mockResolvedValue(ok({ year: 2025 }));
        const { rerender } = renderHook(({ y }) => usePersonalOffer('hinatazaka46', y, go), { initialProps: { y: 2026 } });
        await advance(0);
        rerender({ y: 2025 });
        await advance(REFRESH_WHILE_MS * 2);
        expect(vi.mocked(fetchPersonal).mock.calls.map(([, y]) => y)).toEqual([2026, 2025]);
        expect(lines()).toContainEqual({ target: 'personal', outcome: 'aborted', reason: 'wait_cancelled', surface: 'home', attempt: 1 });
    });

    it('unmounting during the wait cancels the re-read', async () => {
        vi.mocked(fetchPersonal).mockResolvedValue({ status: 'rejected', httpStatus: 503 } as never);
        const { unmount } = renderHook(() => usePersonalOffer('hinatazaka46', 2026, go));
        await advance(0);
        unmount();
        await advance(REFRESH_WHILE_MS * 2);
        expect(fetchPersonal).toHaveBeenCalledTimes(1);
        expect(lines()).toEqual([
            { target: 'personal', outcome: 'rejected', error_code: 503, surface: 'home', attempt: 0 },
            { target: 'personal', outcome: 'aborted', reason: 'wait_cancelled', surface: 'home', attempt: 1 },
        ]);
    });

    it('a wait that never started leaves no cancel line (an offer, then unmount)', async () => {
        vi.mocked(fetchPersonal).mockResolvedValue(ok());
        const { unmount } = renderHook(() => usePersonalOffer('hinatazaka46', 2026, go));
        await advance(0);
        unmount();
        expect(lines()).toEqual([{ target: 'personal', outcome: 'ok', count: 0, surface: 'home', attempt: 0 }]);
    });
});
