/**
 * Whole-file key parity: the five locale files hold exactly the same keys, every key and every
 * nested key, so no string is missing in one language. The feature-specific locale tests check
 * the wording of their own keys; this one checks that nothing anywhere is left out.
 */
import { describe, it, expect } from 'vitest';
import en from './locales/en.json';
import ja from './locales/ja.json';
import zhCN from './locales/zh-CN.json';
import zhTW from './locales/zh-TW.json';
import yue from './locales/yue.json';

const locales: Record<string, unknown> = { en, ja, 'zh-TW': zhTW, 'zh-CN': zhCN, yue };

/** Every leaf key as a dotted path (array items by index), so nested keys count one by one. */
function leafKeys(value: unknown, prefix = ''): string[] {
    if (value !== null && typeof value === 'object') {
        return Object.entries(value as Record<string, unknown>).flatMap(([k, v]) =>
            leafKeys(v, prefix ? `${prefix}.${k}` : k),
        );
    }
    return [prefix];
}

/**
 * A plural form folded into its base key. i18next looks a counted key up as `key_<category>`
 * and then as `key`; English has the categories `one` and `other`, the four CJK locales only
 * `other`, so `count_one` + `count_other` in English and `count` in Japanese are the same key.
 */
const PLURAL = /_(zero|one|two|few|many|other)$/;
const baseKey = (key: string) => key.replace(PLURAL, '');

/** For each locale, the keys some other locale has and it lacks (empty when all match). */
function missingKeys(files: Record<string, unknown>): Record<string, string[]> {
    const sets = Object.fromEntries(
        Object.entries(files).map(([name, data]) => [name, new Set(leafKeys(data).map(baseKey))]),
    );
    const all = new Set(Object.values(sets).flatMap((s) => [...s]));
    const out: Record<string, string[]> = {};
    for (const [name, keys] of Object.entries(sets)) {
        const lacking = [...all].filter((k) => !keys.has(k)).sort();
        if (lacking.length > 0) out[name] = lacking;
    }
    return out;
}

describe('locale key parity (whole files)', () => {
    it('all five locale files hold exactly the same keys', () => {
        expect(Object.keys(locales).sort()).toEqual(['en', 'ja', 'yue', 'zh-CN', 'zh-TW']);
        expect(leafKeys(en).length).toBeGreaterThan(1000);
        // On failure the diff names each locale and the keys it lacks.
        expect(missingKeys(locales)).toEqual({});
    });

    it('names the missing nested key and the locale that lacks it', () => {
        const files = {
            en: { a: { b: 'x', c: 'y' }, d: ['p', 'q'] },
            ja: { a: { b: 'ｘ' }, d: ['ぴ', 'きゅ'] },
            yue: { a: { b: '🌙', c: '月' }, d: ['p'] },
        };
        expect(missingKeys(files)).toEqual({ ja: ['a.c'], yue: ['d.1'] });
    });

    it('folds plural forms into their base key', () => {
        const files = {
            en: { n: { count_one: '{{count}} day', count_other: '{{count}} days' }, m_other: 'x' },
            ja: { n: { count: '{{count}} 日' }, m_other: 'ｘ' },
            'zh-TW': { n: { count_other: '{{count}} 天' } },
        };
        expect(missingKeys(files)).toEqual({ 'zh-TW': ['m'] });
    });
});
