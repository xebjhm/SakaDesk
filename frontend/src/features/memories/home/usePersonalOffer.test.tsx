import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';

vi.mock('../../../utils/clientLog', () => ({ clientLog: vi.fn() }));
vi.mock('../recap/personal/api', () => ({ fetchPersonal: vi.fn() }));
vi.mock('../recap/personal/personalCopy', () => ({
    personalTitle: vi.fn(() => [[{ text: '和 5 個人，' }], [{ text: '走在同一條坡道上的一年' }]]),
}));
import { clientLog } from '../../../utils/clientLog';
import { fetchPersonal } from '../recap/personal/api';
import { usePersonalOffer } from './usePersonalOffer';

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
    });

    it('offers nothing when the year is not offered, and logs why', async () => {
        vi.mocked(fetchPersonal).mockResolvedValue(ok({ offered: false }));
        const { result } = renderHook(() => usePersonalOffer('hinatazaka46', 2026, go));
        await waitFor(() => expect(clientLog).toHaveBeenCalledWith('recap_load', expect.objectContaining({ target: 'personal', outcome: 'empty' })));
        expect(result.current).toEqual({ offered: false, title: null, people: null, open: null });
    });

    it('offers nothing on a timeout or a rejection, and logs the outcome', async () => {
        vi.mocked(fetchPersonal).mockResolvedValue({ status: 'timeout' } as never);
        const { result } = renderHook(() => usePersonalOffer('hinatazaka46', 2026, go));
        await waitFor(() => expect(clientLog).toHaveBeenCalledWith('recap_load', expect.objectContaining({ target: 'personal', outcome: 'timeout' })));
        expect(result.current.offered).toBe(false);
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
