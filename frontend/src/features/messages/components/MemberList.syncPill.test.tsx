import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../../__tests__/mocks/server';
import i18n from '../../../i18n';
import { MemberList } from './MemberList';
import { FeatureActiveContext } from '../../../design/featureActive';

beforeAll(async () => { await i18n.changeLanguage('en'); });

describe('MemberList sync pill', () => {
    it('stays floating and the list keeps bottom padding to scroll clear of it', async () => {
        server.use(
            http.get('/api/content/groups', () => HttpResponse.json({ groups: [], last_sync: {} })),
            http.post('/api/content/unread_counts', () => HttpResponse.json({})),
        );
        render(<MemberList activeService="hinatazaka46" onSelectGroup={vi.fn()} onSyncNow={vi.fn()} />);
        const syncNow = await screen.findByRole('button', { name: /sync now/i });
        const pill = syncNow.closest('[data-testid="sync-pill"]') as HTMLElement;
        expect(pill).not.toBeNull();
        // The tour lights the pill itself, not the full-width row that places it.
        expect(pill).not.toHaveAttribute('data-tour');
        expect(pill.firstElementChild).toHaveAttribute('data-tour', 'sync');
        expect(pill.firstElementChild).toHaveClass('inline-flex', 'rounded-pill');
        expect(pill).toHaveClass('absolute', 'bottom-3', 'pointer-events-none');
        const scroller = pill.previousElementSibling as HTMLElement;
        expect(scroller).toHaveClass('overflow-y-auto', 'pb-16');
        expect(scroller.contains(pill)).toBe(false);
    });
});

describe('MemberList last-synced label', () => {
    afterEach(() => vi.useRealTimers());

    const NOW = new Date('2026-11-13T12:00:00Z');
    const mount = () => {
        // Only the clock is faked: msw and the testing library keep their real timers.
        vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: NOW });
        server.use(
            http.get('/api/content/groups', () => HttpResponse.json({
                groups: [], last_sync: { hinatazaka46: new Date(NOW.getTime() - 10_000).toISOString() },
            })),
            http.post('/api/content/unread_counts', () => HttpResponse.json({})),
        );
        const tree = (active: boolean) => (
            <FeatureActiveContext.Provider value={active}>
                <MemberList activeService="hinatazaka46" onSelectGroup={vi.fn()} paused={!active} />
            </FeatureActiveContext.Provider>
        );
        return { ...render(tree(true)), tree };
    };
    const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

    it('advances by itself while idle, with no new answer from the server', async () => {
        mount();
        expect(await screen.findByText('Last synced just now')).toBeInTheDocument();
        tick(2 * 60_000);
        expect(screen.getByText('Last synced 2m ago')).toBeInTheDocument();
    });

    it.each<[string, Record<string, string>]>([
        ['after an older full sync', { hinatazaka46: '2026-11-10T12:00:00Z' }],
        ['when no sync was ever full', {}],
    ])('a latest sync that left something out has its own label with its own time (%s)', async (_name, last_sync) => {
        const partial = (time: string) => i18n.t('sync.lastSyncedPartial', { time });
        const { rerender, tree } = mount();
        await screen.findByText('Last synced just now');
        server.use(http.get('/api/content/groups', () => HttpResponse.json({
            groups: [], last_sync, last_partial_sync: { hinatazaka46: new Date(NOW.getTime() - 10_000).toISOString() },
        })));
        rerender(tree(false));
        rerender(tree(true));
        expect(await screen.findByText(partial('just now'))).toBeInTheDocument();
        expect(screen.queryByText('Not synced yet')).toBeNull();
        expect(screen.queryByText('Last synced 3d ago')).toBeNull();
    });

    it('files the service did not provide stay named beside a full sync, for the open service only', async () => {
        const { rerender, tree } = mount();
        await screen.findByText('Last synced just now');
        expect(screen.queryByTestId('sync-given-up')).toBeNull();
        const answer = (given_up_files?: Record<string, number>) => server.use(
            http.get('/api/content/groups', () => HttpResponse.json({
                groups: [], last_sync: { hinatazaka46: new Date(NOW.getTime() - 10_000).toISOString() },
                ...(given_up_files ? { given_up_files } : {}),
            })),
        );
        answer({ hinatazaka46: 3, sakurazaka46: 8 });
        rerender(tree(false));
        rerender(tree(true));
        const note = await screen.findByTestId('sync-given-up');
        expect(note).toHaveTextContent(i18n.t('sync.givenUpFiles', { count: 3 }));
        expect(screen.getByTestId('sync-pill')).toContainElement(note);
        expect(screen.getByText('Last synced just now')).toBeInTheDocument();
        // The second line needs more room under the last row.
        expect(screen.getByTestId('sync-pill').previousElementSibling).toHaveClass('pb-20');

        answer();
        rerender(tree(false));
        rerender(tree(true));
        await waitFor(() => expect(screen.queryByTestId('sync-given-up')).toBeNull());
    });

    it('does not tick while its feature is hidden, and reads afresh when shown', async () => {
        const { rerender, tree } = mount();
        await screen.findByText('Last synced just now');
        rerender(tree(false));
        expect(vi.getTimerCount()).toBe(0);
        tick(5 * 60_000);
        expect(screen.getByText('Last synced just now')).toBeInTheDocument();
        rerender(tree(true));
        expect(screen.getByText('Last synced 5m ago')).toBeInTheDocument();
        tick(60_000);
        expect(screen.getByText('Last synced 6m ago')).toBeInTheDocument();
    });
});

describe('MemberList sign-in that cannot be read', () => {
    const mount = async (props: { signInUnreadable?: boolean; isSyncing?: boolean }, givenUp = 0) => {
        server.use(
            http.get('/api/content/groups', () => HttpResponse.json({
                groups: [], last_sync: { hinatazaka46: new Date().toISOString() },
                ...(givenUp ? { given_up_files: { hinatazaka46: givenUp } } : {}),
            })),
            http.post('/api/content/unread_counts', () => HttpResponse.json({})),
        );
        render(<MemberList activeService="hinatazaka46" onSelectGroup={vi.fn()} {...props} />);
        // Idle, the last-synced text means the groups answer is in; while syncing the pill never shows it.
        await screen.findByText(props.isSyncing ? i18n.t('sync.syncing') : 'Last synced just now');
        const pill = screen.getByTestId('sync-pill');
        return { pill, scroller: pill.previousElementSibling as HTMLElement };
    };

    it('is not mentioned by default', async () => {
        const { scroller } = await mount({});
        expect(screen.queryByTestId('sync-sign-in-unreadable')).toBeNull();
        expect(scroller).toHaveClass('pb-16');
    });

    it('is named under the last sync, with room for one extra line', async () => {
        const { pill, scroller } = await mount({ signInUnreadable: true });
        const note = screen.getByTestId('sync-sign-in-unreadable');
        expect(note).toHaveTextContent(i18n.t('sync.signInUnreadable'));
        expect(pill).toContainElement(note);
        expect(scroller).toHaveClass('pb-20');
        expect(scroller).not.toHaveClass('pb-16');
    });

    it('comes below the files the service did not provide, with room for two extra lines', async () => {
        const { scroller } = await mount({ signInUnreadable: true }, 3);
        const givenUpNote = screen.getByTestId('sync-given-up');
        const note = screen.getByTestId('sync-sign-in-unreadable');
        expect(givenUpNote.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(scroller).toHaveClass('pb-24');
        expect(scroller).not.toHaveClass('pb-20');
    });

    it('is not mentioned while syncing', async () => {
        const { pill } = await mount({ signInUnreadable: true, isSyncing: true });
        expect(pill).toHaveTextContent(i18n.t('sync.syncing'));
        expect(screen.queryByTestId('sync-sign-in-unreadable')).toBeNull();
    });
});
