import { describe, it, expect, afterEach, beforeAll, beforeEach, vi } from 'vitest';
import { StrictMode } from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../__tests__/mocks/server';
import { memoriesCapsuleEmpty } from '../../__tests__/mocks/handlers';
import i18n from '../../i18n';
import { SERVICE_FEATURES, getAvailableFeatures } from '../../config/features';
import { MemoriesFeature } from './MemoriesFeature';
import { useAppStore } from '../../store/appStore';
import { hubPayload } from './home/__fixtures__';
import type { RecapPersonal } from './recap/personal/api';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));
import { clientLog } from '../../utils/clientLog';
// The real client, wrapped so a test can make one poll come back `skipped` (the years) or count
// the recap pages mounted (each mounted entry reads its member list once).
vi.mock('./recap/api', async (importOriginal) => {
    const real = await importOriginal<typeof import('./recap/api')>();
    return { ...real, fetchRecapYears: vi.fn(real.fetchRecapYears), fetchRecapMembers: vi.fn(real.fetchRecapMembers) };
});
import { fetchRecapMembers, fetchRecapYears } from './recap/api';
// The real entry, wrapped so a test can read the props the router gives it.
vi.mock('./recap/RecapEntry', async (importOriginal) => {
    const real = await importOriginal<typeof import('./recap/RecapEntry')>();
    return { ...real, RecapEntry: vi.fn(real.RecapEntry) };
});
import { RecapEntry } from './recap/RecapEntry';
// The real hero, wrapped so a test can read the recap state the router computed.
vi.mock('./home/RecapHero', async (importOriginal) => {
    const real = await importOriginal<typeof import('./home/RecapHero')>();
    return { ...real, RecapHero: vi.fn(real.RecapHero) };
});
import { RecapHero } from './home/RecapHero';
// The calm wait before the quiet re-read of the recap years is 0 here, so a read that fails twice
// shows its failed state at once (its length is pinned in MemoriesFeature.quietReread.test.tsx).
vi.mock('./shared/useMemoriesQuery', async (importOriginal) => ({
    ...await importOriginal<typeof import('./shared/useMemoriesQuery')>(), REFRESH_WHILE_MS: 0,
}));

beforeAll(async () => { await i18n.changeLanguage('en'); });
let shelf: number[] | null = [2025];
let membersYears: number[] = [];
beforeEach(() => {
    shelf = [2025];
    membersYears = [];
    // Day views and On This Day read the fan's capsule notes (none here).
    server.use(...memoriesCapsuleEmpty);
    server.use(
        http.get('/api/memories/:service/on-this-day', ({ request }) => (
            HttpResponse.json({ month_day: new URL(request.url).searchParams.get('date'), years: [] })
        )),
        // The album page (C9) loads its list, months and ribbon.
        http.get('/api/memories/:service/album/members', () => HttpResponse.json({ total: 0, members: [] })),
        http.get('/api/memories/:service/album/months', () => HttpResponse.json({ months: [] })),
        http.get('/api/memories/:service/album/colors', () => HttpResponse.json({ colors: {} })),
        // The favorites page (C10) loads its board.
        http.get('/api/memories/:service/favorites', () => HttpResponse.json({ total: 0, members: [], items: [] })),
        // The hub board (C13) loads its moment, counts and countdown.
        http.get('/api/memories/:service/hub', () => HttpResponse.json(hubPayload())),
        // The radio page (F9) loads its member list and the first program.
        http.get('/api/memories/:service/radio/members', () => HttpResponse.json({ total_seconds: null, members: [] })),
        http.get('/api/memories/:service/radio/program', () => HttpResponse.json({ program: 'oyasumi', programs: [], years: [], tracks: [] })),
        // The calendar album (F11) loads its months, the month and the member filter; the day page its day.
        http.get('/api/memories/:service/calendar/months', () => HttpResponse.json({ months: ['2024-09'] })),
        http.get('/api/memories/:service/calendar/:month', ({ params }) => HttpResponse.json({
            month: params.month,
            days: [{ date: `${String(params.month)}-14`, members: 2, photo: null, photo_rule: null }],
        })),
        http.get('/api/memories/:service/day', () => HttpResponse.json({ date: '2024-09-14', members: [], messages: [] })),
        // The memoir page (C11) loads its member list.
        http.get('/api/memories/:service/memoir/members', () => HttpResponse.json({ members: [] })),
        http.get('/api/memories/:service/recap/years', () => (
            shelf ? HttpResponse.json({ years: shelf }) : HttpResponse.json({ detail: 'x' }, { status: 500 })
        )),
        http.get('/api/memories/:service/recap/:year/members', ({ params }) => {
            membersYears.push(Number(params.year));
            return HttpResponse.json({
                year: Number(params.year), phase: 'partial', members: [],
                opening: { star_order: [], first_message: null, oyasumi_total: null },
            });
        }),
    );
});
afterEach(() => { vi.useRealTimers(); });

/** Freeze the clock at a JST wall-clock instant (only `Date`, so msw and user-event keep their timers). */
const at = (iso: string) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(`${iso}+09:00`));
};

describe('Memories feature', () => {
    it('is offered for every service', () => {
        for (const service of [...Object.keys(SERVICE_FEATURES), 'someunknown']) {
            expect(getAvailableFeatures(service).map(f => f.id)).toContain('memories');
        }
    });

    it('opens on the home hub with the recap card', async () => {
        // Out of the recap season: the recap is a card in the grid (in the season the hero replaces it).
        at('2026-11-10T12:00:00');
        render(<MemoriesFeature service="hinatazaka46" />);
        expect(screen.getByTestId('memories-home')).toBeInTheDocument();
        expect(await screen.findByRole('button', { name: /Year recap/ })).toBeInTheDocument();
    });

    it('switches to the recap page when the recap card is clicked', async () => {
        // Out of the recap season: the recap is a card in the grid (in the season the hero replaces it).
        at('2026-11-10T12:00:00');
        render(<MemoriesFeature service="hinatazaka46" />);
        await userEvent.click(await screen.findByRole('button', { name: /Year recap/ }));
        expect(screen.getByTestId('recap-entry')).toBeInTheDocument();
        expect(screen.queryByTestId('memories-home')).toBeNull();
    });

    it.each([
        [/Album/, 'memories-page-album'],
        [/Member memories/, 'memories-page-memoir'],
        [/Favorites/, 'memories-page-favorites'],
    ])('a hub card (%s) lands on its page', async (name, testId) => {
        render(<MemoriesFeature service="hinatazaka46" />);
        await userEvent.click(await screen.findByRole('button', { name }));
        expect(screen.getByTestId(testId)).toBeInTheDocument();
        expect(screen.queryByTestId('memories-home')).toBeNull();
    });

    it('the On This Day card lands on the On This Day page', async () => {
        render(<MemoriesFeature service="hinatazaka46" />);
        await userEvent.click(await screen.findByTestId('memories-hub-otd'));
        expect(screen.getByTestId('memories-page-onThisDay')).toBeInTheDocument();
    });

    it('a recap route with personal opens the entry with openPersonal', async () => {
        render(<MemoriesFeature service="hinatazaka46" initialRoute={{ page: 'recap', year: 2026, personal: true }} />);
        await waitFor(() => expect(vi.mocked(RecapEntry).mock.lastCall?.[0]).toMatchObject({ year: 2026, openPersonal: true }));
        expect(screen.getByTestId('recap-entry')).toBeInTheDocument();
    });

    it('a recap route without personal opens the entry without it', async () => {
        render(<MemoriesFeature service="hinatazaka46" initialRoute={{ page: 'recap', year: 2026 }} />);
        await waitFor(() => expect(vi.mocked(RecapEntry).mock.lastCall?.[0]).toMatchObject({ year: 2026, openPersonal: false }));
        expect(screen.getByTestId('recap-entry')).toBeInTheDocument();
    });

    it('resets to home when the service changes', async () => {
        // Out of the recap season: the recap is a card in the grid (in the season the hero replaces it).
        at('2026-11-10T12:00:00');
        const { rerender } = render(<MemoriesFeature service="hinatazaka46" />);
        await userEvent.click(await screen.findByRole('button', { name: /Year recap/ }));
        expect(screen.getByTestId('recap-entry')).toBeInTheDocument();
        rerender(<MemoriesFeature service="sakurazaka46" />);
        expect(screen.getByTestId('memories-home')).toBeInTheDocument();
    });

    describe('core pages', () => {
        const PAGES = [
            { route: { page: 'onThisDay', monthDay: '09-14' }, testId: 'memories-page-onThisDay', title: 'On this day, years ago' },
            { route: { page: 'album', memberPath: 'x' }, testId: 'memories-page-album', title: 'Album' },
            { route: { page: 'memoir', tab: 'binder' }, testId: 'memories-page-memoir', title: 'Member memories' },
            { route: { page: 'favorites' }, testId: 'memories-page-favorites', title: 'Favorites' },
            { route: { page: 'radio' }, testId: 'memories-page-radio', title: 'Voice radio' },
        ] as const;

        it.each(PAGES)('opens the $route.page page with its header and returns home', async ({ route, testId, title }) => {
            vi.mocked(clientLog).mockClear();
            render(<MemoriesFeature service="hinatazaka46" initialRoute={route} />);
            const page = screen.getByTestId(testId);
            expect(page).toHaveAttribute('data-service', 'hinatazaka46');
            expect(screen.getByRole('heading', { name: title })).toBeInTheDocument();
            expect(screen.queryByTestId('memories-home')).toBeNull();
            await userEvent.click(screen.getByRole('button', { name: 'Back' }));
            expect(screen.getByTestId('memories-home')).toBeInTheDocument();
            expect(vi.mocked(clientLog)).toHaveBeenCalledWith('memories_page', { target: 'home' });
        });

        it('logs the page it opens on from a deep link', () => {
            vi.mocked(clientLog).mockClear();
            render(<MemoriesFeature service="hinatazaka46" initialRoute={{ page: 'album' }} />);
            expect(vi.mocked(clientLog)).toHaveBeenCalledWith('memories_page', { target: 'album' });
        });

        it('opens the hub for the parked gacha route and logs the skip, never the page', async () => {
            vi.mocked(clientLog).mockClear();
            render(<MemoriesFeature service="hinatazaka46" initialRoute={{ page: 'gacha' }} />);
            expect(await screen.findByTestId('memories-home')).toBeInTheDocument();
            expect(screen.queryByTestId('memories-page-gacha')).toBeNull();
            expect(vi.mocked(clientLog)).toHaveBeenCalledWith('memories_skip', expect.objectContaining({ target: 'gacha', reason: 'page_parked' }));
            expect(vi.mocked(clientLog)).not.toHaveBeenCalledWith('memories_page', { target: 'gacha' });
        });

        it('stays home after switching service and back', () => {
            const { rerender } = render(<MemoriesFeature service="hinatazaka46" initialRoute={{ page: 'favorites' }} />);
            rerender(<MemoriesFeature service="sakurazaka46" initialRoute={{ page: 'favorites' }} />);
            rerender(<MemoriesFeature service="hinatazaka46" initialRoute={{ page: 'favorites' }} />);
            expect(screen.getByTestId('memories-home')).toBeInTheDocument();
            expect(screen.queryByTestId('memories-page-favorites')).toBeNull();
        });

        it.each(PAGES)('resets the $route.page page to home when the service changes', ({ route, testId }) => {
            const { rerender } = render(<MemoriesFeature service="hinatazaka46" initialRoute={route} />);
            expect(screen.getByTestId(testId)).toBeInTheDocument();
            rerender(<MemoriesFeature service="sakurazaka46" initialRoute={route} />);
            expect(screen.getByTestId('memories-home')).toBeInTheDocument();
            expect(screen.queryByTestId(testId)).toBeNull();
        });
    });

    it('a deep link to the radio logs its snake_case page code', () => {
        vi.mocked(clientLog).mockClear();
        render(<MemoriesFeature service="hinatazaka46" initialRoute={{ page: 'radio' }} />);
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('memories_page', { target: 'radio' });
    });

    describe('fun-wave routes', () => {
        const FUN = [
            { route: { page: 'calendar', month: '2024-09' }, testId: 'memories-page-calendar', title: 'Calendar', code: 'calendar' },
            // JST midnight on Jan 1: a title formatted in UTC would read "Dec 31, 2023".
            { route: { page: 'day', date: '2024-01-01' }, testId: 'memories-page-day', title: 'Jan 1, 2024', code: 'day' },
        ] as const;

        it.each(FUN)('opens the $route.page page, logs its snake_case code and returns home', async ({ route, testId, title, code }) => {
            vi.mocked(clientLog).mockClear();
            render(<MemoriesFeature service="hinatazaka46" initialRoute={route} />);
            expect(screen.getByTestId(testId)).toHaveAttribute('data-service', 'hinatazaka46');
            expect(screen.getByRole('heading', { name: title })).toBeInTheDocument();
            expect(vi.mocked(clientLog)).toHaveBeenCalledWith('memories_page', { target: code });
            await userEvent.click(screen.getByRole('button', { name: 'Back' }));
            expect(screen.getByTestId('memories-home')).toBeInTheDocument();
        });

        it.each(FUN)('resets the $route.page page to home when the service changes', ({ route, testId }) => {
            const { rerender } = render(<MemoriesFeature service="hinatazaka46" initialRoute={route} />);
            expect(screen.getByTestId(testId)).toBeInTheDocument();
            rerender(<MemoriesFeature service="sakurazaka46" initialRoute={route} />);
            expect(screen.getByTestId('memories-home')).toBeInTheDocument();
            expect(screen.queryByTestId(testId)).toBeNull();
        });

        it('a day opened from the calendar goes back to the calendar', async () => {
            render(<MemoriesFeature service="hinatazaka46" initialRoute={{ page: 'day', date: '2024-09-14', from: 'calendar' }} />);
            await userEvent.click(screen.getByRole('button', { name: 'Back' }));
            expect(screen.getByTestId('memories-page-calendar')).toBeInTheDocument();
            // ... on the month the day belongs to.
            expect(await screen.findByRole('button', { name: /September 2024/ })).toBeInTheDocument();
        });

        it('the calendar member filter survives a day round trip', async () => {
            const asked: (string | null)[] = [];
            server.use(
                http.get('/api/memories/:service/calendar/:month', ({ params, request }) => {
                    if (params.month === 'months') return HttpResponse.json({ months: ['2024-09'] });
                    asked.push(new URL(request.url).searchParams.get('member'));
                    return HttpResponse.json({
                        month: params.month,
                        days: [{ date: `${String(params.month)}-14`, members: 1, photo: null, photo_rule: null }],
                    });
                }),
            );
            const dayMembers: (string | null)[] = [];
            server.use(http.get('/api/memories/:service/day', ({ request }) => {
                dayMembers.push(new URL(request.url).searchParams.get('member'));
                return HttpResponse.json({ date: '2024-09-14', members: [], messages: [] });
            }));
            render(<MemoriesFeature service="hinatazaka46" initialRoute={{ page: 'calendar', month: '2024-09', memberPath: 'x/y' }} />);
            await userEvent.click(await within(await screen.findByTestId('calendar-cell-2024-09-14')).findByRole('button'));
            await waitFor(() => expect(dayMembers).toEqual(['x/y']));
            await userEvent.click(screen.getByRole('button', { name: 'Back' }));
            await screen.findByTestId('calendar-cell-2024-09-14');
            await waitFor(() => expect(asked).toEqual(['x/y', 'x/y']));
        });

        it('a calendar day opens the day page and logs the day page code', async () => {
            vi.mocked(clientLog).mockClear();
            render(<MemoriesFeature service="hinatazaka46" initialRoute={{ page: 'calendar', month: '2024-09' }} />);
            const cell = await screen.findByTestId('calendar-cell-2024-09-14');
            await userEvent.click(await within(cell).findByRole('button'));
            expect(screen.getByTestId('memories-page-day')).toBeInTheDocument();
            expect(vi.mocked(clientLog)).toHaveBeenCalledWith('memories_page', { target: 'day' });
            expect(screen.getByTestId('day-view')).toBeInTheDocument();
        });

        it('the memoir accepts the day24 tab and draws her day', async () => {
            server.use(
                http.get('/api/memories/:service/memoir', () => HttpResponse.json({
                    member_path: 'x', name: '空野 ひかり', avatar_url: null, graduated: false,
                    chips: { subscription_days: null, nickname_count: null, voice_seconds: null },
                })),
                http.get('/api/memories/:service/memoir/day24', () => HttpResponse.json({ slots: [] })),
            );
            render(<MemoriesFeature service="hinatazaka46" initialRoute={{ page: 'memoir', memberPath: 'x', tab: 'day24' }} />);
            expect(await screen.findByTestId('memories-day24')).toBeInTheDocument();
            expect(await screen.findByRole('button', { name: 'Her 24 hours' })).toBeInTheDocument();
        });
    });

    describe('year-end unlocks (JST)', () => {
        it.each([
            ['2026-11-30T23:59:00', [2024, 2025], false],
            ['2026-12-01T00:00:00', [2025], true],
            ['2027-01-31T23:59:00', [2026], true],
            ['2027-02-01T00:00:00', [2026], false],
        ] as const)('at %s JST with the shelf %j the recap hero leads the hub: %s', async (instant, years, hero) => {
            at(instant);
            shelf = [...years];
            render(<MemoriesFeature service="hinatazaka46" />);
            if (hero) {
                await screen.findByRole('button', { name: 'Start the recap' });
                expect(screen.getByTestId('memories-recap-hero')).toBeInTheDocument();
                expect(screen.queryByTestId('memories-recap-card')).toBeNull();
            } else {
                await screen.findByRole('button', { name: /Year recap/ });
                expect(screen.getByTestId('memories-recap-card')).toBeInTheDocument();
                expect(screen.queryByTestId('memories-recap-hero')).toBeNull();
            }
        });

        it('in the season with nothing to open, the closed card does not lead', async () => {
            at('2027-01-10T12:00:00');
            shelf = [];
            render(<MemoriesFeature service="hinatazaka46" />);
            await screen.findByTestId('memories-recap-closed');
            expect(screen.getByTestId('memories-recap-card')).toBeInTheDocument();
            expect(screen.queryByTestId('memories-recap-hero')).toBeNull();
        });

        it('in the season, while the shelf is still loading, the quiet card stays in the grid', async () => {
            at('2026-12-10T12:00:00');
            server.use(http.get('/api/memories/:service/recap/years', () => new Promise<never>(() => {})));
            render(<MemoriesFeature service="hinatazaka46" />);
            const loading = await screen.findByTestId('memories-recap-loading');
            expect(within(screen.getByTestId('memories-hub-grid')).getByTestId('memories-recap-card')).toContainElement(loading);
            expect(screen.queryByTestId('memories-recap-hero')).toBeNull();
        });

        it('in the season, when the shelf failed, the quiet card stays in the grid with its retry', async () => {
            at('2026-12-10T12:00:00');
            shelf = null;
            render(<MemoriesFeature service="hinatazaka46" />);
            const failed = await screen.findByTestId('memories-recap-failed');
            expect(within(screen.getByTestId('memories-hub-grid')).getByTestId('memories-recap-card')).toContainElement(failed);
            expect(within(failed).getByRole('button', { name: i18n.t('common.retry') })).toBeInTheDocument();
            expect(screen.queryByTestId('memories-recap-hero')).toBeNull();
        });

        it('before Dec 1 opens the newest past year on the shelf', async () => {
            at('2026-11-30T23:59:00');
            shelf = [2024, 2025];
            render(<MemoriesFeature service="hinatazaka46" />);
            const card = await screen.findByRole('button', { name: /Year recap/ });
            await waitFor(() => expect(card).toHaveTextContent('2025'));
            await userEvent.click(card);
            await waitFor(() => expect(membersYears).toEqual([2025]));
            // The chooser offers the shelf only: the current year is still closed.
            expect(screen.getByRole('button', { name: 'Next year' }).parentElement).toHaveClass('invisible');
        });

        it('before Dec 1 with no past year shows a gentle "opens on 12/1" card, never a 0', async () => {
            at('2026-11-10T12:00:00');
            shelf = [];
            render(<MemoriesFeature service="hinatazaka46" />);
            expect(await screen.findByText('Opens here on December 1.')).toBeInTheDocument();
            expect(screen.queryByTestId('memories-recap-loading')).toBeNull();
            expect(screen.queryByTestId('memories-recap-failed')).toBeNull();
            expect(screen.queryByRole('button', { name: /Year recap/ })).toBeNull();
            expect(screen.getByTestId('memories-home').textContent).not.toMatch(/\b0\b/);
        });

        it('from Dec 1 the router gives the hero the current year as still running (partial), and Start opens it', async () => {
            at('2026-12-01T00:00:00');
            shelf = [];
            render(<MemoriesFeature service="hinatazaka46" />);
            // In the season the hero opens it: the year as its figure, the eyebrow says until when.
            const start = await screen.findByRole('button', { name: 'Start the recap' });
            const hero = screen.getByTestId('memories-recap-hero');
            expect(hero.querySelector('[data-figure-numeral]')).toHaveTextContent('2026');
            expect(hero).toHaveTextContent('Year recap · until January 31');
            expect(vi.mocked(RecapHero).mock.lastCall?.[0].recap).toEqual({ kind: 'open', year: 2026, partial: true });
            await userEvent.click(start);
            await waitFor(() => expect(membersYears).toEqual([2026]));
        });

        it('from Jan 1 the router gives the hero the year just ended as finished (not partial), and Start opens it', async () => {
            at('2027-01-01T00:00:00');
            shelf = [2025, 2026];
            render(<MemoriesFeature service="hinatazaka46" />);
            const start = await screen.findByRole('button', { name: 'Start the recap' });
            expect(screen.getByTestId('memories-recap-hero').querySelector('[data-figure-numeral]')).toHaveTextContent('2026');
            expect(vi.mocked(RecapHero).mock.lastCall?.[0].recap).toEqual({ kind: 'open', year: 2026, partial: false });
            await userEvent.click(start);
            await waitFor(() => expect(membersYears).toEqual([2026]));
        });

        it('while the shelf loads shows a neutral card with no year to open', async () => {
            at('2026-11-30T12:00:00');
            shelf = [2023];
            let release: () => void = () => {};
            const gate = new Promise<void>((r) => { release = r; });
            server.use(http.get('/api/memories/:service/recap/years', async () => {
                await gate;
                return HttpResponse.json({ years: shelf });
            }));
            render(<MemoriesFeature service="hinatazaka46" />);
            const loading = screen.getByTestId('memories-recap-loading');
            // A fast shelf never flashes: the loading face stays neutral for the 200 ms reveal.
            expect(loading).not.toHaveTextContent('Loading');
            await act(async () => { await new Promise((r) => setTimeout(r, 200)); });
            expect(loading).toHaveTextContent('Loading');
            // The shared Spinner (L7): a labelled status whose glyph stands still under reduced motion.
            const spinner = within(loading).getByRole('status', { name: i18n.t('common.loading') });
            expect(spinner.querySelector('svg')).toHaveClass('motion-reduce:animate-none');
            // The recap card is not clickable (the hub's other cards are, C13).
            expect(screen.queryByRole('button', { name: /Year recap/ })).toBeNull();
            expect(screen.getByTestId('memories-home').textContent).not.toMatch(/20\d\d/);
            release();
            // The shelf's newest year (not the default 2025) is what opens.
            const card = await screen.findByRole('button', { name: /Year recap/ });
            expect(card).toHaveTextContent('2023');
            expect(screen.queryByTestId('memories-recap-loading')).toBeNull();
        });

        it('when the shelf poll is skipped shows a retry and logs it, never an endless spinner', async () => {
            at('2026-11-10T12:00:00');
            vi.mocked(clientLog).mockClear();
            // Skipped twice: the first read and its quiet re-read.
            vi.mocked(fetchRecapYears).mockResolvedValueOnce({ status: 'skipped' }).mockResolvedValueOnce({ status: 'skipped' });
            render(<MemoriesFeature service="hinatazaka46" />);
            expect(await screen.findByTestId('memories-recap-failed')).toBeInTheDocument();
            expect(screen.queryByTestId('memories-recap-loading')).toBeNull();
            expect(vi.mocked(clientLog)).toHaveBeenCalledWith('recap_load', { target: 'years', outcome: 'skipped', attempt: 0 });
            expect(vi.mocked(clientLog)).toHaveBeenCalledWith('recap_load', { target: 'years', outcome: 'skipped', attempt: 1 });
            await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
            expect(await screen.findByRole('button', { name: /Year recap/ })).toHaveTextContent('2025');
        });

        // Retry pressed with the keyboard is replaced by what the read brings: focus goes on to the
        // control that takes its place, never left on <body>.
        describe('focus after a keyboard Retry on the recap card', () => {
            const pressRetry = async () => {
                const retry = await screen.findByRole('button', { name: 'Retry' });
                retry.focus();
                await userEvent.keyboard('{Enter}');
            };

            it('a read that succeeds: the card\'s own button', async () => {
                at('2026-11-10T12:00:00');
                shelf = null;
                render(<MemoriesFeature service="hinatazaka46" />);
                await screen.findByTestId('memories-recap-failed');
                shelf = [2025];
                await pressRetry();
                const card = await screen.findByRole('button', { name: /Year recap/ });
                await waitFor(() => expect(card).toHaveFocus());
            });

            it('a read that fails again: the new Retry', async () => {
                at('2026-11-10T12:00:00');
                shelf = null;
                render(<MemoriesFeature service="hinatazaka46" />);
                await screen.findByTestId('memories-recap-failed');
                await pressRetry();
                // The quiet re-read is 0 ms here; the card is loading, then failed again.
                await waitFor(() => expect(vi.mocked(fetchRecapYears).mock.calls.length).toBeGreaterThanOrEqual(4));
                await waitFor(() => expect(screen.getByRole('button', { name: 'Retry' })).toHaveFocus());
            });

            it('in the season, a read that succeeds: the hero\'s Start the recap, which replaces the card', async () => {
                at('2026-12-10T12:00:00');
                shelf = null;
                render(<MemoriesFeature service="hinatazaka46" />);
                await screen.findByTestId('memories-recap-failed');
                shelf = [2026];
                await pressRetry();
                const start = await screen.findByRole('button', { name: i18n.t('memories.paper.recapStart') });
                await waitFor(() => expect(start).toHaveFocus());
            });

            it('nothing open yet (no control on the card): the page heading', async () => {
                at('2026-11-10T12:00:00');
                shelf = null;
                render(<MemoriesFeature service="hinatazaka46" />);
                await screen.findByTestId('memories-recap-failed');
                shelf = [];
                await pressRetry();
                await screen.findByTestId('memories-recap-closed');
                await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: i18n.t('memories.home.title') })).toHaveFocus());
            });

            it('focus the fan moved elsewhere meanwhile stays there', async () => {
                at('2026-11-10T12:00:00');
                shelf = null;
                let answer: (() => void) | null = null;
                render(<MemoriesFeature service="hinatazaka46" />);
                await screen.findByTestId('memories-recap-failed');
                server.use(http.get('/api/memories/:service/recap/years', async () => {
                    await new Promise<void>((resolve) => { answer = resolve; });
                    return HttpResponse.json({ years: [2025] });
                }));
                await pressRetry();
                await waitFor(() => expect(answer).not.toBeNull());
                const album = screen.getByRole('button', { name: /Album/ });
                album.focus();
                act(() => answer?.());
                await screen.findByRole('button', { name: /Year recap/ });
                await act(async () => {});
                expect(album).toHaveFocus();
            });
        });

        it('when the shelf fails shows a retry, never an unconfirmed year', async () => {
            at('2026-11-10T12:00:00');
            shelf = null;
            render(<MemoriesFeature service="hinatazaka46" />);
            const failed = await screen.findByTestId('memories-recap-failed');
            expect(failed).toHaveTextContent('Could not load the recap.');
            expect(screen.queryByRole('button', { name: /Year recap/ })).toBeNull();
            shelf = [2024];
            await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
            const card = await screen.findByRole('button', { name: /Year recap/ });
            expect(card).toHaveTextContent('2024');
            await userEvent.click(card);
            await waitFor(() => expect(membersYears).toEqual([2024]));
        });

        it('an incomplete shelf read (503) leaves the home usable, without the recap offer until a read succeeds', async () => {
            at('2026-12-10T12:00:00');
            vi.mocked(clientLog).mockClear();
            vi.mocked(RecapHero).mockClear();
            let incomplete = true;
            server.use(http.get('/api/memories/:service/recap/years', () => (
                incomplete ? HttpResponse.json({ detail: 'recap_unreadable' }, { status: 503 }) : HttpResponse.json({ years: [2025] })
            )));
            render(<MemoriesFeature service="hinatazaka46" />);
            // No hero and no year to open; the card says the recap could not load and offers Retry.
            expect(await screen.findByTestId('memories-recap-failed')).toBeInTheDocument();
            expect(vi.mocked(RecapHero)).not.toHaveBeenCalled();
            expect(screen.queryByRole('button', { name: /Year recap/ })).toBeNull();
            expect(vi.mocked(clientLog)).toHaveBeenCalledWith('recap_load', { target: 'years', outcome: 'rejected', error_code: 503, attempt: 1 });
            // Every other card still opens its page.
            expect(screen.getByRole('button', { name: /Album/ })).toBeEnabled();
            incomplete = false;
            await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
            await waitFor(() => expect(vi.mocked(RecapHero)).toHaveBeenCalled());
            expect(screen.queryByTestId('memories-recap-failed')).toBeNull();
        });

        describe('a route to a year the list would not offer', () => {
            const skips = () => vi.mocked(clientLog).mock.calls.filter(([e]) => e === 'memories_skip');
            /** The entries the router opened with the year list read (a held one, `years` null, asks for nothing). */
            const opened = () => vi.mocked(RecapEntry).mock.calls.filter(([props]) => props.years !== null);
            /** The years whose personal poster was asked for. */
            const recordPersonal = () => {
                const years: number[] = [];
                server.use(http.get('/api/memories/:service/recap/:year/personal', ({ params }) => {
                    years.push(Number(params.year));
                    // A whole payload, as the backend always sends: a year not offered (no entries).
                    const body: RecapPersonal = {
                        year: Number(params.year), phase: 'partial', offered: false, people: 0, single: null,
                        entries: [], footer: { people: 0, letters: 0, oyasumi: 0 },
                    };
                    return HttpResponse.json(body);
                }));
                return years;
            };

            it('before Dec 1, the current year lands on the year the list opens, and says so', async () => {
                at('2026-11-10T12:00:00');
                vi.mocked(clientLog).mockClear();
                vi.mocked(RecapEntry).mockClear();
                render(<MemoriesFeature service="hinatazaka46" initialRoute={{ page: 'recap', year: 2026 }} />);
                await waitFor(() => expect(membersYears).toContain(2025));
                expect(membersYears).not.toContain(2026);
                expect(opened().every(([props]) => props.year !== 2026)).toBe(true);
                expect(vi.mocked(RecapEntry).mock.lastCall?.[0]).toMatchObject({ year: 2025, openPersonal: false });
                expect(skips()).toEqual([['memories_skip', { target: 'recap', reason: 'year_not_offered' }]]);
            });

            it('a past year without a recap lands on the shelf\'s year once the shelf answers, never opening its own', async () => {
                at('2026-11-10T12:00:00');
                vi.mocked(clientLog).mockClear();
                vi.mocked(RecapEntry).mockClear();
                const personalYears = recordPersonal();
                render(<MemoriesFeature service="hinatazaka46" initialRoute={{ page: 'recap', year: 2023, personal: true }} />);
                await waitFor(() => expect(vi.mocked(RecapEntry).mock.lastCall?.[0].year).toBe(2025));
                expect(opened().every(([props]) => props.year !== 2023)).toBe(true);
                expect(membersYears).not.toContain(2023);
                expect(personalYears).not.toContain(2023);
                expect(skips()).toEqual([['memories_skip', { target: 'recap', reason: 'year_not_offered' }]]);
            });

            // A "My year" link is made only by the home's hero, for the year it offers, so one for a
            // year the list does not offer is stale or hand-made. It lands on the list of the year
            // the list opens (never that year's "My year": a poster of a year not asked for): one
            // line, nothing asked of the year not offered, and focus on the list's heading.
            it('a "My year" link for a year not offered lands on the open year\'s list: one line, focus on its heading', async () => {
                at('2026-11-10T12:00:00');
                vi.mocked(clientLog).mockClear();
                vi.mocked(RecapEntry).mockClear();
                const personalYears = recordPersonal();
                render(<MemoriesFeature service="hinatazaka46" initialRoute={{ page: 'recap', year: 2023, personal: true }} />);
                await waitFor(() => expect(membersYears).toEqual([2025]));
                // The list (2025 has no member with a recap here: its quiet card) of the landing's entry.
                expect(await screen.findByText(i18n.t('recap.entry.emptyTitlePast'))).toBeInTheDocument();
                expect(vi.mocked(RecapEntry).mock.lastCall?.[0]).toMatchObject({ year: 2025, openPersonal: false });
                // Queried afresh: the held entry's heading was replaced by the landing's.
                await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: i18n.t('recap.entry.heading') })).toHaveFocus());
                expect(screen.queryByTestId('personal-page')).toBeNull();
                expect(personalYears).toEqual([2025]);
                expect(skips()).toEqual([['memories_skip', { target: 'recap', reason: 'year_not_offered' }]]);
                expect(vi.mocked(clientLog).mock.calls.filter(([e]) => e === 'recap_personal')).toEqual([]);
            });

            it('while the shelf is loading, a recap route waits on the recap\'s page: the entry held, nothing asked for', async () => {
                at('2026-11-10T12:00:00');
                vi.mocked(clientLog).mockClear();
                vi.mocked(RecapEntry).mockClear();
                const personalYears = recordPersonal();
                let answer: (() => void) | null = null;
                server.use(http.get('/api/memories/:service/recap/years', async () => {
                    await new Promise<void>((resolve) => { answer = resolve; });
                    return HttpResponse.json({ years: [2025] });
                }));
                render(<MemoriesFeature service="hinatazaka46" initialRoute={{ page: 'recap', year: 2023, personal: true }} />);
                const wait = await screen.findByTestId('recap-entry');
                expect(within(wait).getByRole('status')).toBeInTheDocument();
                await waitFor(() => expect(answer).not.toBeNull());
                expect(opened()).toEqual([]);
                expect(membersYears).toEqual([]);
                expect(personalYears).toEqual([]);
                expect(skips()).toEqual([]);
                act(() => answer?.());
                await waitFor(() => expect(vi.mocked(RecapEntry).mock.lastCall?.[0].year).toBe(2025));
                expect(opened().every(([props]) => props.year !== 2023)).toBe(true);
                expect(personalYears).not.toContain(2023);
            });

            it('a failed shelf keeps the recap route with its failed state and Retry, and says so once', async () => {
                at('2026-11-10T12:00:00');
                shelf = null;
                vi.mocked(clientLog).mockClear();
                vi.mocked(RecapEntry).mockClear();
                const personalYears = recordPersonal();
                render(<MemoriesFeature service="hinatazaka46" initialRoute={{ page: 'recap', year: 2023, personal: true }} />);
                const retry = await screen.findByRole('button', { name: 'Retry' });
                const entry = screen.getByTestId('recap-entry');
                expect(entry).toContainElement(retry);
                expect(screen.queryByTestId('memories-recap-failed')).toBeNull();
                expect(vi.mocked(RecapEntry).mock.lastCall?.[0]).toMatchObject({ year: 2023, openPersonal: true, years: null, yearsFailure: 'error' });
                expect(opened()).toEqual([]);
                expect(membersYears).toEqual([]);
                expect(personalYears).toEqual([]);
                expect(skips()).toEqual([['memories_skip', { target: 'recap', reason: 'shelf_failed' }]]);
                // Back leaves to the home, as before.
                await userEvent.click(within(entry).getByRole('button', { name: i18n.t('memories.common.back') }));
                expect(await screen.findByTestId('memories-recap-failed')).toBeInTheDocument();
                expect(skips()).toHaveLength(1);
            });

            it('logs one line for each landing, a second identical link included', async () => {
                at('2026-11-10T12:00:00');
                vi.mocked(clientLog).mockClear();
                vi.mocked(RecapEntry).mockClear();
                useAppStore.setState({ memoriesDeepLink: null });
                render(<MemoriesFeature service="hinatazaka46" initialRoute={{ page: 'recap', year: 2023 }} />);
                await waitFor(() => expect(skips()).toHaveLength(1));
                act(() => { useAppStore.getState().openMemoriesAt('hinatazaka46', { page: 'recap', year: 2023 }); });
                await waitFor(() => expect(skips()).toHaveLength(2));
                expect(skips()).toEqual([
                    ['memories_skip', { target: 'recap', reason: 'year_not_offered' }],
                    ['memories_skip', { target: 'recap', reason: 'year_not_offered' }],
                ]);
                expect(opened().every(([props]) => props.year !== 2023)).toBe(true);
            });

            // One `memories_skip` line per landing (per link), whichever comes first: the first
            // landing's route rewrite rendering, or a second identical link. Each ordering is forced
            // from the first line's log call, with no timer racing.
            describe('a second identical link, in every order against the first landing', () => {
                const LINE = ['memories_skip', { target: 'recap', reason: 'year_not_offered' }];
                const link = () => useAppStore.getState().openMemoriesAt('hinatazaka46', { page: 'recap', year: 2023 });
                /** Issues the second link from the first line's log call: `now` (in the effect, before
                 * its rewrite is queued) or on the next microtask (the rewrite queued, not rendered). */
                const linkFromFirstLine = (when: 'now' | 'microtask') => {
                    let sent = false;
                    vi.mocked(clientLog).mockImplementation((event) => {
                        if (event !== 'memories_skip' || sent) return;
                        sent = true;
                        if (when === 'now') link();
                        else queueMicrotask(link);
                    });
                };
                beforeEach(() => {
                    at('2026-11-10T12:00:00');
                    vi.mocked(clientLog).mockClear();
                    useAppStore.setState({ memoriesDeepLink: null });
                });
                afterEach(() => { vi.mocked(clientLog).mockImplementation(() => {}); });

                it.each(['now', 'microtask'] as const)('a link sent %s from the first line, before its rewrite renders: two lines', async (when) => {
                    linkFromFirstLine(when);
                    render(<MemoriesFeature service="hinatazaka46" initialRoute={{ page: 'recap', year: 2023 }} />);
                    await waitFor(() => expect(skips()).toHaveLength(2));
                    await act(async () => {});
                    expect(skips()).toEqual([LINE, LINE]);
                    expect(vi.mocked(RecapEntry).mock.lastCall?.[0].year).toBe(2025);
                });

                it('a link after the rewrite has rendered: two lines', async () => {
                    render(<MemoriesFeature service="hinatazaka46" initialRoute={{ page: 'recap', year: 2023 }} />);
                    await waitFor(() => expect(skips()).toHaveLength(1));
                    await act(async () => {});
                    act(() => { link(); });
                    await waitFor(() => expect(skips()).toHaveLength(2));
                    await act(async () => {});
                    expect(skips()).toEqual([LINE, LINE]);
                });

                // The link is stored without a render-phase update, so React cannot drop it while the
                // first landing's rewrite is queued: the recap page is mounted once for the first landing
                // and once for the link, never a third time for the first landing's key coming back.
                it.each(['now', 'microtask', 'after'] as const)('a link sent %s keeps its nonce: one recap page for each landing', async (when) => {
                    vi.mocked(fetchRecapMembers).mockClear();
                    if (when !== 'after') linkFromFirstLine(when);
                    render(<MemoriesFeature service="hinatazaka46" initialRoute={{ page: 'recap', year: 2023 }} />);
                    if (when === 'after') {
                        await waitFor(() => expect(skips()).toHaveLength(1));
                        await act(async () => {});
                        act(() => { link(); });
                    }
                    await waitFor(() => expect(skips()).toHaveLength(2));
                    await act(async () => {});
                    await waitFor(() => expect(vi.mocked(RecapEntry).mock.lastCall?.[0].year).toBe(2025));
                    await act(async () => {});
                    expect(vi.mocked(fetchRecapMembers).mock.calls.map(([, year]) => year)).toEqual([2025, 2025]);
                    expect(skips()).toEqual([LINE, LINE]);
                });

                // StrictMode renders twice; its effect re-run is for mount only, before the shelf answers.
                it('under StrictMode, a link on mount and a second one: one line each', async () => {
                    act(() => { link(); });
                    render(<StrictMode><MemoriesFeature service="hinatazaka46" /></StrictMode>);
                    await waitFor(() => expect(skips()).toHaveLength(1));
                    await act(async () => {});
                    act(() => { link(); });
                    await waitFor(() => expect(skips()).toHaveLength(2));
                    await act(async () => {});
                    expect(skips()).toEqual([LINE, LINE]);
                });
            });

            it('with no year open, it lands on the home', async () => {
                at('2026-11-10T12:00:00');
                shelf = [];
                vi.mocked(clientLog).mockClear();
                vi.mocked(RecapEntry).mockClear();
                render(<MemoriesFeature service="hinatazaka46" initialRoute={{ page: 'recap', year: 2026 }} />);
                expect(await screen.findByText('Opens here on December 1.')).toBeInTheDocument();
                expect(screen.queryByTestId('recap-entry')).toBeNull();
                expect(skips()).toContainEqual(['memories_skip', { target: 'recap', reason: 'recap_not_open' }]);
            });

            it('an offered year opens as asked once the shelf answers, with nothing logged', async () => {
                at('2026-11-10T12:00:00');
                vi.mocked(clientLog).mockClear();
                vi.mocked(RecapEntry).mockClear();
                render(<MemoriesFeature service="hinatazaka46" initialRoute={{ page: 'recap', year: 2025 }} />);
                await waitFor(() => expect(membersYears).toContain(2025));
                await screen.findByTestId('recap-entry');
                expect(vi.mocked(RecapEntry).mock.calls.every(([props]) => props.year === 2025)).toBe(true);
                expect(skips()).toEqual([]);
            });
        });

        it('before Dec 1 opens the shelf year even when it is not the default year', async () => {
            at('2026-11-30T23:59:00');
            shelf = [2023];
            render(<MemoriesFeature service="hinatazaka46" />);
            const card = await screen.findByRole('button', { name: /Year recap/ });
            expect(card).toHaveTextContent('2023');
            await userEvent.click(card);
            await waitFor(() => expect(membersYears).toEqual([2023]));
            // 2024 and 2025 have no recap: the chooser cannot step to them.
            expect(screen.getByRole('button', { name: 'Next year' }).parentElement).toHaveClass('invisible');
        });

        it('from Jan 1 opens the newest shelf year when the year just ended has none, on the quiet card, not the season\'s hero', async () => {
            at('2027-01-01T00:00:00');
            shelf = [2024];
            render(<MemoriesFeature service="hinatazaka46" />);
            const card = await screen.findByRole('button', { name: /Year recap/ });
            expect(card).toHaveTextContent('2024');
            // The season's hero is for the season's year (2026) alone; an older year never leads.
            expect(screen.queryByTestId('memories-recap-hero')).toBeNull();
        });
    });
});
