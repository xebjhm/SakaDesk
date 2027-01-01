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
    it.each(Object.entries(locales))('%s states no duration and no size that nobody measured', (_code, data) => {
        for (const [key, text] of [...strings(data.setup, 'setup'), ...strings(data.sync, 'sync')]) {
            expect(text, key).not.toMatch(/\d+\s*(GB|MB|分鐘|分钟|分|minutes?|時間|小時|小时|hours?)/i);
        }
    });

    it.each(Object.entries(locales))('%s does not ask to keep the window open while files are saved', (_code, data) => {
        expect(data.sync.downloadingMedia).toMatch(/tray|トレイ|系統匣|系统托盘/);
        expect(data.sync.downloadingMedia).not.toMatch(/do not close|閉じないで|請勿關閉|请勿关闭|唔好閂/);
    });

    it.each(['zh-TW', 'zh-CN', 'yue'] as const)('%s has no technical words for messages and sign-ins in this flow', (code) => {
        const data = locales[code];
        for (const [key, text] of [...strings(data.setup, 'setup'), ...strings(data.sync, 'sync'), ...strings(data.login, 'login')]) {
            expect(text, key).not.toMatch(/中繼資料|元数据|工作階段|会话|Session/);
        }
    });
});
