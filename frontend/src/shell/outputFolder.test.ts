import { describe, it, expect, vi, afterEach } from 'vitest';
import en from '../i18n/locales/en.json';
import { clientLog } from '../utils/clientLog';
import { OUTPUT_DIR_ERROR_CODES, missingFolderErrorKey, outputDirErrorKey, pickOutputFolder, saveErrorKey, setupFolderErrorKey, shortenPath } from './outputFolder';

vi.mock('../utils/clientLog', async (orig) => ({ ...(await orig<typeof import('../utils/clientLog')>()), clientLog: vi.fn() }));
afterEach(() => { vi.unstubAllGlobals(); vi.mocked(clientLog).mockClear(); });

const reply = (ok: boolean, body: unknown) => vi.fn().mockResolvedValue({ ok, status: ok ? 200 : 500, json: async () => body });

describe('outputDirErrorKey', () => {
    it.each(OUTPUT_DIR_ERROR_CODES)('maps %s to its string', (code) => {
        expect(outputDirErrorKey(code)).toBe(`settings.outputDirError.${code}`);
    });

    it.each([undefined, null, 5, 'C:\\Users\\x', 'toString'])('maps anything else (%s) to the generic failure', (code) => {
        expect(outputDirErrorKey(code)).toBe('settings.outputDirError.failed');
    });
});

describe('pickOutputFolder', () => {
    it('returns the folder the picker chose', async () => {
        const fetchMock = reply(true, { path: 'D:\\データ' });
        vi.stubGlobal('fetch', fetchMock);
        await expect(pickOutputFolder()).resolves.toEqual({ path: 'D:\\データ', errorKey: null });
        expect(fetchMock).toHaveBeenCalledWith('/api/settings/select-folder', { method: 'POST' });
    });

    it('a cancel is neither a folder nor an error', async () => {
        vi.stubGlobal('fetch', reply(true, { path: null }));
        await expect(pickOutputFolder()).resolves.toEqual({ path: null, errorKey: null });
    });

    it('a refused folder gives its reason', async () => {
        vi.stubGlobal('fetch', reply(true, { path: null, error: 'network' }));
        await expect(pickOutputFolder()).resolves.toEqual({ path: null, errorKey: 'settings.outputDirError.network' });
    });

    it('a failed request or a network error is the generic failure', async () => {
        vi.stubGlobal('fetch', reply(false, { detail: 'nope' }));
        await expect(pickOutputFolder()).resolves.toEqual({ path: null, errorKey: 'settings.outputDirError.failed' });
        expect(clientLog).toHaveBeenLastCalledWith('output_folder_pick_failed', { reason: 'http_500' });
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));
        await expect(pickOutputFolder()).resolves.toEqual({ path: null, errorKey: 'settings.outputDirError.failed' });
        expect(clientLog).toHaveBeenLastCalledWith('output_folder_pick_failed', { error_type: 'typeerror' });
    });
});

describe('saveErrorKey', () => {
    it('names the reason the backend refused the folder', async () => {
        const res = { json: async () => ({ detail: { code: 'output_dir_rejected', reason: 'not_picked' } }) };
        await expect(saveErrorKey(res)).resolves.toBe('settings.outputDirError.not_picked');
    });

    it('is the generic save failure for anything else', async () => {
        await expect(saveErrorKey({ json: async () => ({ detail: 'pinned failure' }) })).resolves.toBe('settings.saveFailed');
        await expect(saveErrorKey({ json: async () => { throw new SyntaxError('not json'); } })).resolves.toBe('settings.saveFailed');
    });
});

describe('shortenPath', () => {
    it('leaves a short path as it is', () => {
        expect(shortenPath('E:\\バックアップ🌸')).toBe('E:\\バックアップ🌸');
    });

    it('takes out the middle of a long one, never half a character', () => {
        const short = shortenPath(`E:\\${'🌸'.repeat(60)}\\SakaDesk`);
        expect(Array.from(short)).toHaveLength(48);
        expect(short).toMatch(/^E:\\🌸+…🌸+\\SakaDesk$/u);
    });
});

describe('setupFolderErrorKey', () => {
    it("prefers the folder's own key, falls back to the generic save failure, never to another reason", () => {
        expect(setupFolderErrorKey('settings.outputDirError.root', 'settings.saveFailed')).toBe('settings.outputDirError.root');
        expect(setupFolderErrorKey(null, 'settings.saveFailed')).toBe('settings.saveFailed');
        expect(setupFolderErrorKey(null, 'settings.somethingElse')).toBeNull();
        expect(setupFolderErrorKey(null, null)).toBeNull();
    });
});

describe('missingFolderErrorKey', () => {
    it('has its own text where the Settings one names Browse, and keeps every other key', () => {
        expect(missingFolderErrorKey('settings.outputDirError.busy')).toBe('folderMissing.pickError.busy');
        expect(missingFolderErrorKey('settings.outputDirError.root')).toBe('settings.outputDirError.root');
        expect(missingFolderErrorKey('settings.saveFailed')).toBe('settings.saveFailed');
    });

    it('covers every English text that names Browse', () => {
        for (const [code, text] of Object.entries(en.settings.outputDirError)) {
            const key = `settings.outputDirError.${code}`;
            expect(missingFolderErrorKey(key) !== key, code).toBe(text.includes('Browse'));
        }
    });
});
