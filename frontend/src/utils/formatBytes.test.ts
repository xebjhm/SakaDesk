import { describe, it, expect } from 'vitest';
import { formatBytes } from './formatBytes';

describe('formatBytes', () => {
    it.each([
        [0, '0 B'],
        [1023, '1023 B'],
        [2048, '2 KB'],
        [5 * 1024 ** 2, '5 MB'],
        [1.5 * 1024 ** 3, '1.5 GB'],
        [53687091200, '50.0 GB'],
        [1.8 * 1024 ** 4, '1.80 TB'],
    ])('%i -> %s', (bytes, text) => {
        expect(formatBytes(bytes, 'en')).toBe(text);
    });

    it('writes the number in the given language', () => {
        expect(formatBytes(1.5 * 1024 ** 3, 'de')).toBe('1,5 GB');
        expect(formatBytes(1.5 * 1024 ** 3, 'zh-TW')).toBe('1.5 GB');
    });
});
