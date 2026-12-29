// While the backend leaves a group's blog site alone, the feed says so in one quiet line.

/**
 * Why updates rest. `busy`: the site asked for a pause. `offline`: no connection reached the
 * site. `errors`: anything else, local causes included, so its text must not name a cause.
 */
export type BlogRestKind = 'busy' | 'offline' | 'errors';

export interface BlogRest {
    /** Epoch ms. */
    until: number;
    kind: BlogRestKind;
}

/**
 * The rest in an answer of `GET /api/blogs/recent` or in the 502 of `POST /api/blogs/sync`.
 * null: updates do not rest. undefined: the answer does not say. An unknown kind reads as
 * `errors`, the kind whose text claims nothing about the cause.
 */
export function readBlogRest(answer: unknown): BlogRest | null | undefined {
    if (typeof answer !== 'object' || answer === null || !('resting_until' in answer)) return undefined;
    const { resting_until, resting_kind } = answer as { resting_until: unknown; resting_kind?: unknown };
    const until = typeof resting_until === 'string' ? Date.parse(resting_until) : NaN;
    if (Number.isNaN(until)) return null;
    return { until, kind: resting_kind === 'busy' || resting_kind === 'offline' ? resting_kind : 'errors' };
}

/** A failed `POST /api/blogs/sync`, with what its answer said about a rest (`readBlogRest`). */
export class BlogSyncError extends Error {
    readonly rest: BlogRest | null | undefined;

    constructor(status: number, rest: BlogRest | null | undefined) {
        super(`Failed to sync blog metadata: ${status}`);
        this.name = 'BlogSyncError';
        this.rest = rest;
    }
}
