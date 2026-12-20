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
 * `other`, so `count` + `count_other` in English and `count` in Japanese are the same key.
 * Folding alone would hide a broken set; `brokenPlurals` below checks each set on its own.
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

/**
 * Each locale's broken plural sets, by its own CLDR categories (`Intl.PluralRules`): a suffix the
 * locale does not use (`count_one` in Japanese), a `_one` without its `_other`, or (where `one`
 * is a category) an `_other` with neither `_one` nor the bare key that i18next falls back to.
 */
function brokenPlurals(files: Record<string, unknown>): Record<string, string[]> {
    const out: Record<string, string[]> = {};
    for (const [name, data] of Object.entries(files)) {
        const keys = new Set(leafKeys(data));
        const categories = new Set<string>(new Intl.PluralRules(name).resolvedOptions().pluralCategories);
        const bad: string[] = [];
        for (const key of keys) {
            const m = PLURAL.exec(key);
            if (!m) continue;
            const base = key.slice(0, m.index);
            const suffix = m[1];
            if (!categories.has(suffix)) bad.push(`${key}: "${suffix}" is not a plural category of ${name}`);
            else if (suffix === 'one' && !keys.has(`${base}_other`)) bad.push(`${key}: no ${base}_other`);
            else if (suffix === 'other' && categories.has('one') && !keys.has(`${base}_one`) && !keys.has(base)) {
                bad.push(`${key}: no ${base}_one or ${base}`);
            }
        }
        if (bad.length > 0) out[name] = bad.sort();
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

    it('every plural set is whole in its own locale', () => {
        // On failure the diff names each locale and its broken keys.
        expect(brokenPlurals(locales)).toEqual({});
    });

    it('names a plural set that lost a form', () => {
        const files = {
            en: {
                ok: '{{count}} day', ok_other: '{{count}} days',
                pair_one: '{{count}} day', pair_other: '{{count}} days',
                lone_one: '{{count}} day',
                orphan_other: '{{count}} days',
            },
            ja: { ok_other: '{{count}} 日', stray_one: '{{count}} 日' },
        };
        expect(brokenPlurals(files)).toEqual({
            en: ['lone_one: no lone_other', 'orphan_other: no orphan_one or orphan'],
            ja: ['stray_one: "one" is not a plural category of ja'],
        });
    });
});
