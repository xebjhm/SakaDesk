import { describe, it, expect, afterAll, afterEach, beforeAll, beforeEach, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../__tests__/mocks/server';
import i18n from '../../../i18n';
import { RecapEntry } from './RecapEntry';
import { overviewFixture, recapCase } from './__fixtures__/v8';
import type { RecapOverview, RecapOverviewMember, RecapPayload } from './api';
import type { PollResult } from '../../../utils/pollJson';
import { motion } from '../../../design/tokens';
import { PERSONAL_VARIANTS } from './personal/personalVariants';

vi.mock('../../../utils/clientLog', () => ({ clientLog: vi.fn() }));
import { clientLog } from '../../../utils/clientLog';
// The real client, wrapped so a test can make one poll come back `skipped`.
vi.mock('./api', async (importOriginal) => {
    const real = await importOriginal<typeof import('./api')>();
    return { ...real, fetchRecapMembers: vi.fn(real.fetchRecapMembers), fetchMemberRecap: vi.fn(real.fetchMemberRecap) };
});
import { fetchMemberRecap, fetchRecapMembers } from './api';
// The real personal client, wrapped so a test can hand back a late answer that ignores its signal.
vi.mock('./personal/api', async (importOriginal) => {
    const real = await importOriginal<typeof import('./personal/api')>();
    return { ...real, fetchPersonal: vi.fn(real.fetchPersonal) };
});
import { fetchPersonal, type RecapPersonal } from './personal/api';
// The entry is tested apart from the slides: stand-ins for every key (`cover` the gate, as in the
// real registry; `contract.test.ts` renders the real ones) let it play a recap.
vi.mock('./slideRegistry', async (importOriginal) => {
    const real = await importOriginal<typeof import('./slideRegistry')>();
    const { fakeRegistry } = await import('./__fixtures__/fakeSlides');
    return { ...real, SLIDE_REGISTRY: fakeRegistry(real.SLIDE_KEYS) };
});

// The real page header, wrapped so a test can read every subtitle a render gave it.
vi.mock('../shared/PageHeader', async (importOriginal) => {
    const real = await importOriginal<typeof import('../shared/PageHeader')>();
    return { ...real, PageHeader: vi.fn(real.PageHeader) };
});
import { PageHeader } from '../shared/PageHeader';
// The calm wait before the quiet re-read of the home's "My year" is 0 here, so a read that fails
// twice shows its failed state at once (its length is pinned in MemoriesFeature.quietReread.test.tsx).
vi.mock('../shared/useMemoriesQuery', async (importOriginal) => ({
    ...await importOriginal<typeof import('../shared/useMemoriesQuery')>(), REFRESH_WHILE_MS: 0,
}));

const loadLogs = () => vi.mocked(clientLog).mock.calls.filter(([e]) => e === 'recap_load');
const playLogs = () => vi.mocked(clientLog).mock.calls.filter(([e]) => e === 'recap_play');
const opens = () => playLogs().filter(([, f]) => (f as { phase?: string }).phase === 'open');

/** The fixture's two members: A (full, oshi, titled) and B (short: no recap to open). */
const [A, B] = overviewFixture().members;
const MEMBER_PATH = A.member_path;
const PATH_B = B.member_path;
const NAME_A = new RegExp(A.name);
const NAME_B = new RegExp(B.name);
/** B with a recap of her own (the fixture's B is `short`), for the tests that need two to open. */
const OPEN_B: RecapOverviewMember = { ...B, tier: 'standard' };
/** A third member with no recap at all. */
const QUIET_C: RecapOverviewMember = {
    member_path: '日向坂46/messages/12 月丘 みのり/12 月丘 みのり', member_id: '12', name: '月丘 みのり',
    tier: 'none', oshi: false, title_key: null,
};

/** The fixture overview as it is (A `full`, B `short`): one member to open, one quiet card. */
const overview = (over: Partial<RecapOverview> = {}): RecapOverview => ({ ...overviewFixture(), ...over });
/** A's recap: the fixture's `standard` case (six slides). */
const SLIDES = recapCase('standard').slides.length;

/** Opens A from the member list, the one way into a member's recap. */
async function openA(): Promise<void> {
    await userEvent.click(await screen.findByRole('button', { name: NAME_A }));
}

function serve(opts: { overview?: (year: number) => RecapOverview | null; recap?: RecapPayload } = {}) {
    const seen = { members: [] as number[], member: [] as string[] };
    server.use(
        http.get('/api/memories/:service/recap/:year/members', ({ params }) => {
            const year = Number(params.year);
            seen.members.push(year);
            const body = opts.overview ? opts.overview(year) : overview({ year });
            return body ? HttpResponse.json(body) : HttpResponse.json({ detail: 'x' }, { status: 500 });
        }),
        http.get('/api/memories/:service/recap/:year', ({ request }) => {
            seen.member.push(new URL(request.url).searchParams.get('member') ?? '');
            return HttpResponse.json(opts.recap ?? recapCase('standard'));
        }),
    );
    return seen;
}

const personalHandler = (body: object) =>
    http.get('/api/memories/:service/recap/:year/personal', ({ params }) => HttpResponse.json({ ...body, year: Number(params.year) }));

beforeAll(async () => { await i18n.changeLanguage('ja'); });
beforeEach(() => {
    vi.mocked(clientLog).mockClear();
    // 2026 is the current (open, partial) year; only `Date` is faked so msw and user-event keep their timers.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-10T12:00:00+09:00'));
});
afterEach(() => { vi.useRealTimers(); });

describe('RecapEntry', () => {
    it('heads a slope group\'s list with the slope, and any other group\'s with "together"', async () => {
        serve();
        const slope = render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(i18n.t('recap.entry.heading'));
        slope.unmount();
        serve();
        render(<RecapEntry service="yodel" year={2026} onBack={() => {}} />);
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(i18n.t('recap.entry.headingTogether'));
        expect(i18n.t('recap.entry.headingTogether')).toBe('一緒に歩いた一年');
    });

    it('lists members with a recap and their title chips', async () => {
        serve();
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        const row = await screen.findByRole('button', { name: NAME_A });
        expect(row).toHaveTextContent(i18n.t('recap.titles.nickname'));
        // A `short` member has no recap to open: a quiet 来年のあなたへ card, and no opening.
        expect(screen.queryByRole('button', { name: NAME_B })).toBeNull();
        expect(screen.getByTestId('recap-quiet-member')).toHaveTextContent(B.name);
        expect(screen.getByTestId('recap-quiet-member')).toHaveTextContent('来年のあなたへ');
        expect(screen.queryByTestId('opening-star')).toBeNull();
        expect(loadLogs()).toContainEqual(['recap_load', expect.objectContaining({ target: 'members', outcome: 'ok', count: 1 })]);
    });

    it('shows short and none members alike as quiet cards, in the overview\'s order', async () => {
        serve({ overview: (year) => overview({ year, members: [QUIET_C, A, B] }) });
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        await screen.findByRole('button', { name: NAME_A });
        expect(screen.getAllByTestId('recap-quiet-member').map((el) => el.textContent)).toEqual([
            expect.stringContaining(QUIET_C.name), expect.stringContaining(B.name),
        ]);
        expect(screen.queryByTestId('opening-star')).toBeNull();
        expect(loadLogs()).toContainEqual(['recap_load', expect.objectContaining({ target: 'members', outcome: 'ok', count: 1 })]);
    });

    it('a year whose members are all short or none shows the empty state, never a row to open', async () => {
        serve({ overview: (year) => overview({ year, members: [B, QUIET_C] }) });
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        expect(await screen.findByText('来年のあなたへ')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: NAME_B })).toBeNull();
        expect(screen.queryByText(i18n.t('recap.entry.partial', { year: 2026 }))).toBeNull();
        expect(loadLogs()).toContainEqual(['recap_load', expect.objectContaining({ target: 'members', outcome: 'empty', count: 0 })]);
    });

    it('steps the year with the chooser', async () => {
        const seen = serve();
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        await screen.findByRole('button', { name: NAME_A });
        await userEvent.click(screen.getByRole('button', { name: '前の年' }));
        await waitFor(() => expect(seen.members).toContain(2025));
        expect(screen.getByText('2025年')).toBeInTheDocument();
    });

    it('never draws one year\'s list or partial line under another year, not even for one render', async () => {
        // 2026 is partial with A to open; 2025 is final, and its list never answers.
        server.use(http.get('/api/memories/:service/recap/:year/members', ({ params }) => (
            Number(params.year) === 2026 ? HttpResponse.json(overview({ year: 2026, phase: 'partial' })) : new Promise<never>(() => {})
        )));
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        await screen.findByRole('button', { name: NAME_A });
        expect(screen.getByText(i18n.t('recap.entry.partial', { year: 2026 }))).toBeInTheDocument();
        // 2026's personal answer is a read of its own and may come after the list: once it is in,
        // no 2026 render is left to land inside the count (it would rightly carry 2026's line).
        await act(async () => { const reads = vi.mocked(fetchPersonal).mock.results; await reads[reads.length - 1]?.value; });
        vi.mocked(PageHeader).mockClear();
        await userEvent.click(screen.getByRole('button', { name: '前の年' }));
        expect(screen.getByText('2025年')).toBeInTheDocument();
        // Every render after the step: no partial line (2026's) under 2025, and no row of 2026.
        const subtitles = vi.mocked(PageHeader).mock.calls.map(([props]) => props.subtitle);
        expect(subtitles.length).toBeGreaterThan(0);
        expect(subtitles.every((sub) => sub === undefined)).toBe(true);
        expect(screen.queryByRole('button', { name: NAME_A })).toBeNull();
        expect(screen.getByRole('status')).toBeInTheDocument();
    });

    it('opens the player for a member and returns on close', async () => {
        const seen = serve();
        render(<RecapEntry service="hinatazaka46" year={2026} nickname="ゆき" onBack={() => {}} />);
        await userEvent.click(await screen.findByRole('button', { name: NAME_A }));
        // The cover gate first: it waits for its ▶, with no progress bar over it.
        expect(await screen.findByTestId('recap-stage')).toHaveAttribute('data-slide', 'cover');
        expect(screen.queryByRole('progressbar')).toBeNull();
        expect(seen.member).toEqual([MEMBER_PATH]);
        await userEvent.keyboard('{Escape}');
        expect(await screen.findByRole('button', { name: NAME_A })).toBeInTheDocument();
    });

    it('Esc in the player puts focus back on that member\'s row', async () => {
        serve();
        render(<RecapEntry service="hinatazaka46" year={2026} nickname="ゆき" onBack={() => {}} />);
        await userEvent.click(await screen.findByRole('button', { name: NAME_A }));
        await screen.findByTestId('recap-stage');
        await userEvent.keyboard('{Escape}');
        const row = await screen.findByRole('button', { name: NAME_A });
        await waitFor(() => expect(document.activeElement).toBe(row));
    });

    it('the quiet card\'s Back puts focus on that member\'s row', async () => {
        serve({ recap: { ...recapCase('standard'), tier: 'full', slides: [], poster: null } });
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        await openA();
        await userEvent.click(await screen.findByRole('button', { name: i18n.t('recap.poster.backToList') }));
        const row = await screen.findByRole('button', { name: NAME_A });
        await waitFor(() => expect(document.activeElement).toBe(row));
    });

    it('a member load that timed out keeps Back in the page header, which returns focus to her row', async () => {
        serve();
        vi.mocked(fetchMemberRecap).mockResolvedValueOnce({ status: 'timeout' });
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        await openA();
        expect(await screen.findByRole('alert')).toHaveAttribute('data-kind', 'timeout');
        expect(screen.getByRole('button', { name: '再試行' })).toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: i18n.t('recap.poster.backToList') }));
        const row = await screen.findByRole('button', { name: NAME_A });
        await waitFor(() => expect(document.activeElement).toBe(row));
    });

    describe('a member\'s wait, failure and quiet card sit on the list\'s paper page', () => {
        const onePage = () => {
            const header = screen.getByTestId('memories-page-header');
            expect(screen.getByTestId('recap-entry')).toHaveAttribute('data-memories-paper');
            expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
            expect(header).toContainElement(screen.getByRole('heading', { level: 1, name: i18n.t('recap.entry.heading') }));
            expect(header).toContainElement(screen.getByRole('button', { name: i18n.t('recap.poster.backToList') }));
        };

        it('the wait', async () => {
            serve();
            vi.mocked(fetchMemberRecap).mockImplementationOnce(() => new Promise(() => {}));
            render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
            await openA();
            await screen.findByTestId('memories-page-header');
            onePage();
        });

        it('the failure', async () => {
            serve();
            vi.mocked(fetchMemberRecap).mockResolvedValueOnce({ status: 'timeout' });
            render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
            await openA();
            await screen.findByRole('alert');
            onePage();
            // Back lives in the header only: the card offers Retry, not a second Back.
            expect(screen.queryByRole('button', { name: i18n.t('recap.entry.back') })).toBeNull();
        });

        it('the quiet card', async () => {
            serve({ recap: { ...recapCase('standard'), tier: 'full', slides: [], poster: null } });
            render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
            await openA();
            await screen.findByText('来年のあなたへ');
            onePage();
            expect(screen.queryByRole('button', { name: i18n.t('recap.entry.back') })).toBeNull();
        });
    });

    it('the failed card of a member load takes focus on Retry when focus had fallen to the page', async () => {
        serve();
        vi.mocked(fetchMemberRecap).mockResolvedValueOnce({ status: 'timeout' });
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        await openA();
        await screen.findByRole('alert');
        expect(document.activeElement).toBe(screen.getByRole('button', { name: '再試行' }));
    });

    it('the quiet card of a member load takes focus on the page heading when focus had fallen to the page', async () => {
        serve({ recap: { ...recapCase('standard'), tier: 'full', slides: [], poster: null } });
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        await openA();
        await screen.findByText('来年のあなたへ');
        expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }));
    });

    it('reopening the same member logs open exactly once per opening', async () => {
        serve();
        render(<RecapEntry service="hinatazaka46" year={2026} nickname="ゆき" onBack={() => {}} />);
        await userEvent.click(await screen.findByRole('button', { name: NAME_A }));
        await screen.findByTestId('recap-stage');
        expect(opens()).toHaveLength(1);
        await userEvent.keyboard('{Escape}');
        await userEvent.click(await screen.findByRole('button', { name: NAME_A }));
        await screen.findByTestId('recap-stage');
        expect(opens()).toHaveLength(2);
    });

    it('never mounts the player for member B with member A\'s recap', async () => {
        let releaseB: () => void = () => {};
        const bReady = new Promise<void>((resolve) => { releaseB = resolve; });
        server.use(
            http.get('/api/memories/:service/recap/:year/members', () => HttpResponse.json(overview({
                members: [{ ...A, title_key: null }, { ...OPEN_B, title_key: null }],
            }))),
            http.get('/api/memories/:service/recap/:year', async ({ request }) => {
                const member = new URL(request.url).searchParams.get('member');
                if (member === PATH_B) {
                    await bReady;
                    const recapB = recapCase('standard');
                    recapB.member = { ...recapB.member, id: B.member_id, name: B.name };
                    return HttpResponse.json(recapB);
                }
                return HttpResponse.json(recapCase('standard'));
            }),
        );
        render(<RecapEntry service="hinatazaka46" year={2026} nickname="ゆき" onBack={() => {}} />);
        // Two members with a recap: the opening plays first; Esc goes on to the list.
        expect(await screen.findByTestId('recap-stage')).toHaveAttribute('data-slide', 'o1_stars');
        await userEvent.keyboard('{Escape}');
        await userEvent.click(await screen.findByRole('button', { name: NAME_A }));
        await screen.findByTestId('recap-stage');
        await userEvent.keyboard('{Escape}');
        vi.mocked(clientLog).mockClear();
        await userEvent.click(await screen.findByRole('button', { name: NAME_B }));
        expect(screen.queryByTestId('recap-stage')).toBeNull();
        expect(screen.getByRole('status')).toBeInTheDocument();
        expect(playLogs().filter(([, f]) => (f as { member_id?: string }).member_id === A.member_id)).toEqual([]);
        releaseB();
        expect(await screen.findByTestId('recap-stage')).toBeInTheDocument();
        expect(opens()).toEqual([['recap_play', expect.objectContaining({ phase: 'open', member_id: B.member_id })]]);
    });

    it('stands in a gentle word when the nickname is unset, and logs the fallback', async () => {
        serve();
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        await openA();
        expect(await screen.findByTestId('fake-cover')).toHaveTextContent('あなた');
        expect(loadLogs()).toContainEqual(['recap_load', expect.objectContaining({ target: 'member', outcome: 'ok', count: SLIDES, fallback: 'no_nickname' })]);
    });

    it.each(['tier_none', 'tier_short'] as const)('shows a gentle state, never a 0, for the %s recap', async (name) => {
        serve({ recap: recapCase(name) });
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        await openA();
        expect(await screen.findByText('来年のあなたへ')).toBeInTheDocument();
        expect(screen.queryByTestId('recap-stage')).toBeNull();
        expect(document.body.textContent).not.toMatch(/\b0\b/);
        expect(loadLogs()).toContainEqual(['recap_load', expect.objectContaining({ target: 'member', outcome: 'empty', count: 0 })]);
    });

    it('shows the quiet card for a full member under the four-slide floor (served with no slides)', async () => {
        serve({ recap: { ...recapCase('standard'), tier: 'full', slides: [], poster: null } });
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        await openA();
        expect(await screen.findByText('来年のあなたへ')).toBeInTheDocument();
        expect(screen.queryByTestId('recap-stage')).toBeNull();
        expect(loadLogs()).toContainEqual(['recap_load', expect.objectContaining({ target: 'member', outcome: 'empty', count: 0 })]);
        await userEvent.click(screen.getByRole('button', { name: i18n.t('recap.poster.backToList') }));
        expect(await screen.findByRole('button', { name: NAME_A })).toBeInTheDocument();
    });

    it('shows a gentle state when no member has a recap this year', async () => {
        serve({ overview: (year) => overview({ year, members: [] }) });
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        expect(await screen.findByText('来年のあなたへ')).toBeInTheDocument();
    });

    it('a past year\'s quiet cards never speak of "next year"', async () => {
        serve();
        render(<RecapEntry service="hinatazaka46" year={2024} years={[2024, 2026]} onBack={() => {}} />);
        const quiet = await screen.findByTestId('recap-quiet-member');
        expect(quiet).toHaveTextContent('これからのあなたへ');
        expect(quiet).not.toHaveTextContent('来年');
    });

    it('a past year with nobody to look back on uses the any-year wording', async () => {
        serve({ overview: (year) => overview({ year, members: [] }) });
        render(<RecapEntry service="hinatazaka46" year={2024} years={[2024]} onBack={() => {}} />);
        expect(await screen.findByText('これからのあなたへ')).toBeInTheDocument();
        expect(screen.queryByText('来年のあなたへ')).toBeNull();
    });

    it('offers a retry when the overview fails', async () => {
        let fail = true;
        serve({ overview: (year) => (fail ? null : overview({ year })) });
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        const retry = await screen.findByRole('button', { name: '再試行' });
        fail = false;
        await userEvent.click(retry);
        expect(await screen.findByRole('button', { name: NAME_A })).toBeInTheDocument();
    });

    it('shows the retry state and logs it when the overview poll is skipped', async () => {
        serve();
        vi.mocked(fetchRecapMembers).mockResolvedValueOnce({ status: 'skipped' });
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        await userEvent.click(await screen.findByRole('button', { name: '再試行' }));
        expect(await screen.findByRole('button', { name: NAME_A })).toBeInTheDocument();
        expect(loadLogs()).toContainEqual(['recap_load', { target: 'members', outcome: 'skipped' }]);
    });

    it('shows the retry state and logs it when the member poll is skipped', async () => {
        serve();
        vi.mocked(fetchMemberRecap).mockResolvedValueOnce({ status: 'skipped' });
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        await openA();
        await userEvent.click(await screen.findByRole('button', { name: '再試行' }));
        expect(await screen.findByTestId('recap-stage')).toBeInTheDocument();
        expect(loadLogs()).toContainEqual(['recap_load', expect.objectContaining({ target: 'member', outcome: 'skipped', wait_ms: expect.any(Number) })]);
    });

    it('goes back to the hub', async () => {
        serve();
        const onBack = vi.fn();
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={onBack} />);
        await userEvent.click(screen.getByRole('button', { name: '戻る' }));
        expect(onBack).toHaveBeenCalled();
    });

    it('returns to the member list after the last slide, with no poster, and logs the end', async () => {
        serve({ recap: { ...recapCase('standard'), poster: null } });
        render(<RecapEntry service="hinatazaka46" year={2026} nickname="ゆき" onBack={() => {}} />);
        await userEvent.click(await screen.findByRole('button', { name: NAME_A }));
        expect(await screen.findByTestId('recap-stage')).toHaveAttribute('data-slide', 'cover');
        for (let i = 0; i < SLIDES; i += 1) await userEvent.keyboard('{ArrowRight}');
        expect(await screen.findByRole('button', { name: NAME_A })).toBeInTheDocument();
        expect(screen.queryByTestId('recap-stage')).toBeNull();
        expect(playLogs()).toContainEqual(['recap_play', expect.objectContaining({ phase: 'end', count: SLIDES, member_id: A.member_id })]);
        expect(vi.mocked(clientLog).mock.calls.filter(([e]) => e === 'recap_poster')).toEqual([]);
        // No poster shortcut on the member row.
        expect(screen.getAllByRole('button').filter((b) => b.closest('li'))).toHaveLength(1);
        // Opening her again plays from the first slide.
        await userEvent.click(screen.getByRole('button', { name: NAME_A }));
        expect(await screen.findByTestId('recap-stage')).toHaveAttribute('data-slide', 'cover');
        expect(opens()).toHaveLength(2);
    });

    describe('the year poster', () => {
        /** `full_final` has a poster: its end opens the poster page. */
        const POSTERED = () => recapCase('full_final');
        const posterLogs = () => vi.mocked(clientLog).mock.calls.filter(([e]) => e === 'recap_poster');

        it('opens the poster page after the last slide when there is a poster', async () => {
            const recap = POSTERED();
            serve({ recap });
            render(<RecapEntry service="hinatazaka46" year={2026} nickname="ゆき" onBack={() => {}} />);
            await userEvent.click(await screen.findByRole('button', { name: NAME_A }));
            expect(await screen.findByTestId('recap-stage')).toHaveAttribute('data-slide', 'cover');
            for (let i = 0; i < recap.slides.length; i += 1) await userEvent.keyboard('{ArrowRight}');
            const heading = await screen.findByRole('heading', { name: '一年のポスター' });
            // Focus and `open` come from the page's mount effect, which may run after the node is found.
            await waitFor(() => expect(heading).toHaveFocus());
            expect(screen.queryByTestId('recap-stage')).toBeNull();
            await waitFor(() => expect(posterLogs()).toContainEqual(['recap_poster', expect.objectContaining({ phase: 'open', surface: 'end', member_id: A.member_id })]));
            await userEvent.click(screen.getByRole('button', { name: '一覧に戻る' }));
            const row = await screen.findByRole('button', { name: NAME_A });
            await waitFor(() => expect(document.activeElement).toBe(row));
            expect(screen.queryByTestId('poster-export')).toBeNull();
        });

        it('Watch again restarts the player at the cover', async () => {
            const recap = POSTERED();
            serve({ recap });
            render(<RecapEntry service="hinatazaka46" year={2026} nickname="ゆき" onBack={() => {}} />);
            await openA();
            expect(await screen.findByTestId('recap-stage')).toHaveAttribute('data-slide', 'cover');
            for (let i = 0; i < recap.slides.length; i += 1) await userEvent.keyboard('{ArrowRight}');
            await userEvent.click(await screen.findByRole('button', { name: 'もう一度見る' }));
            expect(await screen.findByTestId('recap-stage')).toHaveAttribute('data-slide', 'cover');
            expect(screen.queryByRole('heading', { name: '一年のポスター' })).toBeNull();
            expect(opens()).toHaveLength(2);
        });

        describe('Watch again after a press on the poster page', () => {
            /** Open A's poster page from the cover, and press "Another sentence". */
            async function pressOnPoster(seen: { member: string[] }) {
                render(<RecapEntry service="hinatazaka46" year={2026} nickname="ゆき" onBack={() => {}} />);
                await openA();
                await userEvent.click(await screen.findByRole('button', { name: 'poster' }));
                await screen.findByRole('heading', { name: '一年のポスター' });
                const before = seen.member.length;
                await userEvent.click(screen.getByRole('button', { name: '別のひとこと' }));
                return before;
            }

            it('writes the press first, then loads the payload again and plays it from the cover', async () => {
                const old = POSTERED();
                // After the write the store answers a different payload: one slide fewer, so the
                // story's progress bar tells which payload it plays.
                const stored = POSTERED();
                const dropAt = stored.slides.findIndex((s) => s.key !== 'cover' && s.key !== 'sentence');
                stored.slides.splice(dropAt, 1);
                const puts: unknown[] = [];
                server.use(
                    http.get('/api/memories/:service/recap/:year/members', ({ params }) => HttpResponse.json(overview({ year: Number(params.year) }))),
                    http.get('/api/memories/:service/recap/:year', () => HttpResponse.json(puts.length > 0 ? stored : old)),
                    http.put('/api/memories/:service/recap/:year/choice', async ({ request }) => {
                        puts.push(await request.json());
                        return new HttpResponse(null, { status: 204 });
                    }),
                );
                render(<RecapEntry service="hinatazaka46" year={2026} nickname="ゆき" onBack={() => {}} />);
                await openA();
                await userEvent.click(await screen.findByRole('button', { name: 'poster' }));
                await screen.findByRole('heading', { name: '一年のポスター' });
                expect(screen.queryAllByTestId('recap-progress-segment')).toHaveLength(0);
                await userEvent.click(screen.getByRole('button', { name: '別のひとこと' }));
                await userEvent.click(screen.getByRole('button', { name: 'もう一度見る' }));
                expect(await screen.findByTestId('recap-stage')).toHaveAttribute('data-slide', 'cover');
                expect(puts).toHaveLength(1);
                // The story plays the payload asked for after the write, not the one the page had
                // (its progress bar shows once the cover's ▶ starts it).
                await userEvent.click(screen.getByRole('button', { name: 'start' }));
                // One segment per slide after the cover (the gate has none).
                const segments = (r: typeof stored) => r.slides.filter((s) => s.key !== 'cover').length;
                await waitFor(() => expect(screen.getAllByTestId('recap-progress-segment')).toHaveLength(segments(stored)));
                expect(segments(old)).not.toBe(segments(stored));
                expect(stored.slides.length).toBe(old.slides.length - 1);
                expect(screen.queryByRole('heading', { name: '一年のポスター' })).toBeNull();
            });

            it('waits for a write still in flight before it leaves', async () => {
                const seen = serve({ recap: POSTERED() });
                let release!: () => void;
                const gate = new Promise<void>((r) => { release = r; });
                server.use(http.put('/api/memories/:service/recap/:year/choice', async () => {
                    await gate;
                    return new HttpResponse(null, { status: 204 });
                }));
                const before = await pressOnPoster(seen);
                await userEvent.click(screen.getByRole('button', { name: 'もう一度見る' }));
                await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
                expect(screen.getByRole('heading', { name: '一年のポスター' })).toBeInTheDocument();
                expect(screen.queryByTestId('recap-stage')).toBeNull();
                release();
                expect(await screen.findByTestId('recap-stage')).toHaveAttribute('data-slide', 'cover');
                expect(seen.member.length).toBeGreaterThan(before);
            });

            it('a failed write keeps the poster page with its error line, and plays nothing', async () => {
                const seen = serve({ recap: POSTERED() });
                server.use(http.put('/api/memories/:service/recap/:year/choice', () => HttpResponse.json({ detail: 'store_unavailable' }, { status: 503 })));
                const before = await pressOnPoster(seen);
                await userEvent.click(screen.getByRole('button', { name: 'もう一度見る' }));
                expect(await screen.findByRole('alert')).toHaveTextContent('選択を保存できませんでした');
                expect(screen.getByRole('heading', { name: '一年のポスター' })).toBeInTheDocument();
                expect(screen.queryByTestId('recap-stage')).toBeNull();
                expect(seen.member.length).toBe(before);
            });
        });

        it('with no nickname, the poster draws the same fallback word as the story, without the nickname switch', async () => {
            serve({ recap: POSTERED() });
            render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
            await openA();
            expect(await screen.findByTestId('fake-cover')).toHaveTextContent('あなた');
            await userEvent.click(screen.getByRole('button', { name: 'poster' }));
            await screen.findByRole('heading', { name: '一年のポスター' });
            expect(screen.queryByRole('switch', { name: 'ニックネームを表示' })).toBeNull();
            expect(screen.getAllByTestId('poster-text')[0]).toHaveTextContent('あなた');
        });

        // The UI language's own word for "you", which her words never show in place of the nickname.
        describe.each([['en', 'you'], ['zh-TW', '你']] as const)('in %s, her words keep her own language', (lng, uiYou) => {
            beforeAll(async () => { await i18n.changeLanguage(lng); });
            afterAll(async () => { await i18n.changeLanguage('ja'); });

            const openPoster = async (nickname?: string) => {
                serve({ recap: POSTERED() });
                render(<RecapEntry service="hinatazaka46" year={2026} nickname={nickname} onBack={() => {}} />);
                await openA();
                const cover = await screen.findByTestId('fake-cover');
                const story = cover.textContent ?? '';
                await userEvent.click(screen.getByRole('button', { name: 'poster' }));
                await screen.findByRole('heading', { name: i18n.t('recap.poster.heading') });
                return story;
            };

            it('a blank nickname is 「あなた」 inside her sentence, in the story and on both copies of the poster', async () => {
                const story = await openPoster();
                expect(story).toContain('あなた');
                expect(story).not.toContain(uiYou);
                const texts = screen.getAllByTestId('poster-text');
                // The preview and the copy Save draws.
                expect(texts).toHaveLength(2);
                for (const text of texts) {
                    expect(text).toHaveTextContent('あなた');
                    expect(text).not.toHaveTextContent(uiYou);
                }
                // The foot, the app's own line, names no fallback word in any language.
                for (const foot of screen.getAllByTestId('poster-foot')) {
                    expect(foot).not.toHaveTextContent('あなた');
                    expect(foot).not.toHaveTextContent(i18n.t('recap.poster.withNickname', { nickname: '' }).trim());
                }
            });

            it('a nickname that is set is drawn as it is, and the foot names it', async () => {
                const story = await openPoster('ゆき');
                expect(story).toContain('ゆき');
                expect(story).not.toContain('あなた');
                for (const text of screen.getAllByTestId('poster-text')) expect(text).toHaveTextContent('ゆき');
                for (const foot of screen.getAllByTestId('poster-foot')) expect(foot).toHaveTextContent('ゆき');
            });
        });

        it('the cover offers Poster only with a poster', async () => {
            serve({ recap: POSTERED() });
            const { unmount } = render(<RecapEntry service="hinatazaka46" year={2026} nickname="ゆき" onBack={() => {}} />);
            await openA();
            expect(await screen.findByTestId('fake-cover')).toHaveAttribute('data-callbacks', 'start poster');
            await userEvent.click(screen.getByRole('button', { name: 'poster' }));
            const heading = await screen.findByRole('heading', { name: '一年のポスター' });
            // Focus and `open` come from the page's mount effect, which may run after the node is found.
            await waitFor(() => expect(heading).toHaveFocus());
            await waitFor(() => expect(posterLogs()).toContainEqual(['recap_poster', expect.objectContaining({ phase: 'open', surface: 'cover' })]));
            unmount();
            serve({ recap: { ...recapCase('standard'), poster: null } });
            render(<RecapEntry service="hinatazaka46" year={2026} nickname="ゆき" onBack={() => {}} />);
            await openA();
            expect(await screen.findByTestId('fake-cover')).toHaveAttribute('data-callbacks', 'start');
            expect(screen.queryByRole('button', { name: 'poster' })).toBeNull();
        });
    });

    describe('multi-member opening', () => {
        const TWO = () => overview({
            members: [{ ...A, title_key: 'recap.titles.first' }, OPEN_B, QUIET_C],
            opening: { star_order: [A.member_id, B.member_id, '12'], first_message: null, oyasumi_total: 120 },
        });
        const openingLogs = () => vi.mocked(clientLog).mock.calls.filter(([e]) => e === 'recap_opening');

        it('plays the opening first, then shows the list, and does not replay it on returning', async () => {
            serve({ overview: (year) => ({ ...TWO(), year }) });
            render(<RecapEntry service="hinatazaka46" year={2026} nickname="ゆき" onBack={() => {}} />);
            expect(await screen.findByTestId('recap-stage')).toHaveAttribute('data-slide', 'o1_stars');
            expect(screen.getAllByTestId('opening-star')).toHaveLength(3);
            await userEvent.keyboard('{ArrowRight}');
            expect(screen.getByTestId('recap-stage')).toHaveAttribute('data-slide', 'o2_titles');
            await userEvent.keyboard('{ArrowRight}');
            await userEvent.click(await screen.findByRole('button', { name: NAME_A }));
            expect(await screen.findByTestId('recap-stage')).toHaveAttribute('data-slide', 'cover');
            await userEvent.keyboard('{Escape}');
            expect(await screen.findByRole('button', { name: NAME_A })).toBeInTheDocument();
            expect(screen.queryByTestId('opening-star')).toBeNull();
            expect(openingLogs().map(([, f]) => (f as { phase: string }).phase)).toEqual(['show', 'end']);
        });

        it('skips the opening for a single member with a recap', async () => {
            serve();
            render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
            expect(await screen.findByRole('button', { name: NAME_A })).toBeInTheDocument();
            expect(screen.queryByTestId('opening-star')).toBeNull();
            expect(openingLogs()).toEqual([['recap_opening', { phase: 'skip', reason: 'single_member', count: 1 }]]);
        });

        it('logs the single-member skip once per year, not on every visit to it', async () => {
            const seen = serve();
            render(<RecapEntry service="hinatazaka46" year={2026} years={[2025, 2026]} onBack={() => {}} />);
            await screen.findByRole('button', { name: NAME_A });
            await userEvent.click(screen.getByRole('button', { name: '前の年' }));
            await waitFor(() => expect(seen.members).toContain(2025));
            await screen.findByRole('button', { name: NAME_A });
            await userEvent.click(screen.getByRole('button', { name: '次の年' }));
            await waitFor(() => expect(seen.members.filter((y) => y === 2026)).toHaveLength(2));
            await screen.findByRole('button', { name: NAME_A });
            expect(openingLogs()).toEqual([
                ['recap_opening', { phase: 'skip', reason: 'single_member', count: 1 }],
                ['recap_opening', { phase: 'skip', reason: 'single_member', count: 1 }],
            ]);
        });

        it('a year whose list was shown counts as opened: back to it when it has grown to two, the list and no opening', async () => {
            const seen = serve({ overview: (year) => (year === 2026 && seen2026() > 1 ? overview({ year, members: [A, OPEN_B] }) : overview({ year })) });
            function seen2026() { return seen.members.filter((y) => y === 2026).length; }
            render(<RecapEntry service="hinatazaka46" year={2026} years={[2025, 2026]} onBack={() => {}} />);
            await screen.findByRole('button', { name: NAME_A });
            expect(screen.queryByTestId('opening-star')).toBeNull();
            await userEvent.click(screen.getByRole('button', { name: '前の年' }));
            await waitFor(() => expect(seen.members).toContain(2025));
            await screen.findByRole('button', { name: NAME_A });
            await userEvent.click(screen.getByRole('button', { name: '次の年' }));
            expect(await screen.findByRole('button', { name: NAME_B })).toBeInTheDocument();
            expect(screen.getByRole('button', { name: NAME_A })).toBeInTheDocument();
            expect(screen.queryByTestId('recap-stage')).toBeNull();
            expect(screen.queryByTestId('opening-star')).toBeNull();
            expect(openingLogs()).toContainEqual(['recap_opening', { phase: 'skip', reason: 'list_shown', count: 2 }]);
        });

        // `list_shown` is for a year whose opening never played: after one that played, a later
        // read of that year with two members has no opening to leave out, so it logs no skip.
        it('after an opening that played, a later read of that year with two leaves no list_shown line', async () => {
            const seen = serve({ overview: (year) => ({ ...TWO(), year }) });
            render(<RecapEntry service="hinatazaka46" year={2026} years={[2025, 2026]} nickname="ゆき" onBack={() => {}} />);
            await screen.findByTestId('recap-stage');
            await userEvent.keyboard('{Escape}');
            await screen.findByRole('button', { name: NAME_A });
            await userEvent.click(screen.getByRole('button', { name: '前の年' }));
            await waitFor(() => expect(seen.members).toContain(2025));
            // 2025 has two as well: its own opening plays; close it and step back.
            await screen.findByTestId('recap-stage');
            await userEvent.keyboard('{Escape}');
            await screen.findByRole('button', { name: NAME_A });
            await userEvent.click(screen.getByRole('button', { name: '次の年' }));
            await waitFor(() => expect(seen.members.filter((y) => y === 2026)).toHaveLength(2));
            expect(await screen.findByRole('button', { name: NAME_B })).toBeInTheDocument();
            expect(screen.queryByTestId('recap-stage')).toBeNull();
            const phases = openingLogs().map(([, f]) => f as { phase: string; reason?: string });
            expect(phases.filter((f) => f.reason === 'list_shown')).toEqual([]);
            expect(phases.filter((f) => f.phase === 'skip')).toEqual([]);
        });

        it('puts focus on the list heading when the opening ends, never on <body>', async () => {
            serve({ overview: (year) => ({ ...TWO(), year }) });
            render(<RecapEntry service="hinatazaka46" year={2026} nickname="ゆき" onBack={() => {}} />);
            await screen.findByTestId('recap-stage');
            await userEvent.keyboard('{ArrowRight}');
            await userEvent.keyboard('{ArrowRight}');
            const heading = await screen.findByRole('heading', { level: 1, name: i18n.t('recap.entry.heading') });
            await waitFor(() => expect(document.activeElement).toBe(heading));
            expect(screen.getByTestId('memories-page-header')).toContainElement(heading);
            expect(screen.getByTestId('recap-entry')).toHaveAttribute('data-memories-paper');
        });

        it('puts focus on the list heading when the opening is closed with Esc', async () => {
            serve({ overview: (year) => ({ ...TWO(), year }) });
            render(<RecapEntry service="hinatazaka46" year={2026} nickname="ゆき" onBack={() => {}} />);
            await screen.findByTestId('recap-stage');
            await userEvent.keyboard('{Escape}');
            const heading = await screen.findByRole('heading', { level: 1, name: i18n.t('recap.entry.heading') });
            await waitFor(() => expect(document.activeElement).toBe(heading));
        });

        it('leaves focus where the fan put it when the opening ends, if not on <body>', async () => {
            serve({ overview: (year) => ({ ...TWO(), year }) });
            render(<><button type="button">elsewhere</button><RecapEntry service="hinatazaka46" year={2026} nickname="ゆき" onBack={() => {}} /></>);
            await screen.findByTestId('recap-stage');
            const elsewhere = screen.getByRole('button', { name: 'elsewhere' });
            elsewhere.focus();
            // Close through the player's button without moving focus (a click event, no pointer focus).
            fireEvent.click(screen.getByRole('button', { name: i18n.t('common.close') }));
            await screen.findByRole('heading', { level: 1, name: i18n.t('recap.entry.heading') });
            await screen.findByRole('button', { name: NAME_A });
            expect(document.activeElement).toBe(elsewhere);
        });

        it('on the single-member path (no opening) the list\'s heading takes focus that is on <body> when the list first shows', async () => {
            serve();
            render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
            await screen.findByRole('button', { name: NAME_A });
            const heading = screen.getByRole('heading', { level: 1, name: i18n.t('recap.entry.heading') });
            await waitFor(() => expect(document.activeElement).toBe(heading));
        });

        it('on the single-member path, focus the fan put on a control stays there when the list first shows', async () => {
            serve();
            render(<><button type="button">elsewhere</button><RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} /></>);
            const elsewhere = screen.getByRole('button', { name: 'elsewhere' });
            elsewhere.focus();
            await screen.findByRole('button', { name: NAME_A });
            expect(document.activeElement).toBe(elsewhere);
        });

        it('a year with nobody to look back on: its heading takes focus that is on <body>', async () => {
            serve({ overview: (year) => overview({ year, members: [] }) });
            render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
            await screen.findByText('来年のあなたへ');
            await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 })));
        });

        it('while the opening plays the heading does not take focus; the opening keeps its own', async () => {
            serve({ overview: (year) => ({ ...TWO(), year }) });
            render(<RecapEntry service="hinatazaka46" year={2026} nickname="ゆき" onBack={() => {}} />);
            await screen.findByTestId('recap-stage');
            expect(screen.queryByRole('heading', { level: 1, name: i18n.t('recap.entry.heading') })).toBeNull();
            expect(document.activeElement?.closest('[data-testid="recap-entry"]')).toBeNull();
        });
    });

    it('steps only between the offered years', async () => {
        const seen = serve();
        render(<RecapEntry service="hinatazaka46" year={2026} years={[2023, 2026]} onBack={() => {}} />);
        await screen.findByRole('button', { name: NAME_A });
        expect(screen.getByRole('button', { name: '次の年' }).parentElement).toHaveClass('invisible');
        await userEvent.click(screen.getByRole('button', { name: '前の年' }));
        await waitFor(() => expect(seen.members).toContain(2023));
        expect(seen.members).not.toContain(2025);
        expect(screen.getByText('2023年')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: '前の年' }).parentElement).toHaveClass('invisible');
    });
});

describe('RecapEntry status (StatusBlock)', () => {
    it('loading: a status box, revealed after the delay with its label', async () => {
        // The reveal's timer and clock are faked and advanced by hand, so a loaded worker cannot make it late.
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'performance'] });
        vi.setSystemTime(new Date('2026-12-10T12:00:00+09:00'));
        serve();
        vi.mocked(fetchRecapMembers).mockImplementationOnce(() => new Promise(() => {}));
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        const status = screen.getByRole('status');
        expect(status).toHaveAttribute('data-stage', 'hidden');
        await act(async () => { vi.advanceTimersByTime(motion.loading.reveal); });
        expect(screen.getByRole('status')).toHaveAttribute('data-stage', 'shown');
        expect(screen.getByRole('status', { name: '読み込み中…' })).toBeInTheDocument();
    });

    it('error: the recap failure copy as an alert with Retry', async () => {
        serve();
        vi.mocked(fetchRecapMembers).mockResolvedValueOnce({ status: 'failed', error: new Error('boom') });
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        const alert = await screen.findByRole('alert');
        expect(alert).toHaveAttribute('data-kind', 'error');
        expect(alert).toHaveTextContent(i18n.t('recap.entry.loadFailed'));
        expect(alert).not.toHaveTextContent('いつもより時間がかかっています');
        await userEvent.click(screen.getByRole('button', { name: '再試行' }));
        expect(await screen.findByRole('button', { name: NAME_A })).toBeInTheDocument();
    });

    it('an incomplete read (503) of the member list: the failure copy with Retry, logged with its status', async () => {
        let incomplete = true;
        serve({ overview: (year) => (incomplete ? null : overview({ year })) });
        server.use(http.get('/api/memories/:service/recap/:year/members', ({ params }) => (
            incomplete
                ? HttpResponse.json({ detail: 'recap_unreadable' }, { status: 503 })
                : HttpResponse.json(overview({ year: Number(params.year) }))
        )));
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent(i18n.t('recap.entry.loadFailed'));
        expect(loadLogs()).toContainEqual(['recap_load', { target: 'members', outcome: 'rejected', error_code: 503 }]);
        incomplete = false;
        await userEvent.click(screen.getByRole('button', { name: '再試行' }));
        expect(await screen.findByRole('button', { name: NAME_A })).toBeInTheDocument();
    });

    it('timeout: its own copy and hint with Retry, never the failure copy (overview and member)', async () => {
        serve();
        vi.mocked(fetchRecapMembers).mockResolvedValueOnce({ status: 'timeout' });
        const { unmount } = render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        const alert = await screen.findByRole('alert');
        expect(alert).toHaveAttribute('data-kind', 'timeout');
        expect(alert).toHaveTextContent('いつもより時間がかかっています');
        expect(alert).toHaveTextContent('準備はまだ続いているかもしれません。もう一度お試しください。');
        expect(alert).not.toHaveTextContent(i18n.t('recap.entry.loadFailed'));
        await userEvent.click(screen.getByRole('button', { name: '再試行' }));
        expect(await screen.findByRole('button', { name: NAME_A })).toBeInTheDocument();
        unmount();

        vi.mocked(fetchMemberRecap).mockResolvedValueOnce({ status: 'timeout' });
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        await openA();
        const memberAlert = await screen.findByRole('alert');
        expect(memberAlert).toHaveAttribute('data-kind', 'timeout');
        await userEvent.click(screen.getByRole('button', { name: '再試行' }));
        expect(await screen.findByTestId('recap-stage')).toBeInTheDocument();
    });
});

// A 404 or 400 names no person, or asks in a way the app never can: Retry would ask the same and
// fail the same, so the failed state offers none (503, a timeout and a network failure keep it).
describe('RecapEntry: a recap that cannot be opened', () => {
    const answerMember = (status: number) => server.use(http.get('/api/memories/:service/recap/:year', ({ request }) => (
        new URL(request.url).searchParams.has('member') ? HttpResponse.json({ detail: 'x' }, { status }) : undefined
    )));
    const noRetry = () => expect(screen.queryByRole('button', { name: '再試行' })).toBeNull();

    it.each([404, 400])('a member recap answering %i: a gentle line, Back to the list only, no Retry, logged with its status', async (status) => {
        serve();
        answerMember(status);
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        await openA();
        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent(i18n.t('recap.entry.cannotOpen'));
        expect(alert).not.toHaveTextContent(i18n.t('recap.entry.loadFailed'));
        noRetry();
        // Focus had fallen to the page: it goes to the page heading, as on the quiet card.
        expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }));
        expect(loadLogs()).toContainEqual(['recap_load', {
            target: 'member', outcome: 'rejected', error_code: status, reason: 'cannot_open', wait_ms: expect.any(Number),
        }]);
        await userEvent.click(screen.getByRole('button', { name: i18n.t('recap.poster.backToList') }));
        expect(await screen.findByRole('button', { name: NAME_A })).toBeInTheDocument();
    });

    it('a member recap answering 503: the failure copy with Retry, as before', async () => {
        serve();
        answerMember(503);
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        await openA();
        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent(i18n.t('recap.entry.loadFailed'));
        expect(screen.getByRole('button', { name: '再試行' })).toBeInTheDocument();
        expect(loadLogs()).toContainEqual(['recap_load', { target: 'member', outcome: 'rejected', error_code: 503, wait_ms: expect.any(Number) }]);
    });

    it('the member list answering 400 (a year out of range): the same gentle line, no Retry', async () => {
        serve();
        server.use(http.get('/api/memories/:service/recap/:year/members', () => HttpResponse.json({ detail: 'x' }, { status: 400 })));
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        expect(await screen.findByRole('alert')).toHaveTextContent(i18n.t('recap.entry.cannotOpen'));
        noRetry();
        expect(loadLogs()).toContainEqual(['recap_load', { target: 'members', outcome: 'rejected', error_code: 400, reason: 'cannot_open' }]);
    });

    it('the home\'s "My year" answering 400: the same gentle line, Back to the home only, no Retry', async () => {
        serve();
        server.use(http.get('/api/memories/:service/recap/:year/personal', () => HttpResponse.json({ detail: 'x' }, { status: 400 })));
        const onBack = vi.fn();
        render(<RecapEntry service="hinatazaka46" year={2026} openPersonal onBack={onBack} />);
        expect(await screen.findByRole('alert')).toHaveTextContent(i18n.t('recap.entry.cannotOpen'));
        noRetry();
        expect(loadLogs()).toContainEqual(['recap_load', { target: 'personal', outcome: 'rejected', error_code: 400, reason: 'cannot_open', attempt: 0 }]);
        await userEvent.click(screen.getByRole('button', { name: i18n.t('memories.common.back') }));
        expect(onBack).toHaveBeenCalledOnce();
    });
});

// Back from "cannot be opened": the row that led nowhere may be stale (her folder moved during a
// sync), so the year's member list is read again, with the list's ordinary loading and failed states.
describe('RecapEntry: Back from a recap that cannot be opened reads the list again', () => {
    const answerMember404 = () => server.use(http.get('/api/memories/:service/recap/:year', ({ request }) => (
        new URL(request.url).searchParams.has('member') ? HttpResponse.json({ detail: 'x' }, { status: 404 }) : undefined
    )));
    const membersLines = () => loadLogs().map(([, f]) => f as Record<string, unknown>).filter((f) => f.target === 'members');
    const openingLogs = () => vi.mocked(clientLog).mock.calls.filter(([e]) => e === 'recap_opening');
    const back = () => userEvent.click(screen.getByRole('button', { name: i18n.t('recap.poster.backToList') }));

    it('shows the list\'s loading state, then the list read again, logged with its reason', async () => {
        const seen = serve();
        answerMember404();
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        await openA();
        await screen.findByText(i18n.t('recap.entry.cannotOpen'));
        let answer: (r: PollResult<RecapOverview>) => void = () => {};
        vi.mocked(fetchRecapMembers).mockImplementationOnce(() => new Promise((r) => { answer = r; }));
        const reads = vi.mocked(fetchRecapMembers).mock.calls.length;
        await back();
        // The list's ordinary loading state, never the row kept from before.
        expect(screen.getByRole('status')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: NAME_A })).toBeNull();
        expect(vi.mocked(fetchRecapMembers).mock.calls.length).toBe(reads + 1);
        // Focus by the page's rule for returning to the list: the heading meanwhile, then her row.
        expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }));
        await act(async () => { answer({ status: 'ok', data: overview({ year: 2026 }) }); });
        const row = await screen.findByRole('button', { name: NAME_A });
        await waitFor(() => expect(document.activeElement).toBe(row));
        expect(membersLines()).toEqual([
            { target: 'members', outcome: 'ok', count: 1 },
            { target: 'members', outcome: 'ok', count: 1, reason: 'after_cannot_open' },
        ]);
        expect(seen.members).toEqual([2026]);
    });

    it('focus the fan moved elsewhere while the list is read again stays there', async () => {
        serve();
        answerMember404();
        render(<><button type="button">elsewhere</button><RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} /></>);
        await openA();
        await screen.findByText(i18n.t('recap.entry.cannotOpen'));
        let answer: (r: PollResult<RecapOverview>) => void = () => {};
        vi.mocked(fetchRecapMembers).mockImplementationOnce(() => new Promise((r) => { answer = r; }));
        await back();
        const elsewhere = screen.getByRole('button', { name: 'elsewhere' });
        elsewhere.focus();
        await act(async () => { answer({ status: 'ok', data: overview({ year: 2026 }) }); });
        await screen.findByRole('button', { name: NAME_A });
        expect(document.activeElement).toBe(elsewhere);
    });

    it('a list read again without her row leaves focus on the heading', async () => {
        serve();
        answerMember404();
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        await openA();
        await screen.findByText(i18n.t('recap.entry.cannotOpen'));
        vi.mocked(fetchRecapMembers).mockResolvedValueOnce({ status: 'ok', data: overview({ year: 2026, members: [{ ...OPEN_B, title_key: null }] }) });
        await back();
        await screen.findByRole('button', { name: NAME_B });
        expect(screen.queryByRole('button', { name: NAME_A })).toBeNull();
        expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }));
    });

    it('a failed read again is the list\'s ordinary failed state with Retry', async () => {
        serve();
        answerMember404();
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        await openA();
        await screen.findByText(i18n.t('recap.entry.cannotOpen'));
        vi.mocked(fetchRecapMembers).mockResolvedValueOnce({ status: 'rejected', httpStatus: 503 });
        await back();
        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent(i18n.t('recap.entry.loadFailed'));
        expect(screen.getByRole('button', { name: '再試行' })).toBeInTheDocument();
        // Focus stays on the heading that held it through the load (the card takes it only from <body>).
        expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }));
        expect(membersLines()).toContainEqual({ target: 'members', outcome: 'rejected', error_code: 503, reason: 'after_cannot_open' });
        await userEvent.click(screen.getByRole('button', { name: '再試行' }));
        expect(await screen.findByRole('button', { name: NAME_A })).toBeInTheDocument();
        // The reason tags only the read after Back: the Retry's read carries none.
        expect(membersLines()[membersLines().length - 1]).toEqual({ target: 'members', outcome: 'ok', count: 1 });
    });

    it('a list read again with two members never leads into the opening: the year\'s list was already shown', async () => {
        serve();
        answerMember404();
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        await openA();
        await screen.findByText(i18n.t('recap.entry.cannotOpen'));
        vi.mocked(fetchRecapMembers).mockResolvedValueOnce({ status: 'ok', data: overview({ year: 2026, members: [A, OPEN_B] }) });
        await back();
        expect(await screen.findByRole('button', { name: NAME_B })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: NAME_A })).toBeInTheDocument();
        expect(screen.queryByTestId('recap-stage')).toBeNull();
        expect(screen.queryByTestId('opening-star')).toBeNull();
        // The opening left out is said once, with its own reason and the count.
        expect(openingLogs()).toEqual([
            ['recap_opening', { phase: 'skip', reason: 'single_member', count: 1 }],
            ['recap_opening', { phase: 'skip', reason: 'list_shown', count: 2 }],
        ]);
        await openA();
        await screen.findByText(i18n.t('recap.entry.cannotOpen'));
        vi.mocked(fetchRecapMembers).mockResolvedValueOnce({ status: 'ok', data: overview({ year: 2026, members: [A, OPEN_B] }) });
        await back();
        expect(await screen.findByRole('button', { name: NAME_B })).toBeInTheDocument();
        expect(openingLogs()).toHaveLength(2);  // once per year
    });

    it('a list answered while the "My year" poster is open counts as shown: Back never leads into the opening', async () => {
        server.use(personalHandler(PERSONAL_VARIANTS['two-four']()));
        serve();
        answerMember404();
        let answer: (r: PollResult<RecapOverview>) => void = () => {};
        vi.mocked(fetchRecapMembers).mockImplementationOnce(() => new Promise((r) => { answer = r; }));
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        // The card is drawn under the list's loading pane; the poster opens before the list answers.
        await userEvent.click(await screen.findByTestId('recap-personal-open'));
        await screen.findByRole('button', { name: i18n.t('recap.poster.backToList') });
        await act(async () => { answer({ status: 'ok', data: overview({ year: 2026 }) }); });
        await back();
        await openA();
        await screen.findByText(i18n.t('recap.entry.cannotOpen'));
        vi.mocked(fetchRecapMembers).mockResolvedValueOnce({ status: 'ok', data: overview({ year: 2026, members: [A, OPEN_B] }) });
        await back();
        expect(await screen.findByRole('button', { name: NAME_B })).toBeInTheDocument();
        expect(screen.queryByTestId('recap-stage')).toBeNull();
        expect(screen.queryByTestId('opening-star')).toBeNull();
    });

    it('the personal poster is not read again on Back', async () => {
        serve();
        answerMember404();
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        await openA();
        await screen.findByText(i18n.t('recap.entry.cannotOpen'));
        const personalReads = vi.mocked(fetchPersonal).mock.calls.length;
        const reads = vi.mocked(fetchRecapMembers).mock.calls.length;
        await back();
        await screen.findByRole('button', { name: NAME_A });
        expect(vi.mocked(fetchRecapMembers).mock.calls.length).toBe(reads + 1);
        expect(vi.mocked(fetchPersonal).mock.calls.length).toBe(personalReads);
    });

    it('Back from her other failures (a timeout) keeps the list as it is, with no read again', async () => {
        serve();
        vi.mocked(fetchMemberRecap).mockResolvedValueOnce({ status: 'timeout' });
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        await openA();
        await screen.findByRole('alert');
        const reads = vi.mocked(fetchRecapMembers).mock.calls.length;
        await back();
        expect(await screen.findByRole('button', { name: NAME_A })).toBeInTheDocument();
        expect(vi.mocked(fetchRecapMembers).mock.calls.length).toBe(reads);
    });
});

// A Retry that is pressed holds focus, and the card it sits on goes away: what comes next takes the
// focus that fell to the page (the page heading, the player, the poster's heading, Retry again),
// never focus the fan moved elsewhere.
describe('RecapEntry: focus after a Retry', () => {
    const retry = () => screen.findByRole('button', { name: '再試行' });
    const heading = () => screen.getByRole('heading', { level: 1 });

    it('(c) the list\'s own Retry into the member list: the page heading', async () => {
        serve();
        vi.mocked(fetchRecapMembers).mockResolvedValueOnce({ status: 'timeout' });
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        await userEvent.click(await retry());
        await screen.findByRole('button', { name: NAME_A });
        await waitFor(() => expect(document.activeElement).toBe(heading()));
    });

    it('(c) the list\'s own Retry failing again: Retry again', async () => {
        serve();
        vi.mocked(fetchRecapMembers).mockResolvedValueOnce({ status: 'timeout' }).mockResolvedValueOnce({ status: 'timeout' });
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        const first = await retry();
        await userEvent.click(first);
        await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '再試行' })));
        expect(document.activeElement).not.toBe(first);
    });

    it('(c) focus moved to Back while the list loads again stays on Back', async () => {
        serve();
        let answer: (r: PollResult<RecapOverview>) => void = () => {};
        vi.mocked(fetchRecapMembers)
            .mockResolvedValueOnce({ status: 'timeout' })
            .mockImplementationOnce(() => new Promise((r) => { answer = r; }));
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        await userEvent.click(await retry());
        const back = screen.getByRole('button', { name: i18n.t('memories.common.back') });
        back.focus();
        await act(async () => { answer({ status: 'ok', data: overview({ year: 2026 }) }); });
        await screen.findByRole('button', { name: NAME_A });
        expect(document.activeElement).toBe(back);
    });

    it.each([
        ['her recap: the player', () => recapCase('standard'), () => screen.getByTestId('recap-root')],
        ['the "not yet" card: the page heading', () => ({ ...recapCase('standard'), tier: 'full' as const, slides: [], poster: null }), () => heading()],
    ])('(d) a member\'s Retry into %s', async (_case, body, target) => {
        serve({ recap: body() });
        vi.mocked(fetchMemberRecap).mockResolvedValueOnce({ status: 'timeout' });
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        await openA();
        await userEvent.click(await retry());
        await waitFor(() => expect(document.activeElement).toBe(target()));
    });

    it('(d) a member\'s Retry failing again: Retry again', async () => {
        serve();
        vi.mocked(fetchMemberRecap).mockResolvedValueOnce({ status: 'timeout' }).mockResolvedValueOnce({ status: 'timeout' });
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        await openA();
        const first = await retry();
        await userEvent.click(first);
        await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '再試行' })));
        expect(document.activeElement).not.toBe(first);
    });

    describe('(e) the home\'s "My year"', () => {
        const failFirst = () => { vi.mocked(fetchPersonal).mockResolvedValueOnce({ status: 'timeout' }); };

        it('Retry into the poster: the poster\'s heading', async () => {
            serve();
            failFirst();
            server.use(personalHandler(PERSONAL_VARIANTS['two-four']()));
            render(<RecapEntry service="hinatazaka46" year={2026} openPersonal onBack={() => {}} />);
            await userEvent.click(await retry());
            const page = await screen.findByTestId('personal-page');
            await waitFor(() => expect(document.activeElement).toBe(page.querySelector('h1')));
        });

        it('Retry into the list (the poster not offered): the page heading', async () => {
            serve();
            failFirst();
            server.use(personalHandler({ ...PERSONAL_VARIANTS['two-four'](), offered: false }));
            render(<RecapEntry service="hinatazaka46" year={2026} openPersonal onBack={() => {}} />);
            await userEvent.click(await retry());
            await screen.findByRole('button', { name: NAME_A });
            await waitFor(() => expect(document.activeElement).toBe(heading()));
        });

        it('Retry failing again: Retry again', async () => {
            serve();
            vi.mocked(fetchPersonal).mockResolvedValueOnce({ status: 'timeout' }).mockResolvedValueOnce({ status: 'timeout' });
            render(<RecapEntry service="hinatazaka46" year={2026} openPersonal onBack={() => {}} />);
            const first = await retry();
            await userEvent.click(first);
            await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '再試行' })));
            expect(document.activeElement).not.toBe(first);
        });
    });
});

describe('RecapEntry: choosing photos (spec §6.5)', () => {
    /** Timers and the monotonic clock faked too: these tests drive the wait's stages by hand, without msw. */
    const fakeAll = (over: Partial<RecapOverview> = {}) => {
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'performance'] });
        vi.setSystemTime(new Date('2026-12-10T12:00:00+09:00'));
        // Once: the overview is fetched once per mount (Back to the list does not refetch it).
        vi.mocked(fetchRecapMembers).mockResolvedValueOnce({ status: 'ok', data: overview({ year: 2026, ...over }) });
    };
    /** The `recap_load` member lines, in order. */
    const memberLogs = () => loadLogs().map(([, f]) => f as Record<string, unknown>).filter((f) => f.target === 'member');
    /** The member page's HTML with React's generated ids taken out, to compare two renders. */
    const shape = (html: string) => html.replace(/«[^»]*»|:r[0-9a-z]+:/g, 'ID');
    const pending = () => {
        let resolve!: (r: PollResult<RecapPayload>) => void;
        let signal: AbortSignal | undefined;
        vi.mocked(fetchMemberRecap).mockImplementationOnce((_s, _y, _m, sig) => {
            signal = sig;
            return new Promise((r) => { resolve = r; });
        });
        return { resolve: (r: PollResult<RecapPayload>) => resolve(r), aborted: () => signal?.aborted };
    };
    const advance = (ms: number) => act(async () => { vi.advanceTimersByTime(ms); });
    /** Opens A from the member list under the fake clock (the overview answers first). */
    const openAFake = async () => {
        await act(async () => {});
        fireEvent.click(screen.getByRole('button', { name: NAME_A }));
    };

    it('shows nothing for a load under the reveal, and opens at once', async () => {
        fakeAll();
        const load = pending();
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        await openAFake();
        await advance(150);
        expect(screen.getByRole('status')).toHaveAttribute('data-stage', 'hidden');
        await act(async () => { load.resolve({ status: 'ok', data: recapCase('standard') }); });
        expect(screen.getByTestId('recap-stage')).toBeInTheDocument();
    });

    it('holds a revealed wait for its minimum, so it never flashes away', async () => {
        fakeAll();
        const load = pending();
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        await openAFake();
        await advance(250);
        expect(screen.getByText(i18n.t('recap.entry.preparing'))).toBeInTheDocument();
        await act(async () => { load.resolve({ status: 'ok', data: recapCase('standard') }); });
        // settleDelay(250) = 200 + 400 − 250 = 350
        await advance(349);
        expect(screen.queryByTestId('recap-stage')).toBeNull();
        await advance(1);
        expect(screen.getByTestId('recap-stage')).toBeInTheDocument();
    });

    it('stays through a 12 s wait: the slow line at 3 s, the very-slow line and Back at 10 s', async () => {
        fakeAll();
        const load = pending();
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        await openAFake();
        await advance(3000);
        expect(screen.getByText(i18n.t('recap.entry.preparingSlow'))).toBeInTheDocument();
        await advance(7000);
        expect(screen.getByText(i18n.t('recap.entry.preparingVerySlow'))).toBeInTheDocument();
        await advance(3000);
        expect(screen.queryByRole('alert')).toBeNull();
        await act(async () => { load.resolve({ status: 'ok', data: recapCase('standard') }); });
        expect(screen.getByTestId('recap-stage')).toBeInTheDocument();
    });

    it('Back at 10 s returns to the list and drops the request', async () => {
        fakeAll();
        const load = pending();
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        await openAFake();
        await advance(10000);
        fireEvent.click(screen.getByRole('button', { name: i18n.t('recap.entry.back') }));
        await act(async () => {});
        expect(load.aborted()).toBe(true);
        expect(screen.getByRole('button', { name: NAME_A })).toBeInTheDocument();
        expect(vi.mocked(clientLog).mock.calls).toContainEqual(['ui_wait', expect.objectContaining({ surface: 'memories_recap_member', phase: 'cancelled' })]);
    });

    it('logs the faces state and the wait with the load, codes and numbers only', async () => {
        fakeAll();
        const load = pending();
        render(<RecapEntry service="hinatazaka46" year={2026} nickname="ゆき" onBack={() => {}} />);
        await openAFake();
        await advance(1200);
        await act(async () => { load.resolve({ status: 'ok', data: { ...recapCase('standard'), faces: 'partial' } }); });
        const member = loadLogs().map(([, f]) => f as Record<string, unknown>).find((f) => f.target === 'member')!;
        expect(member).toMatchObject({ outcome: 'ok', kind: 'partial', wait_ms: 1200 });
        expect(Object.values(member).every((v) => typeof v !== 'string' || /^[a-z0-9_]{1,40}$/.test(v))).toBe(true);
    });

    it('holds an error that arrives inside the hold, as it holds a recap', async () => {
        fakeAll();
        const load = pending();
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        await openAFake();
        await advance(250);
        await act(async () => { load.resolve({ status: 'failed', error: new Error('x') }); });
        await advance(349);
        expect(screen.queryByRole('alert')).toBeNull();
        await advance(1);
        expect(screen.getByRole('alert')).toHaveAttribute('data-kind', 'error');
    });

    it('logs a failure with its real wait and without kind', async () => {
        fakeAll();
        const load = pending();
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        await openAFake();
        await advance(1500);
        await act(async () => { load.resolve({ status: 'rejected', httpStatus: 503 }); });
        expect(memberLogs()).toEqual([{ target: 'member', outcome: 'rejected', wait_ms: 1500, error_code: 503 }]);
    });

    it('logs kind only when faces is a known value', async () => {
        fakeAll();
        const load = pending();
        render(<RecapEntry service="hinatazaka46" year={2026} nickname="ゆき" onBack={() => {}} />);
        await openAFake();
        await advance(100);
        const odd = { ...recapCase('standard'), faces: 'Some Value' } as unknown as RecapPayload;
        await act(async () => { load.resolve({ status: 'ok', data: odd }); });
        const [line] = memberLogs();
        expect(line).toMatchObject({ outcome: 'ok', wait_ms: 100 });
        expect(line).not.toHaveProperty('kind');
        expect(screen.getByTestId('recap-stage')).toBeInTheDocument();
    });

    it('renders a partial or unavailable recap exactly as a ready one', async () => {
        const html: Record<string, string> = {};
        for (const faces of ['ready', 'partial', 'unavailable'] as const) {
            fakeAll();
            const load = pending();
            const { container, unmount } = render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
            await openAFake();
            await act(async () => { load.resolve({ status: 'ok', data: { ...recapCase('standard'), faces } }); });
            expect(screen.getByTestId('recap-stage')).toBeInTheDocument();
            html[faces] = shape(container.innerHTML);
            unmount();
            vi.useRealTimers();
        }
        expect(html.partial).toBe(html.ready);
        expect(html.unavailable).toBe(html.ready);
    });

    it('unmounting inside the hold leaves no timer and no aborted line', async () => {
        fakeAll();
        const load = pending();
        const { unmount } = render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        await openAFake();
        await advance(250);
        await act(async () => { load.resolve({ status: 'ok', data: recapCase('standard') }); });
        unmount();
        expect(vi.getTimerCount()).toBe(0);
        expect(memberLogs().map((f) => f.outcome)).toEqual(['ok']);
    });

    it('Back at 10 s ends the load with one aborted line beside the ui_wait one', async () => {
        fakeAll();
        pending();
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        await openAFake();
        await advance(10000);
        fireEvent.click(screen.getByRole('button', { name: i18n.t('recap.entry.back') }));
        await act(async () => {});
        expect(memberLogs()).toEqual([{ target: 'member', outcome: 'aborted', wait_ms: 10000 }]);
        expect(vi.mocked(clientLog).mock.calls).toContainEqual(['ui_wait', expect.objectContaining({ surface: 'memories_recap_member', phase: 'cancelled' })]);
    });

    it('leaving at 1 s logs aborted once, and a late answer adds nothing', async () => {
        fakeAll();
        const load = pending();
        const { unmount } = render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        await openAFake();
        await advance(1000);
        unmount();
        await act(async () => { load.resolve({ status: 'ok', data: recapCase('standard') }); });
        expect(memberLogs()).toEqual([{ target: 'member', outcome: 'aborted', wait_ms: 1000 }]);
    });

    it('another member opened mid-wait: one aborted line for the first, one outcome for the second', async () => {
        fakeAll({ members: [A, OPEN_B] });
        pending();
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        // Two members to open: the opening plays first; its Close goes on to the list.
        await act(async () => {});
        fireEvent.click(screen.getByRole('button', { name: i18n.t('common.close') }));
        await openAFake();
        await advance(10000);
        fireEvent.click(screen.getByRole('button', { name: i18n.t('recap.entry.back') }));
        await act(async () => {});
        const second = pending();
        fireEvent.click(screen.getByRole('button', { name: NAME_B }));
        await advance(700);
        await act(async () => { second.resolve({ status: 'ok', data: recapCase('standard') }); });
        expect(memberLogs().map((f) => [f.outcome, f.wait_ms])).toEqual([['aborted', 10000], ['ok', 700]]);
    });

    it('Back returns focus to the row of the member just left', async () => {
        fakeAll();
        pending();
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        await openAFake();
        await advance(10000);
        fireEvent.click(screen.getByRole('button', { name: i18n.t('recap.entry.back') }));
        await act(async () => {});
        expect(document.activeElement).toBe(screen.getByRole('button', { name: NAME_A }));
    });
});

describe('the personal poster', () => {
    // The poster's copy is asserted in the reference locale (zh-TW); the rest of the file reads ja.
    beforeAll(async () => { await i18n.changeLanguage('zh-TW'); });
    afterAll(async () => { await i18n.changeLanguage('ja'); });

    it('draws the card above the members when offered, with the title, and opens the page', async () => {
        server.use(personalHandler(PERSONAL_VARIANTS['two-four']()));
        serve();
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        const open = await screen.findByTestId('recap-personal-open');
        expect(screen.getByTestId('recap-personal-card')).toHaveTextContent('我的2026');
        expect(screen.getByTestId('recap-personal-card')).toHaveTextContent('走在同一條坡道上的一年');
        await userEvent.click(open);
        const heading = await screen.findByRole('heading', { name: '我的這一年' });
        // Focus and `open` come from the page's mount effect, which may run after the node is found.
        await waitFor(() => expect(heading).toHaveFocus());
        await waitFor(() => expect(vi.mocked(clientLog)).toHaveBeenCalledWith('recap_personal', { phase: 'open', surface: 'list', count: 4 }));
    });

    it('returns to the list with focus on the card\'s button', async () => {
        server.use(personalHandler(PERSONAL_VARIANTS['two-four']()));
        serve();
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        await userEvent.click(await screen.findByTestId('recap-personal-open'));
        await userEvent.click(await screen.findByRole('button', { name: i18n.t('recap.poster.backToList') }));
        expect(await screen.findByTestId('recap-personal-open')).toHaveFocus();
    });

    it('draws the card above the empty state when no member has a recap', async () => {
        server.use(personalHandler(PERSONAL_VARIANTS['two-four']()));
        serve({ overview: (year) => overview({ year, members: [B, QUIET_C] }) });
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        const card = await screen.findByTestId('recap-personal-card');
        const notYet = await screen.findByText(i18n.t('recap.entry.emptyBody'));
        expect(card.compareDocumentPosition(notYet) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('draws no card when not offered, and logs empty', async () => {
        serve();
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        await waitFor(() => expect(vi.mocked(clientLog)).toHaveBeenCalledWith('recap_load', expect.objectContaining({ target: 'personal', outcome: 'empty', count: 0 })));
        expect(screen.queryByTestId('recap-personal-card')).toBeNull();
    });

    it('draws no card and says nothing when the request fails; the failure is logged', async () => {
        server.use(http.get('/api/memories/:service/recap/:year/personal', () => new HttpResponse(null, { status: 503 })));
        serve();
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        await waitFor(() => expect(vi.mocked(clientLog)).toHaveBeenCalledWith('recap_load', expect.objectContaining({ target: 'personal', outcome: 'rejected', error_code: 503 })));
        expect(screen.queryByTestId('recap-personal-card')).toBeNull();
        expect(screen.queryByRole('alert')).toBeNull();
    });

    it('renders the member list while the personal request is still pending', async () => {
        let release!: () => void;
        const held = new Promise<void>((r) => { release = r; });
        server.use(http.get('/api/memories/:service/recap/:year/personal', async () => {
            await held;
            return HttpResponse.json({ ...PERSONAL_VARIANTS['two-four'](), year: 2026 });
        }));
        serve();
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        expect(await screen.findByRole('button', { name: NAME_A })).toBeInTheDocument();
        expect(screen.queryByTestId('recap-personal-card')).toBeNull();
        expect(loadLogs().filter(([, f]) => (f as { target?: string }).target === 'personal')).toEqual([]);
        release();
        expect(await screen.findByTestId('recap-personal-card')).toBeInTheDocument();
    });

    it('a change of year aborts the personal request in flight; its late answer never shows the card', async () => {
        // The old year's answer comes late and ignores its signal: only the entry's own guards keep it out.
        let answer!: (r: PollResult<RecapPersonal>) => void;
        let oldSignal: AbortSignal | undefined;
        vi.mocked(fetchPersonal).mockImplementationOnce((_s, _y, signal) => {
            oldSignal = signal;
            return new Promise((r) => { answer = r; });
        });
        const seen = serve();
        render(<RecapEntry service="hinatazaka46" year={2026} years={[2025, 2026]} onBack={() => {}} />);
        await screen.findByRole('button', { name: NAME_A });
        await userEvent.click(screen.getByRole('button', { name: i18n.t('recap.entry.olderYear') }));
        await waitFor(() => expect(seen.members).toContain(2025));
        expect(oldSignal?.aborted).toBe(true);
        await waitFor(() => expect(vi.mocked(clientLog)).toHaveBeenCalledWith('recap_load', expect.objectContaining({ target: 'personal', outcome: 'empty' })));
        await act(async () => { answer({ status: 'ok', data: { ...PERSONAL_VARIANTS['two-four'](), year: 2026 } }); });
        await screen.findByRole('button', { name: NAME_A });
        expect(screen.queryByTestId('recap-personal-card')).toBeNull();
    });

    it('Back from a poster opened on the opening puts focus on the card\'s button', async () => {
        server.use(personalHandler(PERSONAL_VARIANTS['two-four']()));
        serve({ overview: (year) => overview({
            year,
            members: [{ ...A, title_key: null }, { ...OPEN_B, title_key: null }],
            opening: { star_order: [A.member_id, B.member_id], first_message: null, oyasumi_total: 120 },
        }) });
        render(<RecapEntry service="hinatazaka46" year={2026} nickname="ゆき" onBack={() => {}} />);
        await userEvent.click(await screen.findByTestId('opening-personal'));
        await userEvent.click(await screen.findByRole('button', { name: i18n.t('recap.poster.backToList') }));
        expect(await screen.findByTestId('recap-personal-open')).toHaveFocus();
        expect(screen.queryByTestId('opening-star')).toBeNull();
    });

    it('offers the poster on the last opening slide, with its title, by Enter', async () => {
        server.use(personalHandler(PERSONAL_VARIANTS['two-four']()));
        // Two members with a recap, none titled: o1_stars is the opening's last slide.
        serve({ overview: (year) => overview({
            year,
            members: [{ ...A, title_key: null }, { ...OPEN_B, title_key: null }],
            opening: { star_order: [A.member_id, B.member_id], first_message: null, oyasumi_total: 120 },
        }) });
        render(<RecapEntry service="hinatazaka46" year={2026} nickname="ゆき" onBack={() => {}} />);
        const button = await screen.findByTestId('opening-personal');
        expect(screen.getByTestId('opening-personal-title')).toHaveTextContent('走在同一條坡道上的一年');
        button.focus();
        await userEvent.keyboard('{Enter}');
        expect(await screen.findByRole('heading', { name: '我的這一年' })).toBeInTheDocument();
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('recap_opening', expect.objectContaining({ phase: 'personal' }));
        // `open` is written by the page's mount effect, which may run after the heading is found.
        await waitFor(() => expect(vi.mocked(clientLog)).toHaveBeenCalledWith('recap_personal', expect.objectContaining({ phase: 'open', surface: 'opening' })));
    });
});

describe('the personal poster opened from the home', () => {
    beforeAll(async () => { await i18n.changeLanguage('zh-TW'); });
    afterAll(async () => { await i18n.changeLanguage('ja'); });

    /** Two members with a recap: without `openPersonal` the opening would play first. */
    const serveTwo = () => serve({ overview: (year) => overview({
        year,
        members: [{ ...A, title_key: null }, { ...OPEN_B, title_key: null }],
        opening: { star_order: [A.member_id, B.member_id], first_message: null, oyasumi_total: 120 },
    }) });

    it('opens the poster without the opening once it is offered, and logs the home surface', async () => {
        server.use(personalHandler(PERSONAL_VARIANTS['two-four']()));
        serveTwo();
        render(<RecapEntry service="hinatazaka46" year={2026} openPersonal onBack={() => {}} />);
        expect(await screen.findByTestId('personal-page')).toBeInTheDocument();
        expect(screen.queryByTestId('opening-star')).toBeNull();
        // `open` is written by the page's mount effect, which may run after the page is found.
        await waitFor(() => expect(vi.mocked(clientLog)).toHaveBeenCalledWith('recap_personal', expect.objectContaining({ phase: 'open', surface: 'home' })));
    });

    it('Back from that poster reads the generic Back and returns to the home', async () => {
        server.use(personalHandler(PERSONAL_VARIANTS['two-four']()));
        serveTwo();
        const onBack = vi.fn();
        render(<RecapEntry service="hinatazaka46" year={2026} openPersonal onBack={onBack} />);
        await screen.findByTestId('personal-page');
        expect(screen.queryByRole('button', { name: i18n.t('recap.poster.backToList') })).toBeNull();
        await userEvent.click(screen.getByRole('button', { name: i18n.t('memories.common.back') }));
        expect(onBack).toHaveBeenCalledOnce();
    });

    it('opened from the list, Back still reads "Back to the list"', async () => {
        server.use(personalHandler(PERSONAL_VARIANTS['two-four']()));
        serve();
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        await userEvent.click(await screen.findByTestId('recap-personal-open'));
        expect(await screen.findByRole('button', { name: i18n.t('recap.poster.backToList') })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: i18n.t('memories.common.back') })).toBeNull();
    });

    it('while the poster is being opened the loading state shows, never the member list', async () => {
        let answer: (r: PollResult<RecapPersonal>) => void = () => {};
        vi.mocked(fetchPersonal).mockImplementationOnce(() => new Promise((r) => { answer = r; }));
        serveTwo();
        render(<RecapEntry service="hinatazaka46" year={2026} openPersonal onBack={() => {}} />);
        await waitFor(() => expect(loadLogs()).toContainEqual(['recap_load', expect.objectContaining({ target: 'members', outcome: 'ok' })]));
        expect(screen.getByTestId('memories-page-header')).toBeInTheDocument();
        expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
        expect(screen.queryByRole('button', { name: NAME_A })).toBeNull();
        expect(screen.queryByTestId('recap-personal-card')).toBeNull();
        await act(async () => { answer({ status: 'ok', data: PERSONAL_VARIANTS['two-four']() }); });
        expect(await screen.findByTestId('personal-page')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: NAME_A })).toBeNull();
    });

    it('not offered: the list shows, the opening never plays, and the dropped intent is logged once', async () => {
        serveTwo();
        render(<RecapEntry service="hinatazaka46" year={2026} openPersonal onBack={() => {}} />);
        expect(await screen.findByRole('heading', { level: 1, name: i18n.t('recap.entry.heading') })).toBeInTheDocument();
        await waitFor(() => expect(vi.mocked(clientLog)).toHaveBeenCalledWith('recap_personal', { phase: 'skip', surface: 'home', reason: 'not_offered' }));
        expect(screen.queryByTestId('personal-page')).toBeNull();
        expect(screen.queryByTestId('opening-star')).toBeNull();
        expect(vi.mocked(clientLog).mock.calls.filter(([e, f]) => e === 'recap_personal' && (f as { phase?: string }).phase === 'skip')).toHaveLength(1);
    });

    it.each([
        ['timeout', { status: 'timeout' }, 'timeout'],
        ['rejected', { status: 'rejected', httpStatus: 503 }, 'error'],
        ['failed', { status: 'failed' }, 'error'],
        ['skipped', { status: 'skipped' }, 'error'],
    ] as const)('a %s personal load shows the quiet failed state with Retry, never the list, and logs its reason', async (reason, res, kind) => {
        // A failure that can heal by itself is shown only when its quiet re-read fails the same.
        vi.mocked(fetchPersonal).mockResolvedValueOnce(res as PollResult<RecapPersonal>);
        if (reason !== 'timeout') vi.mocked(fetchPersonal).mockResolvedValueOnce(res as PollResult<RecapPersonal>);
        server.use(personalHandler(PERSONAL_VARIANTS['two-four']()));
        serveTwo();
        const onBack = vi.fn();
        render(<RecapEntry service="hinatazaka46" year={2026} openPersonal onBack={onBack} />);
        const alert = await screen.findByRole('alert');
        expect(alert).toHaveAttribute('data-kind', kind);
        expect(screen.queryByRole('button', { name: NAME_A })).toBeNull();
        expect(screen.queryByTestId('personal-page')).toBeNull();
        expect(screen.queryByTestId('opening-star')).toBeNull();
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('recap_personal', { phase: 'load_failed', surface: 'home', reason });
        expect(vi.mocked(clientLog)).not.toHaveBeenCalledWith('recap_personal', expect.objectContaining({ phase: 'skip' }));
        // Retry asks again and opens the poster.
        await userEvent.click(screen.getByRole('button', { name: i18n.t('common.retry') }));
        expect(await screen.findByTestId('personal-page')).toBeInTheDocument();
        expect(onBack).not.toHaveBeenCalled();
    });

    it('Back from the failed "My year" state returns to the home', async () => {
        vi.mocked(fetchPersonal).mockResolvedValueOnce({ status: 'timeout' });
        serveTwo();
        const onBack = vi.fn();
        render(<RecapEntry service="hinatazaka46" year={2026} openPersonal onBack={onBack} />);
        await screen.findByRole('alert');
        await userEvent.click(screen.getByRole('button', { name: i18n.t('memories.common.back') }));
        expect(onBack).toHaveBeenCalledOnce();
    });

    it('an answer for another year logs year_mismatch, never ok, and offers nothing', async () => {
        vi.mocked(fetchPersonal).mockResolvedValueOnce({ status: 'ok', data: { ...PERSONAL_VARIANTS['two-four'](), year: 2025 } });
        serve();
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        await waitFor(() => expect(vi.mocked(clientLog)).toHaveBeenCalledWith('recap_load', { target: 'personal', outcome: 'year_mismatch', attempt: 0 }));
        expect(vi.mocked(clientLog)).not.toHaveBeenCalledWith('recap_load', expect.objectContaining({ target: 'personal', outcome: 'ok' }));
        await screen.findByRole('button', { name: NAME_A });
        expect(screen.queryByTestId('recap-personal-card')).toBeNull();
    });

    it('a visit not from the home logs no skip when the poster is not offered', async () => {
        serve();
        render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        await waitFor(() => expect(vi.mocked(clientLog)).toHaveBeenCalledWith('recap_load', expect.objectContaining({ target: 'personal', outcome: 'empty' })));
        expect(vi.mocked(clientLog)).not.toHaveBeenCalledWith('recap_personal', expect.objectContaining({ phase: 'skip' }));
    });

    it('a personal answer that comes after the page moved on sets nothing and logs nothing', async () => {
        // The answer ignores its signal and resolves `ok` after the abort: only the entry's own
        // `signal.aborted` check keeps it out of the state and the log.
        let answer!: (r: PollResult<RecapPersonal>) => void;
        vi.mocked(fetchPersonal).mockImplementationOnce(() => new Promise((r) => { answer = r; }));
        serve();
        const { unmount } = render(<RecapEntry service="hinatazaka46" year={2026} onBack={() => {}} />);
        await screen.findByRole('button', { name: NAME_A });
        unmount();
        vi.mocked(clientLog).mockClear();
        await act(async () => { answer({ status: 'ok', data: { ...PERSONAL_VARIANTS['two-four'](), year: 2026 } }); });
        expect(loadLogs().filter(([, f]) => (f as { target?: string }).target === 'personal')).toEqual([]);
    });
});
