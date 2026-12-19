import { describe, it, expect } from 'vitest';
import { memoryMessage } from '../__fixtures__/memories';
import { messageName, nameFromRoom } from './nameFromRoom';

describe('messageName', () => {
    it("prefers the payload's name, then a known name, then the room dir", () => {
        const m = memoryMessage({ room: 'messages/34 空野 ひかり/12 空野 ひかり' });
        expect(messageName({ ...m, name: '空野 ひかり（新）' }, '別の名前')).toBe('空野 ひかり（新）');
        expect(messageName(m, '空野 ひかり')).toBe('空野 ひかり');
        expect(messageName(m)).toBe('空野 ひかり');
        expect(nameFromRoom('messages/1 海辺 しずく/40 海辺 しずく')).toBe('海辺 しずく');
    });
});
