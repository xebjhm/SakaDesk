import { describe, it, expect } from 'vitest';
import { SLOPE_GROUPS, walksTheSlope } from './slopeGroups';

describe('slopeGroups', () => {
    it('names the three 坂 groups', () => {
        expect([...SLOPE_GROUPS]).toEqual(['nogizaka', 'sakurazaka', 'hinatazaka']);
    });

    it.each([['nogizaka46', true], ['sakurazaka46', true], ['hinatazaka46', true], ['yodel', false], ['', false]])('%s walks the slope: %s', (service, slope) => {
        expect(walksTheSlope(service)).toBe(slope);
    });
});
