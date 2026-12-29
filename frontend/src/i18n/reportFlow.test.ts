import { describe, it, expect } from 'vitest';
import en from './locales/en.json';
import ja from './locales/ja.json';
import zhCN from './locales/zh-CN.json';
import zhTW from './locales/zh-TW.json';
import yue from './locales/yue.json';

const locales = { en, ja, 'zh-CN': zhCN, 'zh-TW': zhTW, yue } as const;

const texts = (value: unknown): string[] =>
    typeof value === 'string' ? [value] : Object.values(value as Record<string, unknown>).flatMap(texts);

describe('report dialog strings', () => {
    it.each(Object.entries(locales))('%s stays quiet: no empty line, no exclamation mark, never "download"', (_code, locale) => {
        const all = texts(locale.reportFlow);
        expect(all.length).toBeGreaterThan(0);
        for (const text of all) {
            expect(text.trim()).not.toBe('');
            expect(text).not.toMatch(/[!！]|download|ダウンロード|下載|下载/i);
        }
    });

    it.each(Object.entries(locales))('%s names the button it asks to press again', (_code, locale) => {
        expect(locale.reportFlow.expired).toContain(locale.reportFlow.next);
    });

    it.each(Object.entries(locales))('%s names GitHub where nothing is sent and in the notice', (_code, locale) => {
        for (const key of ['notSentHere', 'wayOut', 'github', 'githubNotice', 'githubContent'] as const) {
            expect(locale.reportFlow[key]).toContain('GitHub');
        }
    });

    it('English wording the owner approved', () => {
        expect(en.reportFlow.title).toBe('What would you like to tell us?');
        expect(en.reportFlow.textHint).toBe("You don't need to include what a message says.");
        expect(en.reportFlow.sendNote).toBe('Only what you see here is sent. It reaches the developer and is not published.');
        expect(en.reportFlow.sent).toBe('Thank you. It has reached us.');
        expect(en.reportFlow.notSent).toBe('It may not have gone through just now. What you wrote is still here.');
    });
});
