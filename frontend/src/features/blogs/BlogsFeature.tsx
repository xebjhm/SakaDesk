// frontend/src/features/blogs/BlogsFeature.tsx
import React, { useState, useEffect, useCallback, useMemo } from 'react';
import type { BlogMember, BlogMeta, BlogContentResponse, RecentPost, BlogMemberWithThumbnail } from '../../types';
import { getBlogMembersWithThumbnails, getBlogList, getBlogContent, getRecentPosts, syncBlogMetadata } from './api';
import { useAppStore } from '../../store/appStore';
import { useTranslation } from '../../i18n';
import { FadeOnChange } from '../../core/layout/FadeOnChange';
import { getMemberByBlogId, toGroupId } from '../../data/memberData';
import { logBlogLoad } from './blogLog';
import { BlogSyncError, readBlogRest } from './resting';
import { useBlogRest } from './hooks';
import { RecentPostsFeed, MemberTimelineModal, BlogReader } from './components';
import { MemberSelectModal } from './components/MemberSelectModal';
import { BlogPhotoGalleryModal } from './components/BlogPhotoGalleryModal';

type ViewState =
    // `focusPostId`: the feed card to focus after the reader's Back.
    | { view: 'recent'; focusPostId?: string }
    | { view: 'reader'; blog: BlogMeta; member: BlogMember; content: BlogContentResponse | null; fromView: 'recent' | 'timeline'; openedPostId?: string; searchQuery?: string; matchedTerms?: string[]; readingTerms?: string[];
        /** The post could not be loaded before the reader opened (from search): it shows the failure, and asks again only on Retry. */
        loadFailed?: boolean };
type ReaderState = Extract<ViewState, { view: 'reader' }>;

/** The list entry of a post known only by its loaded content (opened from search). */
const blogOfContent = ({ meta }: BlogContentResponse): BlogMeta => ({
    id: String(meta.id),
    title: meta.title,
    published_at: meta.published_at,
    date_only: meta.date_only,
    url: meta.url,
    thumbnail: null,
    cached: true,
});

/** The reader with its post loaded. What a failed open from search left unknown is filled in from the post. */
const withContent = (reader: ReaderState, content: BlogContentResponse): ReaderState => ({
    ...reader,
    content,
    blog: reader.blog.published_at ? reader.blog : blogOfContent(content),
    member: reader.member.name ? reader.member : { ...reader.member, name: content.meta.member_name },
});

/** A member's posts for older / newer and the rail. `stale`: the feed has applied posts since, so a new one may be missing. */
interface MemberPosts {
    blogs: BlogMeta[];
    stale: boolean;
}

// Stable empty array to avoid creating new references
const EMPTY_FAVORITES: string[] = [];

// The "failed" flag of a load. Never the error's own text: a rejection may carry none, or no error at all.
const LOAD_FAILED = 'load_failed';

// Hardcoded mascot member (ポカ) - backend may not return this
const POKA_MEMBER: BlogMemberWithThumbnail = {
    id: '000',
    name: 'ポカ',
    thumbnail: null, // Will use fallback/placeholder
};

interface BlogsFeatureProps {
    blogBackupEnabled?: boolean;
}

export const BlogsFeature: React.FC<BlogsFeatureProps> = ({ blogBackupEnabled = false }) => {
    const { t } = useTranslation();
    const activeService = useAppStore((state) => state.activeService);
    const favorites = useAppStore((state) => state.favorites[activeService ?? ''] || EMPTY_FAVORITES);
    // Get selection mode for API fetching - when 'favorite', fetch only from favorited members
    const selectionMode = useAppStore((state) => state.blogSelectionModes[activeService ?? ''] ?? 'all');
    // Watch for blog view reset trigger (when user clicks blog icon in feature rail)
    const blogViewResetCounter = useAppStore((state) => state.blogViewResetCounter);

    // Watch for search navigation target
    const targetBlog = useAppStore((state) => state.targetBlog);
    const setTargetBlog = useAppStore((state) => state.setTargetBlog);
    const setBlogRecentPosts = useAppStore((state) => state.setBlogRecentPosts);

    const knownPostIdsRef = React.useRef<Set<string>>(new Set());

    // Stable key for favorites to prevent unnecessary re-fetches
    const favoritesKey = useMemo(() => favorites.join(','), [favorites]);

    const [viewState, setViewState] = useState<ViewState>({ view: 'recent' });

    // Modal state for member selection
    const [isMemberModalOpen, setIsMemberModalOpen] = useState(false);
    const [membersWithThumbnails, setMembersWithThumbnails] = useState<BlogMemberWithThumbnail[]>([]);
    const [membersLoading, setMembersLoading] = useState(false);
    const [membersError, setMembersError] = useState<string | null>(null);

    // Modal state for member timeline
    const [isTimelineModalOpen, setIsTimelineModalOpen] = useState(false);
    const [isPhotoGalleryOpen, setIsPhotoGalleryOpen] = useState(false);
    const [timelineMember, setTimelineMember] = useState<BlogMember | null>(null);
    const [timelineBlogs, setTimelineBlogs] = useState<BlogMeta[]>([]);
    const [timelineLoading, setTimelineLoading] = useState(false);
    const [timelineError, setTimelineError] = useState<string | null>(null);

    // Data states
    const [recentPosts, setRecentPosts] = useState<RecentPost[]>([]);

    // Cache states for navigation
    const [memberBlogsCache, setMemberBlogsCache] = useState<Map<string, MemberPosts>>(new Map());
    const [contentCache, setContentCache] = useState<Map<string, BlogContentResponse>>(new Map());

    // UI states
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [isSyncing, setIsSyncing] = useState(false);
    // The last sync of the group on screen failed: an empty feed then shows the failure, not "no posts".
    const [syncFailed, setSyncFailed] = useState(false);
    // Bumped by the feed's Retry (and after a rest, with no post shown): the recent-posts effect depends on it and runs again.
    const [recentReloadKey, setRecentReloadKey] = useState(0);
    // Bumped by the feed's Retry after a failed sync, and when a rest ends: the sync runs again.
    const [syncReloadKey, setSyncReloadKey] = useState(0);
    // The group's blog updates rest for now: the feed says so in one quiet line. When the rest ends
    // with the feed on screen, the sync that line promised runs once (entering the feed syncs anyway).
    const [rest, applyRest] = useBlogRest(() => {
        if (viewState.view !== 'recent' || !activeService) return;
        // Set here as well as by the effect: the last failure must not show for a moment in between.
        setSyncFailed(false);
        setIsSyncing(true);
        setSyncReloadKey(k => k + 1);
        if (recentPosts.length === 0) setRecentReloadKey(k => k + 1);
    });
    // The same for the member dialog's and the timeline dialog's Retry.
    const [membersReloadKey, setMembersReloadKey] = useState(0);
    const [timelineReloadKey, setTimelineReloadKey] = useState(0);

    // Member lists asked for ("group|member") since the feed last applied posts. A new set starts a
    // new round: each list is asked for again on the next visit, and answers of older rounds are dropped.
    const askedMemberListsRef = React.useRef<Set<string>>(new Set());
    const expireMemberLists = useCallback(() => {
        askedMemberListsRef.current = new Set();
        setMemberBlogsCache(cache => {
            const expired = new Map<string, MemberPosts>();
            cache.forEach((list, id) => expired.set(id, { ...list, stale: true }));
            return expired;
        });
    }, []);

    // Refs for values read inside effects that should not trigger re-runs
    const recentPostsRef = React.useRef(recentPosts);
    recentPostsRef.current = recentPosts;
    const selectionModeRef = React.useRef(selectionMode);
    selectionModeRef.current = selectionMode;
    const favoritesRef = React.useRef(favorites);
    favoritesRef.current = favorites;
    // The group on screen, read when an answer arrives: another group's answer is dropped.
    const activeServiceRef = React.useRef(activeService);
    activeServiceRef.current = activeService;
    // The view on screen, read when the answer for a search result's post arrives.
    const viewStateRef = React.useRef(viewState);
    viewStateRef.current = viewState;
    // Counts the posts opened from search: only the last one is still waited for.
    const searchOpenRef = React.useRef(0);

    // Reset to recent view when service changes
    useEffect(() => {
        setViewState({ view: 'recent' });
        // Load cached posts immediately (no spinner)
        const cached = activeService
            ? (useAppStore.getState().blogRecentPostsCache[activeService] || [])
            : [];
        setRecentPosts(cached);
        knownPostIdsRef.current = new Set(cached.map(p => p.id));
        setMemberBlogsCache(new Map());
        askedMemberListsRef.current = new Set();
        setContentCache(new Map());
        setError(null);
        setMembersWithThumbnails([]);
        setMembersError(null);
        // The old group's member request no longer clears this (its answer is dropped).
        setMembersLoading(false);
        // Reset timeline modal state
        setIsTimelineModalOpen(false);
        setTimelineMember(null);
        setTimelineBlogs([]);
        setTimelineError(null);
        applyRest(null);
    }, [activeService, applyRest]);

    // Reset to recent view when blog icon is clicked in feature rail
    useEffect(() => {
        if (blogViewResetCounter > 0) {
            setViewState({ view: 'recent' });
            setIsTimelineModalOpen(false);
            setIsMemberModalOpen(false);
        }
    }, [blogViewResetCounter]);

    // Open a specific blog when navigating from search results
    useEffect(() => {
        if (!targetBlog || !activeService || targetBlog.service !== activeService) return;

        searchOpenRef.current += 1;
        const searchOpen = searchOpenRef.current;
        const readingId = () => (viewStateRef.current.view === 'reader' ? viewStateRef.current.blog.id : null);
        const readingAtStart = readingId();
        // Another group, a newer search result, or a post opened meanwhile: that one stays, and this
        // answer, post or failure, is dropped. Not a cleanup flag: clearing the target below re-runs
        // this effect.
        const isSuperseded = () => {
            const reading = readingId();
            return activeServiceRef.current !== activeService || searchOpenRef.current !== searchOpen
                || (reading !== null && reading !== readingAtStart);
        };

        const openTargetBlog = async () => {
            try {
                const content = await getBlogContent(activeService, targetBlog.blogId);
                if (isSuperseded()) {
                    logBlogLoad('search_open', 'cancelled');
                    return;
                }
                setViewState({
                    view: 'reader',
                    blog: blogOfContent(content),
                    member: {
                        id: String(targetBlog.memberId),
                        name: content.meta.member_name,
                    },
                    content,
                    fromView: 'recent',
                    searchQuery: targetBlog.searchQuery,
                    matchedTerms: targetBlog.matchedTerms,
                    readingTerms: targetBlog.readingTerms,
                });
                logBlogLoad('search_open', 'ok');
            } catch {
                if (isSuperseded()) {
                    logBlogLoad('search_open', 'cancelled');
                    return;
                }
                logBlogLoad('search_open', 'error');
                // The same post, already on screen in full: it stays readable.
                const shown = viewStateRef.current;
                if (shown.view === 'reader' && shown.blog.id === targetBlog.blogId && shown.content) return;
                // The reader shows the failure with Retry, as for a post from the list. The search
                // result brings only ids: the rest comes from the feed or the member data, if there.
                const memberId = String(targetBlog.memberId);
                const listed = recentPostsRef.current.find(p => p.id === targetBlog.blogId);
                setViewState({
                    view: 'reader',
                    blog: {
                        id: targetBlog.blogId,
                        title: listed?.title ?? '',
                        published_at: listed?.published_at ?? '',
                        date_only: listed?.date_only,
                        url: listed?.url ?? '',
                        thumbnail: null,
                        cached: false,
                    },
                    member: {
                        id: memberId,
                        name: listed?.member_name ?? getMemberByBlogId(memberId, toGroupId(activeService))?.nameKanji ?? '',
                    },
                    content: null,
                    fromView: 'recent',
                    searchQuery: targetBlog.searchQuery,
                    matchedTerms: targetBlog.matchedTerms,
                    readingTerms: targetBlog.readingTerms,
                    loadFailed: true,
                });
            }
        };

        openTargetBlog();
        setTargetBlog(null);
    }, [targetBlog, activeService, setTargetBlog]);

    // Load recent posts when in recent view
    // When selectionMode is 'favorite', fetch 20 latest posts from favorited members only
    // When selectionMode is 'all', fetch 20 latest posts from all members
    useEffect(() => {
        if (viewState.view !== 'recent' || !activeService) return;

        // Determine member IDs to fetch - use favorites when in favorite mode
        const memberIds = selectionMode === 'favorite' && favorites.length > 0
            ? favorites
            : undefined;

        // Only show loading spinner if we have no cached posts
        const hasCached = recentPostsRef.current.length > 0;
        if (!hasCached) {
            setLoading(true);
        }
        setError(null);

        // Set once the group, the view or the All / Favorite filter moved on: the answer is dropped.
        let cancelled = false;
        getRecentPosts(activeService, 20, memberIds)
            .then(res => {
                if (cancelled) {
                    logBlogLoad('recent', 'cancelled');
                    return;
                }
                setRecentPosts(res.posts);
                setBlogRecentPosts(activeService, res.posts);
                expireMemberLists();
                // Mark all fetched posts as known (no animation on initial load)
                knownPostIdsRef.current = new Set(res.posts.map(p => p.id));
                // Only a rest is taken from here: the sync that runs beside this load may have
                // reported one after this answer was made, and it says itself when there is none.
                const resting = readBlogRest(res);
                if (resting) applyRest(resting);
                logBlogLoad('recent', 'ok', res.posts.length);
            })
            .catch(() => {
                if (cancelled) {
                    logBlogLoad('recent', 'cancelled');
                    return;
                }
                logBlogLoad('recent', 'error');
                // The sync beside this load may have brought posts by now: they stay in view.
                if (!hasCached && recentPostsRef.current.length === 0) setError(LOAD_FAILED);
            })
            .finally(() => {
                if (!cancelled) setLoading(false);
            });

        return () => {
            cancelled = true;
            // `loading` and `error` are shared with the reader: end this wait and take the feed's
            // failure away here, before the next effect starts its own.
            setLoading(false);
            setError(null);
        };
    }, [viewState.view, activeService, selectionMode, favoritesKey, recentReloadKey, applyRest, expireMemberLists]);

    // Auto-sync blog metadata when entering recent view
    // Runs in background, shows subtle indicator, then refreshes posts
    useEffect(() => {
        if (viewState.view !== 'recent' || !activeService) return;

        // Capture service at effect start to detect if it changes during async ops
        const serviceAtStart = activeService;
        let cancelled = false;
        // The members the feed's filter asks for right now (undefined = all).
        const wantedMembers = () => (selectionModeRef.current === 'favorite' && favoritesRef.current.length > 0
            ? favoritesRef.current
            : undefined);
        let askedMembers: string[] | undefined;

        // Start background sync
        setIsSyncing(true);
        setSyncFailed(false);
        syncBlogMetadata(serviceAtStart)
            .then(() => {
                // Check if service changed while syncing - abort if so
                if (cancelled) return null;
                // Sync complete - re-fetch posts to show any new content
                askedMembers = wantedMembers();
                return getRecentPosts(serviceAtStart, 20, askedMembers);
            })
            .then(res => {
                // Service, view or filter changed meanwhile: nothing is applied (a new filter loads its own posts).
                if (cancelled || !res || wantedMembers()?.join(',') !== askedMembers?.join(',')) {
                    logBlogLoad('sync', 'cancelled');
                    return;
                }
                setRecentPosts(res.posts);
                setBlogRecentPosts(serviceAtStart, res.posts);
                expireMemberLists();
                // An earlier failure of the feed's own load would hide these posts.
                setError(null);
                applyRest(readBlogRest(res) ?? null);
                // Don't update knownPostIdsRef here — new posts will animate
                logBlogLoad('sync', 'ok', res.posts.length);
            })
            .catch(e => {
                const resting = e instanceof BlogSyncError ? e.rest : undefined;
                logBlogLoad('sync', cancelled ? 'cancelled' : resting ? 'resting' : 'error');
                if (cancelled) return;
                // Posts already shown stay; without any, the feed shows the failure, or the quiet
                // line for as long as updates rest.
                setSyncFailed(true);
                if (resting !== undefined) applyRest(resting);
            })
            .finally(() => {
                if (!cancelled) {
                    setIsSyncing(false);
                }
            });

        // Cleanup: mark as cancelled if service/view changes before sync completes
        return () => {
            cancelled = true;
        };
    }, [activeService, viewState.view, syncReloadKey, applyRest, expireMemberLists]); // Only re-sync when service or view changes, on Retry, or when a rest ends

    // Pre-fetch members when service is connected (for instant modal open)
    // This runs once when the service changes, not when modal opens
    useEffect(() => {
        if (!activeService) return;
        // Skip if we already have members loaded for this service
        if (membersWithThumbnails.length > 0) return;

        // Fetch in background without showing loading state
        getBlogMembersWithThumbnails(activeService)
            .then(res => {
                if (activeServiceRef.current !== activeService) {
                    logBlogLoad('members', 'cancelled');
                    return;
                }
                let members = res.members;
                // Add ポカ (mascot) if not already in the list - only for hinatazaka
                if (activeService.toLowerCase().includes('hinata')) {
                    const hasPokaId = members.some(m => m.id === '000');
                    const hasPokaName = members.some(m => m.name === 'ポカ');
                    if (!hasPokaId && !hasPokaName) {
                        members = [...members, POKA_MEMBER];
                    }
                }
                setMembersWithThumbnails(members);
                setMembersError(null);
                logBlogLoad('members', 'ok', members.length);
            })
            .catch(() => {
                if (activeServiceRef.current !== activeService) {
                    logBlogLoad('members', 'cancelled');
                    return;
                }
                // Silent on screen: the member dialog retries when it opens.
                logBlogLoad('members', 'error');
            });
    }, [activeService, membersWithThumbnails.length]);

    // Load members when modal opens (fallback if pre-fetch failed)
    useEffect(() => {
        if (!isMemberModalOpen || !activeService) return;
        // Skip if we already have members loaded
        if (membersWithThumbnails.length > 0) return;

        setMembersLoading(true);
        setMembersError(null);
        getBlogMembersWithThumbnails(activeService)
            .then(res => {
                if (activeServiceRef.current !== activeService) {
                    logBlogLoad('members', 'cancelled');
                    return;
                }
                let members = res.members;
                // Add ポカ (mascot) if not already in the list - only for hinatazaka
                if (activeService.toLowerCase().includes('hinata')) {
                    const hasPokaId = members.some(m => m.id === '000');
                    const hasPokaName = members.some(m => m.name === 'ポカ');
                    if (!hasPokaId && !hasPokaName) {
                        members = [...members, POKA_MEMBER];
                    }
                }
                setMembersWithThumbnails(members);
                setMembersError(null);
                logBlogLoad('members', 'ok', members.length);
            })
            .catch(() => {
                if (activeServiceRef.current !== activeService) {
                    logBlogLoad('members', 'cancelled');
                    return;
                }
                logBlogLoad('members', 'error');
                setMembersError(LOAD_FAILED);
            })
            .finally(() => {
                if (activeServiceRef.current === activeService) setMembersLoading(false);
            });
    }, [isMemberModalOpen, activeService, membersWithThumbnails.length, membersReloadKey]);

    // Load blog list when timeline modal opens
    useEffect(() => {
        if (!isTimelineModalOpen || !timelineMember || !activeService) return;

        setTimelineLoading(true);
        setTimelineError(null);
        // Set once the member, the group or the dialog moved on: the answer is dropped (every open
        // of the dialog asks again).
        let cancelled = false;
        getBlogList(activeService, timelineMember.id)
            .then(res => {
                if (cancelled) {
                    logBlogLoad('member_posts', 'cancelled');
                    return;
                }
                setTimelineBlogs(res.blogs);
                logBlogLoad('member_posts', 'ok', res.blogs.length);
            })
            .catch(() => {
                if (cancelled) {
                    logBlogLoad('member_posts', 'cancelled');
                    return;
                }
                logBlogLoad('member_posts', 'error');
                setTimelineError(LOAD_FAILED);
            })
            .finally(() => {
                if (!cancelled) setTimelineLoading(false);
            });

        return () => { cancelled = true; };
    }, [isTimelineModalOpen, timelineMember, activeService, timelineReloadKey]);

    // Refs to access caches without adding them to effect dependencies
    const memberBlogsCacheRef = React.useRef(memberBlogsCache);
    memberBlogsCacheRef.current = memberBlogsCache;
    const contentCacheRef = React.useRef(contentCache);
    contentCacheRef.current = contentCache;

    // Load member's blog list when entering reader view (for navigation)
    useEffect(() => {
        if (viewState.view !== 'reader' || !activeService) return;

        const memberId = viewState.member.id;

        // Asked once per round: the answer is in the cache, or still on its way
        const fetchKey = `${activeService}|${memberId}`;
        const asked = askedMemberListsRef.current;
        if (asked.has(fetchKey)) {
            if (memberBlogsCacheRef.current.get(memberId)?.stale !== false) logBlogLoad('nav_list', 'in_flight');
            return;
        }
        asked.add(fetchKey);

        // Fetch and cache
        getBlogList(activeService, memberId)
            .then(res => {
                // The cache is keyed by member only and belongs to the group on screen. An answer
                // from before the feed's newest posts may lack one of them.
                if (activeServiceRef.current !== activeService || askedMemberListsRef.current !== asked) {
                    logBlogLoad('nav_list', 'cancelled');
                    return;
                }
                setMemberBlogsCache(cache => {
                    const newCache = new Map(cache);
                    newCache.set(memberId, { blogs: res.blogs, stale: false });
                    return newCache;
                });
                logBlogLoad('nav_list', 'ok', res.blogs.length);
            })
            .catch(() => {
                // Older/newer and the rail stay as they are (hidden without a list); the next post asks again.
                asked.delete(fetchKey);
                logBlogLoad('nav_list', activeServiceRef.current === activeService ? 'error' : 'cancelled');
            });
    }, [viewState, activeService]);

    // Load content when entering reader view (with caching)
    const contentServiceRef = React.useRef(activeService);
    useEffect(() => {
        // The group just changed: the reset above leaves the reader, so its post is not asked of the new group.
        const groupChanged = contentServiceRef.current !== activeService;
        contentServiceRef.current = activeService;
        if (groupChanged) return;
        if (viewState.view !== 'reader' || !activeService || viewState.content) return;
        if (viewState.loadFailed) {
            setError(LOAD_FAILED);
            return () => setError(null);
        }

        const blogId = viewState.blog.id;
        // SD-FE-CORE-01: capture the service too, and abort applying results if
        // the user navigates to another blog / switches service before this
        // fetch resolves. A slow uncached blog A must never inject its content
        // into blog B's view, nor cause B's real content to be discarded.
        const serviceAtStart = activeService;
        let cancelled = false;

        // Check content cache first (via ref)
        const cachedContent = contentCacheRef.current.get(blogId);
        if (cachedContent) {
            setViewState(prev =>
                // Guard by blog id, not just !prev.content, so a cache hit can't
                // land in a different blog's reader view.
                prev.view === 'reader' && prev.blog.id === blogId && !prev.content
                    ? withContent(prev, cachedContent)
                    : prev
            );
            logBlogLoad('content', 'cache_hit');
            return;
        }

        // Always ask: an earlier request for this post was cancelled when its visit ended.
        setLoading(true);
        setError(null);
        getBlogContent(serviceAtStart, blogId)
            .then(content => {
                if (cancelled) {
                    logBlogLoad('content', 'cancelled');
                    return;
                }
                // Add to cache (keep last 5)
                setContentCache(prev => {
                    const newCache = new Map(prev);
                    if (newCache.size >= 5) {
                        const firstKey = newCache.keys().next().value;
                        if (firstKey) newCache.delete(firstKey);
                    }
                    newCache.set(blogId, content);
                    return newCache;
                });
                setViewState(prev =>
                    // Only apply when we're still looking at THIS blog — a stale
                    // slow response can otherwise overwrite the current blog.
                    prev.view === 'reader' && prev.blog.id === blogId && !prev.content
                        ? withContent(prev, content)
                        : prev
                );
                logBlogLoad('content', 'ok');
            })
            .catch(() => {
                if (cancelled) {
                    logBlogLoad('content', 'cancelled');
                    return;
                }
                logBlogLoad('content', 'error');
                setError(LOAD_FAILED);
            })
            .finally(() => {
                if (!cancelled) setLoading(false);
            });

        return () => {
            cancelled = true;
            // End this wait, and take this post's failure away, here: the next post may need no load
            // of its own (cached, or opened from search with its content) that would reset them.
            setLoading(false);
            setError(null);
        };
    }, [viewState, activeService]);

    // Handle navigation within reader (prev/next/jump)
    // NOTE: Must be declared before early return to satisfy Rules of Hooks
    const handleNavigateBlog = useCallback((blog: BlogMeta) => {
        if (viewState.view !== 'reader') return;
        setViewState({
            view: 'reader',
            blog,
            member: viewState.member,
            content: null, // Will be loaded by effect (or from cache)
            fromView: viewState.fromView,
            openedPostId: viewState.openedPostId,
        });
    }, [viewState]);

    if (!activeService) {
        return (
            <div className="flex flex-1 items-center justify-center text-body text-muted">
                {t('blogs.selectService')}
            </div>
        );
    }

    // Handle navigation from recent posts to reader
    const handleSelectRecentPost = (post: RecentPost) => {
        // Convert RecentPost to BlogMeta format for reader
        const blogMeta: BlogMeta = {
            id: post.id,
            title: post.title,
            published_at: post.published_at,
            date_only: post.date_only,
            url: post.url,
            thumbnail: post.thumbnail,
            cached: false, // Will be determined when content loads
        };
        const member: BlogMember = {
            id: post.member_id,
            name: post.member_name,
        };
        setViewState({ view: 'reader', blog: blogMeta, member, content: null, fromView: 'recent', openedPostId: post.id });
    };

    // Handle navigation from timeline modal to reader
    const handleSelectBlogFromTimeline = (blog: BlogMeta) => {
        if (timelineMember) {
            setIsTimelineModalOpen(false);
            setViewState({ view: 'reader', blog, member: timelineMember, content: null, fromView: 'timeline' });
        }
    };

    // Handle opening the photo gallery modal
    const handleOpenPhotoGallery = () => {
        setIsPhotoGalleryOpen(true);
    };

    // Handle jump-to-blog from the photo gallery
    const handleJumpToBlogFromGallery = (blog: BlogMeta) => {
        if (timelineMember) {
            setIsPhotoGalleryOpen(false);
            setIsTimelineModalOpen(false);
            setViewState({ view: 'reader', blog, member: timelineMember, content: null, fromView: 'timeline' });
        }
    };

    // Handle back navigation
    const handleBack = () => {
        if (viewState.view === 'reader') {
            // Go back to where we came from
            if (viewState.fromView === 'timeline') {
                // Re-open the timeline modal for the same member
                setTimelineMember(viewState.member);
                setIsTimelineModalOpen(true);
            }
            // Older / newer may have moved on: focus returns to the card the user opened.
            setViewState({ view: 'recent', focusPostId: viewState.openedPostId });
        }
    };

    // Handle member selection from modal - opens timeline modal
    const handleMemberSelect = (member: BlogMemberWithThumbnail) => {
        setIsMemberModalOpen(false);
        setTimelineMember({ id: member.id, name: member.name });
        setTimelineBlogs([]); // Reset blogs for new member
        setIsTimelineModalOpen(true);
    };

    // Retry in the member dialog: run the dialog's member fetch again.
    const handleMembersRetry = () => {
        setMembersError(null);
        setMembersWithThumbnails([]);
        setMembersReloadKey(k => k + 1);
    };

    // Retry in the timeline dialog: fetch the same member's posts again.
    const handleTimelineRetry = () => {
        setTimelineError(null);
        setTimelineBlogs([]);
        setTimelineReloadKey(k => k + 1);
    };

    // Retry on the feed: run the recent-posts fetch again.
    const handleFeedRetry = () => {
        setError(null);
        setRecentReloadKey(k => k + 1);
        // On a first run the posts only exist once a sync has worked.
        if (syncFailed) setSyncReloadKey(k => k + 1);
    };

    // Retry in the reader: load the same post again. A fresh reader state with no content
    // re-runs the content effect.
    const handleReaderRetry = () => {
        setError(null);
        setViewState(prev => (prev.view === 'reader' ? { ...prev, content: null, loadFailed: false } : prev));
    };

    // Get current member's blogs and current index for navigation
    const getMemberBlogsNavigation = () => {
        if (viewState.view !== 'reader') return { memberBlogs: [], currentIndex: -1 };
        const list = memberBlogsCache.get(viewState.member.id);
        const currentIndex = list ? list.blogs.findIndex(b => b.id === viewState.blog.id) : -1;
        // An older list without this post does not say the post is unlisted: wait for the new list.
        if (!list || (currentIndex === -1 && list.stale)) return { memberBlogs: [], currentIndex: -1 };
        return { memberBlogs: list.blogs, currentIndex };
    };

    // Feed ↔ reader and every post change fade in (FadeOnChange: no remount, none with reduced motion).
    const fadeKey = viewState.view === 'reader' ? `reader:${viewState.blog.id}` : 'recent';

    return (
        <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden">
            {/* Member Select Modal */}
            <MemberSelectModal
                isOpen={isMemberModalOpen}
                onClose={() => setIsMemberModalOpen(false)}
                members={membersWithThumbnails}
                loading={membersLoading}
                error={membersError}
                onSelectMember={handleMemberSelect}
                onRetry={handleMembersRetry}
                serviceId={activeService ?? ''}
            />

            {/* Member Timeline Modal */}
            {timelineMember && (
                <MemberTimelineModal
                    isOpen={isTimelineModalOpen}
                    onClose={() => setIsTimelineModalOpen(false)}
                    member={timelineMember}
                    blogs={timelineBlogs}
                    loading={timelineLoading}
                    error={timelineError}
                    onSelectBlog={handleSelectBlogFromTimeline}
                    onRetry={handleTimelineRetry}
                    onOpenPhotoGallery={handleOpenPhotoGallery}
                />
            )}

            {/* Blog Photo Gallery Modal */}
            {timelineMember && (
                <BlogPhotoGalleryModal
                    isOpen={isPhotoGalleryOpen}
                    onClose={() => setIsPhotoGalleryOpen(false)}
                    blogs={timelineBlogs}
                    serviceId={activeService ?? ''}
                    memberId={timelineMember.id}
                    backupEnabled={blogBackupEnabled}
                    onJumpToBlog={handleJumpToBlogFromGallery}
                />
            )}

            <FadeOnChange changeKey={fadeKey} className="flex min-h-0 flex-1 flex-col">
                {/* Recent Posts Feed */}
                {viewState.view === 'recent' && (
                    <RecentPostsFeed
                        posts={recentPosts}
                        loading={loading}
                        error={error}
                        syncing={isSyncing}
                        syncFailed={syncFailed}
                        restingKind={rest?.kind ?? null}
                        knownPostIds={knownPostIdsRef.current}
                        onSelectPost={handleSelectRecentPost}
                        onMemberSelect={() => setIsMemberModalOpen(true)}
                        onRetry={handleFeedRetry}
                        focusPostId={viewState.focusPostId}
                        serviceId={activeService ?? ''}
                    />
                )}

                {/* Blog Reader */}
                {viewState.view === 'reader' && (() => {
                    const { memberBlogs, currentIndex } = getMemberBlogsNavigation();
                    const handleMemberClick = () => {
                        // Open timeline modal for the current member
                        setTimelineMember(viewState.member);
                        setTimelineBlogs([]);
                        setIsTimelineModalOpen(true);
                    };
                    return (
                        <BlogReader
                            content={viewState.content}
                            member={viewState.member}
                            blog={viewState.blog}
                            memberBlogs={memberBlogs}
                            currentIndex={currentIndex}
                            loading={loading}
                            error={error}
                            onBack={handleBack}
                            onRetry={handleReaderRetry}
                            onNavigate={handleNavigateBlog}
                            onMemberClick={handleMemberClick}
                            keysEnabled={!isTimelineModalOpen && !isPhotoGalleryOpen && !isMemberModalOpen}
                            serviceId={activeService ?? ''}
                            searchQuery={viewState.searchQuery}
                            matchedTerms={viewState.matchedTerms}
                            readingTerms={viewState.readingTerms}
                        />
                    );
                })()}
            </FadeOnChange>
        </div>
    );
};
