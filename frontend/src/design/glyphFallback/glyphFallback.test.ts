import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fontStacks } from '../fonts';
import { fontFamily, glyphFallback } from '../tokens';

const css = readFileSync(resolve(__dirname, 'glyphFallback.css'), 'utf-8');
const field = (block: string, name: string) => new RegExp(`${name}:\\s*([^;]+);`).exec(block)?.[1] ?? '';
const faces = (css.match(/@font-face \{[^}]*\}/g) ?? []).map((block) => ({
    family: field(block, 'font-family').replace(/"/g, ''),
    src: field(block, 'src'),
    ranges: field(block, 'unicode-range').split(',').map((part) => {
        const [from, to = from] = part.trim().slice(2).split('-').map((hex) => parseInt(hex, 16));
        return [from, to] as const;
    }),
}));

/** Whether one file holds every character: a browser draws a base and its marks from one font. */
function oneFileHolds(text: string): boolean {
    const cps = Array.from(text, (c) => c.codePointAt(0) as number);
    return faces.some((f) => f.src.startsWith('url') && cps.every((cp) => f.ranges.some(([a, b]) => a <= cp && cp <= b)));
}

describe('glyph fallback fonts', () => {
    it('ends every font stack of the app', () => {
        const stacks = [fontFamily.reading, fontFamily.sansJp, fontFamily.mono, ...Object.values(fontStacks).flatMap((s) => [s.sans, s.serif])];
        for (const stack of stacks) expect(stack.endsWith(glyphFallback)).toBe(true);
    });

    it('names every family of the stylesheet, and ships every file it points at', () => {
        for (const { family, src } of faces) {
            expect(glyphFallback).toContain(`"${family}"`);
            const file = /url\("\.\/([^"]+)"\)/.exec(src)?.[1];
            if (file) expect(existsSync(resolve(__dirname, file))).toBe(true);
            else expect(src).toBe('local("Segoe UI Emoji")');
        }
    });

    it.each([
        ['a halfwidth dot with a slanted brow', '\uFF65\u1DC5'],
        ['a halfwidth dot with an arched brow', '\uFF65\u0311'],
        ['a Thai digit with enclosing marks', '\u0E51\u20D9\u20D8'],
        ['a Batak letter with an umlaut', '\u1BC5\u0308'],
        ['a Kannada letter with a ring', '\u0CA0\u030A'],
        ['a kanji with a stroke', '\u6B7B\u0337'],
        ['a space with a Tai Tham mark', ' \u1A5D\uFE2A'],
        ['Bassa Vah marks', '\u{16AF0}'],
        ['a Unicode 17 emoji', '\u{1FAEA}'],
        ['a new hand with a skin tone', '\u{1FAF1}\u{1F3FB}'],
    ])('draws %s from one file', (_, text) => {
        expect(oneFileHolds(text)).toBe(true);
    });

    it('never takes part in a keycap emoji, or draws an emoji Windows has long had', () => {
        for (const text of ['\u20E3', '\u{1F600}']) expect(oneFileHolds(text)).toBe(false);
    });
});
