import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../__tests__/mocks/server';
import i18n from '../../../i18n';
import { MemberList } from './MemberList';

vi.mock('../../../utils/clientLog', () => ({ clientLog: vi.fn() }));

const SERVICE = 'hinatazaka46';
const ROOM = {
    id: '1', name: '花子🌸', service: SERVICE, dir_name: '1 花子', group_path: 'g/1 花子',
    member_count: 1, is_group_chat: false, is_active: true,
    members: [{ id: '1', name: '花子🌸', path: 'g/1 花子/1 花子' }],
};
let groups: object[];

beforeAll(async () => { await i18n.changeLanguage('en'); });
beforeEach(() => {
    groups = [];
    server.use(
        http.get('/api/content/groups', () => HttpResponse.json({ groups, last_sync: {} })),
        http.post('/api/content/unread_counts', () => HttpResponse.json({})),
    );
});

const mount = (props: Partial<React.ComponentProps<typeof MemberList>>) =>
    render(<MemberList activeService={SERVICE} onSelectGroup={vi.fn()} {...props} />);
/** The list without the sync pill, which has a "Sync now" of its own. */
const list = () => within(screen.getByTestId('sync-pill').previousElementSibling as HTMLElement);
const noBareText = () => expect(screen.queryByText(i18n.t('memberList.noConversations'))).toBeNull();

describe('MemberList without rooms', () => {
    it('signed out: asks for the sign-in', async () => {
        const onSignIn = vi.fn();
        mount({ signedIn: false, onSignIn });
        expect(await screen.findByText(i18n.t('memberList.emptySignedOutTitle'))).toBeInTheDocument();
        expect(screen.getByText(i18n.t('memberList.emptySignedOutBody'))).toBeInTheDocument();
        noBareText();
        await userEvent.click(list().getByRole('button', { name: i18n.t('login.connectAccount') }));
        expect(onSignIn).toHaveBeenCalledTimes(1);
    });

    it('a sync of the group runs: the messages are on their way', async () => {
        mount({ signedIn: true, groupSyncing: true, onSyncNow: vi.fn() });
        expect(await screen.findByText(i18n.t('memberList.emptySyncingTitle'))).toBeInTheDocument();
        expect(screen.getByText(i18n.t('memberList.emptySyncingBody'))).toBeInTheDocument();
        noBareText();
        expect(list().queryByRole('button')).toBeNull();
    });

    it('signed in and nothing runs: offers a sync', async () => {
        const onSyncNow = vi.fn();
        mount({ signedIn: true, onSyncNow });
        expect(await screen.findByText(i18n.t('memberList.emptyNoSubscriptionTitle'))).toBeInTheDocument();
        expect(screen.getByText(i18n.t('memberList.emptyNoSubscriptionBody'))).toBeInTheDocument();
        noBareText();
        await userEvent.click(list().getByRole('button', { name: i18n.t('sync.syncNow') }));
        expect(onSyncNow).toHaveBeenCalledTimes(1);
    });

    it('a failed load keeps its own error', async () => {
        server.use(http.get('/api/content/groups', () => new HttpResponse(null, { status: 500 })));
        mount({ signedIn: false, roomsOwed: 2 });
        expect(await screen.findByText(i18n.t('memberList.loadFailedTitle'))).toBeInTheDocument();
        expect(screen.queryByText(i18n.t('memberList.emptySignedOutTitle'))).toBeNull();
        expect(screen.queryByTestId('rooms-owed')).toBeNull();
    });
});

describe('the end of a sync of the group', () => {
    const view = (props: Partial<React.ComponentProps<typeof MemberList>>) => (
        <MemberList activeService={SERVICE} onSelectGroup={vi.fn()} signedIn onSyncNow={vi.fn()} {...props} />
    );

    it.each([
        ['rooms', [ROOM], '花子🌸'],
        ['no rooms', [], 'No messages were found for this account'],
    ])('keeps saying "syncing" until the list is read again: %s', async (_name, after, text) => {
        const { rerender } = render(view({ groupSyncing: true, isSyncing: true }));
        expect(await screen.findByText(i18n.t('memberList.emptySyncingTitle'))).toBeInTheDocument();

        let release = () => {};
        const held = new Promise<void>((resolve) => { release = resolve; });
        let asked = 0;
        server.use(http.get('/api/content/groups', async () => {
            asked += 1;
            await held;
            return HttpResponse.json({ groups: after, last_sync: {} });
        }));
        // The group's own sync ends one render before the progress on show does.
        rerender(view({ groupSyncing: false, isSyncing: true }));
        rerender(view({ groupSyncing: false, isSyncing: false }));
        await waitFor(() => expect(asked).toBe(1));
        expect(screen.getByText(i18n.t('memberList.emptySyncingTitle'))).toBeInTheDocument();
        expect(screen.queryByText(i18n.t('memberList.emptyNoSubscriptionTitle'))).toBeNull();

        release();
        expect(await screen.findByText(text)).toBeInTheDocument();
        expect(screen.queryByText(i18n.t('memberList.emptySyncingTitle'))).toBeNull();
        expect(asked).toBe(1);
    });

    it('an answer asked for before the end does not count', async () => {
        let releaseOld = () => {};
        let releaseNew = () => {};
        const answers = [
            new Promise<void>((resolve) => { releaseOld = resolve; }),
            new Promise<void>((resolve) => { releaseNew = resolve; }),
        ];
        let asked = 0;
        server.use(http.get('/api/content/groups', async () => {
            asked += 1;
            await answers[asked - 1];
            return HttpResponse.json({ groups: [], last_sync: {} });
        }));
        const { rerender } = render(view({ groupSyncing: true }));
        await waitFor(() => expect(asked).toBe(1));
        rerender(view({ groupSyncing: false }));
        await waitFor(() => expect(asked).toBe(2));
        await act(async () => { releaseOld(); await Promise.resolve(); });
        expect(screen.queryByText(i18n.t('memberList.emptyNoSubscriptionTitle'))).toBeNull();
        releaseNew();
        expect(await screen.findByText(i18n.t('memberList.emptyNoSubscriptionTitle'))).toBeInTheDocument();
    });
});

describe('rooms that are not saved yet', () => {
    it('with no rooms at all they are the empty state, with a sync to try', async () => {
        const onSyncNow = vi.fn();
        mount({ signedIn: true, roomsOwed: 2, onSyncNow });
        expect(await screen.findByText(i18n.t('memberList.roomsOwed', { count: 2 }))).toBeInTheDocument();
        expect(screen.getByText(i18n.t('memberList.emptyRoomsOwedTitle'))).toBeInTheDocument();
        expect(screen.queryByText(i18n.t('memberList.emptyNoSubscriptionTitle'))).toBeNull();
        expect(screen.queryByTestId('rooms-owed')).toBeNull();
        await userEvent.click(list().getByRole('button', { name: i18n.t('sync.syncNow') }));
        expect(onSyncNow).toHaveBeenCalledTimes(1);
    });

    it.each([
        [1, '1 conversation is not saved yet. It is tried again at every sync.'],
        [3, '3 conversations are not saved yet. They are tried again at every sync.'],
    ])('%i: one line above the rooms', async (roomsOwed, text) => {
        groups = [ROOM];
        mount({ signedIn: true, roomsOwed });
        expect(await screen.findByText('花子🌸')).toBeInTheDocument();
        expect(screen.getByTestId('rooms-owed')).toHaveTextContent(text);
    });

    it('none: no line', async () => {
        groups = [ROOM];
        mount({ signedIn: true });
        expect(await screen.findByText('花子🌸')).toBeInTheDocument();
        expect(screen.queryByTestId('rooms-owed')).toBeNull();
    });
});
