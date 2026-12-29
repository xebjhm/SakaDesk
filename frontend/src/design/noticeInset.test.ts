import { describe, it, expect } from 'vitest';
import { BELOW_NOTICE_PADDING_TOP, NOTICE_INSET_PROPERTY } from './noticeInset';

describe('start-up notice inset', () => {
    it('pins the property name and the padding below the notice', () => {
        expect(NOTICE_INSET_PROPERTY).toBe('--sd-notice-inset');
        expect(BELOW_NOTICE_PADDING_TOP).toBe('calc(var(--sd-notice-inset, 0px) + 1rem)');
    });
});
