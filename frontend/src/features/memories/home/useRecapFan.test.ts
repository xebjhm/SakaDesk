import { describe, it, expect } from 'vitest';
import { memoryMessage } from '../__fixtures__/memories';
import type { AlbumMonthSummary } from '../types';
import { pickFanMonths } from './useRecapFan';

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
