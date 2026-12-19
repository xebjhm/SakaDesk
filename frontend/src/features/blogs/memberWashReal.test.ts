import { describe, it, expect } from 'vitest';
import { memberWashStyle } from './memberWash';
import { getMemberByBlogId, getMemberByName, getMemberPenlightHex } from '../../data/memberData';

// No mock here: a real member from data/members/hinatazaka.json, taken by blog id so no name is written here.
describe('memberWashStyle with real member data', () => {
    it('sets the wash variables to the real member penlight hex colours', () => {
        const name = getMemberByBlogId('12', 'hinatazaka')!.nameKanji;
        const data = getMemberByName(name, 'hinatazaka');
        expect(data).not.toBeNull();
        const [first, second] = getMemberPenlightHex(data!, 'hinatazaka');
        expect(first).toMatch(/^#[0-9a-f]{6}$/i);
        expect(memberWashStyle({ id: '12', name }, 'hinatazaka')).toEqual({
            '--ds-member-wash-1': first,
            '--ds-member-wash-2': second,
        });
    });

    it('finds the same member by blog id when the name does not match', () => {
        expect(memberWashStyle({ id: '12', name: '誰か' }, 'hinatazaka')).toBeDefined();
    });
});
