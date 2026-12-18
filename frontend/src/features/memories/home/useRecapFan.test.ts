import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { memoryMessage } from '../__fixtures__/memories';
import type { AlbumMonthSummary } from '../types';
vi.mock('../../../utils/clientLog', () => ({ clientLog: vi.fn() }));
vi.mock('../api', async (importOriginal) => {
    const real = await importOriginal<typeof import('../api')>();
    return { ...real, fetchAlbumMonths: vi.fn() };
});
import { clientLog } from '../../../utils/clientLog';
import { fetchAlbumMonths } from '../api';
import { pickFanMonths, useRecapFan } from './useRecapFan';

const month = (m: string, type: 'picture' | 'video' = 'picture'): AlbumMonthSummary => ({
    month: m,
    count: 10,
    cover: memoryMessage({ id: Number(m.replace('-', '')), type, media_url: `/api/content/media/x/${m}.jpg` }),
    cover_rule: 'score',
    cover_color: null,
    has_favorites: false,
});

describe('pickFanMonths', () => {
    it('keeps picture covers of the recap year only, oldest first', () => {
        const months = [month('2027-01'), month('2026-12'), month('2026-07', 'video'), month('2026-03'), month('2025-12')];
        expect(pickFanMonths(months, 2026).map((m) => m.month)).toEqual(['2026-03', '2026-12']);
    });

    it('spreads five across a longer year, always the first and the last month', () => {
        const months = ['12', '11', '10', '09', '08', '07', '06', '05', '04', '03', '02', '01'].map((m) => month(`2026-${m}`));
        expect(pickFanMonths(months, 2026).map((m) => m.month)).toEqual(['2026-01', '2026-03', '2026-06', '2026-09', '2026-12']);
    });

    it('is empty without pictures', () => {
        expect(pickFanMonths([month('2026-05', 'video')], 2026)).toEqual([]);
    });
});

describe('useRecapFan', () => {
    const YEAR = ['12', '11', '10', '09', '08', '07', '06', '05', '04', '03', '02', '01'].map((m) => month(`2026-${m}`));
    beforeEach(() => {
        vi.mocked(fetchAlbumMonths).mockReset();
        vi.mocked(fetchAlbumMonths).mockResolvedValue({ months: [...YEAR, month('2025-12')] } as never);
    });

    it('reads nothing without a year', () => {
        const { result } = renderHook(() => useRecapFan('hinatazaka46', null));
        expect(result.current).toEqual([]);
        expect(fetchAlbumMonths).not.toHaveBeenCalled();
    });

    it('reads the album\'s all-kinds months once and fans distinct months of the year, the first and the last kept', async () => {
        const { result } = renderHook(() => useRecapFan('hinatazaka46', 2026));
        await waitFor(() => expect(result.current).toHaveLength(5));
        expect(fetchAlbumMonths).toHaveBeenCalledTimes(1);
        expect(vi.mocked(fetchAlbumMonths).mock.calls[0][1]).toEqual({ kind: 'all' });
        const picked = result.current.map((m) => m.month);
        expect(new Set(picked).size).toBe(5);
        expect(picked[0]).toBe('2026-01');
        expect(picked[picked.length - 1]).toBe('2026-12');
        // Logged as the album's view, told apart from the album page's own load by its surface.
        expect(clientLog).toHaveBeenCalledWith('memories_load', expect.objectContaining({ target: 'album', outcome: 'ok', surface: 'home' }));
        // Deterministic: the same months give the same fan.
        const again = renderHook(() => useRecapFan('hinatazaka46', 2026));
        await waitFor(() => expect(again.result.current.map((m) => m.month)).toEqual(picked));
    });
});
