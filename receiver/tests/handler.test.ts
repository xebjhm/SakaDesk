import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { setImmediate } from 'node:timers';
import { DEADLINE_MS, expireNotes } from '../src/handler.ts';
import type { Store } from '../src/store.ts';
import { MAX_BODY_BYTES } from '../src/validate.ts';
import { ID, note, NOW, OTHER_ID, post, receiver, sha256 } from './helpers.ts';

const DAY = 24 * 60 * 60 * 1000;

/** A request whose body arrives in pieces, and counts how many were taken. */
function streamed(path: string, pieces: Uint8Array[], extra: Record<string, string> = {}) {
  const headers = { 'Content-Type': 'application/json', ...extra };
  const seen = { pulled: 0 };
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        const piece = pieces[seen.pulled];
        if (!piece) return controller.close();
        seen.pulled += 1;
        controller.enqueue(piece);
      },
    },
    { highWaterMark: 0 },
  );
  const request = new Request(`https://receiver.example${path}`, {
    method: 'POST',
    headers,
    body,
    duplex: 'half',
  } as RequestInit);
  return { request, seen };
}

test('a note is stored under the hash of its number and counted', async () => {
  const { sendNote, store, lastLog } = receiver();
  const response = await sendNote();

  assert.equal(response.status, 204);
  assert.equal(await response.text(), '');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(store.notes(), [
    {
      idHash: sha256(ID),
      week: '2026-W53',
      version: '0.7.0',
      windows: '11',
      language: 'ja',
      features: ['chats', 'tray'],
      problems: ['sync_failed'],
    },
  ]);
  assert.deepEqual(
    store.totals().map(({ week, version, field, value, count }) => [week, version, field, value, count]),
    [
      ['2026-W53', '0.7.0', 'windows', '11', 1],
      ['2026-W53', '0.7.0', 'language', 'ja', 1],
      ['2026-W53', '0.7.0', 'features', 'chats', 1],
      ['2026-W53', '0.7.0', 'features', 'tray', 1],
      ['2026-W53', '0.7.0', 'problems', 'sync_failed', 1],
    ],
  );
  assert.deepEqual(lastLog(), { event: 'usage_request', route: 'notes', outcome: 'stored', status: 204 });
});

test('a repeat of the same number changes nothing, even with other fields', async () => {
  const { sendNote, store, lastLog } = receiver();
  await sendNote();
  const [notes, totals] = [store.notes(), store.totals()];

  const response = await sendNote(note({ windows: '10', features: ['blogs'], version: '0.8.0' }));

  assert.equal(response.status, 204);
  assert.equal(lastLog().outcome, 'repeat');
  assert.deepEqual(store.notes(), notes);
  assert.deepEqual(store.totals(), totals);
});

test('forgetting is the exact reverse of storing', async () => {
  const { sendNote, forget, store } = receiver();
  await sendNote();
  const [notes, totals] = [store.notes(), store.totals()];
  await sendNote(note({ id: OTHER_ID, windows: '10' }));

  assert.equal((await forget(OTHER_ID)).status, 204);
  assert.deepEqual(store.notes(), notes);
  assert.deepEqual(store.totals(), totals);

  await forget(ID, ID, OTHER_ID);
  assert.deepEqual(store.notes(), []);
  assert.deepEqual(store.totals(), []);
});

test('forgetting an unknown number answers the same and changes nothing', async () => {
  const { sendNote, forget, store, lastLog } = receiver();
  await sendNote();
  const totals = store.totals();

  const known = await forget(ID);
  const knownLog = lastLog();
  const again = await forget(ID);

  assert.equal(again.status, known.status);
  assert.deepEqual(lastLog(), knownLog);
  await sendNote(note({ id: OTHER_ID }));
  await forget(ID);
  assert.deepEqual(store.totals(), totals);
});

test('expired notes go and the totals stay', async () => {
  const { sendNote, forget, store, deps, clock, lines } = receiver();
  await sendNote();
  const totals = store.totals();

  clock.now = Date.parse('2027-04-03T23:59:59Z');
  await expireNotes(deps);
  assert.equal(store.notes().length, 1);

  clock.now = Date.parse('2027-04-04T00:00:00Z');
  await expireNotes(deps);
  assert.deepEqual(store.notes(), []);
  assert.deepEqual(store.totals(), totals);
  assert.equal(lines[lines.length - 1], '{"event":"usage_expiry","outcome":"expired"}');

  await forget(ID);
  assert.deepEqual(store.totals(), totals);
});

test('an expired note not yet swept is deleted on request and stays counted', async () => {
  const { sendNote, forget, store, clock } = receiver();
  await sendNote();
  const totals = store.totals();

  clock.now = NOW + 120 * DAY;
  await forget(ID);

  assert.deepEqual(store.notes(), []);
  assert.deepEqual(store.totals(), totals);
});

test('closed answers 503 without reading the body', async () => {
  const { send, store, lastLog } = receiver({ open: false });
  const { request, seen } = streamed('/v1/notes', [new Uint8Array(10)]);

  const response = await send(request);

  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: 'closed' });
  assert.equal(seen.pulled, 0);
  assert.equal(request.bodyUsed, false);
  assert.equal(lastLog().outcome, 'closed');
  assert.deepEqual(store.notes(), []);
});

test('deleting works while closed', async () => {
  const first = receiver();
  await first.sendNote();
  const closed = receiver({ open: false, store: first.store });

  assert.equal((await closed.forget(ID)).status, 204);
  assert.deepEqual(first.store.notes(), []);
});

test('the state says whether notes are accepted', async () => {
  for (const open of [true, false]) {
    const { send } = receiver({ open });
    const response = await send(new Request('https://receiver.example/v1/state'));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/json');
    assert.deepEqual(await response.json(), { schema: 1, open });
  }
});

test('a body of exactly the limit is read', async () => {
  const { sendNote } = receiver();
  const text = JSON.stringify(note());
  assert.equal((await sendNote(text + ' '.repeat(MAX_BODY_BYTES - text.length))).status, 204);
});

test('the limit holds while reading, whatever Content-Length says', async () => {
  for (const path of ['/v1/notes', '/v1/forget']) {
    const declared: Record<string, string>[] = [{}, { 'Content-Length': '10' }, { 'Content-Length': 'x' }];
    for (const headers of declared) {
      const { send, store } = receiver();
      const { request, seen } = streamed(path, Array(100).fill(new Uint8Array(1000)), headers);

      const response = await send(request);

      assert.equal(response.status, 413);
      assert.equal(seen.pulled, 3);
      assert.deepEqual(store.notes(), []);
    }
  }
});

test('a declared size over the limit is refused unread', async () => {
  const { send } = receiver();
  const { request, seen } = streamed('/v1/notes', [new Uint8Array(1)], {
    'Content-Length': String(MAX_BODY_BYTES + 1),
  });
  assert.equal((await send(request)).status, 413);
  assert.equal(seen.pulled, 0);
});

test('a POST that is not declared as JSON is refused unread', async () => {
  // The last is what a web page can send without a preflight, besides forms.
  const types = [null, '', 'text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data', 'application/jsonp', 'text/plain;application/json'];
  for (const path of ['/v1/notes', '/v1/forget']) {
    for (const type of types) {
      const { send, store, lastLog } = receiver();
      const request = new Request(`https://receiver.example${path}`, {
        method: 'POST',
        headers: type === null ? {} : { 'Content-Type': type },
        // Bytes, unlike a string, get no type of their own.
        body: new TextEncoder().encode(JSON.stringify(path === '/v1/notes' ? note() : { ids: [ID] })),
      });

      const response = await send(request);

      assert.equal(response.status, 415, `${path} ${type}`);
      assert.deepEqual(await response.json(), { error: 'media_type' });
      assert.equal(lastLog().outcome, 'media_type');
      assert.equal(request.bodyUsed, false);
      assert.deepEqual(store.notes(), []);
    }
  }
});

test('the JSON type may carry parameters and any case', async () => {
  for (const type of ['application/json; charset=utf-8', 'Application/JSON;Charset=UTF-8', 'APPLICATION/JSON ; x=1']) {
    const { send } = receiver();
    assert.equal((await send(post('/v1/notes', note(), { 'Content-Type': type }))).status, 204, type);
    assert.equal((await send(post('/v1/forget', { ids: [ID] }, { 'Content-Type': type }))).status, 204, type);
  }
});

test('closed is answered before the type is looked at', async () => {
  const { send } = receiver({ open: false });
  assert.equal((await send(post('/v1/notes', note(), { 'Content-Type': 'text/plain' }))).status, 503);
});

/** Lets everything that can run without a timer run. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 20; turn += 1) await new Promise((resolve) => setImmediate(resolve));
}

/** Passes the deadline on the mocked timer, checking it is not answered early. */
async function pastDeadline(t: TestContext, pending: Promise<Response>): Promise<Response> {
  let answered = false;
  void pending.then(() => (answered = true));
  await settle();
  t.mock.timers.tick(DEADLINE_MS - 1);
  await settle();
  assert.equal(answered, false);
  t.mock.timers.tick(1);
  await settle();
  assert.equal(answered, true);
  return pending;
}

test('the deadline is below the 10 seconds the app waits', () => {
  assert.equal(DEADLINE_MS, 8_000);
});

test('a body that stalls is answered 503 and read no further', async (t: TestContext) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const path of ['/v1/notes', '/v1/forget']) {
    const text = JSON.stringify(path === '/v1/notes' ? note() : { ids: [ID] });
    let pulls = 0;
    let arrive = () => {};
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulls += 1;
          return new Promise<void>((resolve) => {
            arrive = () => {
              controller.enqueue(new TextEncoder().encode(text));
              resolve();
            };
          });
        },
      },
      { highWaterMark: 0 },
    );
    const { send, store, lines, lastLog } = receiver();
    const request = new Request(`https://receiver.example${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      duplex: 'half',
    } as RequestInit);

    const response = await pastDeadline(t, send(request));

    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: 'closed' });
    assert.equal(lastLog().outcome, 'deadline');

    arrive();
    await settle();
    assert.equal(pulls, 1);
    assert.deepEqual(store.notes(), []);
    assert.equal(lines.length, 1);
  }
});

test('a store that does not settle is answered 503 and its late result ignored', async (t: TestContext) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const fails of [false, true]) {
    let finish = () => {};
    const hang = () =>
      new Promise<boolean>((resolve, reject) => {
        finish = () => (fails ? reject(new Error('late')) : resolve(true));
      });
    const store: Store = { add: hang, forget: async () => void (await hang()), expire: async () => {} };
    for (const path of ['/v1/notes', '/v1/forget']) {
      const { send, lines, lastLog } = receiver({ store });
      const body = path === '/v1/notes' ? note() : { ids: [ID] };

      const response = await pastDeadline(t, send(post(path, body)));

      assert.equal(response.status, 503);
      assert.equal(lastLog().outcome, 'deadline');
      finish();
      await settle();
      assert.equal(lines.length, 1);
    }
  }
});

test('a note stored after the deadline makes the retry a repeat', async (t: TestContext) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const inner = receiver().store;
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  const store: Store = {
    ...inner,
    add: async (idHash, value) => {
      await gate;
      return inner.add(idHash, value);
    },
  };
  const { sendNote, lastLog } = receiver({ store });

  assert.equal((await pastDeadline(t, sendNote())).status, 503);
  release();
  await settle();
  assert.equal(inner.notes().length, 1);

  assert.equal((await sendNote()).status, 204);
  assert.equal(lastLog().outcome, 'repeat');
});

test('the headers name the allowed method and forbid sniffing', async () => {
  const { send, sendNote } = receiver();
  const url = 'https://receiver.example';
  const cases: Array<[Response, number, string | null]> = [
    [await send(new Request(`${url}/v1/notes`)), 405, 'POST'],
    [await send(new Request(`${url}/v1/forget`, { method: 'OPTIONS' })), 405, 'POST'],
    [await send(post('/v1/state', {})), 405, 'GET'],
    [await send(new Request(`${url}/v1/state`)), 200, null],
    [await sendNote(), 204, null],
    [await sendNote(note({ week: 'x' })), 400, null],
    [await send(new Request(`${url}/other`)), 404, null],
  ];
  for (const [response, status, allow] of cases) {
    assert.equal(response.status, status);
    assert.equal(response.headers.get('allow'), allow);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('access-control-allow-origin'), null);
  }
});

test('the body is unlocked after a 413, so the host can cancel it', async () => {
  const { send } = receiver();
  const { request } = streamed('/v1/notes', Array(5).fill(new Uint8Array(1000)));

  assert.equal((await send(request)).status, 413);

  assert.equal(request.body!.locked, false);
  await request.body!.cancel();
});

test('the body is unlocked after the deadline, with a read still waiting', async (t: TestContext) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>(
    {
      pull: () => new Promise<void>(() => {}),
      cancel: () => {
        cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  const { send } = receiver();
  const request = new Request('https://receiver.example/v1/notes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
    duplex: 'half',
  } as RequestInit);

  assert.equal((await pastDeadline(t, send(request))).status, 503);

  assert.equal(request.body!.locked, false);
  await request.body!.cancel();
  assert.equal(cancelled, true);
});

test('no timer is left after a normal request', async (t: TestContext) => {
  const set = t.mock.method(globalThis, 'setTimeout');
  const clear = t.mock.method(globalThis, 'clearTimeout');

  assert.equal((await receiver().sendNote()).status, 204);

  const deadlines = set.mock.calls.filter((call) => call.arguments[1] === DEADLINE_MS);
  assert.equal(deadlines.length, 1);
  assert.ok(clear.mock.calls.some((call) => call.arguments[0] === deadlines[0].result));
});

test('every refusal answers a fixed body and logs only codes', async () => {
  const secret = 'PRIVATE-CANARY';
  const cases: Array<[Request, number, string, string]> = [
    [post('/v1/notes', `{"${secret}`), 400, 'invalid', 'not_json'],
    [post('/v1/notes', note({ version: secret })), 400, 'invalid', 'bad_shape'],
    [post('/v1/notes', note({ [secret]: 1 })), 400, 'invalid', 'bad_shape'],
    [post('/v1/notes', note({ week: secret })), 400, 'invalid', 'bad_week'],
    [post('/v1/notes', secret.repeat(1000)), 413, 'too_large', 'too_large'],
    [post('/v1/forget', { ids: [secret] }), 400, 'invalid', 'bad_shape'],
    [post(`/v1/${secret}`, {}), 404, 'not_found', 'no_route'],
    [post('/v1/state', {}), 405, 'method', 'method'],
    [new Request(`https://receiver.example/v1/notes?q=${secret}`), 405, 'method', 'method'],
    [new Request('https://receiver.example/v1/forget'), 405, 'method', 'method'],
  ];
  for (const [request, status, error, outcome] of cases) {
    const { send, store, lines, lastLog } = receiver();
    const response = await send(request);
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), { error });
    assert.equal(lastLog().outcome, outcome);
    assert.equal(lines.length, 1);
    assert.ok(!lines[0].includes(secret));
    assert.deepEqual(store.notes(), []);
  }
});

test('a failing store answers 503 and its message is not logged', async () => {
  const fail = async (): Promise<never> => {
    throw new Error(`duplicate key ${ID}`);
  };
  const store: Store = { add: fail, forget: fail, expire: fail };
  const { sendNote, forget, deps, lines } = receiver({ store });

  assert.equal((await sendNote()).status, 503);
  assert.equal((await forget(ID)).status, 503);
  await expireNotes(deps);

  assert.equal(lines.length, 3);
  for (const line of lines) {
    assert.equal(JSON.parse(line).outcome, 'unexpected');
    assert.ok(!line.includes(ID));
  }
});

test('nothing stored or logged holds a number, an address, a User-Agent or a time', async () => {
  const { send, store, lines } = receiver();
  await send(
    post('/v1/notes', note(), {
      'User-Agent': 'CANARY-AGENT',
      'X-Forwarded-For': '203.0.113.7',
      Date: 'Wed, 06 Jan 2027 12:00:00 GMT',
    }),
  );

  const kept = JSON.stringify([store.notes(), store.totals(), lines]);
  for (const forbidden of [ID, 'CANARY-AGENT', '203.0.113.7', '12:00', '2027-01-06', String(NOW)]) {
    assert.ok(!kept.includes(forbidden), forbidden);
  }
});
