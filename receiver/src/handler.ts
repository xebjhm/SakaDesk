/**
 * One request in, one answer and one log line out. Neither ever repeats anything
 * from the request. The contract is in ../README.md.
 */

import type { Store } from './store.ts';
import { MAX_BODY_BYTES, parseForget, parseNote } from './validate.ts';
import type { Refusal, Schema } from './validate.ts';
import { acceptedWeeks, oldestKeptWeek } from './week.ts';

/** For the whole request. The app gives up after 10 seconds. */
export const DEADLINE_MS = 8_000;

/** A web page cannot send this type to another site without asking first. */
const JSON_MEDIA_TYPE = /^application\/json[ \t]*(?:;.*)?$/i;

export interface Dependencies {
  store: Store;
  now: () => number;
  /** Whether new notes are accepted. Deleting works either way. */
  open: boolean;
  /** `data/usage/schema.json`, parsed. */
  schema: Schema;
  log: (line: string) => void;
}

type Route = 'notes' | 'forget' | 'state' | 'unknown';

type Outcome =
  | 'stored'
  | 'repeat'
  | 'forgotten'
  | 'state'
  | 'closed'
  | 'no_route'
  | 'method'
  | 'media_type'
  | 'too_large'
  | 'deadline'
  | 'unexpected'
  | Refusal;

interface Ending {
  status: number;
  outcome: Outcome;
  body?: { error: string } | { schema: number; open: boolean };
  allow?: 'GET' | 'POST';
}

const ROUTES: Record<string, { route: Route; method: 'GET' | 'POST' }> = {
  '/v1/notes': { route: 'notes', method: 'POST' },
  '/v1/forget': { route: 'forget', method: 'POST' },
  '/v1/state': { route: 'state', method: 'GET' },
};

const MEDIA_TYPE: Ending = { status: 415, outcome: 'media_type', body: { error: 'media_type' } };
const TOO_LARGE: Ending = { status: 413, outcome: 'too_large', body: { error: 'too_large' } };

function invalid(outcome: Refusal): Ending {
  return { status: 400, outcome, body: { error: 'invalid' } };
}

function unavailable(outcome: 'closed' | 'deadline' | 'unexpected'): Ending {
  return { status: 503, outcome, body: { error: 'closed' } };
}

/** The body, or `null` when it is over the limit, by its declared or its real size. */
async function readBody(request: Request, signal: AbortSignal): Promise<Uint8Array | null> {
  const declared = request.headers.get('content-length');
  if (declared !== null && /^[0-9]+$/.test(declared) && Number(declared) > MAX_BODY_BYTES) return null;
  if (!request.body) return new Uint8Array(0);

  const reader = request.body.getReader();
  // The lock is given back however reading ends, so that the host can cancel the
  // body. At the deadline that also ends a read that is still waiting.
  const release = () => reader.releaseLock();
  signal.addEventListener('abort', release);
  try {
    const buffer = new Uint8Array(MAX_BODY_BYTES);
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      // Past the deadline the request has been answered: nothing more is read.
      signal.throwIfAborted();
      if (done) return buffer.subarray(0, size);
      // The stream is left unread, not cancelled: cancelling can close the
      // connection the answer still has to go out on.
      if (size + value.byteLength > MAX_BODY_BYTES) return null;
      buffer.set(value, size);
      size += value.byteLength;
    }
  } finally {
    signal.removeEventListener('abort', release);
    release();
  }
}

async function hashOf(id: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(id));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function receive(request: Request, route: Route, deps: Dependencies, signal: AbortSignal): Promise<Ending> {
  if (route === 'state') {
    return { status: 200, outcome: 'state', body: { schema: deps.schema.schema, open: deps.open } };
  }
  if (route === 'notes' && !deps.open) return unavailable('closed');
  if (!JSON_MEDIA_TYPE.test(request.headers.get('content-type') ?? '')) return MEDIA_TYPE;

  const body = await readBody(request, signal);
  if (body === null) return TOO_LARGE;
  const now = deps.now();

  if (route === 'forget') {
    const ids = parseForget(body);
    if (typeof ids === 'string') return invalid(ids);
    const hashes = await Promise.all(ids.map(hashOf));
    signal.throwIfAborted();
    await deps.store.forget(hashes, oldestKeptWeek(now));
    return { status: 204, outcome: 'forgotten' };
  }

  const parsed = parseNote(body, deps.schema, acceptedWeeks(now));
  if (typeof parsed === 'string') return invalid(parsed);
  const hash = await hashOf(parsed.id);
  signal.throwIfAborted();
  const added = await deps.store.add(hash, parsed.note);
  return { status: 204, outcome: added ? 'stored' : 'repeat' };
}

/**
 * The answer of `receive`, or 503 once the deadline has passed. What it does
 * after that is ignored; a store call already made may still take effect.
 */
async function receiveInTime(request: Request, route: Route, deps: Dependencies): Promise<Ending> {
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<Ending>((resolve) => {
    timer = setTimeout(() => {
      resolve(unavailable('deadline'));
      abort.abort();
    }, DEADLINE_MS);
  });
  try {
    return await Promise.race([receive(request, route, deps, abort.signal), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

export async function handleRequest(request: Request, deps: Dependencies): Promise<Response> {
  const path = new URL(request.url).pathname;
  const match = Object.hasOwn(ROUTES, path) ? ROUTES[path] : undefined;

  let ending: Ending;
  if (!match) {
    ending = { status: 404, outcome: 'no_route', body: { error: 'not_found' } };
  } else if (request.method !== match.method) {
    ending = { status: 405, outcome: 'method', body: { error: 'method' }, allow: match.method };
  } else {
    try {
      ending = await receiveInTime(request, match.route, deps);
    } catch {
      // The error is not logged: a database's message can repeat what was sent to it.
      ending = unavailable('unexpected');
    }
  }

  deps.log(
    JSON.stringify({
      event: 'usage_request',
      route: match?.route ?? 'unknown',
      outcome: ending.outcome,
      status: ending.status,
    }),
  );

  const headers = new Headers({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  if (ending.body) headers.set('Content-Type', 'application/json');
  if (ending.allow) headers.set('Allow', ending.allow);
  return new Response(ending.body ? JSON.stringify(ending.body) : null, { status: ending.status, headers });
}

/** The daily job: deletes the notes that are past their time. */
export async function expireNotes(deps: Pick<Dependencies, 'store' | 'now' | 'log'>): Promise<void> {
  let outcome: 'expired' | 'unexpected' = 'expired';
  try {
    await deps.store.expire(oldestKeptWeek(deps.now()));
  } catch {
    outcome = 'unexpected';
  }
  deps.log(JSON.stringify({ event: 'usage_expiry', outcome }));
}
