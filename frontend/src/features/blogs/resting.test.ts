import { describe, it, expect } from 'vitest';
import { http, HttpResponse } from 'msw';
import { server } from '../../__tests__/mocks/server';
import { BlogSyncError, readBlogRest } from './resting';
import { syncBlogMetadata } from './api';

const UNTIL = '2026-12-25T06:00:00+00:00';

describe('readBlogRest', () => {
    it.each(['busy', 'offline', 'errors'])('reads the kind %s', (kind) => {
        expect(readBlogRest({ resting_until: UNTIL, resting_kind: kind })).toEqual({ until: Date.parse(UNTIL), kind });
    });

    it('is null when updates do not rest and undefined when the answer does not say', () => {
        expect(readBlogRest({ resting_until: null, resting_kind: null })).toBeNull();
        expect(readBlogRest({ resting_until: 'soon', resting_kind: 'busy' })).toBeNull();
        expect(readBlogRest({ posts: [] })).toBeUndefined();
        expect(readBlogRest(null)).toBeUndefined();
    });

    it('reads an unknown kind as the one that claims no cause', () => {
        expect(readBlogRest({ resting_until: UNTIL, resting_kind: 'moon' })?.kind).toBe('errors');
    });
});

describe('syncBlogMetadata failure', () => {
    const failure = async () => syncBlogMetadata('hinatazaka46').then(() => null, (e: unknown) => e as BlogSyncError);

    it('carries the rest of the 502 answer', async () => {
        server.use(http.post('/api/blogs/sync', () =>
            HttpResponse.json({ detail: 'Blog sync failed', resting_until: UNTIL, resting_kind: 'busy' }, { status: 502 })));
        const error = await failure();
        expect(error).toBeInstanceOf(BlogSyncError);
        expect(error?.rest).toEqual({ until: Date.parse(UNTIL), kind: 'busy' });
    });

    it('says nothing about a rest when the answer is not JSON', async () => {
        server.use(http.post('/api/blogs/sync', () => new HttpResponse('oops', { status: 500 })));
        const error = await failure();
        expect(error).toBeInstanceOf(BlogSyncError);
        expect(error?.rest).toBeUndefined();
    });
});
