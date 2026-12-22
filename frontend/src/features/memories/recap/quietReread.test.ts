import { describe, it, expect } from 'vitest';
import type { PollResult } from '../../../utils/pollJson';
import { healsBySelf } from './quietReread';

describe('healsBySelf', () => {
    it.each([
        ['a 399 answer', { status: 'rejected', httpStatus: 399 }, true],
        ['a 400 answer', { status: 'rejected', httpStatus: 400 }, false],
        ['a 499 answer', { status: 'rejected', httpStatus: 499 }, false],
        ['a 500 answer', { status: 'rejected', httpStatus: 500 }, true],
        ['a 503 answer', { status: 'rejected', httpStatus: 503 }, true],
        ['a network failure', { status: 'failed', error: new Error('x') }, true],
        ['a skipped poll', { status: 'skipped' }, true],
        ['a timeout (it already waited its whole limit)', { status: 'timeout' }, false],
        ['an ok answer', { status: 'ok', data: {} }, false],
        ['an aborted read', { status: 'aborted' }, false],
    ] as const)('%s: %s', (_case, res, heals) => {
        expect(healsBySelf(res as PollResult<unknown>)).toBe(heals);
    });
});
