import { describe, it, expect } from 'vitest';
import { dayPeople, roomName } from './people';
import { SORANO, UMIBE, dayMessage } from './__fixtures__';

describe('day people', () => {
    it('reads her name from the room folder', () => {
        expect(roomName('messages/34 空野 ひかり/58 空野 ひかり')).toBe('空野 ひかり');
    });

    it('groups a person’s rooms by the backend person key, in member order', () => {
        const older = dayMessage(SORANO, { id: 7, room: 'messages/12 空野ひかり（ひらがな）/3 空野ひかり' });
        const people = dayPeople([SORANO, UMIBE], [dayMessage(UMIBE, { id: 1 }), older, dayMessage(SORANO, { id: 8 })]);
        expect(people.map((p) => p.name)).toEqual(['空野 ひかり', '海辺 しずく']);
        expect(people[0].messages.map((m) => m.id)).toEqual([7, 8]);
    });

    it('keeps a message from an unknown person under her room name', () => {
        const stray = dayMessage({ ...UMIBE, person_key: 'x|y' }, { id: 3, room: 'messages/9 天野 ゆずは/9 天野 ゆずは' });
        expect(dayPeople([SORANO], [stray]).map((p) => p.name)).toEqual(['天野 ゆずは']);
    });

    it('trusts the key, never the name: two keys with the same room name stay two people', () => {
        const twin = { ...SORANO, person_key: 'hinatazaka46|messages/99 空野 ひかり/99 空野 ひかり' };
        const people = dayPeople([SORANO, twin], [dayMessage(SORANO, { id: 1 }), dayMessage(twin, { id: 2 })]);
        expect(people).toHaveLength(2);
        expect(people.map((p) => p.messages.map((m) => m.id))).toEqual([[1], [2]]);
    });

    it('drops members without a message that day', () => {
        expect(dayPeople([SORANO, UMIBE], [dayMessage(UMIBE)]).map((p) => p.key)).toEqual([UMIBE.person_key]);
    });
});
