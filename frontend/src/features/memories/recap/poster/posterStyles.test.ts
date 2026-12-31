import { describe, it, expect } from 'vitest';
import type { RecapPayload, RecapPhoto, YearMapPin } from '../api';
import { recapCase, slideOf } from '../__fixtures__/v8';
import {
    MAP_PINS, TITLE_LINE_COLS, TWELVE_MONTHS_MIN, availableStyles, drawsPhoto, factCopy, factSize, filmOf, forgetStyles, initialStyle, mapFootnote, mapPins,
    monthRange, monthTiles, rememberStyle, styleControls, styleData, styleMemoryKey, titleLine, yearMapOf,
} from './posterStyles';

const photo = (id: number, month: number): RecapPhoto => ({
    message_id: id, member_path: 'svc/messages/34 空野 ひかり/58 空野 ひかり', media_url: `/m/${id}.jpg`,
    date: `2026-${String(month).padStart(2, '0')}-05`, w: 1200, h: 900, face: null, is_her: null, favorited: false,
});

describe('titleLine (spec §3.2)', () => {
    it('takes the current sentence when it is at most 26 columns as drawn', () => {
        expect(TITLE_LINE_COLS).toBe(26);
        expect(titleLine('あ'.repeat(26), 'おやすみ', 'ゆき')).toBe('あ'.repeat(26));
    });

    it('falls back to her phrase past 26 columns, and to nothing without one', () => {
        expect(titleLine('あ'.repeat(27), 'おやすみ', 'ゆき')).toBe('おやすみ');
        expect(titleLine('あ'.repeat(27), null, 'ゆき')).toBeNull();
        expect(titleLine(null, 'おやすみ', 'ゆき')).toBe('おやすみ');
        expect(titleLine('', null, 'ゆき')).toBeNull();
    });

    it('measures the nickname placeholder as the name drawn for it (the mask when hidden)', () => {
        const line = `%%%${'あ'.repeat(22)}`;
        expect(titleLine(line, null, 'ゆき')).toBe(line); // 2 + 22
        expect(titleLine(line, null, 'ゆきゆきゆき')).toBeNull(); // 6 + 22
        expect(titleLine(line, null, '')).toBeNull(); // 『＊＊＊』 is 5 + 22
    });

    it('drops a served phrase that the drawn nickname makes too long', () => {
        expect(titleLine(null, `%%%${'あ'.repeat(22)}`, 'ゆきゆきゆき')).toBeNull();
    });
});

describe('the facts', () => {
    it('reads each fact by its key, voice with its minutes', () => {
        expect(factCopy({ key: 'nickname', n: 42 })).toEqual({ key: 'recap.poster.fact.nickname', params: { count: 42 } });
        expect(factCopy({ key: 'voice', n: 6, m: 85 })).toEqual({ key: 'recap.poster.fact.voice', params: { count: 6, minutes: 85 } });
        for (const key of ['oyasumi', 'letters', 'stars', 'photos', 'messages'] as const) {
            expect(factCopy({ key, n: 3 }).key).toBe(`recap.poster.fact.${key}`);
        }
    });

    it('draws them at 12 px, at 11 when a line is wider than the column at 12', () => {
        expect(factSize(['傳來 1,234 則訊息', '說了 312 次晚安'])).toBe(12);
        expect(factSize(['Called you by name 1,234 times', 'x'.repeat(39)])).toBe(11); // 39 x .55 x 12 = 257 > 254
    });
});

describe('the year map', () => {
    const pin = (date: string, kind: YearMapPin['kind']): YearMapPin => {
        switch (kind) {
            case 'top_day': return { date, kind, quote: null, n: 40, message_id: null, member_path: null };
            case 'latest': return { date, kind, quote: null, time: '03:10', message_id: 1, member_path: 'svc/messages/1 room' };
            case 'letter': return { date, kind, quote: null, chars: 400, message_id: 1, member_path: 'svc/messages/1 room' };
            default: return { date, kind, quote: null, message_id: null, member_path: null } as YearMapPin;
        }
    };

    it('keeps at most three pins: by the slide\'s kind order, then by date; drawn by date, labels only', () => {
        expect(MAP_PINS).toBe(3);
        const pins = [
            pin('2026-01-01', 'first'), pin('2026-03-03', 'quiet'), pin('2026-05-05', 'top_day'),
            pin('2026-06-06', 'latest'), pin('2026-09-09', 'letter'),
        ];
        const got = mapPins(pins);
        expect(got.map((p) => p.date)).toEqual(['2026-05-05', '2026-06-06', '2026-09-09']);
        expect(got[0].labels).toEqual([{ key: 'recap.yearMap.pin.topDay' }]);
        expect(got.every((p) => p.labels.every((l) => !('detail' in l)))).toBe(true);
    });

    it('merges pins of one date into one card and ranks it by its first kind', () => {
        const got = mapPins([pin('2026-04-15', 'birthday'), pin('2026-04-15', 'first'), pin('2026-02-02', 'quiet')]);
        expect(got.map((p) => [p.date, p.labels.map((l) => l.key)])).toEqual([
            ['2026-02-02', ['recap.yearMap.pin.quiet']],
            ['2026-04-15', ['recap.yearMap.pin.birthday', 'recap.yearMap.pin.first']],
        ]);
    });

    it('breaks a tie of kinds by date', () => {
        const got = mapPins([pin('2026-08-01', 'quiet'), pin('2026-02-01', 'quiet'), pin('2026-05-01', 'quiet'), pin('2026-03-01', 'quiet')]);
        expect(got.map((p) => p.date)).toEqual(['2026-02-01', '2026-03-01', '2026-05-01']);
    });

    it('says each footnote part only above zero', () => {
        expect(mapFootnote({ messages: 812, photos: 64 })).toEqual([
            { key: 'recap.poster.mapMessages', params: { count: 812 } },
            { key: 'recap.poster.mapPhotos', params: { count: 64 } },
        ]);
        expect(mapFootnote({ messages: 812, photos: 0 })).toEqual([{ key: 'recap.poster.mapMessages', params: { count: 812 } }]);
        expect(mapFootnote({ messages: 0, photos: 0 })).toEqual([]);
    });

    it('reads the year map slide, or null without one', () => {
        expect(yearMapOf(recapCase('full_final'))).toEqual(slideOf(recapCase('full_final'), 'year_map'));
        const none: RecapPayload = { ...recapCase('full_final'), slides: [] };
        expect(yearMapOf(none)).toBeNull();
    });
});

describe('twelve months (spec §3.4)', () => {
    it('is offered from six months', () => {
        expect(TWELVE_MONTHS_MIN).toBe(6);
    });

    it('a tile per month: her photo, a paper tile without one, blank outside the period', () => {
        const film = [{ month: 3, photo: photo(1, 3) }, { month: 5, photo: photo(2, 5) }];
        const tiles = monthTiles(film, { from: 2, to: 10 });
        expect(tiles).toHaveLength(12);
        expect(tiles.map((t) => t.month)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
        expect(tiles.map((t) => t.kind)).toEqual([
            'blank', 'paper', 'photo', 'paper', 'photo', 'paper', 'paper', 'paper', 'paper', 'paper', 'blank', 'blank',
        ]);
        const march = tiles[2];
        expect(march.kind === 'photo' && march.photo.message_id).toBe(1);
    });

    it('reads the months from the year map, else from the period, and the film from the cover', () => {
        const r = recapCase('full_final');
        const map = slideOf(r, 'year_map');
        expect(monthRange(r)).toEqual({ from: map.month_from, to: map.month_to });
        const noMap: RecapPayload = { ...r, slides: r.slides.filter((s) => s.key !== 'year_map') };
        const start = Number(r.period!.start.slice(5, 7));
        const end = r.period!.ended ? Number(r.period!.end.slice(5, 7)) : 12;
        expect(monthRange(noMap)).toEqual({ from: start, to: end });
        expect(monthRange({ ...noMap, period: null })).toEqual({ from: 1, to: 12 });
        expect(filmOf(r)).toEqual(slideOf(r, 'cover').film);
        expect(filmOf({ ...r, slides: [] })).toEqual([]);
    });
});

describe('styleData', () => {
    it('gives each style what it draws from the payload', () => {
        const r = recapCase('full_final');
        const shown = { photo: r.poster!.photos[1], text: 'おやすみ' };
        const d = styleData(r, shown, 'ゆき');
        expect(d.title).toEqual({ photo: r.poster!.photos[1], facts: r.poster!.facts, line: 'おやすみ' });
        expect(d.map).toEqual(slideOf(r, 'year_map'));
        expect(d.tiles).toHaveLength(12);
        expect(styleData(r, { photo: null, text: null }, 'ゆき').title.photo).toEqual(r.poster!.photos[0]);
    });
});

describe('the styles offered (spec §3.1)', () => {
    it('are the served list, in its order', () => {
        const r = recapCase('full_final');
        r.poster!.styles = ['sentence', 'title_page', 'year_map', 'twelve_months'];
        expect(availableStyles(r.poster!)).toEqual(['sentence', 'title_page', 'year_map', 'twelve_months']);
        r.poster!.styles = ['year_map'];
        expect(availableStyles(r.poster!)).toEqual(['year_map']);
    });

    it('each style shows its own controls', () => {
        expect(styleControls('sentence', true)).toEqual({ layout: true, sentenceSwaps: true, photoSwaps: true, pick: 'both', soft: true, nickname: true });
        expect(styleControls('title_page', true)).toEqual({ layout: false, sentenceSwaps: false, photoSwaps: true, pick: 'photos', soft: true, nickname: true });
        expect(styleControls('title_page', false)).toEqual({ layout: false, sentenceSwaps: false, photoSwaps: false, pick: null, soft: true, nickname: true });
        expect(styleControls('year_map', true)).toEqual({ layout: false, sentenceSwaps: false, photoSwaps: false, pick: null, soft: false, nickname: true });
        expect(styleControls('twelve_months', true)).toEqual({ layout: false, sentenceSwaps: false, photoSwaps: false, pick: null, soft: true, nickname: true });
    });

    it('every style but the year map draws a photo', () => {
        expect((['sentence', 'title_page', 'year_map', 'twelve_months'] as const).filter(drawsPhoto)).toEqual(['sentence', 'title_page', 'twelve_months']);
    });

    it('remembers the style per member and year for the session, else opens on the first', () => {
        forgetStyles();
        const a = styleMemoryKey('hinatazaka46', 'svc/58', 2026);
        const b = styleMemoryKey('hinatazaka46', 'svc/58', 2025);
        expect(initialStyle(a, ['sentence', 'year_map'])).toBe('sentence');
        rememberStyle(a, 'year_map');
        expect(initialStyle(a, ['sentence', 'year_map'])).toBe('year_map');
        expect(initialStyle(b, ['sentence', 'year_map'])).toBe('sentence');
        // a remembered style no longer served falls back to the first
        expect(initialStyle(a, ['sentence', 'title_page'])).toBe('sentence');
        forgetStyles();
        expect(initialStyle(a, ['sentence', 'year_map'])).toBe('sentence');
    });
});
