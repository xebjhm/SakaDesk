/**
 * The year recap can be opened for any year the fan has data for, so no recap string in the
 * four CJK locales may say 今年 ("this year"); they say 這一年 / 这一年 / 呢一年 / この一年.
 */
import { describe, it, expect } from 'vitest';
import ja from './locales/ja.json';
import zhCN from './locales/zh-CN.json';
import zhTW from './locales/zh-TW.json';
import yue from './locales/yue.json';

const locales: Record<string, unknown> = { 'zh-TW': zhTW, 'zh-CN': zhCN, yue, ja };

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
    for (const [name, data] of Object.entries(locales)) {
        it(`${name}: no recap.* string says 今年`, () => {
            const recap = (data as Record<string, unknown>).recap;
            const all = leaves(recap, 'recap');
            // the walk found the namespace: an empty walk would pass vacuously
            expect(all.length).toBeGreaterThan(100);
            const bad = all
                .filter(([, text]) => text.includes('今年'))
                .map(([key]) => key);
            expect(bad).toEqual([]);
        });
    }
});
