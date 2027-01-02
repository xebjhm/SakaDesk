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
        expect(locale.reportFlow.attachUnavailableSettings).toContain(locale.reportFlow.next);
    });

    it.each(Object.entries(locales))('%s names GitHub where nothing is sent and in the notice', (_code, locale) => {
        for (const key of ['notSentHere', 'wayOut', 'github', 'githubNotice', 'githubContent'] as const) {
            expect(locale.reportFlow[key]).toContain('GitHub');
        }
    });

    it.each(Object.entries(locales))('%s has every line about the diagnostics', (_code, locale) => {
        for (const key of ['attach', 'attachHint', 'attached', 'attachedOmitted', 'attachUnavailable', 'attachUnavailableSettings', 'githubNoAttachment', 'whatIsAdded', 'nothingAdded'] as const) {
            expect(locale.reportFlow[key]).toBeTruthy();
        }
        expect(locale.reportFlow.attachedOmitted).toContain('{{count, number}}');
        expect(locale.reportFlow.githubNoAttachment).toContain('GitHub');
    });

    /** What is taken out, in the order every locale names it: sign-in, message text, nickname, folder paths. */
    const TAKEN_OUT = {
        en: ['Sign-in details', 'message text', 'nickname', 'folder paths'],
        ja: ['ログイン情報', 'メッセージの本文', 'ニックネーム', 'フォルダーのパス'],
        'zh-TW': ['登入資訊', '訊息內文', '暱稱', '資料夾路徑'],
        'zh-CN': ['登录信息', '消息正文', '昵称', '文件夹路径'],
        yue: ['登入資料', '訊息內文', '暱稱', '資料夾路徑'],
    } as const;

    it.each(Object.entries(TAKEN_OUT))('%s says that these four are taken out of the diagnostics, and that names can remain', (code, items) => {
        const line = locales[code as keyof typeof locales].reportFlow.whatIsAdded;
        const [, removed, remaining, ...more] = line.split(/[.。]\s*/).filter(Boolean);
        expect(more).toEqual([]);
        let rest: string = removed;
        for (const item of items) {
            expect(rest).toContain(item);
            rest = rest.slice(rest.indexOf(item) + item.length);
        }
        expect(remaining).toMatch(/Names of members and groups can remain|メンバー名とグループ名は、残っていることがあります|成員和團體的名字可能|成员和团体的名字可能|成員同團體嘅名可能/);
        // So nothing may say that no personal detail does.
        expect(line).not.toMatch(/personal|private|anonym|個人|个人|匿名|プライ|隱私|隐私|私隱/i);
    });

    it('English wording the owner approved', () => {
        expect(en.reportFlow.title).toBe('What would you like to tell us?');
        expect(en.reportFlow.textHint).toBe("You don't need to include what a message says.");
        expect(en.reportFlow.sendNote).toBe('Only what you see here is sent. It reaches the developer and is not published.');
        expect(en.reportFlow.sent).toBe('Thank you. It has reached us.');
        expect(en.reportFlow.notSent).toBe('It may not have gone through just now. What you wrote is still here.');
    });
});
