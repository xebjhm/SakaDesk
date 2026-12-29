import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ALL, POST, prerender } from '../../src/pages/api/report.ts';
import { payload, post } from './helpers.ts';

test('the route runs on demand, and without configuration it is closed and calls nobody', async (t) => {
  for (const name of Object.keys(process.env)) if (name.startsWith('REPORT_')) delete process.env[name];
  const outside = t.mock.method(globalThis, 'fetch', async () => new Response('{}'));
  const log = t.mock.method(console, 'log', () => {});
  const timers = t.mock.method(globalThis, 'setTimeout');

  assert.equal(prerender, false);

  const closed = await POST({ request: post(payload()) } as never);
  assert.equal(closed.status, 503);
  assert.deepEqual(await closed.json(), { error: 'closed' });

  // The one timer the handler sets is the deadline.
  assert.ok(timers.mock.calls.some((call) => call.arguments[1] === 8_000));

  const get = await ALL({ request: new Request('https://receiver.example/api/report') } as never);
  assert.equal(get.status, 405);
  assert.equal(get.headers.get('allow'), 'POST');

  assert.equal(outside.mock.callCount(), 0);
  assert.equal(log.mock.callCount(), 2);
});
