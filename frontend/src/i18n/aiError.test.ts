import { describe, it, expect } from 'vitest';
import i18n from './index';
import { aiErrorKey } from './aiError';

describe('aiErrorKey', () => {
    it.each(['rate_limit', 'daily_limit', 'provider_error', 'network'])('gives %s its own line', (code) => {
        expect(aiErrorKey(code)).toBe(`aiError.${code}`);
        expect(i18n.exists(aiErrorKey(code))).toBe(true);
    });

    it('uses the general line for a code it does not know', () => {
        expect(aiErrorKey('something_new')).toBe('aiError.unknown');
        expect(aiErrorKey(null)).toBe('aiError.unknown');
    });
});
