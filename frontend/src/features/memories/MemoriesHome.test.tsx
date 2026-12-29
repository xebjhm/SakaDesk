import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import i18n from '../../i18n';
import { server } from '../../__tests__/mocks/server';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));
vi.mock('./home/HubSlots', async (importOriginal) => {
    const real = await importOriginal<typeof import('./home/HubSlots')>();
    return { ...real, HubSlots: vi.fn(real.HubSlots) };
});
vi.mock('./home/SameTimeLine', () => ({ SameTimeLine: vi.fn(() => <p data-testid="memories-same-time-stub" />) }));
vi.mock('./home/RecapHero', () => ({ RecapHero: () => <div data-testid="memories-recap-hero" /> }));
vi.mock('./api', async (importOriginal) => {
    const real = await importOriginal<typeof import('./api')>();
    return { ...real, fetchHub: vi.fn() };
});
import { clientLog } from '../../utils/clientLog';
import { fetchHub, MemoriesFetchError, MemoriesTimeoutError } from './api';
import { HubSlots } from './home/HubSlots';
import { SameTimeLine } from './home/SameTimeLine';
import { MemoriesHome } from './MemoriesHome';
import type { RecapCardState } from './home/RecapHubCard';
import type { MemoriesRoute } from './MemoriesFeature';
import { hubMoment, hubPayload } from './home/__fixtures__';
import { archiveAway, findCannotRead } from './__fixtures__/archiveAway';
import { REFRESH_WHILE_MAX, REFRESH_WHILE_MS } from './shared/useMemoriesQuery';

beforeAll(async () => { await i18n.changeLanguage('en'); });

let go: ReturnType<typeof vi.fn<(next: MemoriesRoute) => void>>;
let onOpenRecap: ReturnType<typeof vi.fn<(year: number) => void>>;
beforeEach(() => {
    go = vi.fn();
    onOpenRecap = vi.fn();
    vi.mocked(fetchHub).mockReset();
    vi.mocked(clientLog).mockClear();
});

const OPEN: RecapCardState = { kind: 'open', year: 2025, partial: false };

const renderHome = (recap: RecapCardState = OPEN) => render(
    <MemoriesHome service="hinatazaka46" recap={recap} onOpenRecap={onOpenRecap} onRetry={vi.fn()} go={go} />,
);

describe('MemoriesHome (hub board)', () => {
    it('shows the On This Day card from the hub payload and logs the load', async () => {
        vi.mocked(fetchHub).mockResolvedValue(hubPayload());
        renderHome();
        const card = await screen.findByTestId('memories-hub-otd');
        expect(card).toHaveTextContent('2 years ago today');
        expect(card).toHaveTextContent('空野 ひかり');
        expect(screen.getByRole('heading', { name: 'Memories' })).toBeInTheDocument();
        expect(vi.mocked(fetchHub)).toHaveBeenCalledWith('hinatazaka46', expect.any(AbortSignal));
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('memories_load', { target: 'hub', outcome: 'ok', count: 1 });
    });

    it.each([
        ['week', 'This week, 2 years ago'],
        ['first', 'From the early days'],
    ] as const)('uses the %s copy', async (rule, copy) => {
        vi.mocked(fetchHub).mockResolvedValue(hubPayload({ on_this_day: hubMoment({ rule, years_ago: rule === 'first' ? 0 : 2 }) }));
        renderHome();
        const card = await screen.findByTestId('memories-hub-otd');
        expect(card).toHaveTextContent(copy);
        expect(card).not.toHaveTextContent(/today/i);
    });

    it('routes the On This Day card', async () => {
        vi.mocked(fetchHub).mockResolvedValue(hubPayload());
        renderHome();
        await userEvent.click(await screen.findByTestId('memories-hub-otd'));
        expect(go).toHaveBeenCalledWith({ page: 'onThisDay' });
    });

    it('leaves the On This Day card out when there is no moment', async () => {
        vi.mocked(fetchHub).mockResolvedValue(hubPayload({ on_this_day: null }));
        renderHome();
        await screen.findByTestId('memories-hub-countdown');
        expect(screen.queryByTestId('memories-hub-otd')).toBeNull();
    });

    it('shows the entry cards with their counts and routes them', async () => {
        vi.mocked(fetchHub).mockResolvedValue(hubPayload());
        renderHome();
        const album = await screen.findByRole('button', { name: /Album/ });
        await screen.findByText('8,412 photos');
        expect(album).toHaveTextContent('8,412 photos');
        expect(screen.getByRole('button', { name: /Member memories/ })).toHaveTextContent('27 members');
        expect(screen.getByRole('button', { name: /Favorites/ })).toHaveTextContent('96 favorites');
        await userEvent.click(album);
        expect(go).toHaveBeenCalledWith({ page: 'album' });
        await userEvent.click(screen.getByRole('button', { name: /Member memories/ }));
        expect(go).toHaveBeenCalledWith({ page: 'memoir' });
        await userEvent.click(screen.getByRole('button', { name: /Favorites/ }));
        expect(go).toHaveBeenCalledWith({ page: 'favorites' });
    });

    it('hides a zero count, never rendering "0"', async () => {
        vi.mocked(fetchHub).mockResolvedValue(hubPayload({ counts: { album: 0, members: 2, favorites: 0, voices: 0, days: 0 }, countdown: null }));
        renderHome();
        await screen.findByText('2 members');
        const album = screen.getByRole('button', { name: /Album/ });
        expect(album.textContent).not.toMatch(/\d/);
        expect(screen.getByRole('button', { name: /Favorites/ }).textContent).not.toMatch(/\d/);
        expect(screen.getByRole('button', { name: /Voice radio/ }).textContent).not.toMatch(/\d/);
        expect(screen.getByRole('button', { name: /Calendar/ }).textContent).not.toMatch(/\d/);
        expect(screen.getByTestId('memories-home').textContent).not.toMatch(/\b0\b/);
    });

    it('shows the fun-wave cards with their counts and routes them', async () => {
        vi.mocked(fetchHub).mockResolvedValue(hubPayload({ gacha_left: 2 }));
        renderHome();
        await screen.findByText('310 voices');
        expect(screen.getByRole('button', { name: /Voice radio/ })).toHaveTextContent('310 voices');
        expect(screen.getByRole('button', { name: /Calendar/ })).toHaveTextContent('845 days');
        await userEvent.click(screen.getByRole('button', { name: /Voice radio/ }));
        expect(go).toHaveBeenCalledWith({ page: 'radio' });
        await userEvent.click(screen.getByRole('button', { name: /Calendar/ }));
        expect(go).toHaveBeenCalledWith({ page: 'calendar' });
    });

    it('formats large fun-wave counts like the core counts (1,234)', async () => {
        vi.mocked(fetchHub).mockResolvedValue(hubPayload({ counts: { album: 8412, members: 27, favorites: 96, voices: 1234, days: 2048 } }));
        renderHome();
        expect(await screen.findByText('1,234 voices')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /Calendar/ })).toHaveTextContent('2,048 days');
    });

    it.each([2, 0, null])('parks the gacha card whatever is left today (%s): "Coming soon", nothing to press', async (left) => {
        vi.mocked(fetchHub).mockResolvedValue(hubPayload({ gacha_left: left }));
        renderHome();
        await screen.findByText('310 voices');
        const card = screen.getByTestId('memories-hub-card-gacha');
        expect(card).toHaveAttribute('data-parked', 'true');
        expect(card.tagName).toBe('DIV');
        expect(card).toHaveTextContent('Memory gacha');
        expect(card).toHaveTextContent('Coming soon');
        expect(within(card).getAllByText('Coming soon')).toHaveLength(1);
        const label = screen.getByTestId('memories-hub-card-gacha-label');
        expect(card.contains(label)).toBe(true);
        expect(label).toHaveTextContent('Coming soon');
        expect(label.tagName).toBe('SPAN');
        expect(label).not.toHaveAttribute('tabindex');
        expect(label.closest('button')).toBeNull();
        expect(card.textContent).not.toMatch(/\d/);
        expect(card).not.toHaveTextContent('See you tomorrow');
        expect(card.querySelector('button, a, [tabindex]')).toBeNull();
        expect(screen.queryByRole('button', { name: /Memory gacha/ })).toBeNull();
        await userEvent.click(card);
        expect(go).not.toHaveBeenCalled();
    });

    it('a live card has no corner label', async () => {
        vi.mocked(fetchHub).mockResolvedValue(hubPayload());
        renderHome();
        await screen.findByText('310 voices');
        expect(screen.queryByTestId('memories-hub-card-album-label')).toBeNull();
        expect(screen.getAllByTestId(/^memories-hub-card-.*-label$/)).toHaveLength(1);
    });

    it('Tab never stops on the parked card', async () => {
        vi.mocked(fetchHub).mockResolvedValue(hubPayload());
        renderHome();
        await screen.findByText('310 voices');
        const parked = screen.getByTestId('memories-hub-card-gacha');
        const stops = screen.getAllByRole('button').length + screen.queryAllByRole('link').length;
        for (let i = 0; i < stops + 1; i += 1) {
            await userEvent.tab();
            expect(parked.contains(document.activeElement)).toBe(false);
        }
    });

    it('still opens the recap from its card', async () => {
        vi.mocked(fetchHub).mockResolvedValue(hubPayload());
        renderHome({ kind: 'open', year: 2026, partial: true });
        const recap = screen.getByRole('button', { name: /Year recap/ });
        expect(recap).toHaveTextContent('2026, so far');
        await userEvent.click(recap);
        expect(onOpenRecap).toHaveBeenCalledWith(2026);
    });

    it('shows the countdown, and hides it for null', async () => {
        vi.mocked(fetchHub).mockResolvedValue(hubPayload());
        const { unmount } = renderHome();
        expect(await screen.findByTestId('memories-hub-countdown')).toHaveAccessibleName("12 days until 空野 ひかり's birthday");
        unmount();
        vi.mocked(fetchHub).mockResolvedValue(hubPayload({ countdown: null }));
        renderHome();
        await screen.findByTestId('memories-hub-otd');
        expect(screen.queryByTestId('memories-hub-countdown')).toBeNull();
    });

    it('loads the board again while the backend is still refreshing, so a late countdown appears (D9)', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        try {
            vi.mocked(fetchHub)
                .mockResolvedValueOnce(hubPayload({ countdown: null, refreshing: true }))
                .mockResolvedValue(hubPayload({ refreshing: false }));
            renderHome();
            await screen.findByTestId('memories-hub-otd');
            expect(screen.queryByTestId('memories-hub-countdown')).toBeNull();
            await vi.advanceTimersByTimeAsync(REFRESH_WHILE_MS);
            expect(await screen.findByTestId('memories-hub-countdown')).toBeInTheDocument();
            // The moment stayed on screen during the quiet reload (no loading line).
            expect(screen.getByTestId('memories-hub-otd')).toBeInTheDocument();
            await vi.advanceTimersByTimeAsync(REFRESH_WHILE_MS * 2);
            expect(fetchHub).toHaveBeenCalledTimes(2); // final board: no more reloads
        } finally {
            vi.useRealTimers();
        }
    });

    it('keeps the entry cards usable while the hub loads', () => {
        vi.mocked(fetchHub).mockReturnValue(new Promise(() => {}));
        renderHome();
        expect(within(screen.getByTestId('memories-hub-moment')).getByRole('status')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /Album/ }).textContent).not.toMatch(/\d/);
    });

    it('offers a retry when the hub fails, and loads again', async () => {
        vi.mocked(fetchHub).mockRejectedValueOnce(new MemoriesFetchError(500)).mockResolvedValue(hubPayload());
        renderHome();
        const retry = await screen.findByRole('button', { name: 'Try again' });
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('memories_load', { target: 'hub', outcome: 'error', error_code: 500 });
        // The other cards stay usable.
        expect(screen.getByRole('button', { name: /Album/ })).toBeInTheDocument();
        await userEvent.click(retry);
        expect(await screen.findByTestId('memories-hub-otd')).toBeInTheDocument();
        expect(vi.mocked(fetchHub)).toHaveBeenCalledTimes(2);
    });

    it('while the archive is away (503 rooms_unlisted) shows the quiet could-not-load state in the moment\'s place, never an empty board', async () => {
        vi.mocked(fetchHub).mockRejectedValueOnce(archiveAway()).mockResolvedValue(hubPayload());
        // The recap card is the router's (its own year list), so it is kept out of the figures here.
        renderHome({ kind: 'closed' });
        const retry = await findCannotRead(screen.getByTestId('memories-hub-moment'));
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('memories_load', { target: 'hub', outcome: 'error', error_code: 503 });
        // No figure, no zero line and no countdown claim what an unread archive holds; the cards still open.
        expect(screen.queryByTestId('memories-hub-otd')).toBeNull();
        expect(screen.queryByTestId('memories-hub-countdown')).toBeNull();
        for (const name of [/Album/, /Member memories/, /Favorites/, /Voice radio/, /Calendar/]) {
            expect(screen.getByRole('button', { name }).textContent).not.toMatch(/\d/);
        }
        expect(screen.getByRole('button', { name: /Album/ })).toBeEnabled();
        // The folder is back: Retry reads the board again.
        await userEvent.click(retry);
        expect(await screen.findByTestId('memories-hub-otd')).toBeInTheDocument();
        expect(screen.queryByRole('alert')).toBeNull();
    });

    it('scrolls the whole board (moment and every card) inside the pane, so a short window reaches every card', async () => {
        vi.mocked(fetchHub).mockResolvedValue(hubPayload());
        renderHome();
        await screen.findByTestId('memories-hub-otd');
        const home = screen.getByTestId('memories-home');
        expect(home).toHaveClass('overflow-hidden');
        const board = screen.getByTestId('memories-hub-board');
        // The one scroll container below the title: it may shrink to the pane and scrolls itself.
        expect(board).toHaveClass('min-h-0', 'flex-1', 'overflow-y-auto');
        expect(board.parentElement).toBe(home);
        expect(within(board).getByTestId('memories-hub-otd')).toBeInTheDocument();
        for (const name of [/Album/, /Member memories/, /Favorites/, /Year recap/]) {
            expect(within(board).getByRole('button', { name })).toBeInTheDocument();
        }
        expect(within(board).getByTestId('memories-hub-countdown')).toBeInTheDocument();
        // Nothing inside the board scrolls or clips on its own (one scroll, never a 0-height grid).
        for (const el of board.querySelectorAll('*')) expect(el.className.toString()).not.toMatch(/overflow-y-auto/);
        for (const el of board.children) expect(el.className.toString()).not.toMatch(/\bflex-1\b|min-h-0/);
    });

    it('mounts the wave-4 slots even without an On This Day moment', async () => {
        vi.mocked(HubSlots).mockClear();
        vi.mocked(fetchHub).mockResolvedValue(hubPayload({ on_this_day: null }));
        renderHome();
        await screen.findByTestId('memories-hub-countdown');
        expect(vi.mocked(HubSlots)).toHaveBeenCalled();
        expect(vi.mocked(HubSlots).mock.lastCall?.[0]).toMatchObject({ capsule: null });
        expect(vi.mocked(HubSlots).mock.lastCall?.[0]).not.toHaveProperty('sameTime');
    });

    it('draws the same-time line inside the page header, given the hub\'s moment', async () => {
        vi.mocked(SameTimeLine).mockClear();
        vi.mocked(fetchHub).mockResolvedValue(hubPayload({ on_this_day: null }));
        renderHome();
        await screen.findByTestId('memories-hub-countdown');
        expect(vi.mocked(SameTimeLine).mock.lastCall?.[0]).toMatchObject({ service: 'hinatazaka46', initial: null });
        expect(screen.getByTestId('memories-page-header')).toContainElement(screen.getByTestId('memories-same-time-stub'));
    });

    it('heads the board with the PageHeader: eyebrow, one h1, no Back, the same-time line inside', async () => {
        vi.mocked(fetchHub).mockResolvedValue(hubPayload());
        renderHome();
        await screen.findByText('310 voices');
        expect(screen.getByRole('heading', { level: 1, name: 'Memories' })).toHaveClass('text-memories-home-title');
        expect(screen.getByTestId('memories-eyebrow')).toHaveTextContent('MEMORIES');
        expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
        expect(screen.getByTestId('memories-home')).toHaveAttribute('data-memories-paper');
    });

    it('in the season the hero replaces the recap card; the grid is two columns, three from lg, in the mock’s order', async () => {
        vi.mocked(fetchHub).mockResolvedValue(hubPayload());
        render(<MemoriesHome service="hinatazaka46" recap={{ kind: 'open', year: 2026, partial: false }} recapFirst onOpenRecap={vi.fn()} onRetry={vi.fn()} go={vi.fn()} />);
        await screen.findByText('310 voices');
        expect(screen.getByTestId('memories-recap-hero')).toBeInTheDocument();
        expect(screen.queryByTestId('memories-recap-card')).toBeNull();
        const grid = screen.getByTestId('memories-hub-grid');
        expect(grid).toHaveClass('grid-cols-2', 'lg:grid-cols-3');
        expect(grid).not.toHaveClass('md:grid-cols-3');
        expect(Array.from(grid.querySelectorAll('[data-testid^="memories-hub-card-"]:not([data-testid$="-label"])'), (el) => el.getAttribute('data-testid')))
            .toEqual(['album', 'memoir', 'favorites', 'radio', 'calendar', 'gacha'].map((id) => `memories-hub-card-${id}`));
    });

    it('out of season the recap card stays in the grid after the favourites, with no hero', async () => {
        vi.mocked(fetchHub).mockResolvedValue(hubPayload());
        renderHome();
        await screen.findByText('310 voices');
        expect(screen.queryByTestId('memories-recap-hero')).toBeNull();
        expect(within(screen.getByTestId('memories-hub-grid')).getByTestId('memories-recap-card')).toBeInTheDocument();
    });

    it('puts the On This Day card and the countdown side by side in the today row, above the grid', async () => {
        vi.mocked(fetchHub).mockResolvedValue(hubPayload());
        renderHome();
        const row = await screen.findByTestId('memories-hub-today');
        expect(row).toHaveClass('lg:grid-cols-9');
        expect(within(row).getByTestId('memories-hub-otd')).toBeInTheDocument();
        expect(within(row).getByTestId('memories-hub-countdown')).toBeInTheDocument();
        expect(within(screen.getByTestId('memories-hub-grid')).queryByTestId('memories-hub-countdown')).toBeNull();
    });
});

describe('MemoriesHome loading (L4)', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        // The same-time line (HubSlots) asks once the moment shows; nothing to say here.
        server.use(http.get('/api/memories/:service/same-time', () => new HttpResponse(null, { status: 404 })));
    });
    afterEach(async () => {
        vi.useRealTimers();
        await i18n.changeLanguage('en');
    });

    const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
    const advanceAsync = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    const moment = () => screen.getByTestId('memories-hub-moment');
    const waitLogs = () => vi.mocked(clientLog).mock.calls.filter(([event]) => event === 'ui_wait').map(([, fields]) => fields);

    it('first load: nothing at 199 ms, the card skeleton at 200, slow copy at 3 s, the first-run explanation and a bar at 10 s', () => {
        vi.mocked(fetchHub).mockReturnValue(new Promise(() => {}));
        renderHome();
        // The moment's place is reserved from mount, so the entry cards never move at the reveal.
        expect(moment()).toHaveClass('min-h-48');
        fireEventClick(screen.getByRole('button', { name: /Album/ }));
        expect(go).toHaveBeenLastCalledWith({ page: 'album' });
        advance(199);
        expect(within(moment()).queryByTestId('memories-hub-moment-skeleton')).toBeNull();
        advance(1);
        expect(within(moment()).getByTestId('memories-hub-moment-skeleton')).toBeInTheDocument();
        expect(moment()).toHaveClass('min-h-48');
        go.mockClear();
        fireEventClick(screen.getByRole('button', { name: /Favorites/ }));
        expect(go).toHaveBeenLastCalledWith({ page: 'favorites' });
        advance(2799);
        expect(screen.queryByText('Preparing your memories…')).toBeNull();
        advance(1);
        expect(screen.getByText('Preparing your memories…')).toBeInTheDocument();
        advance(6999);
        expect(screen.queryByText(/building the memories index/)).toBeNull();
        expect(within(moment()).queryByRole('progressbar')).toBeNull();
        advance(1);
        expect(screen.getByText('The first time, building the memories index takes a little while. The cards below already open.')).toBeInTheDocument();
        expect(within(moment()).getByRole('progressbar')).toBeInTheDocument();
        // D-L1: no Cancel; the entry cards below stay usable.
        expect(within(moment()).queryByRole('button')).toBeNull();
        fireEventClick(screen.getByRole('button', { name: /Album/ }));
        expect(go).toHaveBeenCalledWith({ page: 'album' });
    });

    it('first load: a 20 s timeout shows the timeout copy and Retry', async () => {
        vi.mocked(fetchHub)
            .mockImplementationOnce(() => new Promise((_resolve, reject) => { setTimeout(() => reject(new MemoriesTimeoutError()), 20000); }))
            .mockResolvedValue(hubPayload());
        renderHome();
        await advanceAsync(20000);
        expect(screen.getByText('This is taking longer than usual')).toBeInTheDocument();
        const retry = within(moment()).getByRole('button', { name: 'Try again' });
        fireEventClick(retry);
        await advanceAsync(0);
        expect(screen.getByTestId('memories-hub-otd')).toBeInTheDocument();
    });

    it('a refreshing board shows the gathering line at once (role status), and the next final poll removes it', async () => {
        await i18n.changeLanguage('ja');
        let answer: (payload: ReturnType<typeof hubPayload>) => void = () => {};
        vi.mocked(fetchHub)
            .mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }))
            .mockResolvedValue(hubPayload({ refreshing: false }));
        renderHome();
        // The polite region is mounted, empty, before its text arrives (so the line is announced).
        const line = screen.getByTestId('memories-hub-gathering');
        expect(line).toHaveAttribute('role', 'status');
        expect(line).toBeEmptyDOMElement();
        await act(async () => { answer(hubPayload({ refreshing: true })); });
        expect(screen.getByTestId('memories-hub-gathering')).toBe(line);
        expect(line.querySelector('[data-stage="shown"]')).not.toBeNull();
        // One live region only: the line inside is not a second status.
        expect(within(line).queryByRole('status')).toBeNull();
        expect(line.querySelector('[role="status"]')).toBeNull();
        expect(line).toHaveTextContent('思い出を集めています… 新しいカードが順に表示されます。');
        // In the header, under the title, above the board; the board stays on screen.
        expect(screen.getByTestId('memories-page-header')).toContainElement(line);
        expect(screen.getByTestId('memories-hub-otd')).toBeInTheDocument();
        await advanceAsync(REFRESH_WHILE_MS);
        expect(line).toBeEmptyDOMElement();
        expect(waitLogs()).toEqual([]);
    });

    it('drops the gathering line at the poll cap and logs ui_wait timeout once', async () => {
        vi.mocked(fetchHub).mockResolvedValue(hubPayload({ refreshing: true }));
        renderHome();
        await advanceAsync(0);
        expect(screen.getByTestId('memories-hub-gathering')).not.toBeEmptyDOMElement();
        for (let i = 0; i < REFRESH_WHILE_MAX; i += 1) await advanceAsync(REFRESH_WHILE_MS);
        expect(fetchHub).toHaveBeenCalledTimes(REFRESH_WHILE_MAX + 1);
        expect(screen.getByTestId('memories-hub-gathering')).toBeEmptyDOMElement();
        await advanceAsync(REFRESH_WHILE_MS * 2);
        const logs = waitLogs();
        expect(logs).toEqual([{ surface: 'memories_hub', phase: 'timeout', wait_ms: REFRESH_WHILE_MS * REFRESH_WHILE_MAX }]);
        // The board stays usable.
        expect(screen.getByTestId('memories-hub-otd')).toBeInTheDocument();
    });

    it('shows no gathering line for a final board', async () => {
        vi.mocked(fetchHub).mockResolvedValue(hubPayload({ refreshing: false }));
        renderHome();
        await advanceAsync(0);
        expect(screen.getByTestId('memories-hub-otd')).toBeInTheDocument();
        expect(screen.getByTestId('memories-hub-gathering')).toBeEmptyDOMElement();
        expect(moment()).not.toHaveClass('min-h-48');
    });

    it('a failed quiet reload drops the line without a timeout breadcrumb (its error is logged)', async () => {
        vi.mocked(fetchHub)
            .mockResolvedValueOnce(hubPayload({ refreshing: true }))
            .mockRejectedValue(new MemoriesFetchError(500));
        renderHome();
        await advanceAsync(0);
        expect(screen.getByTestId('memories-hub-gathering')).not.toBeEmptyDOMElement();
        await advanceAsync(REFRESH_WHILE_MS);
        expect(screen.getByTestId('memories-hub-gathering')).toBeEmptyDOMElement();
        expect(waitLogs()).toEqual([]);
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('memories_load', { target: 'hub', outcome: 'error', error_code: 500 });
        expect(screen.getByTestId('memories-hub-otd')).toBeInTheDocument();
    });
});

/** A synchronous click (userEvent waits on timers, which are fake here). */
function fireEventClick(el: HTMLElement) {
    act(() => { el.click(); });
}
