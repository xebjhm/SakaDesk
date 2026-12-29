export interface MemberInfo {
    id: number | string;
    name: string;
    group_id?: number;
    portrait?: string;
    thumbnail?: string;
    phone_image?: string;
    group_thumbnail?: string;
    thumbnail_local?: string | null;  // Archived local copy (pysaka profile_images), if any
    phone_image_local?: string | null;
    group_thumbnail_local?: string | null;
    dir_name?: string;
    path?: string;  // Full path to member directory from output_dir
}

export interface Member {
    id: number;
    name: string;
    group_id: number;
}

export interface Message {
    id: number;
    timestamp: string; // ISO
    type: 'text' | 'picture' | 'video' | 'voice';
    is_favorite: boolean;
    content: string | null;
    media_file?: string;
    width?: number;  // Media dimensions (for picture/video)
    height?: number;
    media_duration?: number;  // Duration in seconds (for video/voice)
    is_muted?: boolean;  // Whether video has no audio
    _raw_type?: string;
    member_id?: number | string;  // Group chats: author id (0 = the room itself; the endpoint sends a string)
    member_name?: string;  // Group chats: author display name
}

export interface MessagesResponse {
    exported_at: string;
    member: MemberInfo;
    total_messages: number;
    message_type_counts: Record<string, number>;
    messages: Message[];
}

export interface Group {
    id: string;
    name: string;
    dir_name: string;
    group_path: string;  // Full path to group directory from output_dir
    member_count: number;
    is_group_chat: boolean;
    is_active: boolean;
    is_graduated?: boolean;
    thumbnail?: string;
    members: MemberInfo[];
    service?: string;
    last_message_id?: number;
    total_messages?: number;
}

export interface ServiceAuthStatus {
    authenticated: boolean;
    token_expired?: boolean;
    store_unavailable?: boolean;
    app_id?: string;
    storage_type?: string;
    message?: string;
}

export type MultiGroupAuthStatus = Record<string, ServiceAuthStatus>;

/**
 * The body of an OK answer of `POST /api/auth/login`. `stored: false`: the sign-in works now and
 * is held for this run only. An answer without the field counts as stored.
 */
export interface LoginAnswer {
    status: string;
    service: string;
    stored?: boolean;
}

// Blog types - matching backend/api/blogs.py responses
export interface BlogMember {
    id: string;
    name: string;
}

export interface BlogMemberWithThumbnail {
    id: string;
    name: string;
    thumbnail: string | null;  // Local filename or null
}

export interface BlogMembersWithThumbnailsResponse {
    service: string;
    members: BlogMemberWithThumbnail[];
}

export interface BlogMeta {
    id: string;
    title: string;
    published_at: string;  // ISO datetime
    /** Only the day is known: `published_at` holds a Japan calendar day (`blogRowDate`). */
    date_only?: boolean;
    url: string;
    thumbnail: string | null;
    cached: boolean;
}

/** One photo of the member blog gallery (`GET /api/blogs/gallery`), newest first. */
export interface BlogGalleryImage {
    blog_id: string;
    published_at: string;  // ISO datetime
    /** As in `BlogMeta`; sent only when true. */
    date_only?: boolean;
    title: string;
    /** The image's position in its blog. */
    image_index: number;
    /** Media-route URL of the file (`/api/content/media/...`): thumbnails and placeholders. */
    media_url: string;
    /** `/api/blogs/image?...` URL of the full image (the viewer). */
    src: string;
}

export interface BlogGalleryResponse {
    images: BlogGalleryImage[];
}

export interface BlogListResponse {
    member_id: string;
    member_name: string;
    blogs: BlogMeta[];
}

export interface BlogContentResponse {
    meta: {
        id: string;
        member_name: string;
        title: string;
        published_at: string;
        /** As in `BlogMeta`. */
        date_only?: boolean;
        url: string;
    };
    content: {
        html: string;
    };
    images: Array<{
        original_url: string;
        local_path: string | null;
        local_url?: string;
    }>;
}

export interface RecentPost {
    id: string;
    title: string;
    published_at: string;
    /** As in `BlogMeta`. */
    date_only?: boolean;
    url: string;
    thumbnail: string | null;
    member_id: string;
    member_name: string;
}

export interface RecentPostsResponse {
    service: string;
    posts: RecentPost[];
    /** UTC, ISO 8601: until when the group's blog updates rest; null when they do not. */
    resting_until?: string | null;
    /** `busy`, `offline` or `errors`; set together with `resting_until`. */
    resting_kind?: string | null;
}

// Chat background customization types
export interface BackgroundSettings {
    type: 'default' | 'color' | 'image';
    imageData?: string;  // Base64 encoded image
    color: string;
    opacity: number;
}
