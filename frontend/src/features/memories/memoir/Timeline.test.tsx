import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../__tests__/mocks/server';
import i18n from '../../../i18n';

vi.mock('../../../utils/clientLog', () => ({ clientLog: vi.fn() }));
vi.mock('../../../shell/openChat', () => ({ openChat: vi.fn() }));
vi.mock('../api', async (importOriginal) => {
    const real = await importOriginal<typeof import('../api')>();
    return { ...real, fetchTimelineMonths: vi.fn(), fetchTimelineMonth: vi.fn(), fetchFirstMeet: vi.fn(), fetchDay: vi.fn() };
});
import { clientLog } from '../../../utils/clientLog';
import { openChat } from '../../../shell/openChat';
import { fetchDay, fetchFirstMeet, fetchTimelineMonth, fetchTimelineMonths } from '../api';
import { firstMeet } from '../thenNow/__fixtures__';
import { dayPayload } from '../day/__fixtures__';
import { MEMBER_PATH, memoryMessage } from '../__fixtures__/memories';
import { NicknameProvider } from '../shared/useNickname';
import type { TimelineMonthPayload, TimelineMonthsPayload } from '../types';
import { Timeline } from './Timeline';

beforeAll(async () => { await i18n.changeLanguage('ja'); });

const MONTHS: TimelineMonthsPayload = {
    months: [
        { month: '2024-10', count: 12 },
        { month: '2024-11', count: 0 },
        { month: '2024-12', count: 37 },
    ],
};

function monthPayload(month: string, over: Partial<TimelineMonthPayload> = {}): TimelineMonthPayload {
    return {
        month,
        count: 37,
        avatar_url: '/api/content/media/avatar-dec.jpg',
        photos: [1, 2, 3].map((n) => memoryMessage({
            id: 100 + n, type: 'picture', text: null, ts: `2024-12-0${n}T03:00:00Z`,
            media_url: `/api/content/media/p${n}.jpg`, media_file: `messages/x/picture/${n}.jpg`,
        })),
        hero: 0,
        messages: {
            top: memoryMessage({ id: 7, text: 'ずっと%%%に伝えたかったこと' }),
            late: memoryMessage({ id: 8, ts: '2024-12-05T15:30:00Z', text: 'おやすみ🌙' }),
            nickname: null,
        },
        milestones: [
            { key: 'anniv.y1', date: '2024-12-10', foil: false },
            { key: 'first.nickname', date: '2024-12-20', foil: true },
        ],
        ...over,
    };
}

beforeEach(() => {
    server.use(http.get('/api/transcription/:service/:id', () => new HttpResponse(null, { status: 404 })));
    vi.mocked(clientLog).mockClear();
    vi.mocked(openChat).mockClear();
    vi.mocked(fetchTimelineMonths).mockReset().mockResolvedValue(MONTHS);
    vi.mocked(fetchTimelineMonth).mockReset().mockImplementation(async (_s, _m, month) => monthPayload(month));
    vi.mocked(fetchFirstMeet).mockReset().mockResolvedValue(firstMeet());
    vi.mocked(fetchDay).mockReset().mockResolvedValue(dayPayload());
});

function renderTimeline() {
    return render(
        <NicknameProvider nickname="みーぱん">
            <Timeline service="hinatazaka46" memberPath={MEMBER_PATH} name="空野 ひかり" />
        </NicknameProvider>,
    );
}

describe('Timeline', () => {
    it('starts at the newest month with her avatar then, the serif month label and one number', async () => {
        renderTimeline();
        await waitFor(() => expect(vi.mocked(fetchTimelineMonth).mock.calls[0]?.slice(0, 3)).toEqual(['hinatazaka46', MEMBER_PATH, '2024-12']));
        const heading = await screen.findByRole('heading', { name: '2024年12月' });
        expect(heading).toHaveClass('font-display');
        expect(await screen.findByText('37 件')).toBeInTheDocument();
        expect(screen.getByRole('img', { name: '空野 ひかり' })).toHaveAttribute('src', '/api/content/avatar/avatar-dec.jpg?w=64');
        expect(screen.getByRole('slider')).toHaveAttribute('aria-valuetext', '2024年12月');
    });

    it('shows the labelled word slots and leaves out an empty one', async () => {
        renderTimeline();
        const top = await screen.findByTestId('timeline-slot-top');
        expect(top).toHaveTextContent('この月の一通');
        expect(top).toHaveTextContent('ずっとみーぱんに伝えたかったこと');
        expect(screen.getByTestId('timeline-slot-late')).toHaveTextContent('夜ふけの一通');
        expect(screen.queryByTestId('timeline-slot-nickname')).not.toBeInTheDocument();
        expect(screen.queryByText('名前を呼んでくれた一通')).not.toBeInTheDocument();
        await userEvent.click(within(top).getByRole('button', { name: 'トークで見る' }));
        expect(vi.mocked(openChat)).toHaveBeenCalledWith(expect.objectContaining({ path: MEMBER_PATH, message_id: 7 }));
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('memories_jump', { target: 'timeline', has_target: true });
    });

    it('a word slot\'s still opens the media viewer, with the jump to her chat', async () => {
        vi.mocked(fetchTimelineMonth).mockImplementation(async (_s, _m, month) => monthPayload(month, {
            photos: [],
            hero: null,
            messages: {
                top: memoryMessage({
                    id: 9, type: 'picture', text: null, caption: 'きれい🌸',
                    media_url: '/api/content/media/slot.jpg', media_file: 'messages/x/picture/9.jpg',
                }),
                late: memoryMessage({ id: 8, text: 'おやすみ🌙' }),
                nickname: null,
            },
        }));
        renderTimeline();
        const top = await screen.findByTestId('timeline-slot-top');
        expect(within(screen.getByTestId('timeline-slot-late')).queryByRole('button', { name: '写真を開く' })).toBeNull();
        await userEvent.click(within(top).getByRole('button', { name: '写真を開く' }));
        const viewer = await screen.findByRole('dialog');
        expect(viewer.querySelector('img')).toHaveAttribute('src', '/api/content/media/slot.jpg');
        await userEvent.click(within(viewer).getByText('トークで見る'));
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(vi.mocked(openChat)).toHaveBeenCalledWith(expect.objectContaining({ message_id: 9 }));
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('memories_jump', { target: 'timeline', has_target: true });
    });

    it('lists the month milestones, a foil one with the foil sheen', async () => {
        renderTimeline();
        const list = await screen.findByRole('list', { name: 'この月のできごと' });
        const chips = within(list).getAllByRole('listitem');
        expect(chips).toHaveLength(2);
        expect(chips[0]).toHaveTextContent('1年目の記念日');
        expect(chips[0]).not.toHaveClass('bg-memories-foil');
        expect(chips[1]).toHaveClass('bg-memories-foil');
    });

    it('opens the media viewer at a clicked photo, with the jump to her chat', async () => {
        renderTimeline();
        const strip = await screen.findByTestId('timeline-photos');
        const photos = within(strip).getAllByRole('button');
        expect(photos).toHaveLength(3);
        await userEvent.click(photos[1]);
        const viewer = await screen.findByRole('dialog');
        expect(within(viewer).getByText('2 / 3')).toBeInTheDocument();
        await userEvent.click(within(viewer).getByText('トークで見る'));
        expect(vi.mocked(openChat)).toHaveBeenCalledWith(expect.objectContaining({ message_id: 102 }));
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('memories_jump', { target: 'timeline', has_target: true });
    });

    it('draws the month\'s hero photo large beside two rows of the others', async () => {
        vi.mocked(fetchTimelineMonth).mockImplementation(async (_s, _m, month) => monthPayload(month, { hero: 2 }));
        renderTimeline();
        const strip = await screen.findByTestId('timeline-photos');
        // stacked at narrow widths, side by side from sm
        expect(strip).toHaveClass('flex-col', 'sm:flex-row');
        const hero = within(strip).getByTestId('timeline-hero');
        expect(hero).toHaveAccessibleName('2024/12/3');
        const grid = within(strip).getByTestId('timeline-photo-grid');
        expect(grid).toHaveClass('grid-rows-2', 'grid-flow-col');
        // jsdom has no layout: lock the intent. Side by side the hero has an explicit square
        // size equal to two tile rows plus the row gap (never w-auto, which drew it 0 px wide).
        const units = (el: HTMLElement, re: RegExp) => Number(re.exec(el.className)?.[1] ?? NaN);
        const heroW = units(hero, /(?:^|\s)sm:w-(\d+)(?:\s|$)/);
        const heroH = units(hero, /(?:^|\s)sm:h-(\d+)(?:\s|$)/);
        const tile = within(grid).getAllByRole('button')[0];
        const tileH = units(tile, /(?:^|\s)h-(\d+)(?:\s|$)/);
        const rowGap = units(grid, /(?:^|\s)gap-y-(\d+)(?:\s|$)/);
        expect(heroW).toBeGreaterThan(0);
        expect(heroW).toBe(heroH);
        expect(heroH).toBe(2 * tileH + rowGap);
        expect(hero.className).not.toMatch(/sm:w-auto/);
        expect(within(grid).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['2024/12/1', '2024/12/2']);
        // the hero opens the viewer at its own place in time order
        await userEvent.click(hero);
        expect(within(await screen.findByRole('dialog')).getByText('3 / 3')).toBeInTheDocument();
    });

    it('without a hero every photo sits in the two-row grid', async () => {
        vi.mocked(fetchTimelineMonth).mockImplementation(async (_s, _m, month) => monthPayload(month, { hero: null }));
        renderTimeline();
        const strip = await screen.findByTestId('timeline-photos');
        expect(within(strip).queryByTestId('timeline-hero')).toBeNull();
        expect(within(within(strip).getByTestId('timeline-photo-grid')).getAllByRole('button')).toHaveLength(3);
    });

    it('fetches the month picked on the rail and drops a month left quickly', async () => {
        renderTimeline();
        await screen.findByRole('heading', { name: '2024年12月' });
        await screen.findByText('37 件');
        vi.mocked(fetchTimelineMonth).mockImplementation((_s, _m, month) => (
            month === '2024-11' ? new Promise(() => {}) : Promise.resolve(monthPayload(month, { count: 12, messages: { top: null, late: null, nickname: null } }))
        ));
        const rail = screen.getByRole('slider');
        fireEvent.keyDown(rail, { key: 'ArrowLeft' });
        expect(await screen.findByRole('heading', { name: '2024年11月' })).toBeInTheDocument();
        await waitFor(() => expect(vi.mocked(fetchTimelineMonth).mock.lastCall?.[2]).toBe('2024-11'));
        const pending = vi.mocked(fetchTimelineMonth).mock.lastCall?.[3] as AbortSignal;
        // while the new month loads, the previous one stays (dimmed), never a blank pane
        expect(screen.getByTestId('timeline-slot-top')).toHaveTextContent('ずっとみーぱんに伝えたかったこと');
        expect(screen.getByTestId('timeline-month-body')).toHaveAttribute('aria-busy', 'true');
        // no month loading status (a photo tile's own compact spinner is not one)
        expect(screen.queryAllByRole('status').filter((el) => !el.closest('[data-testid="memory-thumb"]'))).toEqual([]);
        expect(screen.queryByText('37 件')).not.toBeInTheDocument();
        fireEvent.keyDown(rail, { key: 'ArrowLeft' });
        await waitFor(() => expect(vi.mocked(fetchTimelineMonth).mock.lastCall?.[2]).toBe('2024-10'));
        expect(pending.aborted).toBe(true);
        expect(await screen.findByText('12 件')).toBeInTheDocument();
        expect(screen.queryByTestId('timeline-slot-top')).not.toBeInTheDocument();
    });

    it('never shows a 0 for an empty month', async () => {
        vi.mocked(fetchTimelineMonth).mockImplementation(async (_s, _m, month) => monthPayload(month, {
            count: 0, photos: [], hero: null, messages: { top: null, late: null, nickname: null }, milestones: [],
        }));
        renderTimeline();
        await screen.findByRole('heading', { name: '2024年12月' });
        await waitFor(() => expect(vi.mocked(fetchTimelineMonth)).toHaveBeenCalled());
        await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument());
        expect(screen.queryByText(/(?<!\d)0 件/)).not.toBeInTheDocument();
        expect(screen.queryByTestId('timeline-photos')).not.toBeInTheDocument();
        expect(screen.queryByRole('list', { name: 'この月のできごと' })).not.toBeInTheDocument();
    });

    it('shows a gentle empty state without months', async () => {
        vi.mocked(fetchTimelineMonths).mockResolvedValue({ months: [] });
        renderTimeline();
        expect(await screen.findByText('ここには、月ごとの思い出が並びます')).toBeInTheDocument();
        expect(screen.queryByRole('slider')).not.toBeInTheDocument();
        expect(vi.mocked(fetchTimelineMonth)).not.toHaveBeenCalled();
    });
});

describe('Timeline 初見と今', () => {
    it('puts the 初見と今 pill in the month header and swaps the month for the matched rows', async () => {
        renderTimeline();
        const header = (await screen.findByRole('heading', { name: '2024年12月' })).closest('header') as HTMLElement;
        await screen.findByText('37 件');
        // the old side-by-side toggle and its arbitrary-day comparison are gone
        expect(screen.queryByRole('button', { name: 'ほかの年とならべる' })).toBeNull();
        const pill = within(header).getByRole('button', { name: 'あの頃と今' });
        expect(pill).toHaveAttribute('aria-pressed', 'false');
        await userEvent.click(pill);
        expect(pill).toHaveAttribute('aria-pressed', 'true');
        expect(await screen.findAllByTestId('first-meet-row')).toHaveLength(2);
        expect(screen.queryByTestId('timeline-month-body')).toBeNull();
        expect(vi.mocked(fetchFirstMeet).mock.calls[0]?.[1]).toBe(MEMBER_PATH);
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('memories_toggle', { target: 'then_now', outcome: 'on' });
        await userEvent.click(pill);
        expect(await screen.findByTestId('timeline-month-body')).toBeInTheDocument();
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('memories_toggle', { target: 'then_now', outcome: 'off' });
    });

    it('coming back to the month the comparison was opened on starts untoggled', async () => {
        renderTimeline();
        await screen.findByText('37 件');
        await userEvent.click(screen.getByRole('button', { name: 'あの頃と今' }));
        await screen.findAllByTestId('first-meet-row');
        const rail = screen.getByRole('slider');
        fireEvent.keyDown(rail, { key: 'ArrowLeft' });
        expect(await screen.findByRole('heading', { name: '2024年11月' })).toBeInTheDocument();
        fireEvent.keyDown(rail, { key: 'ArrowRight' });
        expect(await screen.findByRole('heading', { name: '2024年12月' })).toBeInTheDocument();
        expect(await screen.findByTestId('timeline-month-body')).toBeInTheDocument();
        expect(screen.queryByTestId('first-meet-panel')).toBeNull();
        expect(screen.getByRole('button', { name: 'あの頃と今' })).toHaveAttribute('aria-pressed', 'false');
    });
});
