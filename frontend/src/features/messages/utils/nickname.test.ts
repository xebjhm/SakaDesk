import { describe, it, expect } from 'vitest';
import type { Message } from '../../../types';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { applyNickname, isNicknamePlaceholder, replaceNickname, splitNickname } from './nickname';

const msg = (id: number, content: string | null): Message => ({ id, timestamp: '2026-01-01T00:00:00Z', type: 'text', is_favorite: false, content });

describe('applyNickname', () => {
    it('replaces ASCII and fullwidth placeholders', () => {
        const out = applyNickname([msg(1, '%%%さん、ありがとう'), msg(2, '％％％ちゃん🌸')], 'ゆき');
        expect(out.map((m) => m.content)).toEqual(['ゆきさん、ありがとう', 'ゆきちゃん🌸']);
    });

    it('returns the same array when nothing changes', () => {
        const list = [msg(1, 'hello'), msg(2, null)];
        expect(applyNickname(list, 'ゆき')).toBe(list);
        expect(applyNickname(list, undefined)).toBe(list);
    });

    it('inserts the nickname literally (no $ patterns)', () => {
        expect(applyNickname([msg(1, '%%%!')], '$&$1')[0].content).toBe('$&$1!');
    });
});

describe('replaceNickname', () => {
    it('replaces every ASCII and fullwidth placeholder in one string, literally', () => {
        expect(replaceNickname('%%%、おやすみ ％％％', 'ゆき')).toBe('ゆき、おやすみ ゆき');
        expect(replaceNickname('%%%!', '$&')).toBe('$&!');
        expect(replaceNickname('no placeholder', 'ゆき')).toBe('no placeholder');
    });
});

describe('splitNickname', () => {
    it('splits on both placeholder forms, marking each placeholder and dropping empty parts', () => {
        expect(splitNickname('%%%ちゃん🌸 ありがとう、％％％！')).toEqual([
            { text: '%%%', placeholder: true },
            { text: 'ちゃん🌸 ありがとう、', placeholder: false },
            { text: '％％％', placeholder: true },
            { text: '！', placeholder: false },
        ]);
    });

    it('keeps adjacent placeholders apart and returns nothing for an empty text', () => {
        expect(splitNickname('%%%％％％')).toEqual([
            { text: '%%%', placeholder: true },
            { text: '％％％', placeholder: true },
        ]);
        expect(splitNickname('')).toEqual([]);
    });

    it('leaves a text without a placeholder whole (two or four percent signs are not one)', () => {
        expect(splitNickname('100%% 🌙')).toEqual([{ text: '100%% 🌙', placeholder: false }]);
        expect(splitNickname('%%%%')).toEqual([
            { text: '%%%', placeholder: true },
            { text: '%', placeholder: false },
        ]);
    });
});

describe('isNicknamePlaceholder', () => {
    it('is true for a whole placeholder of either form only', () => {
        expect(isNicknamePlaceholder('%%%')).toBe(true);
        expect(isNicknamePlaceholder('％％％')).toBe(true);
        for (const t of ['%', '%%', '%%%%', '％', '%％％', ' %%%', '']) expect(isNicknamePlaceholder(t), t).toBe(false);
    });

    it('splits a literal percent sign beside a placeholder off it', () => {
        expect(splitNickname('100%％％％へ')).toEqual([
            { text: '100%', placeholder: false }, { text: '％％％', placeholder: true }, { text: 'へ', placeholder: false },
        ]);
        expect(splitNickname('％％％%')).toEqual([{ text: '％％％', placeholder: true }, { text: '%', placeholder: false }]);
    });
});

describe('nickname coverage in the chat screen', () => {
    // 0.4.1: Favorites showed raw %%% because MessagesFeature handed the raw
    // list to ConversationMenu. Children that show message text get displayMessages (the menu gets it
    // with the ★ overrides applied: menuMessages, derived from displayMessages).
    it('MessagesFeature never passes the raw message list to a child', () => {
        const src = readFileSync(path.resolve(process.cwd(), 'src/features/messages/MessagesFeature.tsx'), 'utf-8');
        expect(src).not.toMatch(/messages=\{messages\}/);
        expect(src).toMatch(/messages=\{menuMessages\}/);
        expect(src).toMatch(/applyFavoriteOverrides\(displayMessages,/);
    });
});
