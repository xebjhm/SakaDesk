import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../../../__tests__/mocks/server';
import type { RecapSentence } from '../api';
import { recapCase } from '../__fixtures__/v8';
import { NO_PHOTO, NO_SENTENCE } from './posterSelect';
import { usePosterChoice } from './usePosterChoice';

vi.mock('../../../../utils/clientLog', () => ({ clientLog: vi.fn() }));
import { clientLog } from '../../../../utils/clientLog';
import { MEMORIES_TIMEOUT_MS } from '../../api';
import { CHOICE_DEBOUNCE_MS } from './usePosterChoice';

describe('usePosterChoice on a poster without the sentence style', () => {
    it('shows nothing and resets without throwing when the lists are empty', () => {
        server.use(http.delete('/api/memories/:service/recap/:year/choice', () => new HttpResponse(null, { status: 204 })));
        const r = recapCase('full_final');
        r.slides = r.slides.filter((x) => x.key !== 'sentence');
        r.poster = { ...r.poster!, sentences: [], photos: [], styles: ['year_map'], chosen: { sentence: false, photo: false } };
        const { result, unmount } = renderHook(() => usePosterChoice({
            recap: r, service: 'hinatazaka46', memberPath: 'svc/58', onRecap: () => {}, appPhoto: NO_PHOTO, onChoiceError: () => {},
        }));
        expect(NO_SENTENCE).toMatchObject({ text: '', message_id: null });
        expect(result.current.shownSentence).toBe(NO_SENTENCE);
        expect(result.current.shownPhoto).toBe(NO_PHOTO);
        act(() => { result.current.reset(); });
        expect(result.current.shownSentence).toBe(NO_SENTENCE);
        expect(result.current.shownPhoto).toBe(NO_PHOTO);
        unmount();
    });
});

describe('usePosterChoice: a store that may be ahead of the payload', () => {
    const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    const failedWrites = () => vi.mocked(clientLog).mock.calls.filter(([e, f]) => e === 'recap_poster' && (f as { phase?: string }).phase === 'choice_failed');

    beforeEach(() => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        vi.mocked(clientLog).mockClear();
    });
    afterEach(() => { vi.useRealTimers(); });

    /** The first PUT never answers (it is aborted or times out); every later one fails with a 503. */
    function firstHangsThenFails() {
        let puts = 0;
        server.use(http.put('/api/memories/:service/recap/:year/choice', () => {
            puts += 1;
            return puts === 1 ? new Promise<Response>(() => {}) : HttpResponse.json({ detail: 'store_unavailable' }, { status: 503 });
        }));
        return () => puts;
    }

    function mount() {
        const recap = recapCase('full_final');
        const onChoiceError = vi.fn();
        const onRecap = vi.fn();
        const hook = renderHook(() => usePosterChoice({
            recap, service: 'hinatazaka46', memberPath: 'svc/58', onRecap, appPhoto: NO_PHOTO, onChoiceError,
        }));
        const [, second, third] = recap.poster!.sentences as RecapSentence[];
        return { ...hook, recap, second, third, onChoiceError, onRecap };
    }

    it('a write aborted by a newer press may still be stored: after the newer one fails, flush says stored', async () => {
        const puts = firstHangsThenFails();
        const { result, second, third, onChoiceError, onRecap, unmount } = mount();
        act(() => { result.current.swapSentence(second); });
        await tick(CHOICE_DEBOUNCE_MS);
        expect(puts()).toBe(1);
        act(() => { result.current.swapSentence(third); });
        await tick(CHOICE_DEBOUNCE_MS);
        expect(puts()).toBe(2);
        await vi.waitFor(() => expect(onChoiceError).toHaveBeenLastCalledWith('failed'));
        // Reverted to the payload; only the newer press's failure is the fan's.
        expect(result.current.hasChoice).toBe(false);
        expect(failedWrites()).toHaveLength(1);
        expect(onRecap).not.toHaveBeenCalled();
        await expect(result.current.flush()).resolves.toBe('stored');
        unmount();
    });

    it('a timed-out write overtaken by a newer press may still be stored: after the newer one fails, flush says stored', async () => {
        const puts = firstHangsThenFails();
        const { result, second, third, onChoiceError, onRecap, unmount } = mount();
        act(() => { result.current.swapSentence(second); });
        await tick(CHOICE_DEBOUNCE_MS);
        await tick(MEMORIES_TIMEOUT_MS - 100);
        // The newer press comes before the first write times out, and is sent after it did.
        act(() => { result.current.swapSentence(third); });
        await tick(100);
        expect(failedWrites()).toHaveLength(0);
        expect(puts()).toBe(1);
        await tick(CHOICE_DEBOUNCE_MS);
        expect(puts()).toBe(2);
        await vi.waitFor(() => expect(onChoiceError).toHaveBeenLastCalledWith('failed'));
        expect(result.current.hasChoice).toBe(false);
        // The overtaken write is neither decided (no refetch) nor the fan's failure.
        expect(failedWrites()).toHaveLength(1);
        expect(vi.mocked(clientLog).mock.calls.some(([, f]) => (f as { phase?: string }).phase === 'choice_decided')).toBe(false);
        expect(onRecap).not.toHaveBeenCalled();
        await expect(result.current.flush()).resolves.toBe('stored');
        unmount();
    });
});

describe('usePosterChoice: a refetched payload without a poster', () => {
    it('hands it up and logs no_poster (the entry then leaves the poster page)', async () => {
        vi.mocked(clientLog).mockClear();
        const recap = recapCase('full_final');
        const gone = { ...recapCase('full_final'), poster: null };
        server.use(
            http.put('/api/memories/:service/recap/:year/choice', () => new HttpResponse(null, { status: 204 })),
            http.get('/api/memories/:service/recap/:year', () => HttpResponse.json(gone)),
        );
        const onRecap = vi.fn();
        const { result, unmount } = renderHook(() => usePosterChoice({
            recap, service: 'hinatazaka46', memberPath: 'svc/58', onRecap, appPhoto: NO_PHOTO, onChoiceError: () => {},
        }));
        act(() => { result.current.swapSentence(recap.poster!.sentences[1] as RecapSentence); });
        await vi.waitFor(() => expect(onRecap).toHaveBeenCalledTimes(1));
        expect(onRecap.mock.calls[0][0].poster).toBeNull();
        expect(vi.mocked(clientLog).mock.calls.filter(([, f]) => (f as { phase?: string }).phase === 'no_poster'))
            .toEqual([['recap_poster', { phase: 'no_poster', member_id: '58' }]]);
        unmount();
    });
});
