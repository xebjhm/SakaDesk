import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '../../../i18n';

vi.mock('../../../utils/clientLog', () => ({ clientLog: vi.fn() }));
vi.mock('../api', async (importOriginal) => {
    const real = await importOriginal<typeof import('../api')>();
    return { ...real, fetchDay: vi.fn(), fetchDayYears: vi.fn(), fetchCapsule: vi.fn() };
});
import { fetchCapsule, fetchDay, fetchDayYears } from '../api';
import { MEMBER_PATH } from '../__fixtures__/memories';
import { DayPage } from './DayPage';

beforeAll(async () => { await i18n.changeLanguage('en'); });
beforeEach(() => {
    vi.mocked(fetchCapsule).mockReset().mockResolvedValue({ notes: [] });
    vi.mocked(fetchDay).mockReset().mockResolvedValue({ date: '2024-09-14', members: [], messages: [] } as never);
    vi.mocked(fetchDayYears).mockReset().mockResolvedValue({ month_day: '09-14', members: [], years: [] } as never);
});

describe('DayPage', () => {
    it('shows the core day view for the route date, titled with its JST date', async () => {
        render(<DayPage service="hinatazaka46" route={{ page: 'day', date: '2024-09-14', from: 'calendar' }} go={vi.fn()} />);
        expect(screen.getByRole('heading', { level: 1, name: 'Sep 14, 2024' })).toBeInTheDocument();
        expect(screen.getByTestId('day-view')).toBeInTheDocument();
        expect(fetchDay).toHaveBeenCalledWith('hinatazaka46', expect.objectContaining({ date: '2024-09-14' }), expect.any(AbortSignal));
    });

    it('back returns to the calendar month it came from', async () => {
        const go = vi.fn();
        render(<DayPage service="hinatazaka46" route={{ page: 'day', date: '2024-09-14', from: 'calendar' }} go={go} />);
        await userEvent.click(screen.getByRole('button', { name: 'Back' }));
        expect(go).toHaveBeenCalledWith({ page: 'calendar', month: '2024-09', memberPath: undefined });
    });

    it('filters the day to the calendar member and keeps the filter on back', async () => {
        const go = vi.fn();
        render(<DayPage service="hinatazaka46" route={{ page: 'day', date: '2024-09-14', from: 'calendar', memberPath: MEMBER_PATH }} go={go} />);
        expect(fetchDay).toHaveBeenCalledWith('hinatazaka46', expect.objectContaining({ date: '2024-09-14', member: MEMBER_PATH }), expect.any(AbortSignal));
        await userEvent.click(screen.getByRole('button', { name: 'Back' }));
        expect(go).toHaveBeenCalledWith({ page: 'calendar', month: '2024-09', memberPath: MEMBER_PATH });
    });

    it('keeps the day\'s capsule strip on a member-filtered day', async () => {
        render(<DayPage service="hinatazaka46" route={{ page: 'day', date: '2024-09-14', from: 'calendar', memberPath: MEMBER_PATH }} go={vi.fn()} />);
        expect(await screen.findByTestId('capsule-strip')).toBeInTheDocument();
        expect(fetchCapsule).toHaveBeenCalledWith('hinatazaka46', { date: '2024-09-14' }, expect.any(AbortSignal));
    });

    it('back returns to her memoir 24h tab when opened from a 24h slot', async () => {
        const go = vi.fn();
        const from = { page: 'memoir', memberPath: MEMBER_PATH, tab: 'day24' } as const;
        render(<DayPage service="hinatazaka46" route={{ page: 'day', date: '2024-09-14', from }} go={go} />);
        await userEvent.click(screen.getByRole('button', { name: 'Back' }));
        expect(go).toHaveBeenCalledWith({ page: 'memoir', memberPath: MEMBER_PATH, tab: 'day24' });
    });

    it('back goes home when the day was not opened from the calendar', async () => {
        const go = vi.fn();
        render(<DayPage service="hinatazaka46" route={{ page: 'day', date: '2024-09-14' }} go={go} />);
        await userEvent.click(screen.getByRole('button', { name: 'Back' }));
        expect(go).toHaveBeenCalledWith({ page: 'home' });
    });

    it('shows the date once: the title is the date, the weekday and the count are its subtitle', async () => {
        const path = '日向坂46/messages/11 空野 ひかり/11 空野 ひかり';
        const msg = (id: number, ts: string) => ({
            id, room: 'messages/11 空野 ひかり/11 空野 ひかり', member_path: path, service: 'hinatazaka46', ts,
            type: 'text' as const, text: 'おやすみなさい', caption: null, caption_id: null, media_url: null, media_file: null,
            duration_s: null, favorited: false, avatar_url: null, person_key: 'hinatazaka46|11',
        });
        vi.mocked(fetchDay).mockResolvedValue({
            date: '2024-09-14',
            members: [{ member_path: path, member_id: '11', name: '空野 ひかり', avatar_url: null, service: 'hinatazaka46', oshi: false, person_key: 'hinatazaka46|11' }],
            messages: [msg(1, '2024-09-14T01:00:00Z'), msg(2, '2024-09-14T12:00:00Z')],
            other_services: [],
        });
        render(<DayPage service="hinatazaka46" route={{ page: 'day', date: '2024-09-14', from: 'calendar' }} go={vi.fn()} />);
        const header = screen.getByTestId('memories-page-header');
        expect(within(header).getByRole('heading', { level: 1, name: 'Sep 14, 2024' })).toBeInTheDocument();
        await waitFor(() => expect(header).toHaveTextContent('2 messages'));
        expect(header).toHaveTextContent('Saturday');
        // The day view draws no date line of its own here, and the count is said once.
        const view = screen.getByTestId('day-view');
        expect(within(view).queryByRole('heading')).toBeNull();
        expect(view).not.toHaveTextContent('2 messages');
        expect(screen.getAllByText(/2 messages/)).toHaveLength(1);
        expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    });

    it('in "same day, every year" the title is the month and day only, with no year, weekday, holiday or count', async () => {
        // 2024-09-16 is a holiday in Japan (敬老の日), a Monday
        render(<DayPage service="hinatazaka46" route={{ page: 'day', date: '2024-09-16', from: 'calendar' }} go={vi.fn()} />);
        const header = screen.getByTestId('memories-page-header');
        expect(within(header).getByRole('heading', { level: 1, name: 'Sep 16, 2024' })).toBeInTheDocument();
        expect(header).toHaveTextContent('Monday');
        await userEvent.click(screen.getByRole('button', { name: 'Same day, every year' }));
        expect(within(header).getByRole('heading', { level: 1 })).toHaveTextContent(/^September 16$/);
        expect(header).not.toHaveTextContent('Monday');
        expect(header).not.toHaveTextContent('2024');
        expect(header).not.toHaveTextContent('敬老');
        // back to a single day: the full date again
        await userEvent.click(screen.getByRole('button', { name: 'In time order' }));
        expect(within(header).getByRole('heading', { level: 1, name: 'Sep 16, 2024' })).toBeInTheDocument();
        expect(header).toHaveTextContent('Monday');
    });

    it('lies on the paper under the Memories page header', async () => {
        render(<DayPage service="hinatazaka46" route={{ page: 'day', date: '2024-09-14' }} go={vi.fn()} />);
        expect(await screen.findByTestId('memories-page-header')).toBeInTheDocument();
        expect(screen.getByTestId('memories-page-day')).toHaveAttribute('data-memories-paper');
        expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    });
});
