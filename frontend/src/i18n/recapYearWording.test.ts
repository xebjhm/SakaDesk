/**
 * The year recap can be opened for any year the fan has data for, so no recap string may say
 * "this year": the four CJK locales never say 今年 (they say 這一年 / 这一年 / 呢一年 / この一年),
 * and English never says "this year" (it says "over the year" / "the year's").
 */
import { describe, it, expect } from 'vitest';
import en from './locales/en.json';
import ja from './locales/ja.json';
import zhCN from './locales/zh-CN.json';
import zhTW from './locales/zh-TW.json';
import yue from './locales/yue.json';

/** Each locale with the words for "this year" its recap strings must not use. */
const locales: Record<string, { data: unknown; thisYear: RegExp; word: string }> = {
    'zh-TW': { data: zhTW, thisYear: /今年/, word: '今年' },
    'zh-CN': { data: zhCN, thisYear: /今年/, word: '今年' },
    yue: { data: yue, thisYear: /今年/, word: '今年' },
    ja: { data: ja, thisYear: /今年/, word: '今年' },
    en: { data: en, thisYear: /\bthis year\b/i, word: '"this year"' },
};

/** Every leaf under `recap` as [dotted path, string value]. */
function leaves(value: unknown, prefix: string): Array<[string, string]> {
    if (typeof value === 'string') return [[prefix, value]];
    if (value !== null && typeof value === 'object') {
        return Object.entries(value as Record<string, unknown>).flatMap(([k, v]) =>
            leaves(v, `${prefix}.${k}`),
        );
    }
    return [];
}

describe('recap year wording', () => {
    for (const [name, { data, thisYear, word }] of Object.entries(locales)) {
        it(`${name}: no recap.* string says ${word}`, () => {
            const recap = (data as Record<string, unknown>).recap;
            const all = leaves(recap, 'recap');
            // the walk found the namespace: an empty walk would pass vacuously
            expect(all.length).toBeGreaterThan(100);
            const bad = all
                .filter(([, text]) => thisYear.test(text))
                .map(([key]) => key);
            expect(bad).toEqual([]);
        });
    }
});
