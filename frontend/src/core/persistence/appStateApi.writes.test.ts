import { describe, it, expect, vi, afterEach } from 'vitest';
import * as api from './appStateApi';

afterEach(() => vi.unstubAllGlobals());

const answer = (status: number) =>
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: status < 300, status } as Response));

describe('prefs writes read the HTTP status', () => {
  it.each([
    ['patchPrefs', () => api.patchPrefs({ language: 'ja' })],
    ['patchPrefsBeacon', () => api.patchPrefsBeacon({ language: 'ja' })],
    ['postMigrate', () => api.postMigrate({ prefs: {} })],
  ])('%s rejects on non-2xx and resolves on 2xx', async (_name, call) => {
    answer(500);
    await expect(call()).rejects.toMatchObject({ name: 'AppStateHttpError', status: 500 });
    answer(204);
    await expect(call()).resolves.toBeUndefined();
  });
});
