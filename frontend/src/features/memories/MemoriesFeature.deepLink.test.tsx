import React, { StrictMode, useLayoutEffect } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { useAppStore } from '../../store/appStore';
import type { MemoriesRoute } from './MemoriesFeature';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));
// Every page stub records each commit (a layout effect runs before paint), so a test can see
// whether a frame of the old page or of home was committed before the linked page.
const { commits } = vi.hoisted(() => ({ commits: [] as string[] }));
function Committed({ id, children }: { id: string; children?: React.ReactNode }) {
    useLayoutEffect(() => { commits.push(id); });
    return <div data-testid={id}>{children}</div>;
}
import { clientLog } from '../../utils/clientLog';
// The pages are stubs: this file tests the router's deep-link handling, not the pages.
// The year list answers at once with every year the links below name (the router opens no recap
// year before the list offers it; until then the entry is held, `years` null, and waits: `recap-wait`).
vi.mock('./recap/api', () => ({ fetchRecapYears: vi.fn(() => Promise.resolve({ status: 'ok', data: { years: [2024, 2025, 2026] } })) }));
vi.mock('./useMemoriesUiReporter', () => ({ useMemoriesUiReporter: vi.fn() }));
vi.mock('./MemoriesHome', () => ({ MemoriesHome: () => <Committed id="memories-home" /> }));
// Like the real entry, the stub keeps what it was mounted with (`recap-mounted`): a new route
// must mount a new entry, not only hand new props to the old one.
vi.mock('./recap/RecapEntry', () => ({
    RecapEntry: ({ year, memberPath, openPersonal, years }: { year: number; memberPath?: string; openPersonal?: boolean; years?: readonly number[] | null }) => {
        const [mounted] = React.useState(() => `${year}|${memberPath ?? ''}|${openPersonal ? 'personal' : ''}`);
        if (years === null) return <Committed id="recap-wait"><span data-testid="recap-mounted">{mounted}</span></Committed>;
        return <Committed id="recap-entry"><span data-testid="recap-year">{year}</span><span data-testid="recap-mounted">{mounted}</span></Committed>;
    },
}));
vi.mock('./album/AlbumPage', () => ({ AlbumPage: () => <Committed id="memories-page-album" /> }));
vi.mock('./onThisDay/OnThisDayPage', () => ({
    OnThisDayPage: ({ route }: { route: MemoriesRoute }) => <div data-testid="memories-page-onThisDay" data-route={JSON.stringify(route)} />,
}));
vi.mock('./memoir/MemoirPage', () => ({
    MemoirPage: ({ route }: { route: MemoriesRoute }) => <div data-testid="memories-page-memoir" data-route={JSON.stringify(route)} />,
}));
import { useMemoriesUiReporter } from './useMemoriesUiReporter';
import { MemoriesFeature } from './MemoriesFeature';

const PATH = '日向坂46/messages/34 空野 ひかり/58 空野 ひかり';

/** Let the year list answer (Memories already open: the list is known when a link arrives; at a
 * test's end, so the answer lands inside act). */
const settle = () => act(async () => {});

function link(service: string, route: MemoriesRoute) {
    act(() => { useAppStore.getState().openMemoriesAt(service, route); });
}

describe('MemoriesFeature deep link', () => {
    beforeEach(() => {
        commits.length = 0;
        vi.mocked(clientLog).mockClear();
        useAppStore.setState({
            selectedServices: ['hinatazaka46', 'sakurazaka46'],
            activeService: 'hinatazaka46',
            activeFeatures: {},
            memoriesDeepLink: null,
        });
    });

    it('runs the Memories UI reporter', async () => {
        render(<MemoriesFeature service="hinatazaka46" />);
        expect(useMemoriesUiReporter).toHaveBeenCalled();
        await settle();
    });

    it('opens the stored link on mount and clears it', async () => {
        const route: MemoriesRoute = { page: 'memoir', memberPath: PATH, tab: 'binder', cardKey: 'anniv.y1' };
        link('hinatazaka46', route);
        render(<MemoriesFeature service="hinatazaka46" />);
        expect(JSON.parse(screen.getByTestId('memories-page-memoir').dataset.route!)).toEqual(route);
        expect(useAppStore.getState().memoriesDeepLink).toBeNull();
        expect(clientLog).toHaveBeenCalledWith('memories_page', { target: 'memoir' });
        await settle();
    });

    it('opens the hub for a link to the parked gacha page, clears the link and logs the skip', async () => {
        link('hinatazaka46', { page: 'gacha' });
        render(<MemoriesFeature service="hinatazaka46" />);
        expect(screen.getByTestId('memories-home')).toBeInTheDocument();
        expect(useAppStore.getState().memoriesDeepLink).toBeNull();
        expect(clientLog).toHaveBeenCalledWith('memories_skip', expect.objectContaining({ target: 'gacha', reason: 'page_parked' }));
        expect(vi.mocked(clientLog).mock.calls.filter((c) => c[0] === 'memories_page')).toEqual([]);
        await settle();
    });

    it('moves an open Memories to the linked page and logs the page change', async () => {
        render(<MemoriesFeature service="hinatazaka46" initialRoute={{ page: 'album' }} />);
        await settle();
        expect(screen.getByTestId('memories-page-album')).toBeInTheDocument();
        vi.mocked(clientLog).mockClear();
        link('hinatazaka46', { page: 'recap', year: 2026 });
        expect(screen.getByTestId('recap-year')).toHaveTextContent('2026');
        expect(clientLog).toHaveBeenCalledWith('memories_page', { target: 'recap' });
        expect(useAppStore.getState().memoriesDeepLink).toBeNull();
    });

    it('a link to another recap year, member or the personal poster while a recap is open shows that route\'s page', async () => {
        render(<MemoriesFeature service="hinatazaka46" initialRoute={{ page: 'recap', year: 2025 }} />);
        await screen.findByTestId('recap-entry');
        expect(screen.getByTestId('recap-mounted')).toHaveTextContent('2025||');
        link('hinatazaka46', { page: 'recap', year: 2024 });
        expect(screen.getByTestId('recap-mounted')).toHaveTextContent('2024||');
        link('hinatazaka46', { page: 'recap', year: 2024, memberPath: PATH });
        expect(screen.getByTestId('recap-mounted')).toHaveTextContent(`2024|${PATH}|`);
        link('hinatazaka46', { page: 'recap', year: 2024, personal: true });
        expect(screen.getByTestId('recap-mounted')).toHaveTextContent('2024||personal');
    });

    it('a second link to the open recap route opens it afresh', async () => {
        render(<MemoriesFeature service="hinatazaka46" />);
        await settle();
        link('hinatazaka46', { page: 'recap', year: 2025 });
        const first = screen.getByTestId('recap-mounted');
        link('hinatazaka46', { page: 'recap', year: 2025 });
        // A new entry (the fan may have stepped to another year inside the old one).
        expect(screen.getByTestId('recap-mounted')).not.toBe(first);
    });

    it('applies a second click to the same route again', async () => {
        render(<MemoriesFeature service="hinatazaka46" />);
        link('hinatazaka46', { page: 'onThisDay', monthDay: '11-11', year: 2023 });
        expect(screen.getByTestId('memories-page-onThisDay')).toBeInTheDocument();
        link('hinatazaka46', { page: 'onThisDay', monthDay: '11-11', year: 2023 });
        const pages = vi.mocked(clientLog).mock.calls.filter((c) => c[0] === 'memories_page');
        expect(pages).toEqual([
            ['memories_page', { target: 'on_this_day' }],
            ['memories_page', { target: 'on_this_day' }],
        ]);
        expect(useAppStore.getState().memoriesDeepLink).toBeNull();
        await settle();
    });

    it('ignores a link for another service until the service changes, then applies it', async () => {
        const { rerender } = render(<MemoriesFeature service="hinatazaka46" />);
        link('sakurazaka46', { page: 'onThisDay', monthDay: '11-11', year: 2023 });
        expect(screen.getByTestId('memories-home')).toBeInTheDocument();
        expect(useAppStore.getState().memoriesDeepLink).not.toBeNull();
        rerender(<MemoriesFeature service="sakurazaka46" />);
        expect(JSON.parse(screen.getByTestId('memories-page-onThisDay').dataset.route!))
            .toEqual({ page: 'onThisDay', monthDay: '11-11', year: 2023 });
        expect(useAppStore.getState().memoriesDeepLink).toBeNull();
        await settle();
    });

    it('never re-applies a cleared link after a remount', async () => {
        link('hinatazaka46', { page: 'recap', year: 2026 });
        const { unmount } = render(<MemoriesFeature service="hinatazaka46" />);
        expect(await screen.findByTestId('recap-entry')).toBeInTheDocument();
        unmount();
        render(<MemoriesFeature service="hinatazaka46" />);
        expect(screen.getByTestId('memories-home')).toBeInTheDocument();
        expect(screen.queryByTestId('recap-entry')).toBeNull();
        await settle();
    });

    it('commits the linked page first when Memories is already open (no frame of the old page)', async () => {
        render(<MemoriesFeature service="hinatazaka46" initialRoute={{ page: 'album' }} />);
        await settle();
        commits.length = 0;
        link('hinatazaka46', { page: 'recap', year: 2026 });
        expect(commits[0]).toBe('recap-entry');
        expect(commits).not.toContain('memories-page-album');
    });

    it('commits the linked page first when the link switches service (no frame of home)', async () => {
        const { rerender } = render(<MemoriesFeature service="hinatazaka46" initialRoute={{ page: 'album' }} />);
        await settle();
        link('sakurazaka46', { page: 'recap', year: 2026 });
        commits.length = 0;
        rerender(<MemoriesFeature service="sakurazaka46" />);
        // The new service's year list is not known yet: the recap's own wait comes first.
        expect(commits[0]).toBe('recap-wait');
        expect(await screen.findByTestId('recap-entry')).toBeInTheDocument();
        expect(commits).not.toContain('memories-home');
        expect(commits).not.toContain('memories-page-album');
    });

    it('logs the linked page once under StrictMode', async () => {
        link('hinatazaka46', { page: 'recap', year: 2026 });
        render(<StrictMode><MemoriesFeature service="hinatazaka46" /></StrictMode>);
        expect(await screen.findByTestId('recap-entry')).toBeInTheDocument();
        expect(vi.mocked(clientLog).mock.calls.filter((c) => c[0] === 'memories_page'))
            .toEqual([['memories_page', { target: 'recap' }]]);
        expect(useAppStore.getState().memoriesDeepLink).toBeNull();
    });

    it('logs only the linked page when mounted with both an initial route and a link', async () => {
        link('hinatazaka46', { page: 'recap', year: 2026 });
        render(<StrictMode><MemoriesFeature service="hinatazaka46" initialRoute={{ page: 'album' }} /></StrictMode>);
        expect(await screen.findByTestId('recap-entry')).toBeInTheDocument();
        expect(vi.mocked(clientLog).mock.calls.filter((c) => c[0] === 'memories_page'))
            .toEqual([['memories_page', { target: 'recap' }]]);
    });

    it('logs an initial route once under StrictMode', async () => {
        render(<StrictMode><MemoriesFeature service="hinatazaka46" initialRoute={{ page: 'album' }} /></StrictMode>);
        expect(vi.mocked(clientLog).mock.calls.filter((c) => c[0] === 'memories_page'))
            .toEqual([['memories_page', { target: 'album' }]]);
        await settle();
    });
});
