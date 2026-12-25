import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { act, render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import i18n from '../../i18n';
import { useAppStore } from '../../store/appStore';
import { BlogsFeature } from './BlogsFeature';
import * as api from './api';
import { BlogSyncError } from './resting';
import { clientLog } from '../../utils/clientLog';

vi.mock('./api', () => ({
    getRecentPosts: vi.fn(),
    syncBlogMetadata: vi.fn(),
    getBlogMembersWithThumbnails: vi.fn(),
    getBlogList: vi.fn(),
    getBlogContent: vi.fn(),
    getMemberThumbnailUrl: vi.fn(() => ''),
}));
vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));
// The photo viewer is out of scope here: a stand-in shows that it opened.
vi.mock('../../core/media/PhotoDetailModal', () => ({ MediaViewerModal: () => <div data-testid="photo-viewer" /> }));

const CONTENT = {
    meta: { id: '142', member_name: '春野 ひなた', title: '春の日記 42 🌸', published_at: '2026-11-03T09:00:00Z', url: '' },
    content: { html: '<p>春が来た🌸<br><br>はるですね</p>' },
    images: [],
};

const realScrollIntoView = Element.prototype.scrollIntoView;
beforeAll(async () => { await i18n.changeLanguage('en'); });
afterAll(() => { Element.prototype.scrollIntoView = realScrollIntoView; });

beforeEach(() => {
    vi.resetAllMocks(); // call counts and queued once-values do not leak between tests
    vi.mocked(api.getRecentPosts).mockResolvedValue({ service: 'hinatazaka46', posts: [] });
    vi.mocked(api.syncBlogMetadata).mockResolvedValue({ status: 'ok', service: 'hinatazaka46', total_members: 0, total_blogs: 0, last_sync: '' });
    vi.mocked(api.getBlogMembersWithThumbnails).mockResolvedValue({ service: 'hinatazaka46', members: [] });
    vi.mocked(api.getBlogList).mockResolvedValue({ member_id: '9901', member_name: '春野 ひなた', blogs: [] });
    vi.mocked(api.getBlogContent).mockResolvedValue(CONTENT);
    Element.prototype.scrollIntoView = vi.fn();
    useAppStore.setState({ activeService: 'hinatazaka46', targetBlog: null, blogRecentPostsCache: {} });
});

describe('BlogsFeature', () => {
    it('opens the post chosen in search and highlights exact and reading matches', async () => {
        useAppStore.setState({
            targetBlog: {
                blogId: '142', service: 'hinatazaka46', memberId: 9901,
                searchQuery: '春', matchedTerms: ['春', 'はる'], readingTerms: ['はる'],
            },
        });
        const { container } = render(<BlogsFeature />);
        expect(await screen.findByRole('heading', { level: 1, name: '春の日記 42 🌸' })).toBeInTheDocument();
        const marks = (selector: string) => Array.from(container.querySelectorAll(selector)).map((m) => m.textContent);
        expect(marks('mark.search-highlight:not(.reading)')).toEqual(['春']);
        expect(marks('mark.search-highlight.reading')).toEqual(['はる']);
        expect(useAppStore.getState().targetBlog).toBeNull();
        await waitFor(() =>
            expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'center' }),
        );
    });
});

describe('BlogsFeature breadcrumbs', () => {
    it('logs the recent posts and the background sync with their counts', async () => {
        const post = { id: '142', title: '春の日記 42 🌸', published_at: '2026-11-03T09:00:00Z', url: '', thumbnail: null, member_id: '9901', member_name: '春野 ひなた' };
        vi.mocked(api.getRecentPosts).mockResolvedValue({ service: 'hinatazaka46', posts: [post] });
        render(<BlogsFeature />);
        await waitFor(() => expect(clientLog).toHaveBeenCalledWith('blog_load', { target: 'recent', outcome: 'ok', count: 1 }));
        await waitFor(() => expect(clientLog).toHaveBeenCalledWith('blog_load', { target: 'sync', outcome: 'ok', count: 1 }));
        // Hinatazaka always adds the mascot (ポカ) to the member list.
        await waitFor(() => expect(clientLog).toHaveBeenCalledWith('blog_load', { target: 'members', outcome: 'ok', count: 1 }));
    });

    it('logs a failed search open instead of writing to the console', async () => {
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
        vi.mocked(api.getBlogContent).mockRejectedValue(new Error('Failed to fetch blog content: 500'));
        useAppStore.setState({
            targetBlog: { blogId: '142', service: 'hinatazaka46', memberId: 9901, searchQuery: '春' },
        });
        render(<BlogsFeature />);
        await waitFor(() => expect(clientLog).toHaveBeenCalledWith('blog_load', { target: 'search_open', outcome: 'error' }));
        // React may still warn through console.error (act); only the feature's own message is checked.
        expect(consoleError).not.toHaveBeenCalledWith(expect.stringContaining('[BlogsFeature]'), expect.anything());
        consoleError.mockRestore();
    });

    it('lays the screen out on the sheet without its own white background', () => {
        const { container } = render(<BlogsFeature />);
        expect(container.firstChild).not.toHaveClass('bg-white');
        expect(container.firstChild).toHaveClass('min-h-0', 'flex-col');
    });
});

describe('BlogsFeature retry', () => {
    const post = {
        id: '142', title: '春の日記 42 🌸', published_at: '2026-11-03T09:00:00Z', url: '',
        thumbnail: null, member_id: '9901', member_name: '春野 ひなた',
    };

    it('Retry on the feed fetches the recent posts again', async () => {
        vi.mocked(api.syncBlogMetadata).mockRejectedValue(new Error('offline'));
        vi.mocked(api.getRecentPosts)
            .mockRejectedValueOnce(new Error('Failed to fetch recent posts: 500'))
            .mockResolvedValue({ service: 'hinatazaka46', posts: [post] });
        render(<BlogsFeature />);
        fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
        expect(await screen.findByRole('button', { name: /春の日記 42/ })).toBeInTheDocument();
        expect(api.getRecentPosts).toHaveBeenCalledTimes(2);
    });

    it('Retry in the reader loads the same post again instead of returning to the feed', async () => {
        vi.mocked(api.getRecentPosts).mockResolvedValue({ service: 'hinatazaka46', posts: [post] });
        vi.mocked(api.getBlogContent)
            .mockRejectedValueOnce(new Error('Failed to fetch blog content: 500'))
            .mockResolvedValue(CONTENT);
        render(<BlogsFeature />);
        fireEvent.click(await screen.findByRole('button', { name: /春の日記 42/ }));
        fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
        expect(await screen.findByRole('heading', { level: 1, name: '春の日記 42 🌸' })).toBeInTheDocument();
        expect(api.getBlogContent).toHaveBeenCalledTimes(2);
        expect(screen.queryByRole('heading', { name: 'Latest Blogs' })).toBeNull();
    });
});

describe('BlogsFeature arrow keys with a dialog open (D2b fix)', () => {
    const meta = (id: string) => ({ id, title: `春の日記 ${id} 🌸`, published_at: `2026-11-0${Number(id) - 140}T09:00:00Z`, url: '', thumbnail: null, cached: true });
    const post = { ...meta('142'), member_id: '9901', member_name: '春野 ひなた' };

    it('← / → leave the post alone while the member timeline dialog is open', async () => {
        vi.mocked(api.getRecentPosts).mockResolvedValue({ service: 'hinatazaka46', posts: [post] });
        vi.mocked(api.getBlogList).mockResolvedValue({
            member_id: '9901', member_name: '春野 ひなた', blogs: [meta('143'), meta('142'), meta('141')],
        });
        render(<BlogsFeature />);
        fireEvent.click(await screen.findByRole('button', { name: /春の日記 142/ }));
        expect(await screen.findByRole('heading', { level: 1, name: '春の日記 42 🌸' })).toBeInTheDocument();
        // Both the older and the newer pill are there once the member's list has arrived.
        await screen.findByRole('button', { name: /Older post/ });
        const contentCalls = vi.mocked(api.getBlogContent).mock.calls.length;

        fireEvent.click(screen.getAllByRole('button', { name: /春野/ })[0]);
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        fireEvent.keyDown(window, { key: 'ArrowLeft' });
        expect(api.getBlogContent).toHaveBeenCalledTimes(contentCalls);
        expect(screen.getByRole('heading', { level: 1, name: '春の日記 42 🌸' })).toBeInTheDocument();
    });
});

/** An answer the test releases by hand. */
function held<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason: Error) => void;
    const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
}

describe('BlogsFeature late answers (BLOG-4)', () => {
    const member = (id: string, name: string) => ({ id, name, thumbnail: null });
    const post = (id: string, title: string) => ({
        id, title, published_at: '2026-11-03T09:00:00Z', url: '', thumbnail: null, member_id: '9901', member_name: '春野 ひなた',
    });
    const switchTo = (service: string) => act(() => { useAppStore.setState({ activeService: service }); });

    it('drops the members of the group the user left', async () => {
        const groupA = held<Awaited<ReturnType<typeof api.getBlogMembersWithThumbnails>>>();
        vi.mocked(api.getBlogMembersWithThumbnails).mockImplementation((service) => (service === 'hinatazaka46'
            ? groupA.promise
            : Promise.resolve({ service, members: [member('8801', '桜庭 みお')] })));
        render(<BlogsFeature />);
        switchTo('sakurazaka46');
        await waitFor(() => expect(clientLog).toHaveBeenCalledWith('blog_load', { target: 'members', outcome: 'ok', count: 1 }));
        await act(async () => { groupA.resolve({ service: 'hinatazaka46', members: [member('9901', '春野 ひなた')] }); });
        expect(clientLog).toHaveBeenCalledWith('blog_load', { target: 'members', outcome: 'cancelled' });
        fireEvent.click(screen.getByRole('button', { name: 'Select Member' }));
        const dialog = await screen.findByRole('dialog', { name: 'Select Member' });
        expect(within(dialog).getByText('桜庭 みお')).toBeInTheDocument();
        expect(within(dialog).queryByText('春野 ひなた')).toBeNull();
    });

    it('does not show the old group\'s member error, nor end the new group\'s wait', async () => {
        const groupA = held<never>();
        const groupB = held<Awaited<ReturnType<typeof api.getBlogMembersWithThumbnails>>>();
        vi.mocked(api.getBlogMembersWithThumbnails).mockImplementation((service) => (service === 'hinatazaka46' ? groupA.promise : groupB.promise));
        render(<BlogsFeature />);
        fireEvent.click(screen.getByRole('button', { name: 'Select Member' }));
        const dialog = await screen.findByRole('dialog', { name: 'Select Member' });
        switchTo('sakurazaka46');
        await act(async () => { groupA.reject(new Error('Failed to fetch blog members with thumbnails: 500')); });
        expect(within(dialog).queryByRole('button', { name: 'Retry' })).toBeNull();
        expect(within(dialog).queryByText('No members found')).toBeNull();
        await act(async () => { groupB.resolve({ service: 'sakurazaka46', members: [member('8801', '桜庭 みお')] }); });
        expect(await within(dialog).findByText('桜庭 みお')).toBeInTheDocument();
    });

    it('drops the recent posts of the group the user left', async () => {
        vi.mocked(api.syncBlogMetadata).mockRejectedValue(new Error('offline'));
        const groupA = held<Awaited<ReturnType<typeof api.getRecentPosts>>>();
        vi.mocked(api.getRecentPosts).mockImplementation((service) => (service === 'hinatazaka46'
            ? groupA.promise
            : Promise.resolve({ service, posts: [post('201', '桜の日記 🌸')] })));
        render(<BlogsFeature />);
        switchTo('sakurazaka46');
        expect(await screen.findByRole('button', { name: /桜の日記/ })).toBeInTheDocument();
        await act(async () => { groupA.resolve({ service: 'hinatazaka46', posts: [post('142', '春の日記 42')] }); });
        expect(screen.getByRole('button', { name: /桜の日記/ })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /春の日記 42/ })).toBeNull();
        expect(clientLog).toHaveBeenCalledWith('blog_load', { target: 'recent', outcome: 'cancelled' });
    });

    it('drops the posts of the member whose timeline was left', async () => {
        const published_at = new Date().toISOString(); // this month: its section starts expanded
        const list = (id: string, title: string) => ({
            member_id: id, member_name: '', blogs: [{ id: `${id}-1`, title, published_at, url: '', thumbnail: null, cached: true }],
        });
        vi.mocked(api.getBlogMembersWithThumbnails).mockResolvedValue({
            service: 'sakurazaka46', members: [member('8801', '桜庭 みお'), member('8802', '若葉 りん')],
        });
        const memberA = held<Awaited<ReturnType<typeof api.getBlogList>>>();
        vi.mocked(api.getBlogList).mockImplementation((_service, id) => (id === '8801' ? memberA.promise : Promise.resolve(list('8802', 'りんの日記 🍀'))));
        useAppStore.setState({ activeService: 'sakurazaka46' });
        render(<BlogsFeature />);
        const pick = async (name: string) => {
            fireEvent.click(screen.getByText('Select Member'));
            fireEvent.click(await within(await screen.findByRole('dialog', { name: 'Select Member' })).findByText(name));
        };
        await pick('桜庭 みお');
        const dialog = await screen.findByRole('dialog');
        fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
        await pick('若葉 りん');
        expect(await screen.findByText('りんの日記 🍀')).toBeInTheDocument();
        await act(async () => { memberA.resolve(list('8801', 'みおの日記 🌸')); });
        expect(screen.getByText('りんの日記 🍀')).toBeInTheDocument();
        expect(screen.queryByText('みおの日記 🌸')).toBeNull();
        expect(clientLog).toHaveBeenCalledWith('blog_load', { target: 'member_posts', outcome: 'cancelled' });
    });
});

describe('BlogsFeature dialog retry (BLOG-7)', () => {
    const members = { service: 'sakurazaka46', members: [{ id: '8801', name: '桜庭 みお', thumbnail: null }] };
    beforeEach(() => { useAppStore.setState({ activeService: 'sakurazaka46' }); });

    it('Retry in the member dialog fetches the members again', async () => {
        vi.mocked(api.getBlogMembersWithThumbnails).mockRejectedValue(new Error('Failed to fetch blog members with thumbnails: 500'));
        render(<BlogsFeature />);
        fireEvent.click(screen.getByRole('button', { name: 'Select Member' }));
        const dialog = await screen.findByRole('dialog', { name: 'Select Member' });
        const retry = await within(dialog).findByRole('button', { name: 'Retry' });
        const before = vi.mocked(api.getBlogMembersWithThumbnails).mock.calls.length;
        vi.mocked(api.getBlogMembersWithThumbnails).mockResolvedValue(members);
        fireEvent.click(retry);
        expect(await within(dialog).findByText('桜庭 みお')).toBeInTheDocument();
        expect(api.getBlogMembersWithThumbnails).toHaveBeenCalledTimes(before + 1);
    });

    it('Retry in the timeline dialog fetches the same member\'s posts again', async () => {
        vi.mocked(api.getBlogMembersWithThumbnails).mockResolvedValue(members);
        vi.mocked(api.getBlogList)
            .mockRejectedValueOnce(new Error('Failed to fetch blog list: 500'))
            .mockResolvedValue({
                member_id: '8801', member_name: '桜庭 みお',
                blogs: [{ id: '1', title: 'みおの日記 🌸', published_at: new Date().toISOString(), url: '', thumbnail: null, cached: true }],
            });
        render(<BlogsFeature />);
        fireEvent.click(screen.getByRole('button', { name: 'Select Member' }));
        fireEvent.click(await within(await screen.findByRole('dialog', { name: 'Select Member' })).findByText('桜庭 みお'));
        fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
        expect(await screen.findByText('みおの日記 🌸')).toBeInTheDocument();
        expect(api.getBlogList).toHaveBeenCalledTimes(2);
        expect(api.getBlogList).toHaveBeenLastCalledWith('sakurazaka46', '8801');
    });
});

describe('BlogsFeature failed first sync (BLOG-14)', () => {
    it('shows the failure, and Retry syncs again and brings the posts', async () => {
        const post = { id: '142', title: '春の日記 42 🌸', published_at: '2026-11-03T09:00:00Z', url: '', thumbnail: null, member_id: '9901', member_name: '春野 ひなた' };
        vi.mocked(api.syncBlogMetadata).mockRejectedValueOnce(new Error('Failed to sync blog metadata: 502'));
        render(<BlogsFeature />);
        const retry = await screen.findByRole('button', { name: 'Retry' });
        expect(screen.getByRole('alert')).toHaveTextContent('Blog posts could not be loaded');
        expect(screen.queryByText('No blog posts found')).toBeNull();
        // The index has posts only once a sync has worked.
        vi.mocked(api.syncBlogMetadata).mockImplementation(async () => {
            vi.mocked(api.getRecentPosts).mockResolvedValue({ service: 'hinatazaka46', posts: [post] });
            return { status: 'ok', service: 'hinatazaka46', total_members: 1, total_blogs: 1, last_sync: '' };
        });
        fireEvent.click(retry);
        expect(await screen.findByRole('button', { name: /春の日記 42/ })).toBeInTheDocument();
        expect(api.syncBlogMetadata).toHaveBeenCalledTimes(2);
        expect(screen.queryByRole('alert')).toBeNull();
    });
});

describe('BlogsFeature late answers, reader and filter (BLOG-4)', () => {
    const meta = (id: string) => ({ id, title: `春の日記 ${id} 🌸`, published_at: `2026-11-0${Number(id) - 140}T09:00:00Z`, url: '', thumbnail: null, cached: true });
    const post = (id: string) => ({ ...meta(id), member_id: '9901', member_name: '春野 ひなた' });
    const switchTo = (service: string) => act(() => { useAppStore.setState({ activeService: service }); });
    const cancelled = (target: string) => expect(clientLog).toHaveBeenCalledWith('blog_load', { target, outcome: 'cancelled' });
    type List = Awaited<ReturnType<typeof api.getBlogList>>;
    type Recent = Awaited<ReturnType<typeof api.getRecentPosts>>;
    beforeEach(() => { useAppStore.setState({ blogSelectionModes: {}, favorites: {} }); });

    it('does not open the post chosen in search under another group', async () => {
        const content = held<typeof CONTENT>();
        vi.mocked(api.getBlogContent).mockReturnValue(content.promise);
        useAppStore.setState({ targetBlog: { blogId: '142', service: 'hinatazaka46', memberId: 9901, searchQuery: '春' } });
        render(<BlogsFeature />);
        await waitFor(() => expect(api.getBlogContent).toHaveBeenCalled());
        switchTo('sakurazaka46');
        await act(async () => { content.resolve(CONTENT); });
        expect(screen.queryByRole('heading', { level: 1, name: '春の日記 42 🌸' })).toBeNull();
        cancelled('search_open');
    });

    it('drops the older / newer list of the group the user left, and asks the new group for its own', async () => {
        const listA = held<List>();
        const listB = held<List>();
        vi.mocked(api.getRecentPosts).mockResolvedValue({ service: '', posts: [post('142')] });
        vi.mocked(api.getBlogList).mockImplementation((service) => (service === 'hinatazaka46' ? listA.promise : listB.promise));
        render(<BlogsFeature />);
        fireEvent.click(await screen.findByRole('button', { name: /春の日記 142/ }));
        await waitFor(() => expect(api.getBlogList).toHaveBeenCalledWith('hinatazaka46', '9901'));
        switchTo('sakurazaka46');
        fireEvent.click(await screen.findByRole('button', { name: /春の日記 142/ }));
        await waitFor(() => expect(api.getBlogList).toHaveBeenCalledWith('sakurazaka46', '9901'));
        const blogs = [meta('143'), meta('142'), meta('141')];
        await act(async () => { listA.resolve({ member_id: '9901', member_name: '春野 ひなた', blogs }); });
        expect(screen.queryByRole('button', { name: /Older post/ })).toBeNull();
        cancelled('nav_list');
        await act(async () => { listB.resolve({ member_id: '9901', member_name: '春野 ひなた', blogs }); });
        expect(await screen.findByRole('button', { name: /Older post/ })).toBeInTheDocument();
    });

    it('loads a post again when it is reopened before its first request ended', async () => {
        const first = held<typeof CONTENT>();
        vi.mocked(api.getRecentPosts).mockResolvedValue({ service: 'hinatazaka46', posts: [post('142')] });
        vi.mocked(api.getBlogContent).mockReturnValueOnce(first.promise).mockResolvedValue(CONTENT);
        render(<BlogsFeature />);
        fireEvent.click(await screen.findByRole('button', { name: /春の日記 142/ }));
        await waitFor(() => expect(api.getBlogContent).toHaveBeenCalledTimes(1));
        act(() => { useAppStore.setState((s) => ({ blogViewResetCounter: s.blogViewResetCounter + 1 })); });
        fireEvent.click(await screen.findByRole('button', { name: /春の日記 142/ }));
        expect(await screen.findByRole('heading', { level: 1, name: '春の日記 42 🌸' })).toBeInTheDocument();
        expect(api.getBlogContent).toHaveBeenCalledTimes(2);
    });

    it.each(['answer', 'failure'])('a filter change drops the old filter\'s late %s', async (kind) => {
        vi.mocked(api.syncBlogMetadata).mockReturnValue(held<never>().promise);
        const all = held<Recent>();
        vi.mocked(api.getRecentPosts).mockImplementation((_service, _limit, ids) => (ids
            ? Promise.resolve({ service: 'hinatazaka46', posts: [post('141')] })
            : all.promise));
        useAppStore.setState({ favorites: { hinatazaka46: ['9901'] } });
        render(<BlogsFeature />);
        act(() => { useAppStore.setState({ blogSelectionModes: { hinatazaka46: 'favorite' } }); });
        expect(await screen.findByRole('button', { name: /春の日記 141/ })).toBeInTheDocument();
        await act(async () => {
            if (kind === 'answer') all.resolve({ service: 'hinatazaka46', posts: [post('142')] });
            else all.reject(new Error('Failed to fetch recent posts: 500'));
        });
        expect(screen.getByRole('button', { name: /春の日記 141/ })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /春の日記 142/ })).toBeNull();
        expect(screen.queryByRole('alert')).toBeNull();
        cancelled('recent');
    });

    it('a filter change while the sync re-reads the feed keeps the new filter\'s posts', async () => {
        const afterSync = held<Recent>();
        vi.mocked(api.getRecentPosts).mockImplementation((_service, _limit, ids) => (ids
            ? Promise.resolve({ service: 'hinatazaka46', posts: [post('141')] })
            : vi.mocked(api.getRecentPosts).mock.calls.length > 1 ? afterSync.promise : Promise.resolve({ service: 'hinatazaka46', posts: [post('142')] })));
        useAppStore.setState({ favorites: { hinatazaka46: ['9901'] } });
        render(<BlogsFeature />);
        await waitFor(() => expect(api.getRecentPosts).toHaveBeenCalledTimes(2));
        act(() => { useAppStore.setState({ blogSelectionModes: { hinatazaka46: 'favorite' } }); });
        expect(await screen.findByRole('button', { name: /春の日記 141/ })).toBeInTheDocument();
        await act(async () => { afterSync.resolve({ service: 'hinatazaka46', posts: [post('142')] }); });
        expect(screen.getByRole('button', { name: /春の日記 141/ })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /春の日記 142/ })).toBeNull();
        cancelled('sync');
    });

    it('members that arrive clear an earlier member error', async () => {
        const prefetch = held<Awaited<ReturnType<typeof api.getBlogMembersWithThumbnails>>>();
        vi.mocked(api.getBlogMembersWithThumbnails)
            .mockReturnValueOnce(prefetch.promise)
            .mockRejectedValue(new Error('Failed to fetch blog members with thumbnails: 500'));
        useAppStore.setState({ activeService: 'sakurazaka46' });
        render(<BlogsFeature />);
        fireEvent.click(screen.getByRole('button', { name: 'Select Member' }));
        const dialog = await screen.findByRole('dialog', { name: 'Select Member' });
        await within(dialog).findByRole('button', { name: 'Retry' });
        await act(async () => { prefetch.resolve({ service: 'sakurazaka46', members: [{ id: '8801', name: '桜庭 みお', thumbnail: null }] }); });
        expect(within(dialog).getByText('桜庭 みお')).toBeInTheDocument();
        expect(within(dialog).queryByRole('button', { name: 'Retry' })).toBeNull();
    });
});

describe('BlogsFeature reader and the shared loading state', () => {
    const meta = (id: string) => ({ id, title: `春の日記 ${id} 🌸`, published_at: `2026-11-0${Number(id) - 140}T09:00:00Z`, url: '', thumbnail: null, cached: true });
    const post = (id: string) => ({ ...meta(id), member_id: '9901', member_name: '春野 ひなた' });
    const contentOf = (id: string, html = '<p>はれ🌸</p>') => ({ meta: { ...meta(id), member_name: '春野 ひなた' }, content: { html }, images: [] });
    const heading = (id: string) => ({ level: 1, name: `春の日記 ${id} 🌸` });
    const spinners = () => screen.queryAllByText(i18n.t('blogs.loadingPost'));
    beforeEach(() => { useAppStore.setState({ blogSelectionModes: {}, favorites: {} }); });

    describe('a post opened from search before the first feed answer', () => {
        const openFromSearch = async () => {
            vi.mocked(api.getRecentPosts).mockReturnValue(held<never>().promise);
            vi.mocked(api.getBlogContent).mockResolvedValue(contentOf('142',
                '<p>はれ<img src="/api/blogs/image?service=hinatazaka46&blog_id=142&filename=img_0.jpg"><a href="https://example.com/more">もっと見る</a></p>'));
            useAppStore.setState({ targetBlog: { blogId: '142', service: 'hinatazaka46', memberId: 9901, searchQuery: 'はれ' } });
            render(<BlogsFeature />);
            return screen.findByRole('button', { name: i18n.t('messageList.openPhoto') });
        };

        it.each([
            ['a click', (photo: HTMLElement) => fireEvent.click(photo)],
            ['Enter', (photo: HTMLElement) => fireEvent.keyDown(photo, { key: 'Enter' })],
        ])('opens the viewer from its photo with %s', async (_name, use) => {
            const photo = await openFromSearch();
            expect(screen.queryByTestId('photo-viewer')).toBeNull();
            use(photo);
            expect(screen.getByTestId('photo-viewer')).toBeInTheDocument();
        });

        it('opens its link outside the app window', async () => {
            const open = vi.spyOn(window, 'open').mockReturnValue(null);
            try {
                await openFromSearch();
                // False: the app's handler stopped the window from following the link.
                expect(fireEvent.click(screen.getByRole('link', { name: 'もっと見る' }))).toBe(false);
                expect(open).toHaveBeenCalledWith('https://example.com/more', '_blank', 'noopener,noreferrer');
            } finally {
                open.mockRestore();
            }
        });
    });

    it.each(['answer', 'failure'])('shows an already loaded post at once when a slower one is left for it, and drops the late %s', async (kind) => {
        const slow = held<ReturnType<typeof contentOf>>();
        vi.mocked(api.getRecentPosts).mockResolvedValue({ service: 'hinatazaka46', posts: [post('142')] });
        vi.mocked(api.getBlogList).mockResolvedValue({ member_id: '9901', member_name: '春野 ひなた', blogs: [meta('142'), meta('141')] });
        vi.mocked(api.getBlogContent).mockImplementation((_service, id) => (id === '141' ? slow.promise : Promise.resolve(contentOf(id))));
        render(<BlogsFeature />);
        fireEvent.click(await screen.findByRole('button', { name: /春の日記 142/ }));
        await screen.findByRole('heading', heading('142'));
        fireEvent.click(await screen.findByRole('button', { name: /Older post/ }));
        await waitFor(() => expect(spinners()).not.toHaveLength(0));
        fireEvent.click(await screen.findByRole('button', { name: /Newer post/ }));
        expect(await screen.findByRole('heading', heading('142'))).toBeInTheDocument();
        expect(spinners()).toHaveLength(0);

        await act(async () => {
            if (kind === 'answer') slow.resolve(contentOf('141'));
            else slow.reject(new Error('Failed to fetch blog content: 500'));
        });
        expect(clientLog).toHaveBeenCalledWith('blog_load', { target: 'content', outcome: 'cancelled' });
        expect(screen.getByRole('heading', heading('142'))).toBeInTheDocument();
        expect(spinners()).toHaveLength(0);
        expect(screen.queryByRole('alert')).toBeNull();
        expect(api.getBlogContent).toHaveBeenCalledTimes(2); // 142 came from the cache the second time
    });

    it('leaves a post\'s failure with that post, and asks for it again on return', async () => {
        vi.mocked(api.getRecentPosts).mockResolvedValue({ service: 'hinatazaka46', posts: [post('142')] });
        vi.mocked(api.getBlogList).mockResolvedValue({ member_id: '9901', member_name: '春野 ひなた', blogs: [meta('142'), meta('141')] });
        let failing = true;
        vi.mocked(api.getBlogContent).mockImplementation((_service, id) => (id === '141' && failing
            ? Promise.reject(new Error('Failed to fetch blog content: 500'))
            : Promise.resolve(contentOf(id))));
        render(<BlogsFeature />);
        fireEvent.click(await screen.findByRole('button', { name: /春の日記 142/ }));
        await screen.findByRole('heading', heading('142'));
        fireEvent.click(await screen.findByRole('button', { name: /Older post/ }));
        expect(await screen.findByRole('alert')).toHaveTextContent(i18n.t('blogs.postLoadFailed'));
        fireEvent.click(screen.getByRole('button', { name: /Newer post/ }));
        expect(await screen.findByRole('heading', heading('142'))).toBeInTheDocument();
        expect(screen.queryByRole('alert')).toBeNull();

        failing = false;
        fireEvent.click(screen.getByRole('button', { name: /Older post/ }));
        expect(await screen.findByRole('heading', heading('141'))).toBeInTheDocument();
        expect(vi.mocked(api.getBlogContent).mock.calls.map(([, id]) => id)).toEqual(['142', '141', '141']);
    });

    it.each(['post', 'feed'])('shows a post opened from search after the %s on screen failed to load', async (failed) => {
        if (failed === 'post') vi.mocked(api.getRecentPosts).mockResolvedValue({ service: 'hinatazaka46', posts: [post('142')] });
        else vi.mocked(api.getRecentPosts).mockRejectedValue(new Error('Failed to fetch recent posts: 500'));
        vi.mocked(api.getBlogContent).mockImplementation((_service, id) => (id === '142'
            ? Promise.reject(new Error('Failed to fetch blog content: 500'))
            : Promise.resolve(contentOf(id))));
        render(<BlogsFeature />);
        if (failed === 'post') fireEvent.click(await screen.findByRole('button', { name: /春の日記 142/ }));
        await waitFor(() => expect(clientLog).toHaveBeenCalledWith('blog_load', { target: failed === 'post' ? 'content' : 'recent', outcome: 'error' }));
        expect(await screen.findByRole('alert')).toBeInTheDocument();
        act(() => { useAppStore.setState({ targetBlog: { blogId: '141', service: 'hinatazaka46', memberId: 9901, searchQuery: 'はれ' } }); });
        expect(await screen.findByRole('heading', heading('141'))).toBeInTheDocument();
        expect(screen.queryByRole('alert')).toBeNull();
    });

    it('shows a post opened from search while another post is still loading', async () => {
        vi.mocked(api.getRecentPosts).mockResolvedValue({ service: 'hinatazaka46', posts: [post('142')] });
        vi.mocked(api.getBlogContent).mockImplementation((_service, id) => (id === '142' ? held<never>().promise : Promise.resolve(contentOf(id))));
        render(<BlogsFeature />);
        fireEvent.click(await screen.findByRole('button', { name: /春の日記 142/ }));
        await waitFor(() => expect(spinners()).not.toHaveLength(0));
        act(() => { useAppStore.setState({ targetBlog: { blogId: '141', service: 'hinatazaka46', memberId: 9901, searchQuery: 'はれ' } }); });
        expect(await screen.findByRole('heading', heading('141'))).toBeInTheDocument();
        expect(spinners()).toHaveLength(0);
    });
});

describe('BlogsFeature post from search that cannot be loaded', () => {
    const TITLE = '春の日記 42 🌸';
    const post = (id: string, title: string) => ({ id, title, published_at: '2026-11-03T09:00:00Z', url: '', thumbnail: null, member_id: '9901', member_name: '春野 ひなた' });
    const openFromSearch = () => act(() => {
        useAppStore.setState({ targetBlog: { blogId: '142', service: 'hinatazaka46', memberId: 9901, searchQuery: '春' } });
    });
    beforeEach(() => { useAppStore.setState({ blogSelectionModes: {}, favorites: {} }); });

    it.each([502, 404])('shows the failure with Retry for a %s, and Retry loads the post', async (status) => {
        vi.mocked(api.getBlogContent).mockRejectedValue(new Error(`Failed to fetch blog content: ${status}`));
        const { container } = render(<BlogsFeature />);
        openFromSearch();
        await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(i18n.t('blogs.postLoadFailed')));
        expect(clientLog).toHaveBeenCalledWith('blog_load', { target: 'search_open', outcome: 'error' });
        expect(api.getBlogContent).toHaveBeenCalledTimes(1); // asked again by Retry only
        // Neither the title nor the name is known here: no empty button stands in for them.
        screen.getAllByRole('button').forEach((button) => expect(button).toHaveAccessibleName());

        vi.mocked(api.getBlogContent).mockResolvedValue(CONTENT);
        fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
        expect(await screen.findByRole('heading', { level: 1, name: TITLE })).toBeInTheDocument();
        expect(screen.queryByRole('alert')).toBeNull();
        expect(api.getBlogContent).toHaveBeenCalledTimes(2);
        expect(api.getBlogContent).toHaveBeenLastCalledWith('hinatazaka46', '142');
        // Breadcrumb and header both have the name now, and the search term is still marked.
        expect(screen.getAllByRole('button', { name: /春野/ })).toHaveLength(2);
        expect(container.querySelector('mark.search-highlight')).toHaveTextContent('春');
    });

    it('keeps the post on screen when it is chosen in search again and that request fails', async () => {
        render(<BlogsFeature />);
        openFromSearch();
        await screen.findByRole('heading', { level: 1, name: TITLE });
        const again = held<never>();
        vi.mocked(api.getBlogContent).mockReturnValue(again.promise);
        openFromSearch();
        await act(async () => { again.reject(new Error('Failed to fetch blog content: 502')); });
        await waitFor(() => expect(clientLog).toHaveBeenCalledWith('blog_load', { target: 'search_open', outcome: 'error' }));
        expect(screen.getByRole('heading', { level: 1, name: TITLE })).toBeInTheDocument();
        expect(screen.queryByRole('alert')).toBeNull();
    });

    it('names the post in the breadcrumb when the feed knows it', async () => {
        vi.mocked(api.getRecentPosts).mockResolvedValue({ service: 'hinatazaka46', posts: [post('142', TITLE)] });
        vi.mocked(api.getBlogContent).mockRejectedValue(new Error('Failed to fetch blog content: 502'));
        render(<BlogsFeature />);
        await screen.findByRole('button', { name: /春の日記 42/ });
        openFromSearch();
        expect(await screen.findByText(i18n.t('blogs.postLoadFailed'))).toBeInTheDocument();
        expect(screen.getByText(TITLE)).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /春野/ })).toBeInTheDocument();
    });

    it('leaves a post opened meanwhile alone when the failure comes late', async () => {
        const late = held<never>();
        vi.mocked(api.getRecentPosts).mockResolvedValue({ service: 'hinatazaka46', posts: [post('141', '夏の日記 🌻')] });
        vi.mocked(api.getBlogContent).mockImplementation((_service, id) => (id === '142'
            ? late.promise
            : Promise.resolve({ ...CONTENT, meta: { ...CONTENT.meta, id: '141', title: '夏の日記 🌻' } })));
        render(<BlogsFeature />);
        const card = await screen.findByRole('button', { name: /夏の日記/ });
        openFromSearch();
        fireEvent.click(card);
        await screen.findByRole('heading', { level: 1, name: '夏の日記 🌻' });
        await act(async () => { late.reject(new Error('Failed to fetch blog content: 502')); });
        expect(screen.getByRole('heading', { level: 1, name: '夏の日記 🌻' })).toBeInTheDocument();
        expect(screen.queryByRole('alert')).toBeNull();
        expect(clientLog).toHaveBeenCalledWith('blog_load', { target: 'search_open', outcome: 'cancelled' });
    });
});

describe('BlogsFeature late answers of search results', () => {
    const title = (id: string) => `春の日記 ${id} 🌸`;
    const contentOf = (id: string) => ({ ...CONTENT, meta: { ...CONTENT.meta, id, title: title(id) } });
    const heading = (id: string) => ({ level: 1, name: title(id) });
    const openFromSearch = (blogId: string) => act(() => {
        useAppStore.setState({ targetBlog: { blogId, service: 'hinatazaka46', memberId: 9901, searchQuery: '春' } });
    });
    beforeEach(() => { useAppStore.setState({ blogSelectionModes: {}, favorites: {} }); });

    // Result 142 is slow; 141 is opened before its answer.
    it.each(['the feed', 'search'])('keeps a post opened meanwhile from %s when the first result loads late', async (from) => {
        const slow = held<typeof CONTENT>();
        vi.mocked(api.getRecentPosts).mockResolvedValue({
            service: 'hinatazaka46',
            posts: [{ id: '141', title: title('141'), published_at: '2026-11-01T09:00:00Z', url: '', thumbnail: null, member_id: '9901', member_name: '春野 ひなた' }],
        });
        vi.mocked(api.getBlogContent).mockImplementation((_service, id) => (id === '142' ? slow.promise : Promise.resolve(contentOf(id))));
        render(<BlogsFeature />);
        const card = await screen.findByRole('button', { name: /春の日記 141/ });
        openFromSearch('142');
        if (from === 'search') openFromSearch('141');
        else fireEvent.click(card);
        await screen.findByRole('heading', heading('141'));
        await act(async () => { slow.resolve(contentOf('142')); });
        expect(screen.getByRole('heading', heading('141'))).toBeInTheDocument();
        expect(screen.queryByRole('heading', heading('142'))).toBeNull();
        expect(clientLog).toHaveBeenCalledWith('blog_load', { target: 'search_open', outcome: 'cancelled' });
    });

    it('waits for the newer result alone when the older one answers first', async () => {
        const older = held<typeof CONTENT>();
        const newer = held<typeof CONTENT>();
        vi.mocked(api.getBlogContent).mockImplementation((_service, id) => (id === '142' ? older.promise : newer.promise));
        render(<BlogsFeature />);
        openFromSearch('142');
        openFromSearch('141');
        await act(async () => { older.resolve(contentOf('142')); });
        expect(screen.queryByRole('heading', heading('142'))).toBeNull();
        await act(async () => { newer.resolve(contentOf('141')); });
        expect(await screen.findByRole('heading', heading('141'))).toBeInTheDocument();
    });
});

describe('BlogsFeature a new post beside a member list read earlier', () => {
    const meta = (id: string) => ({ id, title: `春の日記 ${id} 🌸`, published_at: `2026-11-0${Number(id) - 140}T09:00:00Z`, url: '', thumbnail: null, cached: true });
    const list = (...ids: string[]) => ({ member_id: '9901', member_name: '春野 ひなた', blogs: ids.map(meta) });
    const heading = (id: string) => ({ level: 1, name: `春の日記 ${id} 🌸` });
    const older = () => screen.queryByRole('button', { name: /Older post/ });
    const openCard = async (id: string) => { fireEvent.click(await screen.findByRole('button', { name: new RegExp(`春の日記 ${id}`) })); };
    const back = () => { fireEvent.click(screen.getByRole('button', { name: 'Back to latest blogs' })); };
    let stored: string[];

    beforeEach(() => {
        useAppStore.setState({ blogSelectionModes: {}, favorites: {} });
        stored = ['142', '141'];
        vi.mocked(api.getRecentPosts).mockImplementation(async () => ({
            service: 'hinatazaka46', posts: stored.map((id) => ({ ...meta(id), member_id: '9901', member_name: '春野 ひなた' })),
        }));
        vi.mocked(api.getBlogList).mockImplementation(async () => list(...stored));
        vi.mocked(api.getBlogContent).mockImplementation(async (_service, id) => ({ ...CONTENT, meta: { ...CONTENT.meta, id, title: meta(id).title } }));
        // The second sync, after the first Back, brings post 143.
        const synced = { status: 'ok', service: 'hinatazaka46', total_members: 1, total_blogs: 2, last_sync: '' };
        vi.mocked(api.syncBlogMetadata).mockResolvedValueOnce(synced).mockImplementation(async () => {
            stored = ['143', '142', '141'];
            return synced;
        });
    });

    it('has its position, and Older post leads to the post read before', async () => {
        render(<BlogsFeature />);
        await openCard('142');
        expect(await screen.findByText('2/2')).toBeInTheDocument();
        back();
        await openCard('143');
        expect(await screen.findByText('3/3')).toBeInTheDocument();
        fireEvent.click(older()!);
        expect(await screen.findByRole('heading', heading('142'))).toBeInTheDocument();
        expect(screen.getByText('2/3')).toBeInTheDocument();
        expect(api.getBlogList).toHaveBeenCalledTimes(2); // once per visit from the feed, not per post
    });

    it('while the list is read again, keeps the navigation of a listed post and shows none for the new one', async () => {
        const again = held<ReturnType<typeof list>>();
        render(<BlogsFeature />);
        await openCard('142');
        await screen.findByText('2/2');
        vi.mocked(api.getBlogList).mockReturnValue(again.promise);
        back();
        await screen.findByRole('button', { name: /春の日記 143/ });
        await openCard('142');
        expect(older()).toBeInTheDocument();
        back();
        await openCard('143');
        await screen.findByRole('heading', heading('143'));
        expect(older()).toBeNull();
        expect(screen.queryByTestId('timeline-rail')).toBeNull();
        await act(async () => { again.resolve(list('143', '142', '141')); });
        expect(await screen.findByText('3/3')).toBeInTheDocument();
        expect(older()).toBeInTheDocument();
    });

    it('drops a list asked for before the new post came', async () => {
        const early = held<ReturnType<typeof list>>();
        vi.mocked(api.getBlogList).mockReturnValueOnce(early.promise);
        render(<BlogsFeature />);
        await openCard('142');
        await waitFor(() => expect(api.getBlogList).toHaveBeenCalledTimes(1));
        back();
        await openCard('143');
        await screen.findByText('3/3');
        await act(async () => { early.resolve(list('142', '141')); });
        expect(screen.getByText('3/3')).toBeInTheDocument();
        expect(clientLog).toHaveBeenCalledWith('blog_load', { target: 'nav_list', outcome: 'cancelled' });
    });
});

describe('BlogsFeature feed load that fails beside a working sync', () => {
    const post = { id: '142', title: '春の日記 42 🌸', published_at: '2026-11-03T09:00:00Z', url: '', thumbnail: null, member_id: '9901', member_name: '春野 ひなた' };
    const failure = () => new Error('Failed to fetch recent posts: 500');
    const synced = { status: 'ok', service: 'hinatazaka46', total_members: 1, total_blogs: 1, last_sync: '' };
    beforeEach(() => { useAppStore.setState({ blogSelectionModes: {}, favorites: {} }); });

    it.each(['before', 'after'])('shows the posts of the sync when the load fails %s it', async (when) => {
        const load = held<Awaited<ReturnType<typeof api.getRecentPosts>>>();
        const sync = held<typeof synced>();
        vi.mocked(api.getRecentPosts).mockReturnValueOnce(load.promise).mockResolvedValue({ service: 'hinatazaka46', posts: [post] });
        vi.mocked(api.syncBlogMetadata).mockReturnValue(sync.promise);
        // The timeout only lets every promise step of the answer run before `act` applies them.
        const settle = (answer: () => void) => act(async () => {
            answer();
            await new Promise((resolve) => { setTimeout(resolve, 0); });
        });
        const failLoad = () => settle(() => load.reject(failure()));
        const finishSync = () => settle(() => sync.resolve(synced));
        render(<BlogsFeature />);
        if (when === 'before') {
            await failLoad();
            expect(screen.getByRole('alert')).toBeInTheDocument();
            await finishSync();
        } else {
            await finishSync();
            await failLoad();
        }
        expect(screen.getByRole('button', { name: /春の日記 42/ })).toBeInTheDocument();
        expect(screen.queryByRole('alert')).toBeNull();
    });
});

describe('BlogsFeature empty feed (BLOG-14)', () => {
    beforeEach(() => { useAppStore.setState({ blogSelectionModes: {}, favorites: {} }); });

    it('shows the failure under the Favorite filter too', async () => {
        useAppStore.setState({ favorites: { hinatazaka46: ['9901'] }, blogSelectionModes: { hinatazaka46: 'favorite' } });
        vi.mocked(api.syncBlogMetadata).mockRejectedValue(new Error('Failed to sync blog metadata: 502'));
        render(<BlogsFeature />);
        expect(await screen.findByRole('alert')).toHaveTextContent('Blog posts could not be loaded');
        expect(screen.queryByText('No posts from favorite members')).toBeNull();
    });

    it('still says there are no posts when the sync worked and found none', async () => {
        render(<BlogsFeature />);
        expect(await screen.findByText('No blog posts found')).toBeInTheDocument();
        expect(clientLog).toHaveBeenCalledWith('blog_load', { target: 'sync', outcome: 'ok', count: 0 });
        expect(screen.queryByRole('alert')).toBeNull();
    });
});

describe('BlogsFeature focus on return (BLOG-17)', () => {
    const meta = (id: string) => ({ id, title: `春の日記 ${id} 🌸`, published_at: `2026-11-0${Number(id) - 140}T09:00:00Z`, url: '', thumbnail: null, cached: true });
    const post = (id: string) => ({ ...meta(id), member_id: '9901', member_name: '春野 ひなた' });

    it('Back returns focus to the opened post, also after a step to an older one', async () => {
        useAppStore.setState({ blogSelectionModes: {}, favorites: {} });
        vi.mocked(api.getRecentPosts).mockResolvedValue({ service: 'hinatazaka46', posts: [post('143'), post('142'), post('141')] });
        vi.mocked(api.getBlogList).mockResolvedValue({ member_id: '9901', member_name: '春野 ひなた', blogs: [meta('143'), meta('142'), meta('141')] });
        render(<BlogsFeature />);
        fireEvent.click(await screen.findByRole('button', { name: /春の日記 142/ }));
        fireEvent.click(await screen.findByRole('button', { name: /Older post/ }));
        await waitFor(() => expect(api.getBlogContent).toHaveBeenCalledWith('hinatazaka46', '141'));
        const back = screen.getByRole('button', { name: 'Back to latest blogs' });
        back.focus();
        fireEvent.click(back);
        await waitFor(() => expect(screen.getByRole('button', { name: /春の日記 142/ })).toHaveFocus());
    });
});

describe('BlogsFeature while blog updates rest', () => {
    const post = { id: '142', title: '春の日記 42 🌸', published_at: '2026-11-03T09:00:00Z', url: '', thumbnail: null, member_id: '9901', member_name: '春野 ひなた' };
    const inOneHour = () => Date.now() + 3_600_000;

    it('shows the line from the recent posts answer', async () => {
        vi.mocked(api.syncBlogMetadata).mockReturnValue(new Promise(() => {}));
        vi.mocked(api.getRecentPosts).mockResolvedValue({
            service: 'hinatazaka46', posts: [post], resting_until: new Date(inOneHour()).toISOString(), resting_kind: 'offline',
        });
        render(<BlogsFeature />);
        expect(await screen.findByRole('note')).toHaveTextContent(i18n.t('blogs.restingOffline'));
        expect(screen.getByRole('button', { name: /春の日記 42/ })).toBeInTheDocument();
    });

    it('shows the line, not a failure, when a sync comes back with a rest', async () => {
        vi.mocked(api.syncBlogMetadata).mockRejectedValue(new BlogSyncError(502, { until: inOneHour(), kind: 'busy' }));
        render(<BlogsFeature />);
        expect(await screen.findByRole('note')).toHaveTextContent(i18n.t('blogs.restingBusy'));
        expect(screen.queryByRole('alert')).toBeNull();
        expect(clientLog).toHaveBeenCalledWith('blog_load', { target: 'sync', outcome: 'resting' });
    });

    describe('when the rest ends', () => {
        beforeEach(() => { vi.useFakeTimers(); });
        afterEach(() => { vi.useRealTimers(); });
        const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
        const restFor = (ms: number) => new BlogSyncError(502, { until: Date.now() + ms, kind: 'busy' });
        const synced = { status: 'ok', service: 'hinatazaka46', total_members: 1, total_blogs: 1, last_sync: '' };

        it('syncs once more by itself, and offers Retry only when that fails and no post is stored', async () => {
            let fail!: () => void;
            vi.mocked(api.syncBlogMetadata)
                .mockRejectedValueOnce(restFor(5_000))
                .mockReturnValueOnce(new Promise((_resolve, reject) => { fail = () => reject(new BlogSyncError(502, null)); }));
            render(<BlogsFeature />);
            await pass(100);
            expect(screen.getByRole('note')).toBeInTheDocument();
            expect(api.syncBlogMetadata).toHaveBeenCalledTimes(1);
            expect(api.getRecentPosts).toHaveBeenCalledTimes(1);
            await pass(5_000);
            expect(screen.queryByRole('note')).toBeNull();
            expect(api.syncBlogMetadata).toHaveBeenCalledTimes(2);
            expect(api.getRecentPosts).toHaveBeenCalledTimes(2); // the stored posts, asked again
            expect(screen.queryByRole('alert')).toBeNull(); // the attempt is still running
            await act(async () => { fail(); });
            expect(screen.getByRole('alert')).toBeInTheDocument();
            expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
            await pass(3_600_000);
            expect(api.syncBlogMetadata).toHaveBeenCalledTimes(2); // no loop
        });

        it('brings the new posts when that sync works', async () => {
            vi.mocked(api.syncBlogMetadata).mockRejectedValueOnce(restFor(5_000)).mockImplementationOnce(async () => {
                vi.mocked(api.getRecentPosts).mockResolvedValue({ service: 'hinatazaka46', posts: [post] });
                return synced;
            });
            render(<BlogsFeature />);
            await pass(100);
            await pass(5_000);
            expect(screen.getByRole('button', { name: /春の日記 42/ })).toBeInTheDocument();
            expect(screen.queryByRole('note')).toBeNull();
            expect(screen.queryByRole('alert')).toBeNull();
        });

        it('shows the line again for a new rest, one attempt for each', async () => {
            vi.mocked(api.getRecentPosts).mockResolvedValue({ service: 'hinatazaka46', posts: [post] });
            vi.mocked(api.syncBlogMetadata)
                .mockRejectedValueOnce(restFor(5_000))
                .mockRejectedValueOnce(restFor(3_600_000));
            render(<BlogsFeature />);
            await pass(100);
            await pass(5_000);
            expect(screen.getByRole('note')).toBeInTheDocument();
            await pass(600_000);
            expect(api.syncBlogMetadata).toHaveBeenCalledTimes(2);
            expect(api.getRecentPosts).toHaveBeenCalledTimes(1); // posts are shown: not reloaded for a rest
        });

        it('leaves the site alone while a post is being read', async () => {
            vi.mocked(api.getRecentPosts).mockResolvedValue({ service: 'hinatazaka46', posts: [post] });
            vi.mocked(api.syncBlogMetadata).mockRejectedValueOnce(restFor(5_000));
            render(<BlogsFeature />);
            await pass(100);
            fireEvent.click(screen.getByRole('button', { name: /春の日記 42/ }));
            await pass(10_000);
            expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument();
            expect(api.syncBlogMetadata).toHaveBeenCalledTimes(1);
        });
    });

    it('Retry during an errors rest reads the stored posts again', async () => {
        vi.mocked(api.syncBlogMetadata).mockRejectedValue(new BlogSyncError(502, { until: inOneHour(), kind: 'errors' }));
        render(<BlogsFeature />);
        const retry = await screen.findByRole('button', { name: 'Retry' });
        expect(screen.queryByRole('alert')).toBeNull();
        vi.mocked(api.getRecentPosts).mockResolvedValue({ service: 'hinatazaka46', posts: [post] });
        fireEvent.click(retry);
        expect(await screen.findByRole('button', { name: /春の日記 42/ })).toBeInTheDocument();
    });

    it('takes the line away once a sync has worked', async () => {
        vi.mocked(api.getRecentPosts)
            .mockResolvedValueOnce({ service: 'hinatazaka46', posts: [post], resting_until: new Date(inOneHour()).toISOString(), resting_kind: 'errors' })
            .mockResolvedValue({ service: 'hinatazaka46', posts: [post], resting_until: null, resting_kind: null });
        let finish!: () => void;
        vi.mocked(api.syncBlogMetadata).mockReturnValue(new Promise((resolve) => {
            finish = () => resolve({ status: 'ok', service: 'hinatazaka46', total_members: 1, total_blogs: 1, last_sync: '' });
        }));
        render(<BlogsFeature />);
        await screen.findByRole('note');
        await act(async () => { finish(); });
        await waitFor(() => expect(screen.queryByRole('note')).toBeNull());
    });

    it('does not carry the line over to another group', async () => {
        vi.mocked(api.syncBlogMetadata).mockReturnValue(new Promise(() => {}));
        vi.mocked(api.getRecentPosts).mockImplementation(async (service) => (service === 'hinatazaka46'
            ? { service, posts: [post], resting_until: new Date(inOneHour()).toISOString(), resting_kind: 'busy' }
            : { service, posts: [post], resting_until: null, resting_kind: null }));
        render(<BlogsFeature />);
        await screen.findByRole('note');
        act(() => { useAppStore.setState({ activeService: 'sakurazaka46' }); });
        await waitFor(() => expect(screen.queryByRole('note')).toBeNull());
    });
});

describe('BlogsFeature failures that carry no message', () => {
    // What a rejection holds decides nothing: the failure shows for each of these.
    it.each([['nothing', undefined], ['a string', 'offline'], ['an empty message', new Error('')]])(
        'shows the failure in both dialogs for %s', async (_name, reason) => {
            useAppStore.setState({ activeService: 'sakurazaka46' });
            vi.mocked(api.getBlogMembersWithThumbnails).mockRejectedValue(reason);
            vi.mocked(api.getBlogList).mockRejectedValue(reason);
            render(<BlogsFeature />);
            fireEvent.click(screen.getByRole('button', { name: 'Select Member' }));
            const dialog = await screen.findByRole('dialog', { name: 'Select Member' });
            expect(await within(dialog).findByRole('alert')).toHaveTextContent(i18n.t('blogs.membersLoadFailed'));
            vi.mocked(api.getBlogMembersWithThumbnails).mockResolvedValue({
                service: 'sakurazaka46', members: [{ id: '8801', name: '桜庭 みお', thumbnail: null }],
            });
            fireEvent.click(within(dialog).getByRole('button', { name: 'Retry' }));
            fireEvent.click(await within(dialog).findByText('桜庭 みお'));
            await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(i18n.t('blogs.feedLoadFailed')));
        });
});
