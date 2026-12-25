// A post whose time is not known (`date_only`) shows its Japan calendar day everywhere, without a
// time, whatever the PC's time zone is.
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { restoreTz } from '../../__tests__/timeZone';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));
vi.mock('react-virtuoso', async () => (await import('../../__tests__/virtuosoMock')).virtuosoMock);
vi.mock('./api', () => ({
    getBlogGallery: vi.fn(), getMemberThumbnailUrl: vi.fn(() => ''), getRecentPosts: vi.fn(), syncBlogMetadata: vi.fn(),
    getBlogMembersWithThumbnails: vi.fn(), getBlogList: vi.fn(), getBlogContent: vi.fn(),
}));
const viewer = vi.hoisted(() => ({ items: [] as { timestamp: string; sourceLabel?: string }[] }));
vi.mock('../../core/media/PhotoDetailModal', () => ({
    MediaViewerModal: ({ mediaItems }: { mediaItems: typeof viewer.items }) => { viewer.items = mediaItems; return null; },
}));
const calendar = vi.hoisted(() => ({ dates: [] as { date: string; count: number }[] }));
vi.mock('../../core/modals/CalendarModal', () => ({
    CalendarModal: ({ dates }: { dates: typeof calendar.dates }) => { calendar.dates = dates; return null; },
}));

import i18n from '../../i18n';
import type { BlogGalleryImage, BlogMeta } from '../../types';
import { useAppStore } from '../../store/appStore';
import { getBlogContent, getBlogGallery, getBlogList, getBlogMembersWithThumbnails, getRecentPosts, syncBlogMetadata } from './api';
import { BlogsFeature } from './BlogsFeature';
import { BlogCard } from './components/BlogCard';
import { BlogNavFooter } from './components/BlogNavFooter';
import { BlogPhotoGalleryModal } from './components/BlogPhotoGalleryModal';
import { BlogReader, type BlogReaderProps } from './components/BlogReader';
import { MemberTimelineModal } from './components/MemberTimelineModal';
import { TimelineRail } from './components/TimelineRail';

const savedTz = process.env.TZ;
beforeAll(async () => {
    process.env.TZ = 'America/Los_Angeles'; // 2025-01-01 0:00 in Japan is still 2024 there
    await i18n.changeLanguage('en');
});
afterAll(() => {
    restoreTz(savedTz);
    vi.unstubAllGlobals();
});

const DAY: BlogMeta = {
    id: '10001', title: '日記🌸 3…', published_at: '2025-01-01T00:00:00+09:00', date_only: true,
    url: '', thumbnail: null, cached: true,
};
const TIME = /\d{1,2}:\d{2}/;

const reader = (over: Partial<BlogReaderProps> = {}) => {
    const props: BlogReaderProps = {
        content: {
            meta: { id: DAY.id, member_name: '空野 ひかり', title: DAY.title, published_at: DAY.published_at, date_only: true, url: '' },
            content: { html: '<p>はれ<img src="/api/blogs/image?service=hinatazaka46&blog_id=10001&filename=img_0.jpg"></p>' },
            images: [],
        },
        member: { id: '58', name: '空野 ひかり' }, blog: DAY, memberBlogs: [], currentIndex: -1, loading: false, error: null,
        onBack: vi.fn(), onRetry: vi.fn(), onNavigate: vi.fn(), onMemberClick: vi.fn(), serviceId: 'hinatazaka46', ...over,
    };
    return render(<BlogReader {...props} />);
};

describe('a post with only a day, on a PC west of Japan', () => {
    it('shows the Japan day on the card', () => {
        render(<BlogCard post={{ ...DAY, member_id: '58', member_name: '空野 ひかり' }} onClick={vi.fn()} />);
        expect(screen.getByText('Jan 1')).toBeInTheDocument();
    });

    it('shows the Japan day on the older / newer pill', () => {
        render(<BlogNavFooter prevBlog={DAY} nextBlog={null} onPrev={vi.fn()} onNext={vi.fn()} />);
        expect(screen.getByText('Jan 1')).toBeInTheDocument();
    });

    it('shows the day without a time in the reader', () => {
        const { container } = reader();
        const time = container.querySelector('time')!;
        expect(time.textContent).toBe('January 1, 2025');
        expect(time).toHaveAttribute('dateTime', '2025-01-01');
    });

    it('gives the photo viewer no made-up time, and the exact one once the post itself has it', () => {
        const { container, unmount } = reader();
        fireEvent.click(container.querySelector('article img')!);
        expect(viewer.items.map((i) => i.timestamp)).toEqual(['']);
        unmount();
        const exact = '2025-01-01T20:15:00+09:00';
        const again = reader({
            content: {
                meta: { id: DAY.id, member_name: '空野 ひかり', title: DAY.title, published_at: exact, url: '' },
                content: { html: '<p><img src="/api/blogs/image?service=hinatazaka46&blog_id=10001&filename=img_0.jpg"></p>' },
                images: [],
            },
        });
        fireEvent.click(again.container.querySelector('article img')!);
        expect(viewer.items.map((i) => i.timestamp)).toEqual([exact]);
    });

    it('puts the rail year marker and tooltip on the Japan day', () => {
        const older: BlogMeta = { ...DAY, id: '10000', published_at: '2024-06-01T09:00:00+09:00', date_only: false };
        render(<TimelineRail blogs={[DAY, older]} currentIndex={0} onSelect={vi.fn()} />);
        expect(screen.getByText('2025')).toBeInTheDocument();
        fireEvent.mouseMove(screen.getByTestId('timeline-rail'), { clientY: 30 });
        expect(screen.getByText('Jan 1, 2025')).toBeInTheDocument();
    });

    it('groups the timeline dialog under the Japan month and shows the day alone, in the app language', async () => {
        const props = {
            isOpen: true, onClose: vi.fn(), member: { id: '58', name: '空野 ひかり' }, blogs: [DAY],
            loading: false, error: null, onSelectBlog: vi.fn(), onRetry: vi.fn(),
        };
        const { unmount } = render(<MemberTimelineModal {...props} />);
        fireEvent.click(screen.getByRole('button', { name: /Jan 2025/ }));
        const row = screen.getByRole('button', { name: /日記🌸/ });
        expect(row).toHaveTextContent('Jan 1');
        expect(row.textContent).not.toMatch(TIME);
        unmount();
        await i18n.changeLanguage('ja');
        try {
            render(<MemberTimelineModal {...props} />);
            fireEvent.click(screen.getByRole('button', { name: /Jan 2025/ }));
            expect(screen.getByRole('button', { name: /日記🌸/ })).toHaveTextContent('1月1日');
        } finally {
            await i18n.changeLanguage('en');
        }
    });

    it('groups, counts and names a gallery photo by the Japan day', async () => {
        vi.stubGlobal('ResizeObserver', class {
            constructor(private cb: ResizeObserverCallback) {}
            observe(target: Element) {
                this.cb([{ target, contentRect: { width: 800 } } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver);
            }
            unobserve() {}
            disconnect() {}
        });
        const photo: BlogGalleryImage = {
            blog_id: DAY.id, published_at: DAY.published_at, date_only: true, title: DAY.title, image_index: 0,
            media_url: '/api/content/media/hinatazaka46/blogs/a/20250101_10001/images/img_0.jpg',
            src: '/api/blogs/image?service=hinatazaka46&blog_id=10001&filename=img_0.jpg',
        };
        vi.mocked(getBlogGallery).mockResolvedValue({ images: [photo] });
        const onJumpToBlog = vi.fn();
        render(<BlogPhotoGalleryModal isOpen onClose={vi.fn()} blogs={[]} serviceId="hinatazaka46" memberId="58" backupEnabled onJumpToBlog={onJumpToBlog} />);
        const tile = await screen.findByRole('button', { name: i18n.t('media.gallery.openPhoto', { date: 'Jan 1, 2025' }) });
        expect(screen.getByTestId('modal-body')).toHaveTextContent('2025 / 01');
        expect(calendar.dates).toEqual([{ date: '2025-01-01', count: 1 }]);
        fireEvent.click(tile);
        expect(viewer.items[0]).toMatchObject({ timestamp: '', sourceLabel: `Jan 1, 2025 — ${DAY.title}` });
        // The post built from the photo keeps the mark.
        (viewer.items[0] as unknown as { onSourceJump: () => void }).onSourceJump();
        expect(onJumpToBlog).toHaveBeenCalledWith(expect.objectContaining({ id: DAY.id, date_only: true }));
    });
});

describe('the day-only mark on the way into the reader', () => {
    const realScrollIntoView = Element.prototype.scrollIntoView;
    beforeAll(() => { Element.prototype.scrollIntoView = vi.fn(); });
    afterAll(() => { Element.prototype.scrollIntoView = realScrollIntoView; });
    beforeEach(() => {
        viewer.items = [];
        vi.mocked(getRecentPosts).mockResolvedValue({
            service: 'hinatazaka46', posts: [{ ...DAY, member_id: '58', member_name: '空野 ひかり' }],
        });
        vi.mocked(syncBlogMetadata).mockReturnValue(new Promise(() => {}));
        vi.mocked(getBlogMembersWithThumbnails).mockResolvedValue({ service: 'hinatazaka46', members: [] });
        vi.mocked(getBlogList).mockResolvedValue({ member_id: '58', member_name: '空野 ひかり', blogs: [] });
        vi.mocked(getBlogContent).mockResolvedValue({
            meta: { id: DAY.id, member_name: '空野 ひかり', title: DAY.title, published_at: DAY.published_at, date_only: true, url: '' },
            content: { html: '<p>はれ<img src="/api/blogs/image?service=hinatazaka46&blog_id=10001&filename=img_0.jpg"></p>' },
            images: [],
        });
        useAppStore.setState({ activeService: 'hinatazaka46', targetBlog: null, blogRecentPostsCache: {}, blogSelectionModes: {} });
    });

    // The photo's timestamp comes from the post handed to the reader, not from the loaded text:
    // without the mark there it would be the made-up 0:00.
    const openPhoto = async (container: HTMLElement) => {
        await screen.findByRole('heading', { level: 1 });
        expect(container.querySelector('time')).toHaveTextContent(/^January 1, 2025$/);
        // The heading only proves the commit; the reader's click listener is added by an effect that
        // React may run later. The effect that makes the photo a named button belongs to the same
        // commit here, and React runs a commit's effects in one go: once the name is there, so is
        // the listener.
        fireEvent.click(await screen.findByRole('button', { name: i18n.t('messageList.openPhoto') }));
        return viewer.items.map((i) => i.timestamp);
    };

    it('is kept when a card opens the post', async () => {
        const { container } = render(<BlogsFeature />);
        fireEvent.click(await screen.findByRole('button', { name: /Jan 1.*日記🌸/ }));
        expect(await openPhoto(container)).toEqual(['']);
    });

    it('is kept when a search result opens the post', async () => {
        const { container } = render(<BlogsFeature />);
        act(() => {
            useAppStore.setState({ targetBlog: { blogId: DAY.id, service: 'hinatazaka46', memberId: 58, searchQuery: 'はれ' } });
        });
        expect(await openPhoto(container)).toEqual(['']);
    });
});
