import { describe, it, expect, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../../../__tests__/mocks/server';
import { recapCase } from '../__fixtures__/v8';
import { NO_PHOTO, NO_SENTENCE } from './posterSelect';
import { usePosterChoice } from './usePosterChoice';

vi.mock('../../../../utils/clientLog', () => ({ clientLog: vi.fn() }));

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
