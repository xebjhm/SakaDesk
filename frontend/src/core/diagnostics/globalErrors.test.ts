import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));

import { clientLog } from '../../utils/clientLog';
import { installGlobalErrorLog } from './globalErrors';

const SECRET = 'secret message text';

/** A fresh target per test: its own listeners and rate limit, and nothing reaches Vitest. */
function installed(): EventTarget {
    const target = new EventTarget();
    installGlobalErrorLog(target);
    return target;
}

function errorEvent(init: ErrorEventInit = {}): ErrorEvent {
    return new ErrorEvent('error', {
        error: new TypeError(SECRET),
        message: SECRET,
        filename: 'http://localhost:3000/assets/index-abc123.js?v=1#t=token',
        lineno: 10,
        colno: 5,
        ...init,
    });
}

function rejection(reason: unknown): Event {
    return Object.assign(new Event('unhandledrejection'), { reason });
}

describe('installGlobalErrorLog', () => {
    beforeEach(() => vi.mocked(clientLog).mockReset());
    afterEach(() => vi.useRealTimers());

    it('logs an uncaught error as class name, script and position, without its message', () => {
        installed().dispatchEvent(errorEvent());
        expect(vi.mocked(clientLog).mock.calls).toEqual([
            ['js_error', { name: 'typeerror', script: 'index_abc123', line: 10, col: 5 }],
        ]);
    });

    it('leaves out the script of a cross-origin error', () => {
        installed().dispatchEvent(new ErrorEvent('error', { message: 'Script error.' }));
        expect(clientLog).toHaveBeenCalledWith('js_error', { name: 'unknown', line: 0, col: 0 });
    });

    it('reads a rejection position from the first stack frame, not from the message', () => {
        const reason = new RangeError('bad\n    at http://localhost/private-name.js:1:2');
        reason.stack = `RangeError: ${reason.message}\n`
            + '    at load (http://localhost:3000/assets/chunk-9f.js:7:3)\n'
            + '    at http://localhost:3000/assets/other.js:1:1';
        installed().dispatchEvent(rejection(reason));
        expect(clientLog).toHaveBeenCalledWith('js_rejection', {
            name: 'rangeerror', script: 'chunk_9f', line: 7, col: 3,
        });
    });

    it.each([
        'data:text/javascript,throw new Error()',
        'blob:http://127.0.0.1:8000/1b4e28ba-2fa1-11d2-883f-0016d3cca427',
    ])('sends no script for %s', (filename) => {
        installed().dispatchEvent(errorEvent({ filename }));
        expect(vi.mocked(clientLog).mock.calls).toEqual([
            ['js_error', { name: 'typeerror', line: 10, col: 5 }],
        ]);
    });

    it('sends only the base name of a file URL', () => {
        installed().dispatchEvent(errorEvent({ filename: 'file:///C:/Users/somebody/AppData/x.js' }));
        expect(vi.mocked(clientLog).mock.calls[0][1]?.script).toBe('x');
    });

    it.each([
        '    at blob:http://127.0.0.1:8000/1b4e28ba-2fa1:1:5',
        '    at run (blob:http://127.0.0.1:8000/1b4e28ba-2fa1:1:5)',
    ])('takes nothing from a blob frame: %s', (frame) => {
        const reason = new TypeError(SECRET);
        reason.stack = `TypeError: ${SECRET}\n${frame}`;
        installed().dispatchEvent(rejection(reason));
        expect(vi.mocked(clientLog).mock.calls).toEqual([['js_rejection', { name: 'typeerror' }]]);
    });

    it('reads only `at ` lines when the message changed after construction', () => {
        const reason = new Error('changed');
        reason.stack = 'Error: original\nload@http://localhost/private-name.js:1:2\n'
            + '    at http://localhost:3000/assets/chunk.js:7:3';
        installed().dispatchEvent(rejection(reason));
        expect(clientLog).toHaveBeenCalledWith('js_rejection', {
            name: 'error', script: 'chunk', line: 7, col: 3,
        });
    });

    it('logs a rejection whose reason is not an Error as unknown', () => {
        installed().dispatchEvent(rejection({ message: SECRET, constructor: { name: SECRET } }));
        expect(vi.mocked(clientLog).mock.calls).toEqual([['js_rejection', { name: 'unknown' }]]);
    });

    it.each([
        [new Error(SECRET), 'error'],
        [Object.assign(new TypeError(SECRET), { name: 'TypeError' }), 'typeerror'],
        [new (class a extends TypeError {})(SECRET), 'typeerror'],
        [Object.assign(new Error(SECRET), { name: 'ChunkLoadError' }), 'unknown'],
        [Object.assign(new Error(SECRET), { name: SECRET }), 'unknown'],
        [new DOMException(SECRET, 'NotAllowedError'), 'notallowederror'],
        [new DOMException(SECRET, 'DataError'), 'domexception'],
    ])('takes the name only from the listed ones (%#)', (error, name) => {
        installed().dispatchEvent(errorEvent({ error }));
        expect(vi.mocked(clientLog).mock.calls[0][1]?.name).toBe(name);
    });

    it('neither logs nor counts a ResizeObserver loop notice', () => {
        const target = installed();
        for (const message of [
            'ResizeObserver loop limit exceeded',
            'ResizeObserver loop completed with undelivered notifications.',
        ]) {
            for (let i = 0; i < 10; i += 1) target.dispatchEvent(new ErrorEvent('error', { message }));
        }
        expect(clientLog).not.toHaveBeenCalled();
        target.dispatchEvent(errorEvent());
        expect(clientLog).toHaveBeenCalledTimes(1);
    });

    it('drops the eleventh event within a minute and records again after it', () => {
        vi.useFakeTimers();
        const target = installed();
        for (let i = 0; i < 10; i += 1) target.dispatchEvent(errorEvent());
        target.dispatchEvent(rejection('late'));
        expect(clientLog).toHaveBeenCalledTimes(10);
        vi.advanceTimersByTime(60_000);
        target.dispatchEvent(errorEvent());
        expect(clientLog).toHaveBeenCalledTimes(11);
    });

    it('adds no second listener when installed again', () => {
        const target = installed();
        installGlobalErrorLog(target);
        target.dispatchEvent(errorEvent());
        expect(clientLog).toHaveBeenCalledTimes(1);
    });

    it('neither throws nor logs again when logging fails', () => {
        const target = new EventTarget();
        const add = vi.spyOn(target, 'addEventListener');
        installGlobalErrorLog(target);
        // Called directly: `dispatchEvent` would report a listener's throw, not pass it on.
        const onError = add.mock.calls.find(([type]) => type === 'error')?.[1] as EventListener;
        vi.mocked(clientLog).mockImplementation(() => {
            target.dispatchEvent(errorEvent());
            throw new Error('log down');
        });
        expect(() => onError(errorEvent())).not.toThrow();
        expect(clientLog).toHaveBeenCalledTimes(1);
        // The shared test teardown logs too: it must not meet the throwing stand-in.
        vi.mocked(clientLog).mockReset();
    });
});
