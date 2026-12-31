import { describe, it, expect, beforeAll, vi } from 'vitest';
import { fireEvent, render, within } from '@testing-library/react';
import i18n from '../../../../../i18n';
import type { RecapPhoto, YearMapPin } from '../../api';
import { recap as recapTokens } from '../../../../../design/tokens/recap';
import { recapCase, slideOf } from '../../__fixtures__/v8';
import { POSTER } from '../fitPoster';
import { monthTiles } from '../posterStyles';
import { MAP, mapNoteTop, mapPinsTop } from './styleGeometry';
import { TitlePage } from './TitlePage';
import { YearMapPoster } from './YearMapPoster';
import { TwelveMonths } from './TwelveMonths';

const R = recapCase('full_final');
const PHOTO: RecapPhoto = R.poster!.photos[0];
const FOOT = { year: 2026, serviceId: 'hinatazaka46', memberName: '空野 ひかり', nickname: 'ゆき', showNickname: true };

beforeAll(async () => { await i18n.changeLanguage('zh-TW'); });

const root = (c: HTMLElement) => within(c).getByTestId('poster-view');

describe('every style is a 448 x 560 poster, artwork in forced colours', () => {
    const tiles = monthTiles(slideOf(R, 'cover').film, { from: 1, to: 12 });
    const cases = [
        ['title_page', <TitlePage key="t" {...FOOT} photo={PHOTO} facts={[{ key: 'messages', n: 812 }, { key: 'stars', n: 12 }]} line="おやすみ" />],
        ['year_map', <YearMapPoster key="y" {...FOOT} data={slideOf(R, 'year_map')} period={R.period} counts={{ messages: 812, photos: 64 }} />],
        ['twelve_months', <TwelveMonths key="m" {...FOOT} tiles={tiles} weekly={R.poster!.weekly} />],
    ] as const;
    it.each(cases)('%s', (style, node) => {
        const { container } = render(node);
        const view = root(container);
        expect(view).toHaveAttribute('data-style', style);
        expect(view).toHaveAttribute('data-recap-poster', '');
        expect(view.className).toContain('h-[560px]');
        expect(view.className).toContain('w-[448px]');
        expect(view.className).toContain('[forced-color-adjust:none]');
        expect(within(view).getByTestId('poster-foot')).toHaveTextContent('空野 ひかり');
        expect(within(view).getByTestId('poster-foot')).toHaveTextContent('ゆき');
    });
});

describe('TitlePage', () => {
    const facts = [{ key: 'nickname', n: 42 }, { key: 'voice', n: 6, m: 85 }, { key: 'messages', n: 812 }] as const;

    it('draws her photo, the eyebrow, the year, up to three facts and her line, and no bars', () => {
        const { container } = render(<TitlePage {...FOOT} photo={PHOTO} facts={[...facts]} line="%%%、おやすみ" />);
        const view = root(container);
        expect(within(view).getByTestId('poster-photo')).toHaveAttribute('src', PHOTO.media_url);
        expect(within(view).getByTestId('poster-title-eyebrow')).toHaveTextContent('MEMORIES');
        expect(within(view).getByTestId('poster-title-year')).toHaveTextContent('2026');
        const lines = within(view).getAllByTestId('poster-fact').map((p) => p.textContent);
        expect(lines).toEqual(['叫了你的名字 42 次', '打來 6 通，共 85 分鐘', '傳來 812 則訊息']);
        // a fact never wraps into her line: each stays on one line, cut with an ellipsis
        for (const li of within(view).getAllByTestId('poster-fact')) expect(li.className).toContain('truncate');
        expect(within(view).getByTestId('poster-title-line')).toHaveTextContent('ゆき、おやすみ');
        expect(within(view).getByTestId('poster-title-line')).toHaveAttribute('lang', 'ja');
        expect(within(view).queryByTestId('poster-bars')).toBeNull();
    });

    it('masks the nickname in her line when it is hidden, and leaves the line out without one', () => {
        const hidden = render(<TitlePage {...FOOT} showNickname={false} photo={PHOTO} facts={[...facts]} line="%%%、おやすみ" />);
        expect(within(root(hidden.container)).getByTestId('poster-title-line')).toHaveTextContent('『＊＊＊』、おやすみ');
        expect(within(root(hidden.container)).getByTestId('poster-foot').textContent).not.toContain('ゆき');
        const none = render(<TitlePage {...FOOT} photo={PHOTO} facts={[...facts]} line={null} />);
        expect(within(root(none.container)).queryByTestId('poster-title-line')).toBeNull();
    });

    it('draws the soft bitmap when given', () => {
        const { container } = render(<TitlePage {...FOOT} soft photoSrc="data:image/jpeg;base64,SOFT" photo={PHOTO} facts={[...facts]} line={null} />);
        expect(within(root(container)).getByTestId('poster-photo')).toHaveAttribute('src', 'data:image/jpeg;base64,SOFT');
        expect(root(container)).toHaveAttribute('data-soft', 'true');
    });
});

describe('YearMapPoster', () => {
    const data = slideOf(R, 'year_map');

    it('draws the tail of a running period: a lapse hatched, quiet days open, days to come dotted', () => {
        // she last wrote 12-08; the fan was not subscribed 12-10 .. 12-12; the served day is 12-15
        const period = { ...R.period!, ended: false, open_to: '2026-12-15' };
        const tail = { ...data, off: [...data.off, '2026-12-10', '2026-12-11', '2026-12-12'] };
        const { container } = render(<YearMapPoster {...FOOT} data={tail} period={period} counts={{ messages: 812, photos: 64 }} />);
        const state = (date: string) => within(root(container)).getAllByTestId('poster-map-cell')
            .find((c) => c.getAttribute('data-date') === date)?.dataset.state;
        expect(['2026-12-09', '2026-12-10', '2026-12-12', '2026-12-13', '2026-12-15', '2026-12-16'].map(state))
            .toEqual(['none', 'off', 'off', 'none', 'none', 'future']);
    });

    it('draws a row per month of the slide, 31 slots each, no photo and none of her words', () => {
        const { container } = render(<YearMapPoster {...FOOT} data={data} period={R.period} counts={{ messages: 812, photos: 64 }} />);
        const view = root(container);
        expect(within(view).getAllByTestId('poster-map-row')).toHaveLength(data.month_to - data.month_from + 1);
        expect(within(view).getAllByTestId('poster-map-cell')).toHaveLength((data.month_to - data.month_from + 1) * 31);
        expect(view.querySelector('img')).toBeNull();
        for (const p of data.pins) if (p.quote) expect(view.textContent).not.toContain(p.quote);
        expect(within(view).queryByTestId('poster-bars')).toBeNull();
    });

    it('draws the grid on an 18 px row pitch with square 10 px cells, from the one geometry table', () => {
        expect(MAP).toMatchObject({ ROW: 18, CELL: 10, GAP: 2, LABEL_W: 24 });
        const { container } = render(<YearMapPoster {...FOOT} data={data} period={R.period} counts={{ messages: 812, photos: 64 }} />);
        const view = root(container);
        const rows = within(view).getAllByTestId('poster-map-row');
        expect(rows[0]).toHaveStyle({ height: '18px' });
        const cell = within(view).getAllByTestId('poster-map-cell')[0];
        expect(cell).toHaveStyle({ width: '10px', height: '10px' });
        expect(mapPinsTop(12) - mapNoteTop(12)).toBe(MAP.NOTE_H + MAP.PINS_GAP);
        expect(mapNoteTop(12)).toBe(96 + 12 * 18 + MAP.NOTE_GAP);
    });

    // The longest real copy a pin card can carry: every kind on one day, the longest count.
    const LONGEST: YearMapPin[] = [
        { date: '2026-03-14', kind: 'top_day', quote: null, n: 1234, message_id: null, member_path: null },
        { date: '2026-03-14', kind: 'birthday', quote: null, message_id: null, member_path: null },
        { date: '2026-03-14', kind: 'letter', quote: null, chars: 12345, message_id: 1, member_path: 'svc/messages/1 room' },
        { date: '2026-03-14', kind: 'latest', quote: null, time: '23:59', message_id: 1, member_path: 'svc/messages/1 room' },
        { date: '2026-03-14', kind: 'quiet', quote: null, message_id: null, member_path: null },
        { date: '2026-03-14', kind: 'thousandth', quote: null, message_id: 1, member_path: 'svc/messages/1 room' },
        { date: '2026-03-14', kind: 'first', quote: null, message_id: 1, member_path: 'svc/messages/1 room' },
        { date: '2026-07-01', kind: 'top_day', quote: null, n: 1234, message_id: null, member_path: null },
        { date: '2026-07-01', kind: 'letter', quote: null, chars: 12345, message_id: 1, member_path: 'svc/messages/1 room' },
        { date: '2026-11-30', kind: 'latest', quote: null, time: '23:59', message_id: 1, member_path: 'svc/messages/1 room' },
        { date: '2026-11-30', kind: 'thousandth', quote: null, message_id: 1, member_path: 'svc/messages/1 room' },
    ];
    const leading = (px: 13 | 14) => px * Number(recapTokens.type[px].leading);

    it.each(['en', 'ja', 'zh-TW', 'zh-CN', 'yue'])('the longest pin copy in %s is clamped to rows that end above the foot', async (lng) => {
        await i18n.changeLanguage(lng);
        try {
            // twelve month rows; date line, the 2 px gap, then at most MAP.PIN_LINES label rows
            const bottom = mapPinsTop(12) + leading(14) + 2 + MAP.PIN_LINES * leading(13);
            expect(bottom).toBeLessThan(POSTER.FOOT + 34);
            expect(MAP.PIN_W * 3 + MAP.PIN_GAP * 2).toBe(396);
            const longest = { ...data, month_from: 1, month_to: 12, pins: LONGEST };
            const { container } = render(<YearMapPoster {...FOOT} data={longest} period={R.period} counts={{ messages: 812, photos: 64 }} />);
            const pins = within(root(container)).getAllByTestId('poster-map-pin');
            expect(pins).toHaveLength(3);
            expect(pins[0].parentElement).toHaveStyle({ top: `${mapPinsTop(12)}px` });
            expect(pins[0].firstElementChild!.className).toContain('text-stage-14');
            const join = i18n.t('recap.yearMap.pin.join');
            const labels = within(root(container)).getAllByTestId('poster-map-pin-label');
            // the whole copy is in the DOM (seven labels on the first day), drawn in at most four balanced rows
            expect(labels[0].textContent!.split(join)).toHaveLength(7);
            for (const label of labels) {
                expect(label.className).toContain(`line-clamp-${MAP.PIN_LINES}`);
                expect(label.className).toContain('text-balance');
                expect(label.className).toContain('phrase-break');
            }
        } finally {
            await i18n.changeLanguage('zh-TW');
        }
    });

    it('pins at most three days, date and label only', () => {
        const { container } = render(<YearMapPoster {...FOOT} data={data} period={R.period} counts={{ messages: 812, photos: 64 }} />);
        const cards = within(root(container)).queryAllByTestId('poster-map-pin');
        expect(cards.length).toBe(Math.min(3, new Set(data.pins.map((p) => p.date)).size));
    });

    it('says the messages and the photos under the grid, each only above zero', () => {
        const both = render(<YearMapPoster {...FOOT} data={data} period={R.period} counts={{ messages: 812, photos: 64 }} />);
        expect(within(root(both.container)).getByTestId('poster-map-note')).toHaveTextContent('812 則訊息・64 張照片');
        const one = render(<YearMapPoster {...FOOT} data={data} period={R.period} counts={{ messages: 812, photos: 0 }} />);
        expect(within(root(one.container)).getByTestId('poster-map-note')).toHaveTextContent(/^812 則訊息$/);
    });
});

describe('TwelveMonths', () => {
    it('draws twelve slots: a photo, a paper tile with its label, or nothing; and the weekly bars', () => {
        const tiles = monthTiles([{ month: 3, photo: PHOTO }], { from: 2, to: 11 });
        const { container } = render(<TwelveMonths {...FOOT} tiles={tiles} weekly={R.poster!.weekly} />);
        const view = root(container);
        const slots = within(view).getAllByTestId('poster-month');
        expect(slots).toHaveLength(12);
        expect(slots.map((s) => s.getAttribute('data-kind'))).toEqual(tiles.map((t) => t.kind));
        expect(within(slots[2]).getByTestId('poster-photo')).toHaveAttribute('src', PHOTO.media_url);
        expect(slots[1].textContent).toContain('2');
        // A month outside the period is as quiet as a month without a photo: a filled tile and its label.
        expect(slots[0].textContent).toContain('1');
        expect(within(view).getAllByTestId('poster-bar')).toHaveLength(53);
    });

    it('draws every month without a photo as one quiet tile: no image, no outline, no shadow, its label kept', () => {
        const tiles = monthTiles([{ month: 3, photo: PHOTO }], { from: 2, to: 11 });
        const { container } = render(<TwelveMonths {...FOOT} tiles={tiles} weekly={R.poster!.weekly} />);
        const slots = within(root(container)).getAllByTestId('poster-month');
        for (const slot of slots.filter((s) => s.getAttribute('data-kind') !== 'photo')) {
            const box = within(slot).getByTestId('poster-month-box');
            expect(slot.querySelector('img')).toBeNull();
            expect(box.className).toContain('bg-recap-letter');
            expect(box.className).toContain('opacity-60');
            expect(slot.querySelector('p')!.className).not.toContain('opacity');
            expect(box.className).not.toMatch(/\bborder/);
            expect(box.className).not.toContain('shadow');
            expect(slot.querySelector('p')!.className).toContain('text-secondary');
        }
        expect(slots.filter((s) => s.getAttribute('data-kind') === 'blank')).toHaveLength(2);
    });

    it('draws a photo with no file as the quiet tile, and names the photo that fails to load', () => {
        const other: RecapPhoto = { ...R.poster!.photos[1], media_url: '' };
        const tiles = monthTiles([{ month: 3, photo: PHOTO }, { month: 4, photo: other }], { from: 1, to: 12 });
        const onPhotoError = vi.fn();
        const { container } = render(<TwelveMonths {...FOOT} tiles={tiles} weekly={R.poster!.weekly} onPhotoError={onPhotoError} />);
        const slots = within(root(container)).getAllByTestId('poster-month');
        expect(slots[3].getAttribute('data-kind')).toBe('paper');
        expect(slots[3].querySelector('img')).toBeNull();
        expect(within(slots[3]).getByTestId('poster-month-box').className).toContain('bg-recap-letter');
        fireEvent.error(within(slots[2]).getByTestId('poster-photo'));
        expect(onPhotoError).toHaveBeenCalledWith(PHOTO);
    });

    it('draws each photo from its soft bitmap when given', () => {
        const tiles = monthTiles([{ month: 3, photo: PHOTO }], { from: 1, to: 12 });
        const { container } = render(<TwelveMonths {...FOOT} soft srcOf={() => 'data:image/jpeg;base64,SOFT'} tiles={tiles} weekly={R.poster!.weekly} />);
        expect(within(root(container)).getByTestId('poster-photo')).toHaveAttribute('src', 'data:image/jpeg;base64,SOFT');
    });
});
