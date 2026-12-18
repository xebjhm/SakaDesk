import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const css = readFileSync(resolve(__dirname, '../index.css'), 'utf-8');
const block = (() => {
    const start = css.indexOf('@media (forced-colors: active)');
    return start === -1 ? '' : css.slice(start);
})();

describe('forced colours (UI health #6)', () => {
    it('has one forced-colours block', () => {
        expect(css.match(/@media \(forced-colors: active\)/g)).toHaveLength(1);
    });

    it.each([
        '[role="switch"]',
        '[role="switch"][aria-checked="true"]',
        '[aria-pressed="true"]',
        '[aria-current="page"]',
        '[aria-current="true"]',
        '[aria-current="step"]',
        '[aria-current="location"]',
        '[aria-current="date"]',
        '[aria-current="time"]',
        '[aria-selected="true"]',
        '.shadow-card',
        // A primary button's edge is its gradient and glow, both dropped: the hairline keeps it.
        '.shadow-accent-glow',
        '[role="dialog"]:not([data-surface="dark"] *)',
        '::-webkit-scrollbar-thumb',
        '::-webkit-scrollbar-thumb:hover',
        '[data-surface="dark"] ::-webkit-scrollbar-thumb',
        '.sd-call-overlay ::-webkit-scrollbar-thumb:hover',
        '[data-ghost-button]',
        '[data-recap-progress] > [data-state]',
        '[data-recap-progress] > [data-state] > *',
        '[data-recap-progress] > [data-state="current"] > *',
    ])('styles %s', (selector) => {
        expect(block).toContain(selector);
    });

    it('draws the switch edge as an inset outline, not a border, so the thumb stays centred', () => {
        expect(block).not.toMatch(/\[role="switch"\]\s*\{[^}]*\bborder\b/);
        expect(block).toMatch(/\[role="switch"\]\s*\{[^}]*outline: 1px solid ButtonText;[^}]*outline-offset: -1px/);
    });

    it('draws selection inside the edge, so it differs from the outside focus ring', () => {
        const rule = block.match(/\[aria-pressed="true"\],[^{]*\{([^}]*)\}/)?.[1] ?? '';
        expect(rule).toContain('outline: 2px solid Highlight;');
        expect(rule).toContain('outline-offset: -2px;');
    });

    it('draws the ghost button with the shadow surfaces\' hairline', () => {
        const rule = block.match(/\.shadow-sheet,[^{]*\{([^}]*)\}/);
        expect(rule?.[0]).toContain('[data-ghost-button]');
        expect(rule?.[1]).toContain('outline: 1px solid CanvasText;');
    });

    it('tells the recap progress apart by system colours: track, done and current', () => {
        const colour = (selector: string) => block.match(new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`))?.[1] ?? '';
        expect(colour('[data-recap-progress] > [data-state]')).toContain('background-color: GrayText;');
        expect(colour('[data-recap-progress] > [data-state] > *')).toContain('background-color: CanvasText;');
        expect(colour('[data-recap-progress] > [data-state="current"] > *')).toContain('background-color: Highlight;');
    });

    it('draws a selected item that also has keyboard focus as a double ring, distinct from both', () => {
        const rule = block.match(/:is\(\s*\[aria-pressed="true"\][^{]*\):focus-visible:focus-visible\s*\{([^}]*)\}/)?.[1] ?? '';
        expect(rule).toContain('outline: 4px double Highlight;');
        expect(rule).toContain('outline-offset: 2px;');
    });

    it('uses system colours only, and opts out of forcing only for the switch', () => {
        expect(block).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(/);
        expect(block.match(/forced-color-adjust: none/g)?.length).toBe(2);
    });
});
