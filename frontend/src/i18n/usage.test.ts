import { describe, it, expect } from 'vitest';
import en from './locales/en.json';
import ja from './locales/ja.json';
import zhCN from './locales/zh-CN.json';
import zhTW from './locales/zh-TW.json';
import yue from './locales/yue.json';

const locales = { en, ja, 'zh-CN': zhCN, 'zh-TW': zhTW, yue } as const;

const texts = (value: unknown): string[] =>
    typeof value === 'string' ? [value] : Object.values(value as Record<string, unknown>).flatMap(texts);

describe('app usage strings', () => {
    it.each(Object.entries(locales))('%s is quiet and never says "anonymous", fans or statistics', (_code, locale) => {
        for (const text of texts(locale.usage)) {
            expect(text.trim()).not.toBe('');
            expect(text).not.toMatch(/[!！]|anonym|匿名|\bfans?\b|ファン|粉[絲丝]|statistic|統計|统计/i);
        }
    });

    it.each(Object.entries(locales))('%s has the same keys as English', (_code, locale) => {
        expect(Object.keys(locale.usage).sort()).toEqual(Object.keys(en.usage).sort());
        expect(Object.keys(locale.usage.problem).sort()).toEqual(Object.keys(en.usage.problem).sort());
        expect(locale.settings.tabPrivacy).toBeTruthy();
    });

    it.each(Object.entries(locales))('%s names both ends of a week', (_code, locale) => {
        expect(locale.usage.weekRange).toContain('{{from}}');
        expect(locale.usage.weekRange).toContain('{{to}}');
    });
});
