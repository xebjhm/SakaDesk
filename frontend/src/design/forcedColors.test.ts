import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { scanTree } from './guard';

const css = readFileSync(resolve(__dirname, '../index.css'), 'utf-8');
const block = (() => {
    const start = css.indexOf('@media (forced-colors: active)');
    return start === -1 ? '' : css.slice(start);
})();
/** The block's rules, comments dropped: each with its selector list (split at top-level commas) and body. */
const rules = Array.from(block.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)).map(([, selectors, body]) => ({
    selectors: selectors.split(/,(?![^(]*\))/).map((s) => s.trim()),
    body,
}));
/** The bodies of every rule whose selector list holds exactly `selector`. */
const ruleFor = (selector: string) => rules.filter((r) => r.selectors.includes(selector)).map((r) => r.body).join('\n');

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
        '[data-memories-wash]',
    ])('styles %s', (selector) => {
        expect(block).toContain(selector);
    });

    // Each row names a selector of its own rule (or of a group) and one declaration of that rule,
    // so deleting the rule fails its row alone, even when another selector contains this one.
    it.each([
        // The player's progress bar: track, done and current.
        ['[data-recap-progress] > [data-state]', 'background-color: GrayText;'],
        ['[data-recap-progress] > [data-state] > *', 'background-color: CanvasText;'],
        ['[data-recap-progress] > [data-state="current"] > *', 'background-color: Highlight;'],
        // Edges that were a shadow or a fill only: the hairline.
        ['[data-ghost-button]', 'outline: 1px solid CanvasText;'],
        ['[data-tonal-button]', 'outline: 1px solid CanvasText;'],
        ['[data-call-button]', 'outline: 1px solid CanvasText;'],
        ['.shadow-recap-print:not([data-recap-poster] *)', 'outline: 1px solid CanvasText;'],
        // Her day: the marked hours (her peak and her phrase hours) are the strongest bars.
        ['[data-day-bar][data-marked="true"]', 'background-color: Highlight;'],
        // The year map: message days in two system tones, a day not subscribed dashed, the faint
        // dot outside the period, the pinned days and their card numbers ringed in the highlight.
        ['[data-year-map-day][data-state="heat"]', 'background-color: CanvasText;'],
        ['[data-year-map-day][data-level="1"]', 'background-color: GrayText;'],
        ['[data-year-map-day][data-level="2"]', 'background-color: GrayText;'],
        ['[data-year-map-day][data-state="off"]', 'outline: 2px dashed GrayText;'],
        ['[data-year-map-dot]', 'background-color: GrayText;'],
        ['[data-year-map-day][data-pin]', 'outline: 2px solid Highlight;'],
        ['[data-year-map-day][data-pin]', 'background-color: Canvas;'],
        ['[data-year-map-pin-number]', 'outline: 2px solid Highlight;'],
        // The memoir hero's binder progress: track and earned part.
        ['[data-memoir-progress]', 'background-color: GrayText;'],
        ['[data-memoir-progress] > *', 'background-color: CanvasText;'],
        // The dark tooltip token's surfaces (tooltips, chips, the InfoTip note): the token is translucent
        // and forced colours keep its alpha, so each is opaque Canvas with CanvasText and a hairline.
        ['.bg-toast', 'background-color: Canvas;'],
        ['.bg-toast', 'color: CanvasText;'],
        ['.bg-toast', 'outline: 1px solid CanvasText;'],
        // Playback progress (the chat, gallery and viewer players, and the voice slide's call meter): track and played part.
        ['[data-voice-progress]', 'background-color: GrayText;'],
        ['[data-voice-progress] > *', 'background-color: CanvasText;'],
        // The months strip: the current month keeps its ring.
        ['[data-state="current"] > [data-months-frame]', 'outline: 2px solid Highlight;'],
        // An eyebrow paints above the backplate of a big numeral's line box just under it.
        ['[data-voice="eyebrow"]', 'position: relative;'],
    ])('gives %s its own %s', (selector, declaration) => {
        expect(ruleFor(selector)).toContain(declaration);
    });

    describe('every surface on the dark tooltip token is opaque (one rule on the utility)', () => {
        const SRC = resolve(__dirname, '..');
        const nonTest = (rel: string) => /\.(tsx?|css)$/.test(rel) && !/\.(test|spec)\.tsx?$/.test(rel) && !rel.startsWith('__tests__/');
        const count = (re: RegExp) => (source: string) => source.match(re)?.length ?? 0;
        // Every mention of the utility, and the bare ones the `.bg-toast` rule matches (no variant
        // prefix such as `hover:`, no opacity suffix such as `/50`).
        const all = scanTree(SRC, count(/bg-toast/g), nonTest);
        // The bare utility: no variant prefix (`hover:`), no important mark (`!`, emitted as `.\!bg-toast`),
        // no opacity suffix (`/50`).
        const BARE = /(?<![\w:/!-])bg-toast(?![\w/-])/g;
        const bare = scanTree(SRC, count(BARE), nonTest);

        it('finds the users by walking the sources (the tooltips, the chips, the InfoTip note)', () => {
            expect(Object.keys(all)).toEqual(expect.arrayContaining([
                'core/media/MediaGalleryModal.tsx',
                'core/media/PhotoDetailModal.tsx',
                'core/modals/AboutModal.tsx',
                'core/modals/CalendarModal.tsx',
                'design/primitives/InfoTip.tsx',
                'design/primitives/RailItem.tsx',
                'features/memories/album/AlbumPage.tsx',
                'features/memories/memoir/MonthRail.tsx',
                'shell/components/SettingsModal.tsx',
            ]));
        });

        it('the rule wins over the utility: same specificity, later than the utilities layer', () => {
            expect(css.indexOf('@tailwind utilities')).toBeGreaterThan(-1);
            expect(css.indexOf('@tailwind utilities')).toBeLessThan(css.indexOf('@media (forced-colors: active)'));
        });

        it('counts as bare only what the `.bg-toast` rule matches', () => {
            const fixture = "'rounded-pill bg-toast px-2' 'hover:bg-toast' '!bg-toast' 'bg-toast/50' 'bg-toast-strong'";
            expect(fixture.match(BARE)).toHaveLength(1);
            expect(count(BARE)('!bg-toast')).toBe(0);
        });

        it('every non-test user writes the bare utility, so the one rule covers it', () => {
            expect(bare).toEqual(all);
        });

        it('nothing reaches the token past the utility (a style or a stylesheet using its variable)', () => {
            const viaVar = scanTree(SRC, count(/--ds-overlay-toast/g), (rel) => nonTest(rel) && !rel.startsWith('design/tokens/'));
            expect(viaVar).toEqual({});
        });
    });

    describe('a held control is told apart by more than dimming', () => {
        const HELD_BUTTON = 'button[aria-disabled="true"]:not([aria-pressed="true"]):not([role="switch"])';
        it.each([
            // Its text and icon in the system's disabled colour, held by a reason or natively disabled.
            ['button[aria-disabled="true"]', 'color: GrayText;'],
            ['button:disabled', 'color: GrayText;'],
            // A dashed grey edge (a selected pill keeps its Highlight selection ring instead).
            [HELD_BUTTON, 'outline: 1px dashed GrayText;'],
            ['button:disabled:not([aria-pressed="true"]):not([role="switch"])', 'outline: 1px dashed GrayText;'],
            // Focus still shows on a held (focusable) button.
            [`${HELD_BUTTON}:focus-visible`, 'outline: 2px solid Highlight;'],
            // The switch: a dashed grey track edge, a grey thumb; on, a grey track with a Canvas thumb.
            ['[role="switch"][aria-disabled="true"]', 'outline-style: dashed;'],
            ['[role="switch"][aria-disabled="true"]', 'outline-color: GrayText;'],
            ['[role="switch"]:disabled', 'outline-color: GrayText;'],
            ['[role="switch"][aria-disabled="true"] > span', 'background-color: GrayText;'],
            ['[role="switch"][aria-checked="true"][aria-disabled="true"]', 'background-color: GrayText;'],
            ['[role="switch"][aria-checked="true"][aria-disabled="true"] > span', 'background-color: Canvas;'],
            ['[role="switch"][aria-disabled="true"]:focus-visible', 'outline: 2px solid Highlight;'],
        ])('gives %s %s', (selector, declaration) => {
            expect(ruleFor(selector)).toContain(declaration);
        });

        it('comes after the rules it overrides (the switch states, the hairline), and before selection', () => {
            const at = (selector: string) => rules.findIndex((r) => r.selectors.includes(selector));
            expect(at('[role="switch"][aria-disabled="true"]')).toBeGreaterThan(at('[role="switch"][aria-checked="true"] > span'));
            expect(at('[role="switch"][aria-disabled="true"]:focus-visible')).toBeGreaterThan(at('[role="switch"][aria-disabled="true"]'));
            expect(at(HELD_BUTTON)).toBeGreaterThan(at('[data-ghost-button]'));
            expect(at(HELD_BUTTON)).toBeLessThan(at('[aria-pressed="true"]'));
        });
    });

    it('hides the Memories wash', () => {
        expect(ruleFor('[data-memories-wash]')).toMatch(/display:\s*none/);
    });

    it('ranks the year map\'s pins and light levels above its plain message days (later in the block)', () => {
        const at = (selector: string) => rules.findIndex((r) => r.selectors.includes(selector));
        expect(at('[data-year-map-day][data-level="1"]')).toBeGreaterThan(at('[data-year-map-day][data-state="heat"]'));
        expect(at('[data-year-map-day][data-pin]')).toBeGreaterThan(at('[data-year-map-day][data-level="1"]'));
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
