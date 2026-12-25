import { describe, it, expect, vi, afterEach } from 'vitest';
import * as api from './appStateApi';
import { clientLog } from '../../utils/clientLog';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));

const res = (status: number, body: unknown = {}) => ({
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
});

afterEach(() => { vi.unstubAllGlobals(); vi.mocked(clientLog).mockClear(); });

describe('appStateApi non-2xx handling', () => {
    it('rejects a non-2xx read instead of returning the error body as data', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(res(500, { detail: 'db locked' })));
        const err = await api.getAllConversations().catch((e: unknown) => e);
        expect(err).toBeInstanceOf(api.AppStateHttpError);
        expect((err as api.AppStateHttpError).status).toBe(500);
    });

    it.each([
        ['getPrefs', () => api.getPrefs()],
        ['getConversation', () => api.getConversation('日向坂46/messages/34 空野')],
        ['getMigrated', () => api.getMigrated()],
    ])('%s rejects on non-2xx', async (_name, call) => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(res(422, { detail: [] })));
        await expect(call()).rejects.toBeInstanceOf(api.AppStateHttpError);
    });

    it('resolves the parsed body on 2xx', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(res(200, { read_state_a: { value: '1' } })));
        await expect(api.getAllConversations()).resolves.toEqual({ read_state_a: { value: '1' } });
    });

    it('patchConversation rejects on non-2xx and resolves on 2xx', async () => {
        const fetchMock = vi.fn().mockResolvedValueOnce(res(500)).mockResolvedValueOnce(res(204));
        vi.stubGlobal('fetch', fetchMock);
        await expect(api.patchConversation('k', { value: '1' })).rejects.toMatchObject({ status: 500 });
        await expect(api.patchConversation('k', { value: '1' })).resolves.toBeUndefined();
    });

    it('patchTranslations rejects a refused cache write and logs its status, never the text', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(res(500)));
        await expect(api.patchTranslations({ 'translation:message:hinatazaka46:1:en': 'おはよう🌸' }))
            .rejects.toMatchObject({ status: 500 });
        expect(vi.mocked(clientLog).mock.calls).toEqual([
            ['translation_batch_failed', { count: 1, error_code: 500, caller: 'cache_write' }],
        ]);
    });

    it('patchTranslations resolves on 2xx and logs nothing', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(res(204)));
        await expect(api.patchTranslations({ k: 'おはよう🌸' })).resolves.toBeUndefined();
        expect(clientLog).not.toHaveBeenCalled();
    });

    it('the error message carries the status only, never the request path', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(res(500)));
        const err = await api.getConversation('日向坂46/messages/34 空野').catch((e: Error) => e);
        expect(err.message).not.toMatch(/空野|messages/);
        expect(err.name).toBe('AppStateHttpError');
    });
});
