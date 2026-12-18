import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '../../../i18n';

vi.mock('../../../utils/clientLog', () => ({ clientLog: vi.fn() }));
vi.mock('../api', async (importOriginal) => {
    const real = await importOriginal<typeof import('../api')>();
    return { ...real, fetchDay: vi.fn(), fetchCapsule: vi.fn() };
});
import { fetchCapsule, fetchDay } from '../api';
import { MEMBER_PATH } from '../__fixtures__/memories';
import { DayPage } from './DayPage';

beforeAll(async () => { await i18n.changeLanguage('en'); });
beforeEach(() => {
    vi.mocked(fetchCapsule).mockReset().mockResolvedValue({ notes: [] });
    vi.mocked(fetchDay).mockReset().mockResolvedValue({ date: '2024-09-14', members: [], messages: [] } as never);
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

    it('lies on the paper under the Memories page header', async () => {
        render(<DayPage service="hinatazaka46" route={{ page: 'day', date: '2024-09-14' }} go={vi.fn()} />);
        expect(await screen.findByTestId('memories-page-header')).toBeInTheDocument();
        expect(screen.getByTestId('memories-page-day')).toHaveAttribute('data-memories-paper');
        expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    });
});
