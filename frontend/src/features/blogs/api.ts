// frontend/src/features/blogs/api.ts
import type { BlogMembersResponse, BlogListResponse, BlogContentResponse, RecentPostsResponse, BlogMembersWithThumbnailsResponse, BlogGalleryResponse } from '../../types';
import type { AvatarWidth } from '../messages/mediaUrl';
import { BlogSyncError, readBlogRest } from './resting';

const API_BASE = '/api/blogs';

export async function getRecentPosts(
    service: string,
    limit: number = 20,
    memberIds?: string[]
): Promise<RecentPostsResponse> {
    const params = new URLSearchParams({
        service,
        limit: limit.toString(),
    });
    if (memberIds && memberIds.length > 0) {
        params.set('member_ids', memberIds.join(','));
    }
    const res = await fetch(`${API_BASE}/recent?${params}`);
    if (!res.ok) {
        throw new Error(`Failed to fetch recent posts: ${res.status}`);
    }
    return res.json();
}

export async function getBlogMembers(service: string): Promise<BlogMembersResponse> {
    const res = await fetch(`${API_BASE}/members?service=${encodeURIComponent(service)}`);
    if (!res.ok) {
        throw new Error(`Failed to fetch blog members: ${res.status}`);
    }
    return res.json();
}

export async function getBlogMembersWithThumbnails(service: string): Promise<BlogMembersWithThumbnailsResponse> {
    const res = await fetch(`${API_BASE}/members-with-thumbnails?service=${encodeURIComponent(service)}`);
    if (!res.ok) {
        throw new Error(`Failed to fetch blog members with thumbnails: ${res.status}`);
    }
    return res.json();
}

/**
 * Member photo URL. With `width` (an `AvatarWidth`, from `useAvatarWidth`) the
 * backend serves a cached square WebP of that size, cropped from the top.
 */
export function getMemberThumbnailUrl(service: string, memberId: string, width?: AvatarWidth): string {
    const base = `${API_BASE}/member-thumbnail/${encodeURIComponent(service)}/${encodeURIComponent(memberId)}`;
    return width ? `${base}?w=${width}` : base;
}

export async function getBlogList(
    service: string,
    memberId: string
): Promise<BlogListResponse> {
    const params = new URLSearchParams({
        service,
        member_id: memberId,
    });
    const res = await fetch(`${API_BASE}/list?${params}`);
    if (!res.ok) {
        throw new Error(`Failed to fetch blog list: ${res.status}`);
    }
    return res.json();
}

/**
 * The member's blog photo gallery in one request: every locally cached image of her blogs,
 * newest first (an empty list while full blog backup is off).
 */
export async function getBlogGallery(
    service: string,
    memberId: string,
    signal?: AbortSignal,
): Promise<BlogGalleryResponse> {
    const params = new URLSearchParams({ service, member_id: memberId });
    const res = await fetch(`${API_BASE}/gallery?${params}`, { signal });
    if (!res.ok) {
        throw new Error(`Failed to fetch blog gallery: ${res.status}`);
    }
    return res.json();
}

export async function getBlogContent(
    service: string,
    blogId: string
): Promise<BlogContentResponse> {
    const params = new URLSearchParams({
        service,
        blog_id: blogId,
    });
    const res = await fetch(`${API_BASE}/content?${params}`);
    if (!res.ok) {
        throw new Error(`Failed to fetch blog content: ${res.status}`);
    }
    return res.json();
}

export interface BlogSyncResponse {
    status: string;
    service: string;
    total_members: number;
    total_blogs: number;
    last_sync: string;
}

/**
 * Sync blog metadata from official website.
 * This fetches fresh blog data - does NOT require authentication.
 * A failure throws a `BlogSyncError`, which says whether the group's updates rest.
 */
export async function syncBlogMetadata(service: string): Promise<BlogSyncResponse> {
    const res = await fetch(`${API_BASE}/sync?service=${encodeURIComponent(service)}`, {
        method: 'POST',
    });
    if (!res.ok) {
        const body: unknown = await res.json().catch(() => null);
        throw new BlogSyncError(res.status, readBlogRest(body));
    }
    return res.json();
}
