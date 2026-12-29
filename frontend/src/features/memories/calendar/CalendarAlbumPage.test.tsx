import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '../../../i18n';

vi.mock('../../../utils/clientLog', () => ({ clientLog: vi.fn() }));
vi.mock('../api', async (importOriginal) => {
    const real = await importOriginal<typeof import('../api')>();
    return {
        ...real,
        fetchCalendarMonths: vi.fn(),
        fetchCalendarMonth: vi.fn(),
        fetchMemoirMembers: vi.fn(),
    };
});
import { clientLog } from '../../../utils/clientLog';
import { fetchCalendarMonth, fetchCalendarMonths, fetchMemoirMembers } from '../api';
import type { MemoriesRoute } from '../MemoriesFeature';
import { membersPayload, UMIBE_OLD_PATH, UMIBE_PATH } from '../memoir/__fixtures__';
import { MEMBER_PATH } from '../__fixtures__/memories';
import { archiveAway, findCannotRead } from '../__fixtures__/archiveAway';
import { CalendarAlbumPage } from './CalendarAlbumPage';
import { calendarPhotoDays } from './calendarPhotoDays';
import { calendarDay, cellPhoto, monthPayload, monthsPayload } from './__fixtures__';

type CalendarRoute = Extract<MemoriesRoute, { page: 'calendar' }>;

beforeAll(async () => { await i18n.changeLanguage('en'); });
beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    // 2024-09-20 12:00 JST.
    vi.setSystemTime(new Date('2024-09-20T03:00:00Z'));
    vi.mocked(clientLog).mockClear();
    vi.mocked(fetchCalendarMonths).mockReset().mockResolvedValue(monthsPayload());
    vi.mocked(fetchCalendarMonth).mockReset().mockImplementation(async (_s, month) => monthPayload(month));
    vi.mocked(fetchMemoirMembers).mockReset().mockResolvedValue(membersPayload());
});
afterEach(() => { vi.useRealTimers(); });

function renderPage(route: CalendarRoute = { page: 'calendar', month: '2024-09' }) {
    const go = vi.fn();
    const utils = render(<CalendarAlbumPage service="hinatazaka46" route={route} go={go} />);
    const rerender = (next: CalendarRoute) => utils.rerender(<CalendarAlbumPage service="hinatazaka46" route={next} go={go} />);
    return { go, rerender };
}

const cell = (date: string) => screen.getByTestId(`calendar-cell-${date}`);

describe('calendarPhotoDays', () => {
    it('counts the days that kept a photo, not the days with messages only; no days is 0', () => {
        expect(calendarPhotoDays([calendarDay('2024-09-14', 2, cellPhoto(41, '2024-09-14'))])).toBe(1);
        expect(calendarPhotoDays([calendarDay('2024-09-16', 3)])).toBe(0);
        expect(calendarPhotoDays([
            calendarDay('2024-09-14', 2, cellPhoto(41, '2024-09-14')), calendarDay('2024-09-16', 3), calendarDay('2024-09-18', 1, cellPhoto(42, '2024-09-18')),
        ])).toBe(2);
        expect(calendarPhotoDays([])).toBe(0);
    });
});

describe('CalendarAlbumPage', () => {
    it('draws the month: Sunday-first weekday header with 日 red and 土 blue, 42 cells', async () => {
        renderPage();
        await waitFor(() => expect(within(cell('2024-09-14')).getByRole('button')).toBeInTheDocument());
        const headers = screen.getAllByTestId('calendar-weekday');
        expect(headers.map((h) => h.textContent)).toEqual(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']);
        expect(headers[0]).toHaveClass('text-calendar-holiday');
        expect(headers[6]).toHaveClass('text-calendar-saturday');
        expect(screen.getAllByTestId(/^calendar-cell-/)).toHaveLength(42);
        expect(fetchCalendarMonth).toHaveBeenCalledWith('hinatazaka46', '2024-09', undefined, expect.any(AbortSignal));
        expect(screen.getByRole('button', { name: /September 2024/ })).toBeInTheDocument();
    });

    it('only days with data are clickable', async () => {
        renderPage();
        await waitFor(() => expect(within(cell('2024-09-14')).getByRole('button')).toBeInTheDocument());
        expect(within(cell('2024-09-16')).getByRole('button')).toBeInTheDocument();
        expect(within(cell('2024-09-17')).queryByRole('button')).toBeNull();
    });

    it('‹ goes to the older month and › to the newer one, keeping the member', async () => {
        const { go } = renderPage({ page: 'calendar', month: '2024-01', memberPath: MEMBER_PATH });
        await userEvent.click(await screen.findByRole('button', { name: 'Previous month' }));
        expect(go).toHaveBeenLastCalledWith({ page: 'calendar', month: '2023-12', memberPath: MEMBER_PATH });
        await userEvent.click(screen.getByRole('button', { name: 'Next month' }));
        expect(go).toHaveBeenLastCalledWith({ page: 'calendar', month: '2024-02', memberPath: MEMBER_PATH });
    });

    it('refetches when the route month changes', async () => {
        const { rerender } = renderPage();
        await waitFor(() => expect(fetchCalendarMonth).toHaveBeenCalledTimes(1));
        rerender({ page: 'calendar', month: '2024-08' });
        await waitFor(() => expect(fetchCalendarMonth).toHaveBeenLastCalledWith('hinatazaka46', '2024-08', undefined, expect.any(AbortSignal)));
    });

    it('without a month opens on this JST month when it has data, else the newest month with data', async () => {
        vi.mocked(fetchCalendarMonths).mockResolvedValue(monthsPayload(['2023-05', '2024-03']));
        renderPage({ page: 'calendar' });
        await waitFor(() => expect(fetchCalendarMonth).toHaveBeenCalledWith('hinatazaka46', '2024-03', undefined, expect.any(AbortSignal)));
    });

    it('the title opens the year / month picker; months without data are dimmed; a pick moves the route', async () => {
        const { go } = renderPage();
        await userEvent.click(await screen.findByRole('button', { name: /September 2024/ }));
        const months = screen.getByRole('group', { name: 'Month' });
        const aug = within(months).getByRole('button', { name: /August/ });
        const jul = within(months).getByRole('button', { name: /July/ });
        expect(aug).toHaveClass('text-primary');
        expect(jul).toHaveClass('text-muted');
        expect(jul).toHaveAccessibleName(/No messages/);
        expect(within(months).getByRole('button', { name: /September/ })).toHaveFocus();
        const years = within(screen.getByRole('group', { name: 'Year' })).getAllByRole('button').map((b) => b.textContent);
        expect(years).toEqual(['2023', '2024']);
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('calendar_picker', { phase: 'open', count: 2 });
        await userEvent.click(aug);
        expect(go).toHaveBeenCalledWith({ page: 'calendar', month: '2024-08', memberPath: undefined });
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('calendar_picker', { phase: 'select', has_target: true });
    });

    it('Escape leaves the picker for the days', async () => {
        renderPage();
        await userEvent.click(await screen.findByRole('button', { name: /September 2024/ }));
        expect(screen.getByRole('group', { name: 'Month' })).toBeInTheDocument();
        await userEvent.keyboard('{Escape}');
        expect(screen.queryByRole('group', { name: 'Month' })).toBeNull();
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('calendar_picker', { phase: 'back', reason: 'escape' });
        expect(screen.getByRole('button', { name: /September 2024/ })).toHaveFocus();
    });

    it('the member filter offers everyone then the members (oshi first), refetches with member and logs', async () => {
        const { go, rerender } = renderPage();
        const select = await screen.findByRole('combobox', { name: 'Filter by member' });
        await waitFor(() => expect(within(select).getAllByRole('option')).toHaveLength(4));
        expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['Everyone', '空野 ひかり', '海辺 しずく', '月丘 みのり']);
        await userEvent.selectOptions(select, UMIBE_PATH);
        expect(go).toHaveBeenCalledWith({ page: 'calendar', month: '2024-09', memberPath: UMIBE_PATH });
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('memories_toggle', { target: 'calendar_member', outcome: 'on' });
        rerender({ page: 'calendar', month: '2024-09', memberPath: UMIBE_PATH });
        await waitFor(() => expect(fetchCalendarMonth).toHaveBeenLastCalledWith('hinatazaka46', '2024-09', UMIBE_PATH, expect.any(AbortSignal)));
        expect(fetchCalendarMonths).toHaveBeenLastCalledWith('hinatazaka46', UMIBE_PATH, expect.any(AbortSignal));
    });

    it('shows the person when the route names another of her rooms', async () => {
        renderPage({ page: 'calendar', month: '2024-09', memberPath: UMIBE_OLD_PATH });
        const select = await screen.findByRole('combobox', { name: 'Filter by member' }) as HTMLSelectElement;
        await waitFor(() => expect(select.value).toBe(UMIBE_PATH));
        expect(select.selectedOptions[0].textContent).toBe('海辺 しずく');
        // The data keeps the route's own path.
        expect(fetchCalendarMonth).toHaveBeenLastCalledWith('hinatazaka46', '2024-09', UMIBE_OLD_PATH, expect.any(AbortSignal));
    });

    it('names an unlisted person from her room rather than showing everyone', async () => {
        const other = '日向坂46/messages/9 野原 千夏/9 野原 千夏';
        renderPage({ page: 'calendar', month: '2024-09', memberPath: other });
        const select = await screen.findByRole('combobox', { name: 'Filter by member' }) as HTMLSelectElement;
        await waitFor(() => expect(within(select).getAllByRole('option')).toHaveLength(5));
        expect(select.value).toBe(other);
        expect(select.selectedOptions[0].textContent).toBe('野原 千夏');
    });

    it('keeps the previous month on screen while the next one loads', async () => {
        const { rerender } = renderPage();
        await waitFor(() => expect(within(cell('2024-09-14')).getByRole('button')).toBeInTheDocument());
        let finish: (v: ReturnType<typeof monthPayload>) => void = () => {};
        vi.mocked(fetchCalendarMonth).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
        rerender({ page: 'calendar', month: '2024-08' });
        await waitFor(() => expect(fetchCalendarMonth).toHaveBeenLastCalledWith('hinatazaka46', '2024-08', undefined, expect.any(AbortSignal)));
        // No loading line in place of the grid: September stays, dimmed and busy.
        expect(screen.queryByText('Loading...')).toBeNull();
        expect(within(cell('2024-09-14')).getByRole('button')).toBeInTheDocument();
        expect(screen.getByRole('group', { name: /September 2024|August 2024/ })).toHaveAttribute('aria-busy', 'true');
        // A stale count never shows: the quiet line waits for the new month.
        expect(screen.queryByTestId('calendar-quiet-line')).toBeNull();
        finish(monthPayload('2024-08'));
        await waitFor(() => expect(within(cell('2024-08-14')).getByRole('button')).toBeInTheDocument());
        expect(screen.getByRole('group', { name: 'August 2024' })).not.toHaveAttribute('aria-busy', 'true');
    });

    it('picking everyone again logs the filter off', async () => {
        const { go } = renderPage({ page: 'calendar', month: '2024-09', memberPath: UMIBE_PATH });
        const select = await screen.findByRole('combobox', { name: 'Filter by member' });
        await waitFor(() => expect(within(select).getAllByRole('option')).toHaveLength(4));
        await userEvent.selectOptions(select, '');
        expect(go).toHaveBeenCalledWith({ page: 'calendar', month: '2024-09', memberPath: undefined });
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('memories_toggle', { target: 'calendar_member', outcome: 'off' });
    });

    it('a day click opens that day from the calendar', async () => {
        const { go } = renderPage();
        await userEvent.click(await within(await screen.findByTestId('calendar-cell-2024-09-14')).findByRole('button'));
        expect(go).toHaveBeenCalledWith({ page: 'day', date: '2024-09-14', from: 'calendar', memberPath: undefined });
    });

    it('a day opened under the member filter carries the member', async () => {
        const { go } = renderPage({ page: 'calendar', month: '2024-09', memberPath: UMIBE_PATH });
        await userEvent.click(await within(await screen.findByTestId('calendar-cell-2024-09-14')).findByRole('button'));
        expect(go).toHaveBeenCalledWith({ page: 'day', date: '2024-09-14', from: 'calendar', memberPath: UMIBE_PATH });
    });

    it('says so when the month has no memories, and never prints 0', async () => {
        vi.mocked(fetchCalendarMonth).mockResolvedValue(monthPayload('2024-09', []));
        renderPage();
        expect(await screen.findByText('No memories from this month yet.')).toBeInTheDocument();
        expect(screen.queryByText('0')).toBeNull();
        expect(screen.queryByTestId('calendar-quiet-line')).toBeNull();
    });

    it('heads the calendar with "Open any day", the member picker at the right and the month as a figure', async () => {
        renderPage();
        await waitFor(() => expect(within(cell('2024-09-14')).getByRole('button')).toBeInTheDocument());
        const header = screen.getByTestId('memories-page-header');
        expect(header).toHaveTextContent('Open any day');
        expect(within(header).getByRole('combobox')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /September 2024/ })).toBeInTheDocument();
    });

    it('the month is a real h2 holding the title button, its phrase read once; still one h1', async () => {
        renderPage();
        await waitFor(() => expect(within(cell('2024-09-14')).getByRole('button')).toBeInTheDocument());
        const heading = screen.getByRole('heading', { level: 2, name: /^September 2024\b/ });
        expect(within(heading).getByRole('button', { name: /September 2024/ })).toHaveAttribute('aria-expanded');
        // Named once by the month phrase (the drawn figure and its own sr-only copy are aria-hidden).
        expect(heading).toHaveAccessibleName('September 2024, Choose year and month');
        expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    });

    it('today is Japan’s date, not UTC’s or the machine’s (00:30 on the 20th in Japan, still the 19th in UTC and UTC+8)', async () => {
        vi.setSystemTime(new Date('2024-09-19T15:30:00Z'));
        renderPage();
        await waitFor(() => expect(within(cell('2024-09-14')).getByRole('button')).toBeInTheDocument());
        expect(cell('2024-09-20')).toHaveAttribute('aria-current', 'date');
        expect(cell('2024-09-19')).not.toHaveAttribute('aria-current');
        expect(screen.getByTestId('calendar-quiet-line')).toHaveTextContent('today 9.20');
    });

    it('draws no empty month heading while the month is still unknown', async () => {
        vi.mocked(fetchCalendarMonths).mockReset().mockReturnValue(new Promise(() => {}));
        render(<CalendarAlbumPage service="hinatazaka46" route={{ page: 'calendar' }} go={vi.fn()} />);
        expect(screen.queryByRole('heading', { level: 2 })).toBeNull();
        expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    });

    it('moves today when the window comes back after Japan\'s midnight', async () => {
        vi.setSystemTime(new Date('2024-09-20T14:30:00Z')); // 23:30 on the 20th in Japan
        renderPage();
        await waitFor(() => expect(within(cell('2024-09-14')).getByRole('button')).toBeInTheDocument());
        expect(cell('2024-09-20')).toHaveAttribute('aria-current', 'date');
        vi.setSystemTime(new Date('2024-09-20T15:30:00Z')); // 00:30 on the 21st
        act(() => {
            Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
            document.dispatchEvent(new Event('visibilitychange'));
        });
        expect(cell('2024-09-21')).toHaveAttribute('aria-current', 'date');
        expect(cell('2024-09-20')).not.toHaveAttribute('aria-current');
        expect(screen.getByTestId('calendar-quiet-line')).toHaveTextContent('today 9.21');
    });

    it('says how many days of the month kept a photo, and today’s date in this month', async () => {
        renderPage();
        await waitFor(() => expect(within(cell('2024-09-14')).getByRole('button')).toBeInTheDocument());
        expect(screen.getByTestId('calendar-quiet-line')).toHaveTextContent('1 day with photos this month');
        expect(screen.getByTestId('calendar-quiet-line')).toHaveTextContent('today 9.20');
        expect(screen.getByTestId('memories-page-header')).not.toContainElement(screen.getByTestId('calendar-quiet-line'));
        expect(cell('2024-09-20')).toHaveAttribute('aria-current', 'date');
    });
});

describe('CalendarAlbumPage while the archive is away (503 rooms_unlisted)', () => {
    it('the months list (no month routed) shows the quiet could-not-load state, never a month, and Retry reads it again', async () => {
        vi.mocked(fetchCalendarMonths).mockReset().mockRejectedValueOnce(archiveAway()).mockResolvedValue(monthsPayload());
        renderPage({ page: 'calendar' });
        const retry = await findCannotRead();
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('memories_load', { target: 'calendar_months', outcome: 'error', error_code: 503 });
        expect(screen.queryByText('No memories from this month yet.')).toBeNull();
        expect(fetchCalendarMonth).not.toHaveBeenCalled();
        await userEvent.click(retry);
        await waitFor(() => expect(fetchCalendarMonth).toHaveBeenCalled());
        await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    });

    it('a month shows the quiet could-not-load state, never the empty-month line, and Retry reads it again', async () => {
        vi.mocked(fetchCalendarMonth).mockReset().mockRejectedValueOnce(archiveAway()).mockImplementation(async (_s, month) => monthPayload(month));
        renderPage({ page: 'calendar', month: '2024-09' });
        const retry = await findCannotRead();
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('memories_load', { target: 'calendar', outcome: 'error', error_code: 503 });
        expect(screen.queryByText('No memories from this month yet.')).toBeNull();
        expect(screen.queryByTestId('calendar-quiet-line')).toBeNull();
        await userEvent.click(retry);
        expect(await screen.findByRole('group', { name: /September 2024/ })).toBeInTheDocument();
    });
});
