import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { ComponentProps } from 'react';
import i18n from '../../../i18n';
import { useAppStore } from '../../../store/appStore';
import { RecentPostsFeed } from './RecentPostsFeed';
import type { RecentPost } from '../../../types';

vi.mock('../../../data/memberData', () => ({ getMemberNameKanji: (n: string) => n }));

const posts: RecentPost[] = Array.from({ length: 7 }, (_, i) => ({
    id: `p${i}`, title: `春の日記 ${i} 🌸`, published_at: '2026-11-03T09:00:00Z', url: '',
    thumbnail: null, member_id: '9901', member_name: '春野 ひなた',
}));

const props = (over: Partial<ComponentProps<typeof RecentPostsFeed>> = {}) => ({
    posts, loading: false, error: null, syncing: false,
    onSelectPost: vi.fn(), onMemberSelect: vi.fn(), onRetry: vi.fn(), serviceId: 'hinatazaka46',
    ...over,
});

beforeAll(async () => { await i18n.changeLanguage('en'); });
beforeEach(() => { useAppStore.setState({ blogSelectionModes: {} }); });

describe('RecentPostsFeed', () => {
    it('shows every post as a card button that opens it', () => {
        const p = props();
        render(<RecentPostsFeed {...p} />);
        fireEvent.click(screen.getByRole('button', { name: /春の日記 3/ }));
        expect(p.onSelectPost).toHaveBeenCalledWith(posts[3]);
    });

    it('makes posts 0 and 5 the 2×2 hero cards and reveals the cards', () => {
        const { container } = render(<RecentPostsFeed {...props()} />);
        const items = container.querySelectorAll('.animate-reveal');
        expect(items).toHaveLength(7);
        expect(items[0]).toHaveClass('col-span-2', 'row-span-2');
        expect(items[1]).not.toHaveClass('col-span-2');
        expect(items[5]).toHaveClass('col-span-2', 'row-span-2');
    });

    it('switches between all and favourite posts with neutral pills', () => {
        render(<RecentPostsFeed {...props()} />);
        expect(screen.getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true');
        fireEvent.click(screen.getByRole('button', { name: 'Favorite' }));
        expect(useAppStore.getState().blogSelectionModes.hinatazaka46).toBe('favorite');
        expect(screen.getByRole('group', { name: 'Show posts from' })).toBeInTheDocument();
    });

    it('starts at the top of the list after switching the filter', () => {
        render(<RecentPostsFeed {...props()} />);
        const scroller = screen.getByTestId('feed-scroller');
        scroller.scrollTop = 420;
        fireEvent.click(screen.getByRole('button', { name: 'Favorite' }));
        expect(scroller.scrollTop).toBe(0);
        scroller.scrollTop = 300;
        fireEvent.click(screen.getByRole('button', { name: 'All' }));
        expect(scroller.scrollTop).toBe(0);
    });

    it('keeps the scroll position when the already-active pill is clicked', () => {
        render(<RecentPostsFeed {...props()} />);
        fireEvent.click(screen.getByRole('button', { name: 'All' }));
        const scroller = screen.getByTestId('feed-scroller');
        scroller.scrollTop = 420;
        fireEvent.click(screen.getByRole('button', { name: 'All' }));
        expect(scroller.scrollTop).toBe(420);
    });

    it('opens the member dialog from a secondary button', () => {
        const p = props();
        render(<RecentPostsFeed {...p} />);
        const button = screen.getByRole('button', { name: 'Select Member' });
        expect(button).not.toHaveClass('bg-group-accent');
        fireEvent.click(button);
        expect(p.onMemberSelect).toHaveBeenCalledTimes(1);
    });

    it('shows a translated error with a retry instead of the raw message', () => {
        const p = props({ posts: [], error: 'Failed to fetch recent posts: 500' });
        render(<RecentPostsFeed {...p} />);
        const alert = screen.getByRole('alert');
        expect(alert).toHaveTextContent('Blog posts could not be loaded');
        expect(alert).not.toHaveTextContent('Failed to fetch');
        fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
        expect(p.onRetry).toHaveBeenCalledTimes(1);
    });

    it('shows the favourites empty state', () => {
        useAppStore.setState({ blogSelectionModes: { hinatazaka46: 'favorite' } });
        render(<RecentPostsFeed {...props({ posts: [] })} />);
        expect(screen.getByText('No posts from favorite members')).toBeInTheDocument();
    });

    it('keeps the ambient orbs, drawn from group tokens, and has no inline stylesheet', () => {
        const { container } = render(<RecentPostsFeed {...props()} />);
        expect(container.querySelector('style')).toBeNull();
        expect(container.querySelectorAll('.bg-expressive-orb-1, .bg-expressive-orb-2, .bg-expressive-orb-3')).toHaveLength(3);
        expect(screen.getByRole('heading', { name: 'Latest Blogs' })).toHaveClass('font-reading', 'text-accent-strong');
    });

    it('puts the header on frosted glass (blur 20, saturate 180, white hairline) and rests the select-member button on the accent wash with a hover glow', () => {
        render(<RecentPostsFeed {...props()} />);
        const header = screen.getByRole('banner');
        expect(header).toHaveClass('bg-frost', 'backdrop-blur-frost', 'backdrop-saturate-180', 'border-b', 'border-frost');
        const button = screen.getByRole('button', { name: 'Select Member' });
        expect(button).toHaveClass('bg-accent-wash', 'border', 'border-accent-wash', 'text-secondary', 'hover:bg-accent-gradient', 'hover:text-inverse', 'hover:shadow-accent-glow-hover');
        expect(button).not.toHaveClass('bg-accent-tonal');
    });

    it('draws All / Favorite as one segmented control: a grey track holding both segments', () => {
        render(<RecentPostsFeed {...props()} />);
        const track = screen.getByRole('group', { name: 'Show posts from' });
        expect(track).toHaveClass('inline-flex', 'rounded-full', 'bg-segment-track', 'gap-0.5', 'p-0.5', 'border', 'border-transparent');
        const segments = track.querySelectorAll('button');
        expect(segments).toHaveLength(2);
        segments.forEach((segment) => {
            expect(segment).toHaveClass('rounded-full', 'px-3.5', 'py-1.5', 'text-segment', 'font-medium');
            expect(segment).not.toHaveClass('shadow-pill', 'ring-1');
        });
    });

    it('raises the selected segment as a white pill in the oshi colour, the other muted on the track', () => {
        render(<RecentPostsFeed {...props()} />);
        const all = screen.getByRole('button', { name: 'All' });
        const favorite = screen.getByRole('button', { name: 'Favorite' });
        expect(all).toHaveAttribute('aria-pressed', 'true');
        expect(all).toHaveClass('bg-pill', 'shadow-segment', 'text-semantic-oshi');
        expect(favorite).toHaveClass('bg-transparent', 'text-secondary', 'hover:text-primary');
        expect(favorite).not.toHaveClass('shadow-segment');
        fireEvent.click(favorite);
        expect(favorite).toHaveAttribute('aria-pressed', 'true');
        expect(favorite).toHaveClass('bg-pill', 'shadow-segment', 'text-semantic-oshi');
        expect(favorite.querySelector('svg')).toHaveClass('h-3.5', 'w-3.5', 'text-semantic-oshi-solid');
        expect(all).toHaveClass('text-secondary');
    });

    it('draws the favourites empty-state heart in the oshi colour', () => {
        useAppStore.setState({ blogSelectionModes: { hinatazaka46: 'favorite' } });
        const { container } = render(<RecentPostsFeed {...props({ posts: [] })} />);
        expect(container.querySelector('svg.text-semantic-oshi')).not.toBeNull();
    });

    it('shows a failed first sync as a failure with Retry, never as an empty feed (BLOG-14)', () => {
        const p = props({ posts: [], syncFailed: true });
        const { rerender } = render(<RecentPostsFeed {...p} />);
        expect(screen.getByRole('alert')).toHaveTextContent('Blog posts could not be loaded');
        expect(screen.queryByText('No blog posts found')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
        expect(p.onRetry).toHaveBeenCalledTimes(1);
        rerender(<RecentPostsFeed {...p} syncing />); // the retried sync is running
        expect(screen.queryByRole('alert')).toBeNull();
    });

    it('keeps the stored posts on screen when a sync fails (BLOG-14)', () => {
        render(<RecentPostsFeed {...props({ syncFailed: true })} />);
        expect(screen.queryByRole('alert')).toBeNull();
        expect(screen.getByRole('button', { name: /春の日記 3/ })).toBeInTheDocument();
    });

    it('gives focus to the card of the post the user came back from, once the cards are there (BLOG-17)', () => {
        const p = props({ focusPostId: 'p3', loading: true });
        const { rerender } = render(<RecentPostsFeed {...p} />);
        expect(document.body).toHaveFocus();
        rerender(<RecentPostsFeed {...p} loading={false} />);
        const card = screen.getByRole('button', { name: /春の日記 3/ });
        expect(card).toHaveFocus();
        // Only once: a refresh of the feed does not pull focus back.
        card.blur();
        rerender(<RecentPostsFeed {...p} loading />);
        rerender(<RecentPostsFeed {...p} loading={false} />);
        expect(document.body).toHaveFocus();
    });

    it('leaves focus alone when the user already put it elsewhere (BLOG-17)', () => {
        const p = props({ focusPostId: 'p3', loading: true });
        const { rerender } = render(<RecentPostsFeed {...p} />);
        const all = screen.getByRole('button', { name: 'All' });
        all.focus();
        rerender(<RecentPostsFeed {...p} loading={false} />);
        expect(all).toHaveFocus();
    });
});

describe('RecentPostsFeed while blog updates rest', () => {
    const KEYS = { busy: 'blogs.restingBusy', offline: 'blogs.restingOffline', errors: 'blogs.restingErrors' } as const;

    it.each(['busy', 'offline', 'errors'] as const)('says so in one quiet line (%s), above the stored posts', (kind) => {
        render(<RecentPostsFeed {...props({ restingKind: kind, syncFailed: true })} />);
        const note = screen.getByRole('note');
        expect(note).toHaveTextContent(i18n.t(KEYS[kind]));
        expect(note).toHaveTextContent(i18n.t('blogs.restingStored'));
        expect(note).toHaveClass('text-secondary');
        expect(note.closest('[aria-live], [role="alert"], [role="status"]')).toBeNull();
        expect(note.querySelector('svg')).toBeNull();
        expect(screen.queryByRole('alert')).toBeNull();
        expect(screen.getByRole('button', { name: /春の日記 3/ })).toBeInTheDocument();
    });

    it('shows no line without a rest', () => {
        render(<RecentPostsFeed {...props()} />);
        expect(screen.queryByRole('note')).toBeNull();
    });

    it('shows only the line, no failure and no claim about posts, when none are stored', () => {
        render(<RecentPostsFeed {...props({ posts: [], restingKind: 'busy', syncFailed: true })} />);
        expect(screen.getByRole('note')).not.toHaveTextContent(i18n.t('blogs.restingStored'));
        expect(screen.queryByRole('alert')).toBeNull();
        expect(screen.queryByText('No blog posts found')).toBeNull();
    });

    it('does not say it is checking for updates during a rest', () => {
        render(<RecentPostsFeed {...props({ restingKind: 'offline', syncing: true })} />);
        expect(screen.queryByText('Checking for updates...')).toBeNull();
    });

    it.each(['busy', 'offline', 'errors'] as const)('does not say that favourites have no posts (%s)', (kind) => {
        useAppStore.setState({ blogSelectionModes: { hinatazaka46: 'favorite' } });
        render(<RecentPostsFeed {...props({ posts: [], restingKind: kind, syncFailed: true })} />);
        expect(screen.getByRole('note')).toBeInTheDocument();
        expect(screen.queryByText(i18n.t('blogs.noPostsFromFavorites'))).toBeNull();
        expect(screen.queryByText(i18n.t('blogs.addMembersHint'))).toBeNull();
    });

    it('offers a quiet Retry with no post listed for errors only', () => {
        const p = props({ posts: [], restingKind: 'errors', syncFailed: true });
        const { rerender } = render(<RecentPostsFeed {...p} />);
        const retry = screen.getByRole('button', { name: 'Retry' });
        expect(retry).not.toHaveClass('bg-accent-gradient');
        expect(screen.queryByRole('alert')).toBeNull();
        fireEvent.click(retry);
        expect(p.onRetry).toHaveBeenCalledTimes(1);
        for (const restingKind of ['busy', 'offline'] as const) {
            rerender(<RecentPostsFeed {...p} restingKind={restingKind} />);
            expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
        }
        rerender(<RecentPostsFeed {...p} posts={posts} />);
        expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    });
});
