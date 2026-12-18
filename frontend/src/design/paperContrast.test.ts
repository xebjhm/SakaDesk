import { describe, it, expect } from 'vitest';
import { contrastRatio } from './contrast';
import { color, groupAccent, groupTokens, memories, GROUP_IDS } from './tokens';

// DESIGN_SYSTEM "Memories paper": AA on the paper and on the wash's strongest point (the group's
// step-100 tint at the upper right corner).
describe('memories paper contrast', () => {
    it.each(['primary', 'secondary', 'muted'] as const)('text-%s on paper is at least 4.5:1', (role) => {
        expect(contrastRatio(color.text[role], memories.paper)!).toBeGreaterThanOrEqual(4.5);
    });

    it.each(GROUP_IDS)('%s: text-secondary on the full wash tint is at least 4.5:1', (id) => {
        expect(contrastRatio(color.text.secondary, groupTokens[id].scale[100])!).toBeGreaterThanOrEqual(4.5);
    });

    it.each(GROUP_IDS)('%s: the accent-strong eyebrow on paper is at least 4.5:1', (id) => {
        expect(contrastRatio(groupAccent(id).strong, memories.paper)!).toBeGreaterThanOrEqual(4.5);
    });

    it.each(GROUP_IDS)('%s: an accent-strong figure (large text) on the full wash tint is at least 3:1', (id) => {
        expect(contrastRatio(groupAccent(id).strong, groupTokens[id].scale[100])!).toBeGreaterThanOrEqual(3);
    });
});
