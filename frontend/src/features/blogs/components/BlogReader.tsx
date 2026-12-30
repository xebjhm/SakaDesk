// frontend/src/features/blogs/components/BlogReader.tsx
// Blog reader: breadcrumb, the post at a readable width, older/newer pills and the timeline rail.

import React, { useEffect, useMemo, useState, useRef } from 'react';
import { useReducedMotion } from 'framer-motion';
import { AlertCircle, ChevronLeft } from 'lucide-react';
import type { BlogMember, BlogMeta, BlogContentResponse } from '../../../types';
import { toGroupId, getMemberNameKanji } from '../../../data/memberData';
import { getServiceBlogBaseUrl } from '../../../data/services';
import { useBlogTranslationVisibility, useInlineBlogTranslations } from '../hooks';
import { collectBlogSegments } from '../hooks/useInlineBlogTranslations';
import { BlogNavFooter } from './BlogNavFooter';
import { TimelineRail } from './TimelineRail';
import { BlogBody } from './BlogBody';
import { buildBlogFragment, highlightKey, parseHighlightKey } from '../blogHtml';
import { MediaViewerModal } from '../../../core/media/PhotoDetailModal';
import type { MediaViewerItem } from '../../../core/media/PhotoDetailModal';
import { useAppStore } from '../../../store/appStore';
import { logTranslationHidden, useTranslationTarget } from '../../../hooks/useTranslationTarget';
import { TranslateButton } from '../../../core/common/TranslateButton';
import { Button, IconButton, StatusBlock } from '../../../design/primitives';
import { useTranslation } from '../../../i18n';
import { aiErrorKey } from '../../../i18n/aiError';
import { persisted } from '../../../core/persistence/persisted';
import { readCachedTranslation } from '../../../core/persistence/translationLoader';
import { blogDayOnly, formatBlogRowDate } from '../../../utils/dateFormatters';
import { resolveWash } from '../memberWash';
import { clientLog } from '../../../utils/clientLog';
import { loadLanguageFaces } from '../../../design/fonts';
import { openExternal } from '../../../utils/openExternal';
import { noteUse } from '../../../core/usage/usageStore';

export interface BlogReaderProps {
    content: BlogContentResponse | null;
    member: BlogMember;
    blog: BlogMeta;
    memberBlogs: BlogMeta[];
    currentIndex: number;
    loading: boolean;
    error: string | null;
    onBack: () => void;
    onRetry: () => void;
    onNavigate: (blog: BlogMeta) => void;
    onMemberClick: () => void;
    /** False while a blog dialog is open: ← / → must not change the post behind it. */
    keysEnabled?: boolean;
    serviceId: string;
    searchQuery?: string;
    matchedTerms?: string[];
    readingTerms?: string[];
}

/** Keyboard focus ring of a photo in the post (set on the sanitized `<img>`, not through the prose styles). */
const PHOTO_FOCUS_CLASSES = [
    'focus-visible:outline-none', 'focus-visible:ring-2', 'focus-visible:ring-accent',
    'focus-visible:ring-offset-2', 'focus-visible:ring-offset-surface',
];

export const BlogReader: React.FC<BlogReaderProps> = ({
    content,
    member,
    blog,
    memberBlogs,
    currentIndex,
    loading,
    error,
    onBack,
    onRetry,
    onNavigate,
    onMemberClick,
    keysEnabled = true,
    serviceId,
    searchQuery,
    matchedTerms,
    readingTerms,
}) => {
    const blogContentRef = useRef<HTMLDivElement>(null);
    const titleRef = useRef<HTMLHeadingElement>(null);
    // Bumped by each translate request and by every post or language change, so an answer still
    // pending from before is not shown on another post or under another language.
    const translateGen = useRef(0);
    const [blogPhotoIndex, setBlogPhotoIndex] = useState<number | null>(null);
    const [blogPhotoItems, setBlogPhotoItems] = useState<MediaViewerItem[]>([]);

    // Translation state — immersive paragraph-by-paragraph display
    const translationEnabled = useAppStore(s => s.translationEnabled);
    // Undefined when there is no target (a Japanese interface with no language chosen in Settings):
    // no Translate button then, so nothing is asked for and no translation is shown.
    const translationTargetLanguage = useTranslationTarget();
    const [blogTranslations, setBlogTranslations] = useState<string[]>([]);
    const [isTranslating, setIsTranslating] = useState(false);
    const [translationError, setTranslationError] = useState<string | null>(null);
    // Auto-expand on completion, collapse on scroll-away / blog switch, manual toggle.
    const { expanded: translationsExpanded, toggle: toggleTranslations } =
        useBlogTranslationVisibility(blogTranslations.length, blogContentRef);
    const { t, i18n } = useTranslation();
    const reducedMotion = useReducedMotion();

    // Get group ID for correct member data lookup
    const groupId = toGroupId(serviceId);

    // Member penlight wash (data-driven, DESIGN_SYSTEM.md): CSS variables, or none.
    const { style: washStyle, fallback: washFallback } = resolveWash(member, groupId);
    useEffect(() => {
        if (washFallback) clientLog('blog_fallback', { target: 'wash', reason: washFallback });
    }, [washFallback, blog.id]);

    // Paragraphs the model left out are kept as empty entries, in state and in the cache.
    const translationPartial = blogTranslations.some((text) => !text);

    /**
     * Translate the post: from the cache, or by asking for every paragraph. With a partial
     * translation on screen it asks only for the paragraphs still missing. Does nothing
     * without a target language.
     */
    const handleTranslate = async () => {
        if (!content || isTranslating || !translationTargetLanguage) return;

        const container = blogContentRef.current;
        const paragraphs = container ? collectBlogSegments(container).map((segment) => segment.text) : [];
        if (paragraphs.length === 0) return;
        noteUse('translation');

        translateGen.current += 1;
        const gen = translateGen.current;
        const isCurrent = () => translateGen.current === gen;

        // The key holds the service: two groups' posts can share an id. Entries stored before it did
        // ("translation:blog:<id>:<lang>") are not read: their group is unknown.
        const cacheKey = `translation:blog:${serviceId}:${blog.id}:${translationTargetLanguage}`;
        const known = blogTranslations.length === paragraphs.length ? blogTranslations : paragraphs.map(() => '');
        if (blogTranslations.length === 0) {
            const cached = (await readCachedTranslation(cacheKey, 'blog')) ?? null;
            // Another post or language is shown, or a newer click runs: nothing to show or pay for.
            if (!isCurrent()) return;
            if (cached) {
                try {
                    const parsed = JSON.parse(cached);
                    // Another count means the post has changed: the lines would sit under the wrong paragraphs.
                    if (Array.isArray(parsed) && parsed.length === paragraphs.length) {
                        setBlogTranslations(parsed);
                        setTranslationError(null);  // an earlier failure would hide the translated state
                        return;
                    }
                } catch { /* invalid cache, re-translate */ }
                clientLog('blog_fallback', { target: 'translation_cache', reason: 'unusable' });
            }
        }

        const missing = paragraphs.map((_, i) => i).filter((i) => !known[i]);

        setIsTranslating(true);
        setTranslationError(null);

        try {
            const res = await fetch('/api/translation/translate', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    type: 'blog_full',
                    service: serviceId,
                    paragraphs: missing.map((i) => paragraphs[i]),
                    target_language: translationTargetLanguage,
                }),
            });
            if (!res.ok) {
                const body = await res.json().catch(() => ({}));
                const err = new Error(body.detail || `Request failed: ${res.status}`);
                (err as Error & { code?: string }).code = body.code;
                throw err;
            }
            const data = await res.json();
            if (!data.ok || !Array.isArray(data.translations)) throw new Error('Translation returned not ok');
            if (!data.translations.some(Boolean)) {
                // Nothing came back: a failure, not a translation worth keeping.
                throw Object.assign(new Error('Translation came back empty'), { code: 'incomplete' });
            }
            const merged = [...known];
            missing.forEach((index, i) => { merged[index] = data.translations[i] ?? ''; });
            if (isCurrent()) setBlogTranslations(merged);
            // Kept even when no longer shown: it is paid for, and stored under its own key.
            persisted.putTranslations({ [cacheKey]: JSON.stringify(merged) }).catch(() => {});
        } catch (e) {
            if (!isCurrent()) return;
            setTranslationError(t(aiErrorKey((e as Error & { code?: string })?.code)));
        } finally {
            if (isCurrent()) setIsTranslating(false);
        }
    };

    // Navigation helpers (index 0 = newest, higher index = older)
    // "Prev" goes to older posts (higher index), "Next" goes to newer posts (lower index)
    // A post that is not in the member's list (index -1) has no neighbours.
    const prevBlog = currentIndex >= 0 && currentIndex < memberBlogs.length - 1 ? memberBlogs[currentIndex + 1] : null;
    const nextBlog = currentIndex > 0 ? memberBlogs[currentIndex - 1] : null;

    const handlePrev = () => prevBlog && onNavigate(prevBlog);
    const handleNext = () => nextBlog && onNavigate(nextBlog);
    const handleRailSelect = (index: number) => {
        if (memberBlogs[index]) onNavigate(memberBlogs[index]);
    };

    // The post body: sanitized into a DOM fragment whose URLs are resolved against the blog host
    // (loopback and app URLs dropped, except the cached-image endpoint) with search terms marked
    // on its text nodes (blogHtml.ts).
    // It is never serialized, edited or re-parsed as an HTML string. Reading
    // matches get the reading mark (fill + dashed underline), exact matches the exact mark.
    const baseUrl = getServiceBlogBaseUrl(serviceId);
    const postHtml = content?.content.html ?? '';
    const termsKey = highlightKey(searchQuery, matchedTerms, readingTerms);
    const postFragment = useMemo(
        () => (postHtml ? buildBlogFragment(postHtml, parseHighlightKey(termsKey), baseUrl) : null),
        [postHtml, baseUrl, termsKey],
    );

    // Scroll to the first search highlight after content renders (instant with reduced motion)
    useEffect(() => {
        if (searchQuery || matchedTerms?.length) {
            const timer = setTimeout(() => {
                document.querySelector('.search-highlight')?.scrollIntoView({
                    behavior: reducedMotion ? 'auto' : 'smooth',
                    block: 'center',
                });
            }, 300);
            return () => clearTimeout(timer);
        }
    }, [searchQuery, matchedTerms, content, reducedMotion]);

    // Focus falls to <body> when the control that opened the post goes away with its screen: the
    // post title takes it. Focus on a control (older / newer, the rail, a dialog) stays there.
    const postShown = !loading && !error && !!content;
    useEffect(() => {
        if (!postShown) return;
        if (document.activeElement && document.activeElement !== document.body) return;
        titleRef.current?.focus({ preventScroll: true });
    }, [postShown, blog.id]);

    // A shown post whose Translate button is left out for want of a target language.
    const translateHidden = postShown && translationEnabled && !translationTargetLanguage;
    useEffect(() => {
        if (translateHidden) logTranslationHidden('blog');
    }, [translateHidden]);

    // Photos work from the keyboard: each is a named button with a tab stop. Set on the inserted
    // copy (the sanitizer drops these attributes, and rebuilding the fragment for a new label would
    // remove the inline translations). A link around a photo keeps its own tab stop: Enter on the link
    // opens its page, Enter on the photo the viewer, as a click on the photo does. With no text of
    // its own, the link is named by the photo's alt or its address, not by the photo's action.
    const photoLabel = t('messageList.openPhoto');
    useEffect(() => {
        const container = blogContentRef.current;
        if (!container || !postShown) return;
        container.querySelectorAll('img').forEach((img) => {
            if (!img.getAttribute('src')) return;
            img.tabIndex = 0;
            img.setAttribute('role', 'button');
            img.setAttribute('aria-label', photoLabel);
            img.classList.add(...PHOTO_FOCUS_CLASSES);
            const link = img.closest('a');
            if (link?.href && !link.textContent?.trim() && !link.hasAttribute('aria-label')) {
                link.setAttribute('aria-label', img.alt.trim() || link.href);
            }
        });
    }, [postFragment, postShown, photoLabel]);

    // The photos' timestamp: the viewer puts it, with its time, into a saved file's name. A listed
    // post with only a day takes the opened post's time, and none while that is not known either.
    const dated = blogDayOnly(blog) !== null && content ? content.meta : blog;
    const photoTimestamp = blogDayOnly(dated) === null ? dated.published_at : '';

    // Clicks inside the post, and Enter / Space on a photo. An image opens the photo viewer. A link
    // never navigates the app window: a web link opens in the browser (openExternal), anything
    // else does nothing. Attached whenever the post is shown: its content can arrive while the
    // spinner still stands in for the body.
    useEffect(() => {
        const container = blogContentRef.current;
        if (!container || !postShown) return;

        const openPhotoViewer = (img: HTMLImageElement) => {
            const imgSrc = img.src;
            if (!imgSrc) return;
            const items: MediaViewerItem[] = Array.from(container.querySelectorAll('img'))
                .map(el => el.src)
                .filter(Boolean)
                .map(src => ({ src, type: 'picture' as const, timestamp: photoTimestamp }));
            const clickedIdx = items.findIndex(item => item.src === imgSrc);
            if (clickedIdx !== -1) {
                setBlogPhotoItems(items);
                setBlogPhotoIndex(clickedIdx);
            }
        };

        const postLink = (target: EventTarget | null): HTMLAnchorElement | null => {
            const anchor = target instanceof Element ? target.closest('a') : null;
            return anchor && container.contains(anchor) ? anchor : null;
        };

        const handleClick = (e: MouseEvent) => {
            const link = postLink(e.target);
            if (link) e.preventDefault();
            const target = e.target as HTMLElement;
            if (target.tagName === 'IMG') {
                openPhotoViewer(target as HTMLImageElement);
                return;
            }
            if (link) openExternal(link.getAttribute('href'), 'blog_post');
        };

        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key !== 'Enter' && e.key !== ' ') return;
            if (!(e.target instanceof HTMLImageElement)) return;
            e.preventDefault(); // Space would scroll the post
            if (!e.repeat) openPhotoViewer(e.target);
        };

        // A middle click would open the link in a new window.
        const handleAuxClick = (e: MouseEvent) => {
            if (e.button !== 1) return;
            const link = postLink(e.target);
            if (!link) return;
            e.preventDefault();
            openExternal(link.getAttribute('href'), 'blog_post');
        };

        container.addEventListener('click', handleClick);
        container.addEventListener('keydown', handleKeyDown);
        container.addEventListener('auxclick', handleAuxClick);
        return () => {
            container.removeEventListener('click', handleClick);
            container.removeEventListener('keydown', handleKeyDown);
            container.removeEventListener('auxclick', handleAuxClick);
        };
    }, [content, postShown, photoTimestamp]);

    // Inject translations into the blog DOM (immersive, per paragraph) while expanded. Never
    // without a target language: lines still held from the language before are not shown then.
    const showTranslations = translationsExpanded && !!translationTargetLanguage;
    useInlineBlogTranslations(blogContentRef, blogTranslations, showTranslations, translationTargetLanguage ?? '');

    // The translation language's own faces (a Chinese translation in Noto Sans TC, not JP glyphs).
    useEffect(() => {
        if (translationsExpanded && translationTargetLanguage) loadLanguageFaces(translationTargetLanguage);
    }, [translationsExpanded, translationTargetLanguage]);

    // Reset translations when the post (its service and id) or the translation language changes
    useEffect(() => {
        translateGen.current += 1;  // a request still running is for the old post or language
        setBlogTranslations([]);
        setIsTranslating(false);
        setTranslationError(null);  // else a prior blog's error sticks on the new blog's button
    }, [serviceId, blog.id, translationTargetLanguage]);

    return (
        <div className="relative flex h-full min-h-0 flex-col">
            {/* Member penlight wash: two soft corner glows (bg-member-wash) */}
            <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-member-wash" style={washStyle} />

            {/* Breadcrumb */}
            <div className="relative flex shrink-0 items-center gap-1 px-4 pb-2 pt-3 text-small">
                <IconButton
                    size="sm"
                    aria-label={t('blogs.back')}
                    icon={<ChevronLeft className="h-4 w-4" />}
                    onClick={onBack}
                />
                {/* Name and title can both be unknown when a post opened from search failed to load. */}
                {member.name && (
                    <button
                        type="button"
                        onClick={onMemberClick}
                        lang="ja"
                        className="rounded-pill px-2 py-1 font-semibold text-accent-strong transition-colors duration-fast ease-standard hover:bg-accent-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                    >
                        {getMemberNameKanji(member.name, groupId)}
                    </button>
                )}
                {member.name && blog.title && <span aria-hidden="true" className="text-muted">/</span>}
                {blog.title && <span lang="ja" className="min-w-0 truncate px-1 text-secondary">{blog.title}</span>}
            </div>

            <div className="relative flex min-h-0 flex-1">
                {/* Post column: scrolls; older/newer float over its bottom */}
                <div className="relative min-w-0 flex-1">
                    <div className="h-full overflow-y-auto">
                        {loading && <StatusBlock kind="loading" variant="block" surface="blog_reader" label={t('blogs.loadingPost')} labelVisibility="always" />}

                        {error && !loading && (
                            <StatusBlock
                                kind="error"
                                variant="block"
                                surface="blog_reader"
                                retryVariant="primary"
                                icon={<AlertCircle className="h-8 w-8" />}
                                title={t('blogs.postLoadFailed')}
                                onRetry={onRetry}
                                retryLabel={t('blogs.retry')}
                            />
                        )}

                        {!loading && !error && content && (
                            <article className="mx-auto w-full max-w-2xl px-8 pb-24 pt-6">
                                <header className="mb-8 flex flex-col gap-2">
                                    <h1 ref={titleRef} tabIndex={-1} lang="ja" className="outline-none phrase-break text-balance font-reading text-heading font-semibold text-primary">{content.meta.title}</h1>
                                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-small text-muted">
                                        <button
                                            type="button"
                                            onClick={onMemberClick}
                                            lang="ja"
                                            className="rounded-pill font-semibold text-accent-strong decoration-group underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                                        >
                                            {getMemberNameKanji(content.meta.member_name, groupId)}
                                        </button>
                                        <span aria-hidden="true">·</span>
                                        <time dateTime={blogDayOnly(content.meta) ?? content.meta.published_at}>
                                            {formatBlogRowDate(content.meta, i18n.language, 'long')}
                                        </time>
                                        {translationEnabled && translationTargetLanguage && (
                                            <span className="ml-auto flex items-center gap-2">
                                                {translationPartial && !isTranslating && !translationError && (
                                                    <Button variant="ghost" size="sm" onClick={handleTranslate}>
                                                        {t('translation.rerun')}
                                                    </Button>
                                                )}
                                                <TranslateButton
                                                    state={
                                                        isTranslating ? 'loading'
                                                            : translationError ? 'error'
                                                            : blogTranslations.length > 0 ? 'done'
                                                            : 'idle'
                                                    }
                                                    onClick={handleTranslate}
                                                    error={translationError}
                                                    doneLabel={t(translationPartial ? 'translation.translatedPartial' : 'translation.translated')}
                                                    expanded={translationsExpanded}
                                                    onToggleExpanded={toggleTranslations}
                                                />
                                            </span>
                                        )}
                                    </div>
                                </header>

                                {/* Sanitized DOM fragment with its search marks (blogHtml.ts) */}
                                <BlogBody fragment={postFragment} containerRef={blogContentRef} />
                            </article>
                        )}
                    </div>

                    <BlogNavFooter
                        prevBlog={prevBlog}
                        nextBlog={nextBlog}
                        onPrev={handlePrev}
                        onNext={handleNext}
                        keysEnabled={keysEnabled}
                    />
                </div>

                {/* Rail column: always reserved, so the post does not shift when the list arrives */}
                <div className="relative z-10 w-14 shrink-0">
                    {memberBlogs.length > 1 && (
                        <TimelineRail
                            blogs={memberBlogs}
                            currentIndex={currentIndex}
                            onSelect={handleRailSelect}
                        />
                    )}
                </div>
            </div>

            {/* Blog Photo Viewer (D2c) */}
            {blogPhotoIndex !== null && blogPhotoItems.length > 0 && (
                <MediaViewerModal
                    mediaItems={blogPhotoItems}
                    currentIndex={blogPhotoIndex}
                    onClose={() => setBlogPhotoIndex(null)}
                    onNavigate={setBlogPhotoIndex}
                    sequence="reading"
                />
            )}
        </div>
    );
};
