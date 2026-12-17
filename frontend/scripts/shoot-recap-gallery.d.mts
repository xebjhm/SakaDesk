/** Types of the screenshot script's exported helpers (`shoot-recap-gallery.mjs`), for its test. */
export interface ShootOptions {
    base: string;
    case: string | null;
    slide: string | null;
    viewport: { width: number; height: number };
    fit: boolean;
    lang: string;
    /** A fixed time (ms) on the slide's own clock (`--at`), or null for the final frame. */
    at: number | null;
    /** The voice call held at a state (`--call`: playing, paused, ended, failed), or null. */
    call: string | null;
    /** Shoot with `prefers-reduced-motion: reduce` emulated (`--reduced-motion`; `.rm` in the name). */
    reducedMotion: boolean;
}
/** The browser page's options (Playwright `newPage`). */
export interface PageOptions {
    viewport: { width: number; height: number };
    deviceScaleFactor: number;
    reducedMotion: 'reduce' | 'no-preference';
}
export const LANGS: string[];
export const CALLS: string[];
export function parseArgs(argv: string[]): ShootOptions;
export function indexUrl(opts: ShootOptions): string;
export function shotUrl(opts: ShootOptions, recapCase: string, key: string): string;
export function shotName(opts: ShootOptions, recapCase: string, key: string): string;
export function pageOptions(opts: ShootOptions): PageOptions;
