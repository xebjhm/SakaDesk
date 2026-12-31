import { describe, it, expect, vi, afterEach } from 'vitest';
import { matchLanguage } from './index';

describe('matchLanguage (the first start follows the system language)', () => {
    it.each([
        ['zh-TW', 'zh-TW'], ['zh-tw', 'zh-TW'], ['zh-Hant', 'zh-TW'], ['zh-Hant-TW', 'zh-TW'], ['zh-Hant-HK', 'zh-TW'], ['zh-MO', 'zh-TW'],
        ['zh-HK', 'yue'], ['yue', 'yue'], ['yue-HK', 'yue'], ['yue-Hant-HK', 'yue'],
        ['zh-CN', 'zh-CN'], ['zh-SG', 'zh-CN'], ['zh-Hans', 'zh-CN'], ['zh-Hans-CN', 'zh-CN'], ['zh-Hans-HK', 'zh-CN'], ['zh', 'zh-CN'],
        ['en', 'en'], ['en-US', 'en'], ['ja', 'ja'], ['ja-JP', 'ja'],
    ])('%s starts in %s', (tag, expected) => {
        expect(matchLanguage(tag)).toBe(expected);
    });

    it.each(['ko-KR', 'fr', ''])('knows no match for "%s" (the caller falls back to English)', (tag) => {
        expect(matchLanguage(tag)).toBeUndefined();
    });
});

describe('the language at start-up', () => {
    afterEach(() => { vi.restoreAllMocks(); vi.resetModules(); });

    const start = async (tag: string) => {
        vi.spyOn(navigator, 'language', 'get').mockReturnValue(tag);
        vi.resetModules();
        return (await import('./index')).default;
    };

    it('is Traditional Chinese on a Traditional Chinese system', async () => {
        expect((await start('zh-TW')).language).toBe('zh-TW');
    });

    it('is English for a language the app does not have', async () => {
        expect((await start('ko-KR')).language).toBe('en');
    });

    it('gives way to the stored choice', async () => {
        const i18n = await start('zh-TW');
        const { persisted } = await import('../core/persistence/persisted');
        vi.spyOn(persisted, 'getPref').mockReturnValue('ja');
        const { applyStartupLanguage } = await import('../shell/language');
        await applyStartupLanguage();
        expect(i18n.language).toBe('ja');
    });
});
