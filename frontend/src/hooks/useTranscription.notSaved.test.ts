import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../__tests__/mocks/server';
import { clientLog } from '../utils/clientLog';
import { fetchCachedTranscription, useTranscription } from './useTranscription';

vi.mock('../utils/clientLog', () => ({ clientLog: vi.fn() }));

const PATH = '日向坂46/messages/34 空野 ひかり/58 空野 ひかり';
const transcription = { message_id: 7, media_type: 'voice', language: 'ja', model: 'm', created_at: '', duration_seconds: 1, full_text: 'やあ 🌸', segments: [] };
const unsaved = { ok: true, transcription, detail_code: 'transcript_not_saved' };
const get = (body: object | null) => server.use(http.get('/api/transcription/:service/:id', () =>
    body ? HttpResponse.json(body) : new HttpResponse(null, { status: 404 })));
const post = (body: object) => server.use(http.post('/api/transcription/transcribe', () => HttpResponse.json(body)));
const mount = () => renderHook(() => useTranscription('hinatazaka46', 7, PATH));

describe('useTranscription notSaved (AI-7)', () => {
    beforeEach(() => { vi.mocked(clientLog).mockClear(); });

    it('GET: a transcript that is only in memory shows and is marked', async () => {
        get(unsaved);
        const { result } = mount();
        await waitFor(() => expect(result.current.state).toBe('done'));
        expect(result.current.transcription?.full_text).toBe('やあ 🌸');
        expect(result.current.notSaved).toBe(true);
    });

    it('GET: a saved transcript is passed on unmarked', async () => {
        get({ ok: true, transcription });
        expect(await fetchCachedTranscription('hinatazaka46', 7, PATH)).toEqual(transcription);
        const { result } = mount();
        await waitFor(() => expect(result.current.state).toBe('done'));
        expect(result.current.notSaved).toBe(false);
    });

    it('POST: marked while it cannot be saved, without an error, and unmarked once a later run is saved', async () => {
        get(null);
        post(unsaved);
        const { result } = mount();
        await act(async () => { await result.current.trigger(); });
        expect(result.current).toMatchObject({ state: 'done', notSaved: true, error: null });
        post({ ok: true, transcription });
        await act(async () => { await result.current.retrigger(); });
        expect(result.current).toMatchObject({ state: 'done', notSaved: false });
    });

    it('logs a click that cannot start without the member folder', async () => {
        get(null);
        const { result } = renderHook(() => useTranscription('hinatazaka46', 7, undefined));
        await act(async () => { await result.current.trigger(); });
        expect(clientLog).toHaveBeenCalledWith('chat_load', { outcome: 'transcribe_skipped', reason: 'no_member_path', message_id: 7 });
    });
});
