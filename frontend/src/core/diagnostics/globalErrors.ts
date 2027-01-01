/**
 * Breadcrumbs for errors nothing caught: `js_error` (window `error`) and `js_rejection`
 * (`unhandledrejection`), with a built-in error name and where it was thrown. Never the
 * message, the stack, a URL, a path or a query string. At most `MAX_EVENTS` in any
 * `WINDOW_MS` (sliding window, both events counted together); further ones are dropped.
 * ResizeObserver loop notices are neither logged nor counted.
 */
import { clientLog, type ClientLogFields } from '../../utils/clientLog';
// The same slug rule as a directive name: lower case, `[a-z0-9_]`, 40 characters.
import { cspDirectiveCode as codeSlug } from '../security/cspViolations';

const MAX_EVENTS = 10;
const WINDOW_MS = 60_000;

/**
 * A V8 stack frame (`at url:line:col` or `at fn (url:line:col)`) in a script URL. Whitespace
 * or `(` must precede the scheme, so the http part of a `blob:http://…` frame never matches.
 */
const STACK_FRAME = /^\s*at (?:.*?[\s(])?((?:https?|file):\/\/[^\s()]+):(\d+):(\d+)\)?$/;

/** The only values `name` takes, besides `unknown`. */
const BUILT_IN_NAMES = new Set([
    'error', 'typeerror', 'rangeerror', 'referenceerror', 'syntaxerror', 'evalerror', 'urierror',
    'aggregateerror', 'domexception',
]);
/** A `DOMException`'s own names that are kept; its others are `domexception`. */
const DOM_NAMES = new Set([
    'aborterror', 'notallowederror', 'notfounderror', 'networkerror', 'quotaexceedederror',
    'securityerror', 'timeouterror', 'invalidstateerror', 'datacloneerror',
]);

/** The browser's notice that resize callbacks ran over into the next frame: not a fault. */
const RESIZE_NOTICE = /^ResizeObserver loop (limit exceeded|completed with undelivered notifications)\.?$/;

const installed = new WeakSet<EventTarget>();

function isThrown(value: unknown): value is Error | DOMException {
    return value instanceof Error || value instanceof DOMException;
}

/** The error's `name` when it is a listed one: anything else could be app or user text. */
function errorCode(value: unknown): string {
    if (!isThrown(value)) return 'unknown';
    const name = typeof value.name === 'string' ? value.name.toLowerCase() : '';
    if (value instanceof DOMException) return DOM_NAMES.has(name) ? name : 'domexception';
    return BUILT_IN_NAMES.has(name) ? name : 'unknown';
}

/** A script URL's base name without extension, as a code; `undefined` when there is none. */
function scriptCode(url: unknown): string | undefined {
    if (typeof url !== 'string' || !url) return undefined;
    let parsed: URL;
    try {
        parsed = new URL(url, window.location.href);
    } catch {
        return undefined;
    }
    // A `data:` or `blob:` URL has content or an id where the path would be.
    if (!['http:', 'https:', 'file:'].includes(parsed.protocol)) return undefined;
    const base = parsed.pathname.split('/').pop()?.replace(/\.[^.]*$/, '');
    return base ? codeSlug(base) : undefined;
}

function fieldsFor(name: string, url: unknown, line: unknown, col: unknown): ClientLogFields {
    const fields: ClientLogFields = { name };
    const script = scriptCode(url);
    if (script) fields.script = script;
    if (Number.isSafeInteger(line) && (line as number) >= 0) fields.line = line as number;
    if (Number.isSafeInteger(col) && (col as number) >= 0) fields.col = col as number;
    return fields;
}

function errorFields(event: Event): ClientLogFields {
    const e = event as ErrorEvent;
    return fieldsFor(errorCode(e.error), e.filename, e.lineno, e.colno);
}

/** A rejection has no position of its own: it comes from the reason's first stack frame. */
function rejectionFields(event: Event): ClientLogFields {
    const reason: unknown = (event as PromiseRejectionEvent).reason;
    const name = errorCode(reason);
    if (!isThrown(reason) || typeof reason.stack !== 'string') return { name };
    // V8 (the app's WebView2) starts the stack with `Name: message`, and only `at ` lines
    // after it are read. While `message` is as constructed, no message text is parsed. If it
    // was changed afterwards the old header cannot be found, and an old message line that
    // itself reads as an `at ` frame would be taken: that can still only yield a script
    // base name and two numbers, never other text.
    const header = reason.message ? reason.stack.indexOf(`: ${reason.message}`) : -1;
    const frames = header < 0 ? reason.stack : reason.stack.slice(header + 2 + reason.message.length);
    for (const text of frames.split('\n')) {
        const frame = STACK_FRAME.exec(text);
        if (frame) return fieldsFor(name, frame[1], Number(frame[2]), Number(frame[3]));
    }
    return { name };
}

/** Starts logging uncaught errors on `target`; a second call for the same target does nothing. */
export function installGlobalErrorLog(target: EventTarget = window): void {
    if (installed.has(target)) return;
    installed.add(target);

    let sent: number[] = [];
    let busy = false;
    const record = (kind: 'js_error' | 'js_rejection', event: Event) => {
        // An error raised while one is being recorded is not recorded in turn.
        if (busy) return;
        busy = true;
        try {
            // The message is only compared here, never sent.
            if (kind === 'js_error' && RESIZE_NOTICE.test((event as ErrorEvent).message)) return;
            const now = Date.now();
            sent = sent.filter((at) => now - at < WINDOW_MS && at <= now);
            if (sent.length < MAX_EVENTS) {
                sent.push(now);
                clientLog(kind, kind === 'js_error' ? errorFields(event) : rejectionFields(event));
            }
        } catch {
            // A handler that throws would raise the very event it listens for, and
            // there is nowhere left to write this down: the log itself has failed.
        } finally {
            busy = false;
        }
    };
    target.addEventListener('error', (event) => record('js_error', event));
    target.addEventListener('unhandledrejection', (event) => record('js_rejection', event));
}
