/** The screenshot script's pure helpers (`scripts/shoot-recap-gallery.mjs`, dev tooling). */
import { describe, it, expect } from 'vitest';
import { indexUrl, parseArgs, shotName, shotUrl } from '../../../../scripts/shoot-recap-gallery.mjs';

describe('shoot-recap-gallery', () => {
    it('shoots in zh-TW by default and passes the language to every page', () => {
        const opts = parseArgs([]);
        expect(opts.lang).toBe('zh-TW');
        expect(indexUrl(opts)).toBe('http://localhost:5173/?view=design&lang=zh-TW');
        expect(shotUrl(opts, 'standard', 'cover')).toBe('http://localhost:5173/?view=design&lang=zh-TW&recap=standard&slide=cover');
        expect(shotName(opts, 'standard', 'cover')).toBe('standard-cover.png');
    });

    it('names a shot in another language with .<lang>, after the size', () => {
        const ja = parseArgs(['--case', 'v-first-words-long', '--lang', 'ja']);
        expect(shotUrl(ja, 'v-first-words-long', 'first_words')).toContain('lang=ja&recap=v-first-words-long');
        expect(shotName(ja, 'v-first-words-long', 'first_words')).toBe('v-first-words-long-first_words.ja.png');
        const fit = parseArgs(['--stage', 'fit', '--viewport', '960x640', '--lang', 'en']);
        expect(shotUrl(fit, 'standard', 'cover')).toMatch(/&stage=fit$/);
        expect(shotName(fit, 'standard', 'cover')).toBe('standard-cover@960x640.en.png');
    });

    it('holds a slide\'s own clock at --at and names the shot after the time', () => {
        expect(parseArgs([]).at).toBeNull();
        const at = parseArgs(['--case', 'standard', '--slide', 'months', '--at', '4500']);
        expect(shotUrl(at, 'standard', 'months')).toBe('http://localhost:5173/?view=design&lang=zh-TW&recap=standard&slide=months&at=4500');
        expect(shotName(at, 'standard', 'months')).toBe('standard-months-at4500.png');
        const fit = parseArgs(['--at', '0', '--stage', 'fit', '--viewport', '960x640', '--lang', 'en']);
        expect(shotName(fit, 'standard', 'months')).toBe('standard-months-at0@960x640.en.png');
        expect(() => parseArgs(['--at', '-1'])).toThrow(/--at is a whole number/);
        expect(() => parseArgs(['--at', '1.5'])).toThrow(/--at is a whole number/);
    });

    it('holds the voice call at --call and names the shot after the state', () => {
        expect(parseArgs([]).call).toBeNull();
        const call = parseArgs(['--case', 'full_final', '--slide', 'voice', '--call', 'playing']);
        expect(shotUrl(call, 'full_final', 'voice')).toBe('http://localhost:5173/?view=design&lang=zh-TW&recap=full_final&slide=voice&call=playing');
        expect(shotName(call, 'full_final', 'voice')).toBe('full_final-voice-call-playing.png');
        expect(shotName(parseArgs(['--call', 'failed', '--lang', 'en']), 'full_final', 'voice')).toBe('full_final-voice-call-failed.en.png');
        expect(() => parseArgs(['--call', 'ringing'])).toThrow(/--call is one of playing, paused, ended, failed/);
    });

    it('refuses an unknown language and the removed --out', () => {
        expect(() => parseArgs(['--lang', 'fr'])).toThrow(/--lang is one of zh-TW, en, ja, zh-CN, yue/);
        expect(() => parseArgs(['--lang'])).toThrow(/needs a value/);
        expect(() => parseArgs(['--out', 'x'])).toThrow(/unknown option/);
    });
});
