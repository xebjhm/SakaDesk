import { describe, it, expect, vi, beforeAll, beforeEach, onTestFinished } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import i18n from '../../../i18n';
import { server } from '../../../__tests__/mocks/server';

vi.mock('../../../utils/clientLog', () => ({ clientLog: vi.fn() }));
vi.mock('../../../shell/openChat', () => ({ openChat: vi.fn() }));
vi.mock('../api', async (importOriginal) => {
    const real = await importOriginal<typeof import('../api')>();
    return { ...real, fetchDay: vi.fn(), fetchDayYears: vi.fn(), fetchCapsule: vi.fn() };
});
import { clientLog } from '../../../utils/clientLog';
import { openChat } from '../../../shell/openChat';
import { fetchCapsule, fetchDay, fetchDayYears } from '../api';
import { archiveAway, findCannotRead } from '../__fixtures__/archiveAway';
import { DayView } from './DayView';
import { useAppStore } from '../../../store/appStore';
import { NicknameProvider } from '../shared/useNickname';
import { dayMessage, dayPayload, dayYearsPayload, YUZUHA, SORANO, UMIBE } from './__fixtures__';
import { restoreTz } from '../../../__tests__/timeZone';

beforeAll(async () => { await i18n.changeLanguage('en'); });
// MessageBubble asks for cached translations and transcripts of what it shows (and saves a translation).
beforeEach(() => {
    server.use(
        http.get('/api/app-state/translations', () => HttpResponse.json({})),
        http.patch('/api/app-state/translations', () => HttpResponse.json({})),
        http.get('/api/transcription/:service/:id', () => new HttpResponse(null, { status: 404 })),
    );
});
beforeEach(() => {
    vi.mocked(clientLog).mockClear();
    vi.mocked(openChat).mockClear();
    vi.mocked(fetchCapsule).mockReset().mockResolvedValue({ notes: [] });
    vi.mocked(fetchDay).mockReset();
    vi.mocked(fetchDayYears).mockReset().mockResolvedValue(dayYearsPayload());
    vi.mocked(fetchDay).mockImplementation(async (_service, query) => (
        query.others
            ? dayPayload({
                members: [SORANO, UMIBE, YUZUHA],
                messages: [
                    ...dayPayload().messages,
                    dayMessage(YUZUHA, { id: 9, ts: '2024-09-14T13:00:00Z', text: 'おつかれさま' }),
                ],
                other_services: ['sakurazaka46'],
            })
            : dayPayload()
    ));
});

const renderDay = (props: Partial<React.ComponentProps<typeof DayView>> = {}) => render(
    <NicknameProvider nickname="みーぱん">
        <DayView service="hinatazaka46" date="2024-09-14" {...props} />
    </NicknameProvider>,
);

describe('DayView', () => {
    it('renders every message in time order with the nickname and one number', async () => {
        renderDay();
        const list = await screen.findByTestId('day-merged');
        const text = list.textContent ?? '';
        expect(text.indexOf('リハ終わり！')).toBeLessThan(text.indexOf('最高の景色だった…みーぱん'));
        expect(text).not.toContain('%%%');
        expect(screen.getByText('3 messages')).toBeInTheDocument();
        expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(/2024/);
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('memories_load', { target: 'day', outcome: 'ok', count: 3 });
    });

    it('shows the holiday name in Japanese', async () => {
        vi.mocked(fetchDay).mockResolvedValue(dayPayload({ date: '2024-11-03' }));
        renderDay({ date: '2024-11-03' });
        expect(await screen.findByText('文化の日')).toHaveAttribute('lang', 'ja');
    });

    it('filters by a member chip', async () => {
        renderDay();
        await screen.findByTestId('day-merged');
        await userEvent.click(screen.getByRole('button', { name: /海辺 しずく/ }));
        const list = screen.getByTestId('day-merged');
        expect(list.textContent).not.toContain('リハ終わり！');
        expect(within(list).getAllByRole('img').length).toBeGreaterThan(0);
        await userEvent.click(screen.getByRole('button', { name: 'Everyone' }));
        expect(screen.getByTestId('day-merged').textContent).toContain('リハ終わり！');
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('memories_toggle', { target: 'member_filter', outcome: 'on' });
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('memories_toggle', { target: 'member_filter', outcome: 'off' });
    });

    it('shows bubble times on the JST clock and offers no favourite in the menu (read-only)', async () => {
        const savedTz = process.env.TZ;
        process.env.TZ = 'Asia/Taipei'; // a UTC+8 viewer
        onTestFinished(() => { restoreTz(savedTz); });
        renderDay();
        const list = await screen.findByTestId('day-merged');
        // 04:02Z is 13:02 JST, 12:52Z is 21:52 JST, whatever the machine zone.
        expect(within(list).getByText('13:02')).toBeInTheDocument();
        expect(within(list).getByText('21:52')).toBeInTheDocument();
        // Read-only: the message's menu has no favourite item.
        fireEvent.contextMenu(within(list).getByText('リハ終わり！'));
        expect(screen.queryByRole('menuitem', { name: i18n.t('favorites.addToFavorites') })).toBeNull();
        expect(screen.queryByRole('menuitem', { name: i18n.t('favorites.removeFromFavorites') })).toBeNull();
    });

    it('puts the zone back as the UTC+8 test does: unset stays unset, a set zone comes back', () => {
        const outer = process.env.TZ;
        onTestFinished(() => { restoreTz(outer); });
        // Unset before: after the restore the variable is gone, not the string "undefined".
        delete process.env.TZ;
        const unset = process.env.TZ;
        process.env.TZ = 'Asia/Taipei';
        restoreTz(unset);
        expect('TZ' in process.env).toBe(false);
        // Set before: the same zone comes back.
        process.env.TZ = 'America/Los_Angeles';
        const set = process.env.TZ;
        process.env.TZ = 'Asia/Taipei';
        restoreTz(set);
        expect(process.env.TZ).toBe('America/Los_Angeles');
    });

    it('lets a bubble translate with the message path and service', async () => {
        useAppStore.setState({ translationEnabled: true });
        const translate = vi.fn((_body: unknown) => HttpResponse.json({ ok: true, translation: 'Rehearsal done!' }));
        server.use(http.post('/api/translation/translate', async ({ request }) => translate(await request.json())));
        try {
            renderDay();
            await screen.findByTestId('day-merged');
            await userEvent.click(screen.getAllByRole('button', { name: i18n.t('translation.translate') })[0]);
            await waitFor(() => expect(translate).toHaveBeenCalled());
            expect(translate.mock.calls[0][0]).toMatchObject({ message_id: 1, service: 'hinatazaka46', member_path: SORANO.member_path });
        } finally {
            useAppStore.setState({ translationEnabled: false });
        }
    });

    it('refetches with other groups when the switch is on, labels them and logs', async () => {
        renderDay();
        await screen.findByTestId('day-merged');
        expect(screen.queryByTestId('day-service-label')).toBeNull();
        await userEvent.click(screen.getByRole('switch', { name: 'Include other groups' }));
        expect(vi.mocked(fetchDay)).toHaveBeenLastCalledWith('hinatazaka46', { date: '2024-09-14', member: undefined, others: true }, expect.anything());
        expect(await screen.findByTestId('day-service-label')).toHaveTextContent('櫻坂46');
        expect(screen.getByText('おつかれさま')).toBeInTheDocument();
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('memories_toggle', { target: 'other_services', outcome: 'on' });
        // Only the other group's chip carries a group marker.
        expect(screen.getAllByTestId('day-chip-group-marker')).toHaveLength(1);
        expect(screen.getByRole('button', { name: /天野 ゆずは/ })).toContainElement(screen.getByTestId('day-chip-group-marker'));
    });

    it('switches to member lanes and logs the mode', async () => {
        renderDay();
        await screen.findByTestId('day-merged');
        await userEvent.click(screen.getByRole('button', { name: 'By member' }));
        expect(screen.getByTestId('day-lanes')).toBeInTheDocument();
        expect(screen.queryByTestId('day-merged')).toBeNull();
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('memories_toggle', { target: 'day_mode', outcome: 'on' });
        await userEvent.click(screen.getByRole('button', { name: 'In time order' }));
        expect(screen.getByTestId('day-merged')).toBeInTheDocument();
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('memories_toggle', { target: 'day_mode', outcome: 'off' });
    });

    it('opens the media viewer on a photo and jumps to her chat at that message', async () => {
        renderDay();
        await screen.findByTestId('day-merged');
        await userEvent.click(screen.getAllByAltText(i18n.t('messageList.attachment'))[0]);
        const dialog = await screen.findByRole('dialog');
        await userEvent.click(within(dialog).getByRole('button', { name: 'View in chat' }));
        expect(vi.mocked(openChat)).toHaveBeenCalledWith(expect.objectContaining({ message_id: 2, name: '海辺 しずく', service: 'hinatazaka46' }));
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('memories_jump', { target: 'day', has_target: true });
    });

    it('asks only for one person and hides the cross-group switch when a member is given', async () => {
        renderDay({ memberPath: SORANO.member_path });
        await screen.findByTestId('day-merged');
        expect(vi.mocked(fetchDay)).toHaveBeenCalledWith('hinatazaka46', { date: '2024-09-14', member: SORANO.member_path, others: false }, expect.anything());
        expect(screen.queryByRole('switch')).toBeNull();
    });

    it('shows the gentle copy, never a 0, for a day without messages', async () => {
        vi.mocked(fetchDay).mockResolvedValue(dayPayload({ members: [], messages: [] }));
        renderDay();
        expect(await screen.findByText(i18n.t('memories.onThisDay.empty'))).toBeInTheDocument();
        expect(document.body.textContent).not.toMatch(/\b0 messages\b/);
    });

    it('switches to 歷年同一天: the same month-day in every year, without the cross-group switch', async () => {
        renderDay();
        await screen.findByTestId('day-merged');
        expect(fetchDayYears).not.toHaveBeenCalled();
        const pill = screen.getByRole('button', { name: 'Same day, every year' });
        await userEvent.click(pill);
        expect(pill).toHaveAttribute('aria-pressed', 'true');
        expect(vi.mocked(fetchDayYears)).toHaveBeenCalledWith('hinatazaka46', { monthDay: '09-14', member: undefined }, expect.anything());
        const lanes = await screen.findAllByTestId('day-years-lane');
        expect(lanes.map((l) => l.getAttribute('data-year'))).toEqual(['2024', '2025']);
        // the heading is the month-day alone; no cross-group switch (it reads the active group)
        expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('September 14');
        expect(screen.getByRole('heading', { level: 2 })).not.toHaveTextContent('2024');
        expect(screen.queryByRole('switch')).toBeNull();
        // no side padding in the scroller: the sticky axis sits flush with its left edge
        expect(screen.getByTestId('day-years').parentElement).not.toHaveClass('px-4');
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('memories_toggle', { target: 'day_years', outcome: 'on' });
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('memories_load', { target: 'day_years', outcome: 'ok', count: 2 });

        // a chip narrows every year to her; a year without her leaves the lanes
        const chip = (name: RegExp) => screen.getAllByRole('button', { name }).find((b) => b.hasAttribute('aria-pressed'))!;
        await userEvent.click(chip(/空野 ひかり/));
        expect(screen.getAllByTestId('day-years-lane')).toHaveLength(2);
        await userEvent.click(chip(/海辺 しずく/));
        expect(screen.getAllByTestId('day-years-lane').map((l) => l.getAttribute('data-year'))).toEqual(['2024']);

        await userEvent.click(screen.getByRole('button', { name: 'By member' }));
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('memories_toggle', { target: 'day_years', outcome: 'off' });
        expect(await screen.findByTestId('day-lanes')).toBeInTheDocument();
        expect(screen.getByRole('switch')).toBeInTheDocument();
    });

    it('asks 歷年同一天 for one person when a member is given', async () => {
        renderDay({ memberPath: SORANO.member_path });
        await screen.findByTestId('day-merged');
        await userEvent.click(screen.getByRole('button', { name: 'Same day, every year' }));
        expect(vi.mocked(fetchDayYears)).toHaveBeenCalledWith('hinatazaka46', { monthDay: '09-14', member: SORANO.member_path }, expect.anything());
    });

    it('shows the gentle copy when no year has this month-day', async () => {
        vi.mocked(fetchDayYears).mockResolvedValue(dayYearsPayload({ members: [], years: [] }));
        renderDay();
        await screen.findByTestId('day-merged');
        await userEvent.click(screen.getByRole('button', { name: 'Same day, every year' }));
        expect(await screen.findByText(i18n.t('memories.onThisDay.empty'))).toBeInTheDocument();
    });

    it('holds the capsule strip of the day under the header', async () => {
        renderDay();
        expect(await screen.findByTestId('capsule-strip')).toBeInTheDocument();
        expect(fetchCapsule).toHaveBeenCalledWith('hinatazaka46', { date: '2024-09-14' }, expect.any(AbortSignal));
    });

    it('keeps the capsule strip on a one-person day (the calendar member filter)', async () => {
        renderDay({ memberPath: '日向坂46/messages/34 空野 ひかり/58 空野 ひかり' });
        expect(await screen.findByTestId('capsule-strip')).toBeInTheDocument();
        expect(fetchCapsule).toHaveBeenCalledWith('hinatazaka46', { date: '2024-09-14' }, expect.any(AbortSignal));
    });

    it('has no capsule strip when the host turns it off (the card and film strip contexts)', async () => {
        renderDay({ showCapsule: false });
        await screen.findByTestId('day-merged');
        expect(screen.queryByTestId('capsule-strip')).toBeNull();
        expect(fetchCapsule).not.toHaveBeenCalled();
    });
});

describe('DayView keeps the previous day (F24)', () => {
    it('a day step keeps the previous day visible and aria-busy, and swaps when ready', async () => {
        const { rerender } = renderDay();
        await screen.findByTestId('day-merged');
        let finish: (v: ReturnType<typeof dayPayload>) => void = () => {};
        vi.mocked(fetchDay).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
        rerender(
            <NicknameProvider nickname="みーぱん">
                <DayView service="hinatazaka46" date="2024-09-15" />
            </NicknameProvider>,
        );
        await waitFor(() => expect(fetchDay).toHaveBeenLastCalledWith('hinatazaka46', expect.objectContaining({ date: '2024-09-15' }), expect.anything()));
        const kept = screen.getByTestId('day-merged');
        expect(kept.textContent).toContain('リハ終わり！');
        expect(kept.closest('[aria-busy="true"]')).not.toBeNull();
        expect(kept.closest('[inert]')).not.toBeNull();
        finish(dayPayload({ date: '2024-09-15', messages: [dayMessage(SORANO, { id: 77, ts: '2024-09-15T03:00:00Z', text: '次の日 🍜' })] }));
        await waitFor(() => expect(screen.getByTestId('day-merged').textContent).toContain('次の日 🍜'));
        expect(screen.getByTestId('day-merged').closest('[aria-busy="true"]')).toBeNull();
    });
});

describe('DayView never keeps an empty day', () => {
    it('a step away from an empty day shows the loading state, not the empty line under the new date', async () => {
        vi.mocked(fetchDay).mockResolvedValueOnce(dayPayload({ messages: [] }));
        const { rerender } = renderDay();
        expect(await screen.findByText('No memories from this day here yet. Try opening another day.')).toBeInTheDocument();
        vi.mocked(fetchDay).mockImplementationOnce(() => new Promise(() => {}));
        rerender(
            <NicknameProvider nickname="みーぱん">
                <DayView service="hinatazaka46" date="2024-09-15" />
            </NicknameProvider>,
        );
        expect(screen.queryByText('No memories from this day here yet. Try opening another day.')).toBeNull();
        await waitFor(() => expect(screen.getByRole('status', { name: 'Loading…' })).toBeInTheDocument());
    });
});

describe('DayView while the archive is away (503 rooms_unlisted)', () => {
    it.each([
        ['everyone', undefined],
        ['one person', SORANO.member_path],
    ])('the day (%s) shows the quiet could-not-load state, never the empty day, and Retry reads it again', async (_name, memberPath) => {
        vi.mocked(fetchDay).mockRejectedValueOnce(archiveAway());
        renderDay({ memberPath });
        const retry = await findCannotRead();
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('memories_load', { target: 'day', outcome: 'error', error_code: 503 });
        expect(screen.queryByText(/No memories from this day here yet/)).toBeNull();
        await userEvent.click(retry);
        await waitFor(() => expect(screen.queryByText(i18n.t('memories.common.loadError'))).toBeNull());
        expect(await screen.findByTestId('day-merged')).toBeInTheDocument();
    });

    it('歷年同一天 shows the quiet could-not-load state, never the empty line, and Retry reads it again', async () => {
        vi.mocked(fetchDayYears).mockReset().mockRejectedValueOnce(archiveAway()).mockResolvedValue(dayYearsPayload());
        renderDay();
        await userEvent.click(await screen.findByRole('button', { name: 'Same day, every year' }));
        const retry = await findCannotRead();
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('memories_load', { target: 'day_years', outcome: 'error', error_code: 503 });
        expect(screen.queryByText(/No memories from this day here yet/)).toBeNull();
        await userEvent.click(retry);
        await waitFor(() => expect(screen.queryByText(i18n.t('memories.common.loadError'))).toBeNull());
        expect(fetchDayYears).toHaveBeenCalledTimes(2);
    });
});
