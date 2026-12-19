import { describe, it, expect } from 'vitest';
import { contrastRatio } from './contrast';
import { aurora, brandInk, color, groupAccent, groupTokens, memories, GROUP_IDS } from './tokens';

/** `color-mix(in srgb, a p%, b)` for two `#rrggbb` colours, as a hex string. */
const mix = (a: string, p: number, b: string) => '#' + [1, 3, 5]
    .map((i) => Math.round(parseInt(a.slice(i, i + 2), 16) * p + parseInt(b.slice(i, i + 2), 16) * (1 - p)).toString(16).padStart(2, '0'))
    .join('');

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

    it.each(GROUP_IDS)('%s: the calendar today ring (accent-strong) is at least 3:1 on the paper cell and on the card', (id) => {
        expect(contrastRatio(groupAccent(id).strong, memories.paper)!).toBeGreaterThanOrEqual(3);
        expect(contrastRatio(groupAccent(id).strong, color.surface.card)!).toBeGreaterThanOrEqual(3);
    });

    it('the calendar member dots on a paper cell (text-muted ink) are at least 3:1', () => {
        expect(contrastRatio(color.text.muted, memories.paper)!).toBeGreaterThanOrEqual(3);
    });

    it.each(GROUP_IDS)('%s: text-primary on the full wash tint is at least 4.5:1', (id) => {
        expect(contrastRatio(color.text.primary, groupTokens[id].scale[100])!).toBeGreaterThanOrEqual(4.5);
    });

    it('the light cork card (the cork at 30 % over the white tile, its darkest stop) keeps text-primary and text-secondary at AA', () => {
        const stops = memories.cork.match(/#[0-9a-f]{6}/gi) ?? [];
        const darkest = stops[stops.length - 1];
        const ground = mix(darkest, 0.3, color.surface.card);
        expect(contrastRatio(color.text.primary, ground)!).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(color.text.secondary, ground)!).toBeGreaterThanOrEqual(4.5);
    });

    it('the radio header\'s night band (the night\'s top colour) carries the night ink at AA', () => {
        expect(contrastRatio(memories.nightInk, memories.nightTop)!).toBeGreaterThanOrEqual(4.5);
    });

    it('the night Back: its light icon on the translucent control over the band is at least 4.5:1, at rest and on hover', () => {
        const alpha = (rgba: string) => Number(/,\s*([\d.]+)\)$/.exec(rgba)![1]);
        const rest = mix('#ffffff', alpha(color.viewer.control), memories.nightTop);
        const hover = mix('#ffffff', alpha(color.viewer.controlHover), memories.nightTop);
        expect(contrastRatio(memories.nightInk, rest)!).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(memories.nightInk, hover)!).toBeGreaterThanOrEqual(4.5);
    });

    it('the night ink on every stop of the night ground (read from the token) is at least 4.5:1', () => {
        // The stops as the token draws them: plain colours, and a `color-mix` (its lightest point,
        // the bottom), so a changed stop is checked without rebuilding the gradient here.
        const stops = Array.from(memories.night.matchAll(/(?:color-mix\(in srgb, (#[0-9a-f]{6}) (\d+)%, (#[0-9a-f]{6})\)|(#[0-9a-f]{6})) \d+%/gi))
            .map(([, a, p, b, plain]) => plain ?? mix(a, Number(p) / 100, b));
        expect(stops).toHaveLength(3);
        expect(stops[2]).toBe(mix(aurora.stops[1], 0.12, brandInk[900]));
        for (const stop of stops) expect(contrastRatio(memories.nightInk, stop)!).toBeGreaterThanOrEqual(4.5);
    });
});
