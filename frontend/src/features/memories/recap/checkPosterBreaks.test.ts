/** The line-break check's pure helpers (`scripts/check-poster-breaks.mjs`, dev tooling). */
import { describe, it, expect } from 'vitest';
import { BREAK_MARK, compareBreaks, joinTexts, markBreaks, parseArgs, SCALES } from '../../../../scripts/check-poster-breaks.mjs';

describe('check-poster-breaks', () => {
    it('checks every language by default, or the one --lang names, narrowed by --only', () => {
        expect(parseArgs([])).toEqual({ base: 'http://localhost:5173', langs: ['zh-TW', 'en', 'ja', 'zh-CN', 'yue'], only: '' });
        expect(parseArgs(['--base', 'http://127.0.0.1:5191/', '--lang', 'ja', '--only', 'personal-'])).toEqual({
            base: 'http://127.0.0.1:5191', langs: ['ja'], only: 'personal-',
        });
        expect(() => parseArgs(['--lang', 'ko'])).toThrow('--lang is one of zh-TW, en, ja, zh-CN, yue');
        expect(() => parseArgs(['--poster', 'full'])).toThrow('unknown option --poster');
    });

    it('checks at 100 % and 150 % display scaling by default, or at the one --scale names', () => {
        expect(SCALES).toEqual([1, 1.5]);
        expect(parseArgs([]).scale).toBeUndefined();
        expect(parseArgs(['--scale', '1.75']).scale).toBe(1.75);
        expect(() => parseArgs(['--scale', 'big'])).toThrow('--scale is a number from 1 to 4');
        expect(() => parseArgs(['--scale', '0.5'])).toThrow('--scale is a number from 1 to 4');
    });

    it('joins the texts, moving each line start to its offset in the joined text', () => {
        expect(joinTexts([{ text: 'ゆきと', breaks: [] }, { text: '空野 ひかり', breaks: [3] }])).toEqual({ text: 'ゆきと空野 ひかり', breaks: [6] });
    });

    it('marks the line starts of a window of the text', () => {
        const t = { text: 'いちばん多く届いた日', breaks: [6] };
        expect(markBreaks(t)).toBe(`いちばん多く${BREAK_MARK}届いた日`);
        expect(markBreaks(t, 4, 8)).toBe(`多く${BREAK_MARK}届い`);
    });

    it('finds nothing when every line starts at the same place, even across differently split text nodes', () => {
        const live = [{ text: '海辺', breaks: [] }, { text: ' しずく', breaks: [1] }];
        const saved = [{ text: '海辺 しずく', breaks: [3] }];
        expect(compareBreaks(live, saved)).toEqual([]);
    });

    it('names each line start that only one of the two has, with the text around it', () => {
        const live = [{ text: 'いちばん多く届いた日', breaks: [6] }];
        const saved = [{ text: 'いちばん多く届いた日', breaks: [4] }];
        expect(compareBreaks(live, saved)).toEqual([
            { at: 4, live: `いちばん多く${BREAK_MARK}届いた日`, saved: `いちばん${BREAK_MARK}多く届いた日` },
            { at: 6, live: `いちばん多く${BREAK_MARK}届いた日`, saved: `いちばん${BREAK_MARK}多く届いた日` },
        ]);
    });

    it('reports a different text as one difference, since its breaks cannot be compared', () => {
        expect(compareBreaks([{ text: '月丘', breaks: [] }], [{ text: '月丘 みのり', breaks: [] }])).toEqual([
            { at: -1, live: '月丘', saved: '月丘 みのり' },
        ]);
    });
});
