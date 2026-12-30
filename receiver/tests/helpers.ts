/** A receiver with an in-memory store, a clock and a log that the test can read. */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { handleRequest } from '../src/handler.ts';
import type { Dependencies } from '../src/handler.ts';
import { memoryStore } from '../src/store.ts';
import type { Schema } from '../src/validate.ts';

export const schema: Schema = JSON.parse(
  readFileSync(new URL('../../data/usage/schema.json', import.meta.url), 'utf-8'),
);

/** A Wednesday in 2027-W01: the last finished week is 2026-W53. */
export const NOW = Date.parse('2027-01-06T12:00:00Z');
export const ID = '0123456789abcdef0123456789abcdef';
export const OTHER_ID = 'fedcba9876543210fedcba9876543210';

export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

export function note(changes: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: 1,
    week: '2026-W53',
    id: ID,
    version: '0.7.0',
    windows: '11',
    language: 'ja',
    features: ['chats', 'tray'],
    problems: ['sync_failed'],
    ...changes,
  };
}

export function bytesOf(value: unknown): Buffer<ArrayBuffer> {
  if (Buffer.isBuffer(value)) return Buffer.from(value);
  return Buffer.from(typeof value === 'string' ? value : JSON.stringify(value), 'utf-8');
}

export function post(path: string, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`https://receiver.example${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': 'SakaDesk', ...headers },
    body: bytesOf(body),
  });
}

export function receiver(changes: Partial<Dependencies> = {}) {
  const store = memoryStore();
  const lines: string[] = [];
  const clock = { now: NOW };
  const deps: Dependencies = {
    store,
    now: () => clock.now,
    open: true,
    schema,
    log: (line) => lines.push(line),
    ...changes,
  };
  const send = (request: Request) => handleRequest(request, deps);
  const lastLog = () => JSON.parse(lines[lines.length - 1]);
  return {
    store,
    lines,
    clock,
    deps,
    send,
    lastLog,
    sendNote: (value: unknown = note()) => send(post('/v1/notes', value)),
    forget: (...ids: string[]) => send(post('/v1/forget', { ids })),
  };
}
