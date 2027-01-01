import { describe, it, expect } from 'vitest';
import en from './locales/en.json';
import ja from './locales/ja.json';
import zhCN from './locales/zh-CN.json';
import zhTW from './locales/zh-TW.json';
import yue from './locales/yue.json';

const locales = { en, ja, 'zh-CN': zhCN, 'zh-TW': zhTW, yue } as const;

/** Every string under `node` as [dotted key, text]. */
const strings = (node: unknown, prefix: string): [string, string][] =>
    typeof node === 'string'
        ? [[prefix, node]]
        : Object.entries(node as Record<string, unknown>).flatMap(([k, v]) => strings(v, `${prefix}.${k}`));

describe('what the first sync is said to need', () => {
    /** An amount of time or data in digits, full-width ones too. Amounts in words still need a reader. */
    const AMOUNT = /[\d０-９]+\s*(?:個|个)?\s*(?:[KMGT]B|秒|分|時間|小時|小时|鐘|日|天|seconds?|secs?|min(?:ute)?s?|hours?|hrs?|days?)/i;

    it.each(['5–15 GB', '2 TB', '30 分鐘', '2 個小時', '2 個鐘', '３０分', '30 mins', '2 hrs', '45 seconds', '3 天', '2 days'])('the check finds "%s"', (text) => {
        expect(text).toMatch(AMOUNT);
    });

    it.each(Object.entries(locales))('%s states no duration and no size that nobody measured', (_code, data) => {
        for (const [key, text] of [...strings(data.setup, 'setup'), ...strings(data.sync, 'sync')]) {
            expect(text, key).not.toMatch(AMOUNT);
        }
    });

    it.each(Object.entries(locales))('%s speaks of the tray only where closing leads there', (_code, data) => {
        const TRAY = /tray|トレイ|系統匣|系统托盘/;
        expect(data.setup.before.background).toMatch(TRAY);
        expect(data.sync.mediaInTray).toMatch(TRAY);
        for (const text of [data.setup.before.backgroundKeepOpen, data.sync.mediaKeepOpen, data.sync.downloadingMedia, data.sync.mediaKeepRunning]) {
            expect(text).not.toMatch(TRAY);
        }
    });

    it.each(Object.entries(locales))('%s calls the blog option by its Settings name', (_code, data) => {
        const name = data.settings.blogFullBackup;
        expect(data.setup.downloadBlogsOffline).toBe(name);
        expect(data.setup.before.depends).toContain(name);
        expect(data.setup.before.dependsSignedOut).toContain(name);
    });

    it.each(['zh-TW', 'zh-CN', 'yue'] as const)('%s has no technical words for messages and sign-ins in this flow', (code) => {
        const data = locales[code];
        for (const [key, text] of [...strings(data.setup, 'setup'), ...strings(data.sync, 'sync'), ...strings(data.login, 'login')]) {
            expect(text, key).not.toMatch(/中繼資料|元数据|工作階段|会话|Session/);
        }
    });
});
